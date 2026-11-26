"""Experimental one-output Pianoteq host. Stdin/stdout JSONL; EOF closes our stream."""
import argparse
import collections
import gc
import importlib.util
import json
import math
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time

TOOLS = Path(__file__).resolve().parent
sys.dont_write_bytecode = True


def emit(value):
    print(json.dumps(value, allow_nan=False), flush=True)


def guarded_entry():
    if os.environ.get("OIDO_LIVE_GUARDED") != "1":
        return subprocess.call([
            sys.executable, "-u", str(TOOLS / "live-guard.py"),
            str(Path(__file__).resolve()), *sys.argv[1:],
        ])
    return None


class Host:
    def __init__(self, core, sd, np):
        self.core, self.sd, self.np = core, sd, np
        self.plugin, self.plugin_facts = core.factory_plugin()
        # Opaque instrument state stays in RAM, never in reports or persisted files.
        self.factory_state = self.plugin.raw_state
        self.factory_parameters = tuple(parameter.raw_value for parameter in self.plugin._parameters)
        self.stream = None
        self.convolver = None
        self.timeline = core.Timeline()
        self.commands = queue.Queue(maxsize=128)
        self.config = None
        self.error = None
        self.muted = True

    def devices(self):
        apis = self.sd.query_hostapis()
        return [{"index": i, "name": d["name"], "api": apis[d["hostapi"]]["name"],
                 "defaultRate": d["default_samplerate"]}
                for i, d in enumerate(self.sd.query_devices()) if d["max_output_channels"] >= 2
                and ("Clavinova" in d["name"] or "Topping" in d["name"] or
                     "TOPPING" in d["name"] or d["name"] == "Yamaha Steinberg USB ASIO")]

    def configure(self, request):
        route = request.get("route")
        api = request.get("api", "wasapi" if route == "speakers" else "asio")
        block = request.get("block", 128)
        gain = request.get("gain", 0.08)
        exclusive = request.get("exclusive", False)
        latency_ms = request.get("latencyMs")
        measurement_window = request.get("measurementWindow", 65536)
        if type(measurement_window) is not int or not 256 <= measurement_window <= 65536:
            raise ValueError("measurementWindow must be between 256 and 65536 callbacks")
        if route not in ("speakers", "headphones") or api not in ("wasapi", "asio"):
            raise ValueError("Choose speakers/headphones and wasapi/asio explicitly")
        if type(block) is not int or block not in (0, 64, 128, 256, 512):
            raise ValueError("block must be native (0), 64, 128, 256 or 512")
        if type(gain) not in (float, int) or not math.isfinite(gain) or not 0 <= gain <= 0.2:
            raise ValueError("Output gain must be finite and between 0 and 0.2")
        if type(exclusive) is not bool or (exclusive and api != "wasapi"):
            raise ValueError("exclusive is a WASAPI boolean")
        if exclusive and block != 0:
            raise ValueError("Fixed WASAPI exclusive callbacks failed clock pacing; use native block=0")
        if latency_ms is not None and (type(latency_ms) not in (float, int) or
                                      not math.isfinite(latency_ms) or not 1 <= latency_ms <= 100):
            raise ValueError("latencyMs must be finite and between 1 and 100")
        names = {
            ("speakers", "wasapi"): "Line (Clavinova)",
            ("speakers", "asio"): "Yamaha Steinberg USB ASIO",
            ("headphones", "wasapi"): "Speakers (TOPPING USB DAC)",
            ("headphones", "asio"): "Topping USB Audio Device",
        }
        api_name = "Windows WASAPI" if api == "wasapi" else "ASIO"
        device = request.get("device", names[route, api])
        if device != names[route, api]:
            raise ValueError("This verified route requires its exact audio device; no implicit substitution")
        matches = [d for d in self.devices() if d["api"] == api_name and d["name"] == device]
        if len(matches) != 1:
            raise RuntimeError("Chosen output missing/ambiguous; no default-device fallback")
        settings = self.sd.WasapiSettings(exclusive=exclusive, auto_convert=False) if api == "wasapi" else None
        self.close_stream()
        self.config = None
        self.sd.check_output_settings(device=matches[0]["index"], channels=2, dtype="float32",
                                      samplerate=self.core.RATE, extra_settings=settings)
        self.error = None
        self.timeline = self.core.Timeline()
        type(self.plugin).raw_state.__set__(self.plugin, self.factory_state)
        self.plugin.reset()
        if tuple(parameter.raw_value for parameter in self.plugin._parameters) != self.factory_parameters:
            raise RuntimeError("Original factory parameters were not restored; no output opened")
        self.muted = True
        dsp_block = block or 128
        ir_path = request.get("irPath", str(self.core.IR)) if route == "speakers" else ""
        self.convolver = self.core.ExactConvolver(path=ir_path, block=dsp_block) if ir_path else None
        warm = self.plugin([], duration=dsp_block / self.core.RATE, sample_rate=self.core.RATE,
                           buffer_size=8192 if block == 0 else dsp_block, reset=False)
        if warm.shape != (2, dsp_block):
            raise RuntimeError("Plugin returned a short block; no padding fallback")
        self.measurements = {key: collections.deque(maxlen=measurement_window)
                             for key in ("instrumentMs", "convolutionMs", "callbackMs", "intervalMs")}
        self.callbacks = 0
        self.frames_seen = collections.Counter()
        self.flags = collections.Counter()
        self.output_underflows = 0
        self.deadline_exceeded = 0
        self.maximum_callback_ms = 0.0
        self.clipped_samples = 0
        self.raw_peak = self.corrected_peak = self.output_peak = self.last_peak = 0.0
        self.last_callback = None
        self.first_callback = None
        self.last_frames = 0
        self.render_started = time.perf_counter()
        self.cpu_started = time.process_time()
        self.gain = gain
        try:
            self.stream = self.sd.OutputStream(
                device=matches[0]["index"], channels=2, samplerate=self.core.RATE,
                blocksize=block, dtype="float32",
                latency="low" if latency_ms is None else latency_ms / 1000, extra_settings=settings,
                callback=self.callback,
            )
            self.config = {"route": route, "api": api, "exclusive": exclusive,
                           "device": matches[0]["name"], "rate": self.core.RATE,
                           "requestedBlock": block, "gain": gain, "sampleCeiling": 0.25,
                           "measurementWindowCallbacks": measurement_window,
                           "reportedOutputLatencyMs": self.stream.latency * 1000,
                           "requestedLatencyMs": latency_ms,
                           "reportedStreamRate": self.stream.samplerate,
                           "ir": self.convolver.facts if self.convolver else None}
            self.stream.start()
        except BaseException:
            self.close_stream()
            self.config = None
            raise
        return self.status()

    def submit(self, op, request):
        if self.stream is None or not self.stream.active:
            raise RuntimeError("No active output; configure explicitly")
        command = {"op": op, "request": request, "done": threading.Event()}
        if op == "play":
            # Validation is deliberately outside the real-time callback.
            command["prepared"] = self.timeline.prepare(request.get("events"))
        if op == "midi":
            messages = request.get("messages", [request.get("bytes")])
            if not isinstance(messages, list) or not 1 <= len(messages) <= 128:
                raise ValueError("MIDI messages must contain 1 to 128 complete messages")
            command["midi"] = [self.core.midi_bytes(message) for message in messages]
        self.commands.put(command, timeout=0.5)
        if not command["done"].wait(1):
            self.close_stream()
            raise RuntimeError("Audio callback stalled; stream closed without fallback")
        if "error" in command:
            raise ValueError(command["error"])
        return command["result"]

    def callback(self, outdata, frames, timing, status):
        started = time.perf_counter()
        try:
            if self.first_callback is None:
                self.first_callback = started
            if self.last_callback is not None:
                self.measurements["intervalMs"].append((started - self.last_callback) * 1000)
            self.last_callback = started
            if status:
                self.flags[str(status)] += 1
                self.output_underflows += int(status.output_underflow)
            self.frames_seen[frames] += 1
            while True:
                try:
                    command = self.commands.get_nowait()
                except queue.Empty:
                    break
                try:
                    op, request = command["op"], command["request"]
                    if op == "midi":
                        if len(self.timeline.immediate) + len(command["midi"]) > self.timeline.max_events:
                            raise ValueError("MIDI queue full")
                        self.timeline.immediate.extend(command["midi"])
                        self.muted = False
                    elif op == "play":
                        self.timeline.play_prepared(command["prepared"])
                        self.muted = False
                    elif op == "stop":
                        self.timeline.stop()
                    elif op == "panic":
                        self.timeline.panic()
                        panic = [(bytes([0xB0 | ch, cc, 0]), 0)
                                 for ch in range(16) for cc in (64, 66, 67, 120, 123)]
                        panic += [(bytes([0xE0 | ch, 0, 64]), 0) for ch in range(16)]
                        panic += [(bytes([0xD0 | ch, 0]), 0) for ch in range(16)]
                        self.plugin(panic, duration=frames / self.core.RATE,
                                    sample_rate=self.core.RATE, buffer_size=frames, reset=False)
                        if self.convolver:
                            self.convolver.reset()
                        self.muted = True
                    command["result"] = {"acceptedAtAudioFrame": self.timeline.frame,
                                         "sequence": self.timeline.sequence}
                except (ValueError, TypeError) as exc:
                    command["error"] = str(exc)
                finally:
                    command["done"].set()
            messages = self.timeline.block(frames)
            t0 = time.perf_counter()
            audio = self.plugin(messages, duration=frames / self.core.RATE,
                                sample_rate=self.core.RATE, buffer_size=frames, reset=False)
            t1 = time.perf_counter()
            if audio.shape != (2, frames) or not self.np.isfinite(audio).all():
                raise RuntimeError("Invalid instrument audio block")
            self.raw_peak = max(self.raw_peak, float(self.np.max(self.np.abs(audio))))
            if self.muted:
                audio.fill(0)
            if self.convolver:
                audio = self.convolver.process(audio)
            t2 = time.perf_counter()
            self.corrected_peak = max(self.corrected_peak, float(self.np.max(self.np.abs(audio))))
            audio *= self.gain
            self.clipped_samples += int(self.np.count_nonzero(self.np.abs(audio) > 0.25))
            self.np.clip(audio, -0.25, 0.25, out=audio)
            self.last_peak = float(self.np.max(self.np.abs(audio)))
            self.output_peak = max(self.output_peak, self.last_peak)
            outdata[:] = audio.T
            ended = time.perf_counter()
            self.maximum_callback_ms = max(self.maximum_callback_ms, (ended - started) * 1000)
            self.measurements["instrumentMs"].append((t1 - t0) * 1000)
            self.measurements["convolutionMs"].append((t2 - t1) * 1000)
            self.measurements["callbackMs"].append((ended - started) * 1000)
            self.callbacks += 1
            self.last_frames = frames
            if ended - started > frames / self.core.RATE:
                self.deadline_exceeded += 1
        except BaseException as exc:
            outdata.fill(0)
            self.error = type(exc).__name__
            raise self.sd.CallbackAbort

    def status(self):
        if self.config is None:
            return {"configured": False, "callbackError": self.error}
        summary = {}
        for key, values in self.measurements.items():
            data = self.np.array(tuple(values))
            summary[key] = {"median": float(self.np.median(data)), "p95": float(self.np.percentile(data, 95)),
                            "max": float(self.np.max(data))} if len(data) else None
        elapsed = time.perf_counter() - self.render_started
        callback_elapsed = (self.last_callback - self.first_callback) if self.callbacks > 1 else 0
        rendered_seconds = self.timeline.frame / self.core.RATE
        # Remove one callback's duration when comparing first-to-last callback starts.
        compared_audio_seconds = (self.timeline.frame - self.last_frames) / self.core.RATE
        ratio = compared_audio_seconds / callback_elapsed if callback_elapsed > 1 else None
        return {
            "configured": True, "active": bool(self.stream and self.stream.active),
            "config": self.config, "callbackError": self.error,
            "wallSeconds": elapsed, "processCpuPercentOfOneCore":
                (time.process_time() - self.cpu_started) / max(elapsed, 0.001) * 100,
            "portAudioCpuLoad": self.stream.cpu_load if self.stream else None,
            "callbacks": self.callbacks, "callbackFrames": dict(self.frames_seen),
            "renderedAudioSeconds": rendered_seconds, "callbackClockRatio": ratio,
            "callbackClockPacingOk": abs(ratio - 1) < 0.03 if ratio is not None else None,
            "callbackStatusFlags": dict(self.flags), "processingExceededBlockBudget": self.deadline_exceeded,
            "maximumCallbackMsSinceConfigure": self.maximum_callback_ms,
            "reportedOutputUnderflows": self.output_underflows,
            "timings": summary, "instrumentSamplePeak": self.raw_peak,
            "correctedSamplePeakBeforeGain": self.corrected_peak, "outputSamplePeak": self.output_peak,
            "lastOutputSamplePeak": self.last_peak, "ceilingClippedSamples": self.clipped_samples,
            "pendingScriptEvents": len(self.timeline.pending),
            "heldLiveNoteCount": sum(self.timeline.live.values()),
            "heldScriptNoteCount": sum(self.timeline.script.values()),
            "muted": self.muted,
            "latencyCaveat": "Block/driver/processing values, not MIDI-key-to-acoustic latency",
        }

    def close_stream(self):
        if self.stream is not None:
            try:
                self.stream.abort()
            finally:
                self.stream.close()
                self.stream = None
        while True:
            try:
                command = self.commands.get_nowait()
            except queue.Empty:
                break
            command["error"] = "Stream closed before command was applied"
            command["done"].set()
        self.timeline.panic()

    def close(self):
        self.close_stream()
        self.plugin = None
        self.factory_state = None
        self.convolver = None
        gc.collect()


def main():
    guarded = guarded_entry()
    if guarded is not None:
        return guarded
    os.environ["SD_ENABLE_ASIO"] = "1"
    import numpy as np
    import sounddevice as sd
    spec = importlib.util.spec_from_file_location("live_core", TOOLS / "live-core.py")
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    parser = argparse.ArgumentParser()
    parser.parse_args()
    host = None
    try:
        host = Host(core, sd, np)
        emit({"event": "ready", "pid": os.getpid(), "instrument": host.plugin_facts,
              "devices": host.devices(), "noNativeMidiInput": True, "outputStreams": 0})
        while True:
            line = sys.stdin.buffer.readline(1048577)
            if not line:
                break
            if len(line) > 1048576:
                emit({"ok": False, "error": "JSONL line too long; closing host"})
                break
            request = {}
            try:
                request = json.loads(line)
                if not isinstance(request, dict):
                    raise ValueError("Request must be an object")
                op = request.get("op")
                if op == "configure":
                    result = host.configure(request)
                elif op == "status":
                    result = host.status()
                elif op in ("midi", "play", "stop", "panic"):
                    result = host.submit(op, request)
                elif op == "quit":
                    host.close()
                    emit({"id": request.get("id"), "ok": True, "result": {"closed": True}})
                    return 0
                else:
                    raise ValueError("Unknown operation")
                emit({"id": request.get("id"), "ok": True, "result": result})
            except (ValueError, TypeError, RuntimeError, sd.PortAudioError, queue.Full) as exc:
                # No plugin state, preferences or native error dumps in the protocol.
                response = {"id": request.get("id") if isinstance(request, dict) else None,
                            "ok": False, "error": type(exc).__name__}
                if isinstance(exc, (ValueError, RuntimeError)):
                    response["detail"] = str(exc)
                emit(response)
    except BaseException as exc:
        emit({"event": "fatal", "error": type(exc).__name__,
              **({"detail": str(exc)} if isinstance(exc, RuntimeError) else {})})
        return 1
    finally:
        if host is not None:
            host.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

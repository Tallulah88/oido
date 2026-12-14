"""Live Pianoteq host for any output. Stdin/stdout JSONL; EOF closes our stream.

Reads MIDI natively (python-rtmidi) when asked, so the piano's keys reach the audio
callback without the browser/HTTP hops. Devices are chosen by exact API + name sent by
the caller; nothing here knows about a particular piano, DAC or computer."""
import argparse
import collections
import gc
import importlib.util
import json
import math
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import threading
import time

TOOLS = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
BLOCKS = (0, 32, 64, 128, 256, 512)
APIS = {"asio": "ASIO", "wasapi": "Windows WASAPI"}
MAX_GAIN = 4.0  # +12 dB
BYPASS_FADE_S = 0.01  # A/B crossfade between corrected and uncorrected sound


def emit(value):
    print(json.dumps(value, allow_nan=False), flush=True)


def guarded_entry():
    if os.environ.get("OIDO_LIVE_GUARDED") != "1":
        return subprocess.call([
            sys.executable, "-u", str(TOOLS / "live-guard.py"),
            str(Path(__file__).resolve()), *sys.argv[1:],
        ])
    return None


def port_key(name):
    return " ".join(str(name).casefold().split())


def match_port(wanted, names):
    key = port_key(wanted)
    exact = [(i, n) for i, n in enumerate(names) if port_key(n) == key]
    # Some Windows builds of rtmidi add the API's zero-based port index.
    matches = exact or [(i, n) for i, n in enumerate(names) if port_key(n) == f"{key} {i}"]
    return matches[0] if len(matches) == 1 else None


class RouteError(RuntimeError):
    """Stable error code, with no native exception text or device paths."""
    def __init__(self, code, message, **facts):
        super().__init__(message)
        self.code = code
        self.facts = facts


def attempt_cleanup(failures, stage, fn):
    try:
        fn()
        return True
    except Exception:
        failures.append(stage)
        return False


class InputGeneration:
    """One bounded, single-producer inbox per open port. Its validity is not a MIDI message."""
    def __init__(self, capacity):
        self.inbox = collections.deque(maxlen=capacity)
        self.valid = True


def summarize(np, values):
    data = np.array(tuple(values))
    if not len(data):
        return None
    median, p95, p99 = np.percentile(data, (50, 95, 99))
    return {"median": float(median), "p95": float(p95), "p99": float(p99),
            "max": float(np.max(data)), "count": int(len(data))}


class NativeMidi:
    """Opens requested input ports, filters musically and hands messages to the audio callback.

    A watcher reopens a port that vanished (piano powered off) and releases its held keys,
    so a disconnect never leaves a note or the sustain pedal stuck."""
    def __init__(self, core, rtmidi, wanted, ignore_cc, channel=0):
        self.core, self.rtmidi = core, rtmidi
        self.wanted = list(dict.fromkeys(str(name) for name in wanted))
        self.ignore_cc = frozenset(ignore_cc)
        self.channel = channel
        self.capacity = 4096 // max(1, len(self.wanted))
        self.ports = {}
        self.sources = ()  # immutable snapshot read by the audio callback
        self.received = self.forwarded = self.reopened = self.disconnects = self.overflow = 0
        self.dropped = collections.Counter()
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.opened_once = {}
        self.probe = rtmidi.MidiIn()
        self.scan()
        self.thread = threading.Thread(target=self.watch, name="oido-midi-watch", daemon=True)
        self.thread.start()

    def _callback(self, source):
        def receive(event, _data=None):
            if not source.valid:
                return
            message, _delta = event
            arrived = time.perf_counter()
            self.received += 1
            try:
                parsed = self.core.midi_bytes(list(message))
            except ValueError:
                self.dropped["malformed"] += 1
                return
            # CC121 is translated by Timeline into releases, never sent to the VST.
            reset = parsed[0] & 0xF0 == 0xB0 and parsed[1] == 121
            reason = None if reset else self.core.midi_drop_reason(parsed)
            if self.channel and (parsed[0] & 15) + 1 != self.channel:
                reason = "otherChannel"
            if reason is None and parsed[0] & 0xF0 == 0xB0 and parsed[1] in self.ignore_cc:
                reason = "controlPedal"
            if reason is not None:
                self.dropped[reason] += 1
                return
            inbox = source.inbox
            if len(inbox) == inbox.maxlen:
                source.valid = False
                self.overflow += 1
                return
            inbox.append((arrived, parsed))
            self.forwarded += 1
        return receive

    def scan(self):
        names = self.probe.get_ports()
        with self.lock:
            for wanted in self.wanted:
                match = match_port(wanted, names)
                port = self.ports.get(wanted)
                if port is not None and (not port[2].valid or match is None or match[1] != port[1]):
                    if port[2].valid:
                        self.disconnects += 1
                    self._close(wanted)
                    port = None
                if port is None and match is not None and not self.stop_event.is_set():
                    index, name = match
                    if any(p[1] == name for p in self.ports.values()):
                        continue
                    midi_in = self.rtmidi.MidiIn()
                    source = InputGeneration(self.capacity)
                    try:
                        midi_in.open_port(index, name)
                        midi_in.ignore_types(sysex=True, timing=True, active_sense=True)
                        midi_in.set_callback(self._callback(source))
                    except Exception:
                        source.valid = False
                        midi_in.delete()
                        continue
                    self.ports[wanted] = (midi_in, name, source)
                    self.sources = tuple(p[2] for p in self.ports.values())
                    if self.opened_once.get(wanted):
                        self.reopened += 1
                    self.opened_once[wanted] = True

    def _close(self, wanted):
        midi_in, _, source = self.ports.pop(wanted)
        source.valid = False  # invalidate before any fallible or slow driver call
        self.sources = tuple(p[2] for p in self.ports.values())
        failures = []
        for method in ("cancel_callback", "close_port", "delete"):
            attempt_cleanup(failures, method, getattr(midi_in, method))
        if failures:
            raise RouteError("midi_close", "MIDI port close failed", stage=failures[0], errors=len(failures))

    def watch(self):
        while not self.stop_event.wait(1.0):
            try:
                self.scan()
            except Exception:
                self.dropped["watchError"] += 1

    def close(self):
        self.stop_event.set()
        failures = []
        attempt_cleanup(failures, "watch", lambda: self.thread.join(timeout=3))
        if not self.lock.acquire(timeout=0.25):
            # A hung scan owns the ports. Retire this worker instead of blocking audio cleanup.
            raise RouteError("midi_close", "MIDI scan not stopped")
        try:
            for wanted in list(self.ports):
                attempt_cleanup(failures, "port", lambda: self._close(wanted))
            attempt_cleanup(failures, "probe", self.probe.delete)
        finally:
            self.lock.release()
        if failures:
            raise RouteError("midi_close", "MIDI input close failed", stage=failures[0], errors=len(failures))

    def facts(self):
        with self.lock:
            open_ports = [name for _, name, stream in self.ports.values() if stream.valid]
            missing = [name for name in self.wanted if name not in self.ports or not self.ports[name][2].valid]
        return {"native": True, "requested": self.wanted, "open": open_ports, "missing": missing,
                "ignoredControllers": sorted(self.ignore_cc), "received": self.received,
                "forwarded": self.forwarded, "dropped": dict(self.dropped),
                "disconnects": self.disconnects, "reopened": self.reopened,
                "inboxOverflow": self.overflow, "channel": self.channel}


class Host:
    def __init__(self, core, sd, np, rtmidi=None):
        self.core, self.sd, self.np, self.rtmidi = core, sd, np, rtmidi
        self.plugin, self.plugin_facts = core.factory_plugin()
        # Opaque instrument state stays in RAM, never in reports or persisted files.
        self.factory_state = self.plugin.raw_state
        self.factory_parameters = tuple(parameter.raw_value for parameter in self.plugin._parameters)
        self.stream = None
        self.convolver = None
        self.native = None
        self.rate = core.RATE
        self.timeline = core.Timeline(self.rate)
        self.commands = queue.Queue(maxsize=128)
        self.config = None
        self.error = None
        self.muted = True
        self.http_dropped = collections.Counter()

    def devices(self, rescan=False):
        if rescan and self.stream is None:
            # PortAudio enumerates once; reinitialise to see devices plugged in or powered on later.
            self.sd._terminate()
            self.sd._initialize()
        apis = self.sd.query_hostapis()
        result = []
        for index, device in enumerate(self.sd.query_devices()):
            api_name = apis[device["hostapi"]]["name"]
            api = next((key for key, value in APIS.items() if value == api_name), None)
            if api and device["max_output_channels"] >= 2:
                result.append({"index": index, "name": device["name"], "api": api,
                               "isDefault": apis[device["hostapi"]]["default_output_device"] == index,
                               "defaultRate": device["default_samplerate"],
                               "outputChannels": device["max_output_channels"],
                               "defaultLowLatencyMs": device["default_low_output_latency"] * 1000})
        return result

    def midi_ports(self):
        if self.rtmidi is None:
            return None
        probe = self.rtmidi.MidiIn()
        try:
            return [re.sub(r"\s+\d+$", "", name) for name in probe.get_ports()]
        finally:
            probe.delete()

    def configure(self, request):
        api = request.get("api")
        device = request.get("device")
        block = request.get("block", 128)
        rate = request.get("rate", self.core.RATE)
        gain = request.get("gain", 0.08)
        ceiling = request.get("ceiling", 1.0)
        exclusive = request.get("exclusive", False)
        latency_ms = request.get("latencyMs")
        label = request.get("label", "")
        ir_path = request.get("irPath", "")
        midi = request.get("midi")
        measurement_window = request.get("measurementWindow", 65536)
        if type(measurement_window) is not int or not 256 <= measurement_window <= 65536:
            raise ValueError("measurementWindow must be between 256 and 65536 callbacks")
        if api not in APIS or not isinstance(device, str) or not 0 < len(device) <= 200:
            raise ValueError("Choose api asio/wasapi and an exact device name")
        if not isinstance(label, str) or len(label) > 40:
            raise ValueError("label must be a short string")
        if type(block) is not int or block not in BLOCKS:
            raise ValueError("block must be native (0), 32, 64, 128, 256 or 512")
        if type(rate) is not int or rate not in self.core.RATES:
            raise ValueError("rate must be 44100 or 48000")
        check_gain(gain)
        if type(ceiling) not in (float, int) or not math.isfinite(ceiling) or not 0.05 <= ceiling <= 1:
            raise ValueError("ceiling must be finite and between 0.05 and 1")
        if type(exclusive) is not bool or (exclusive and api != "wasapi"):
            raise ValueError("exclusive is a WASAPI boolean")
        if exclusive and block != 0:
            raise ValueError("Fixed WASAPI exclusive callbacks failed clock pacing; use native block=0")
        if latency_ms is not None and (type(latency_ms) not in (float, int) or
                                      not math.isfinite(latency_ms) or not 1 <= latency_ms <= 100):
            raise ValueError("latencyMs must be finite and between 1 and 100")
        if not isinstance(ir_path, str) or len(ir_path) > 500:
            raise ValueError("irPath must be a path string or empty")
        if midi is not None:
            if (not isinstance(midi, dict) or not isinstance(midi.get("inputs", []), list) or
                    len(midi.get("inputs", [])) > 8 or
                    type(midi.get("channel", 0)) is not int or not 0 <= midi.get("channel", 0) <= 16 or
                    any(not isinstance(n, str) or not 0 < len(n) <= 200 for n in midi.get("inputs", [])) or
                    not isinstance(midi.get("ignoreCC", []), list) or
                    any(type(c) is not int or c not in (66, 67) for c in midi.get("ignoreCC", []))):
                raise ValueError("midi must be {inputs:[names], ignoreCC:[66|67]}")
            if midi.get("inputs") and self.rtmidi is None:
                raise RuntimeError("Native MIDI input needs python-rtmidi in the live environment")
        def resolve(rescan):
            matches = [d for d in self.devices(rescan=rescan) if d["api"] == api and d["name"] == device
                       and d.get("outputChannels", 2) >= 2]
            if len(matches) != 1:
                code = "device_ambiguous" if matches else "device_missing"
                raise RouteError(code, "Salida ambigua" if matches else "Salida ausente en la lista de dispositivos",
                                 matches=len(matches), refreshed=rescan, previousPreserved=not rescan)
            return matches[0]
        if self.stream is not None:
            resolve(False)  # Never reinitialise PortAudio with a stream open.
        dsp_block = block or 128
        try:
            convolver = self.core.ExactConvolver(path=ir_path, block=dsp_block, rate=rate,
                                                 key=request.get("irKey")) if ir_path else None
        except (ValueError, RuntimeError, OSError) as exc:
            raise RouteError("filter_invalid", "No se pudo verificar la corrección", previousPreserved=self.stream is not None) from exc
        self.close_stream()
        selected = resolve(True)
        settings = self.sd.WasapiSettings(exclusive=exclusive, auto_convert=False) if api == "wasapi" else None
        self.sd.check_output_settings(device=selected["index"], channels=2, dtype="float32",
                                      samplerate=rate, extra_settings=settings)
        self.error = None
        self.rate = rate
        self.timeline = self.core.Timeline(rate)
        type(self.plugin).raw_state.__set__(self.plugin, self.factory_state)
        self.plugin.reset()
        if tuple(parameter.raw_value for parameter in self.plugin._parameters) != self.factory_parameters:
            raise RuntimeError("Original factory parameters were not restored; no output opened")
        self.muted = True
        self.convolver = convolver
        warm = self.plugin([], duration=dsp_block / rate, sample_rate=rate,
                           buffer_size=8192 if block == 0 else dsp_block, reset=False)
        if warm.shape != (2, dsp_block):
            raise RuntimeError("Plugin returned a short block; no padding fallback")
        self.measurements = {key: collections.deque(maxlen=measurement_window)
                             for key in ("instrumentMs", "convolutionMs", "callbackMs", "intervalMs",
                                         "dacLeadMs", "midiQueueMs", "midiToDacMs")}
        self.clock_errors = collections.Counter()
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
        self.gain = self.target_gain = float(gain)
        self.target_bypass, self.bypass_mix = False, 0.0
        self.ceiling = ceiling
        try:
            self.stream = self.sd.OutputStream(
                device=selected["index"], channels=2, samplerate=rate,
                blocksize=block, dtype="float32",
                latency="low" if latency_ms is None else latency_ms / 1000, extra_settings=settings,
                callback=self.callback,
            )
            self.config = {"label": label, "api": api, "exclusive": exclusive,
                           "device": selected["name"], "rate": rate,
                           "requestedBlock": block, "gain": gain, "sampleCeiling": ceiling,
                           "measurementWindowCallbacks": measurement_window,
                           "reportedOutputLatencyMs": self.stream.latency * 1000,
                           "requestedLatencyMs": latency_ms,
                           "reportedStreamRate": self.stream.samplerate,
                           "ir": self.convolver.facts if self.convolver else None}
            self.stream.start()
            if midi and midi.get("inputs"):
                self.native = NativeMidi(self.core, self.rtmidi, midi["inputs"], midi.get("ignoreCC", []), midi.get("channel", 0))
        except BaseException:
            self.close_stream()
            self.config = None
            raise
        return self.status()

    def submit(self, op, request):
        if self.stream is None or not self.stream.active:
            if op in ("stop", "panic"):
                return {"inactive": True}
            raise RouteError("inactive", "No active output; configure explicitly")
        received = time.perf_counter()
        command = {"op": op, "request": request, "done": threading.Event()}
        if op == "play":
            # Validation is deliberately outside the real-time callback.
            command["prepared"] = self.timeline.prepare(request.get("events"), self.rate)
        if op == "gain":
            command["gain"] = float(check_gain(request.get("gain")))
        if op == "bypass":
            if type(request.get("bypass")) is not bool:
                raise ValueError("bypass must be a boolean")
            if self.convolver is None:
                raise ValueError("No correction to bypass")
            command["bypass"] = request["bypass"]
        if op == "midi":
            messages = request.get("messages", [request.get("bytes")])
            if not isinstance(messages, list) or not 1 <= len(messages) <= 128:
                raise ValueError("MIDI messages must contain 1 to 128 complete messages")
            parsed = [self.core.midi_bytes(message) for message in messages]
            # While the host reads the instrument itself, the browser's relay of the same instrument would double every
            # note during the short window before the page learns about it. Channel 16 is the on-screen keyboard.
            native_open = self.native is not None and bool(self.native.wanted)
            kept = []
            for message in parsed:
                reason = self.core.midi_drop_reason(message)
                if reason is None and native_open and message[0] & 0x0F != 0x0F:
                    reason = "nativeDuplicate"
                if reason is None:
                    kept.append(message)
                else:
                    self.http_dropped[reason] += 1
            if not kept:
                return {"acceptedAtAudioFrame": self.timeline.frame, "sequence": self.timeline.sequence,
                        "dropped": len(parsed)}
            command["midi"] = kept
        self.commands.put(command, timeout=0.5)
        if not command["done"].wait(1):
            self.close_stream()
            raise RouteError("callback_timeout", "Audio callback stalled; stream closed without fallback", closed=True)
        if "error" in command:
            raise ValueError(command["error"])
        result = command["result"]
        # These ordinary exchanges also synchronize the host monotonic clock. No new
        # polling client, file I/O or time conversion inside PortAudio's callback.
        if "block_clock" in command:
            started, lead, paused = command["block_clock"]
            result["clock"] = {"receivedMs": received * 1000, "blockMs": started * 1000,
                               "leadMs": lead, "paused": paused, "sentMs": time.perf_counter() * 1000}
        return result

    def _drain_native(self, started, dac_lead_ms):
        limit = self.timeline.max_events
        for source in self.native.sources:
            inbox = source.inbox
            while source.valid and inbox and len(self.timeline.immediate) < limit:
                arrived, message = inbox.popleft()
                drained = time.perf_counter()
                self.timeline.immediate.append((source, message))
                if message[0] & 0xF0 == 0x90 and message[2] and not self.timeline.paused:
                    self.muted = False
                    # The callback can receive a new note *after* it starts. Arrival,
                    # queue drain and the estimated block presentation have different origins.
                    if not (math.isfinite(arrived) and math.isfinite(drained) and arrived <= drained):
                        self.clock_errors["arrival"] += 1
                        continue
                    self.measurements["midiQueueMs"].append((drained - arrived) * 1000)
                    if dac_lead_ms is not None:
                        presentation = started + dac_lead_ms / 1000
                        if not (math.isfinite(presentation) and started <= drained <= presentation):
                            self.clock_errors["presentation"] += 1
                            continue
                        self.measurements["midiToDacMs"].append((presentation - arrived) * 1000)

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
            dac_lead = timing.outputBufferDacTime - timing.currentTime
            dac_lead_ms = dac_lead * 1000 if 0 < dac_lead < 1 else None
            if dac_lead_ms is not None:
                self.measurements["dacLeadMs"].append(dac_lead_ms)
            else:
                self.clock_errors["driverLead"] += 1
            while True:
                try:
                    command = self.commands.get_nowait()
                except queue.Empty:
                    break
                try:
                    op = command["op"]
                    if op == "midi":
                        if len(self.timeline.immediate) + len(command["midi"]) > self.timeline.max_events:
                            raise ValueError("MIDI queue full")
                        self.timeline.immediate.extend(command["midi"])
                        self.muted = False
                    elif op == "play":
                        self.timeline.play_prepared(command["prepared"])
                        self.muted = False
                    elif op == "pause":
                        command["result"] = self.timeline.pause()
                        self.muted = True
                    elif op == "resume":
                        command["result"] = self.timeline.resume()
                        self.muted = False
                    elif op == "gain":
                        self.target_gain = command["gain"]
                        self.config["gain"] = command["gain"]
                    elif op == "bypass":
                        self.target_bypass = command["bypass"]
                    elif op == "stop":
                        self.timeline.stop()
                    elif op == "panic":
                        self.timeline.panic()
                        if self.native:
                            for source in self.native.sources:
                                source.inbox.clear()
                        panic = [(bytes([0xB0 | ch, cc, 0]), 0)
                                 for ch in range(16) for cc in (64, 66, 67, 120, 123)]
                        panic += [(bytes([0xE0 | ch, 0, 64]), 0) for ch in range(16)]
                        panic += [(bytes([0xD0 | ch, 0]), 0) for ch in range(16)]
                        self.plugin(panic, duration=frames / self.rate,
                                    sample_rate=self.rate, buffer_size=frames, reset=False)
                        if self.convolver:
                            self.convolver.reset()
                        self.muted = True
                    if op in ("play", "pause", "resume", "stop", "panic"):
                        command["block_clock"] = (started, dac_lead_ms, self.timeline.paused)
                    if "result" not in command:
                        command["result"] = {"acceptedAtAudioFrame": self.timeline.frame,
                                             "sequence": self.timeline.sequence, "rate": self.rate}
                except (ValueError, TypeError) as exc:
                    command["error"] = str(exc)
                finally:
                    command["done"].set()
            if self.native is not None:
                self._drain_native(started, dac_lead_ms)
            messages = self.timeline.block(frames)
            t0 = time.perf_counter()
            if self.timeline.paused:
                if messages:
                    audio = self.plugin(messages, duration=frames / self.rate,
                                        sample_rate=self.rate, buffer_size=frames, reset=False)
                    if audio.shape != (2, frames) or not self.np.isfinite(audio).all():
                        raise RuntimeError("Invalid instrument audio block")
                outdata.fill(0)
                self.last_peak = 0.0
                ended = time.perf_counter()
                self.maximum_callback_ms = max(self.maximum_callback_ms, (ended - started) * 1000)
                self.measurements["instrumentMs"].append((ended - t0) * 1000 if messages else 0)
                self.measurements["convolutionMs"].append(0)
                self.measurements["callbackMs"].append((ended - started) * 1000)
                self.callbacks += 1
                self.last_frames = frames
                if ended - started > frames / self.rate:
                    self.deadline_exceeded += 1
                return
            audio = self.plugin(messages, duration=frames / self.rate,
                                sample_rate=self.rate, buffer_size=frames, reset=False)
            t1 = time.perf_counter()
            if audio.shape != (2, frames) or not self.np.isfinite(audio).all():
                raise RuntimeError("Invalid instrument audio block")
            self.raw_peak = max(self.raw_peak, float(self.np.max(self.np.abs(audio))))
            if self.muted:
                audio.fill(0)
            if self.convolver:
                # The convolver always runs, so its state stays continuous across an A/B comparison.
                target = 1.0 if self.target_bypass else 0.0
                dry = self.convolver.align_dry(audio, self.bypass_mix or target)
                audio = self.convolver.process(audio)
                if self.bypass_mix != target:
                    # ~10 ms linear crossfade between corrected and uncorrected sound, whatever the block size.
                    step = frames / (self.rate * BYPASS_FADE_S)
                    end = min(target, self.bypass_mix + step) if target > self.bypass_mix else max(target, self.bypass_mix - step)
                    to_dry = self.np.linspace(self.bypass_mix, end, frames, endpoint=False, dtype=audio.dtype)
                    audio = audio * (1 - to_dry) + dry * to_dry
                    self.bypass_mix = end
                elif target:
                    audio = dry
            t2 = time.perf_counter()
            self.corrected_peak = max(self.corrected_peak, float(self.np.max(self.np.abs(audio))))
            if self.target_gain != self.gain:
                # One-block linear ramp: no zipper noise or click when the user moves the gain while playing.
                audio *= self.np.linspace(self.gain, self.target_gain, frames, endpoint=False, dtype=audio.dtype)
                self.gain = self.target_gain
            else:
                audio *= self.gain
            self.clipped_samples += int(self.np.count_nonzero(self.np.abs(audio) > self.ceiling))
            self.np.clip(audio, -self.ceiling, self.ceiling, out=audio)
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
            if ended - started > frames / self.rate:
                self.deadline_exceeded += 1
        except BaseException as exc:
            outdata.fill(0)
            self.error = type(exc).__name__
            raise self.sd.CallbackAbort

    def status(self):
        if self.config is None:
            return {"configured": False, "callbackError": self.error}
        summary = {key: summarize(self.np, values) for key, values in self.measurements.items()}
        elapsed = time.perf_counter() - self.render_started
        callback_elapsed = (self.last_callback - self.first_callback) if self.callbacks > 1 else 0
        rendered_seconds = self.timeline.frame / self.rate
        # Remove one callback's duration when comparing first-to-last callback starts.
        compared_audio_seconds = (self.timeline.frame - self.last_frames) / self.rate
        # Short windows are dominated by driver start-up jitter (0.97 after 1.5 s on a healthy ASIO stream).
        ratio = compared_audio_seconds / callback_elapsed if callback_elapsed > 5 else None
        block = self.frames_seen.most_common(1)[0][0] if self.frames_seen else None
        return {
            "configured": True, "active": bool(self.stream and self.stream.active),
            "config": self.config, "callbackError": self.error,
            "effective": {"api": self.config["api"], "exclusive": self.config["exclusive"],
                          "device": self.config["device"], "rate": self.config["reportedStreamRate"],
                          "block": block, "blockMs": block / self.rate * 1000 if block else None,
                          "reportedOutputLatencyMs": self.config["reportedOutputLatencyMs"],
                          "correction": bool(self.convolver)},
            "correctionBypassed": bool(self.convolver) and self.target_bypass,
            "midiInput": self.native.facts() if self.native else {"native": False},
            "httpMidiDropped": dict(self.http_dropped),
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
            "paused": self.timeline.paused,
            "heldLiveNoteCount": sum(self.timeline.live.values()),
            "heldScriptNoteCount": sum(self.timeline.script.values()),
            "muted": self.muted,
            "clockErrors": dict(self.clock_errors),
            "latencyCaveat": "midiQueueMs = arrival to queue drain. midiToDacMs estimates arrival to the "
                             "driver timestamp of the block's first frame. Excludes USB MIDI input, "
                             "plug-in, filter, converter and acoustic delays.",
        }

    def close_stream(self):
        if getattr(self, "retired", False):
            raise RouteError("close_failed", "Salida aislada tras un error de cierre")
        failures = []
        native = self.native
        if native is not None:
            attempt_cleanup(failures, "midi", native.close)
        stopped = True
        if self.stream is not None:
            stream = self.stream
            # sounddevice silently suppresses driver errors by default.
            aborted = attempt_cleanup(failures, "abort", lambda: stream.abort(ignore_errors=False))
            closed = attempt_cleanup(failures, "close", lambda: stream.close(ignore_errors=False))
            stopped = closed or aborted
        self.native = self.stream = self.config = None
        while True:
            try:
                command = self.commands.get_nowait()
            except queue.Empty:
                break
            command["error"] = "Stream closed before command was applied"
            command["done"].set()
        if stopped:
            attempt_cleanup(failures, "panic", self.timeline.panic)
        if failures:
            self.retired = True  # Never reuse state that a native callback could still reference.
            raise RouteError("close_failed", "No se pudo confirmar el cierre del motor",
                             stage=failures[0], errors=len(failures))
        return {"configured": False, "active": False, "closed": True}

    def close(self):
        if getattr(self, "retired", False):
            return
        self.close_stream()
        self.plugin = None
        self.factory_state = None
        self.convolver = None
        gc.collect()


def check_gain(gain):
    """Linear output gain after the correction: up to +12 dB, for quiet corrections or quiet outputs."""
    if type(gain) not in (float, int) or not math.isfinite(gain) or not 0 <= gain <= MAX_GAIN:
        raise ValueError(f"Output gain must be finite and between 0 and {MAX_GAIN}")
    return gain


def audio_error_detail(error):
    # PortAudio's stable error codes describe the failure without forwarding native driver diagnostics.
    code = error.args[1] if len(error.args) > 1 and type(error.args[1]) is int else None
    messages = {
        -9998: "La salida no admite dos canales",
        -9997: "La salida no admite la frecuencia de muestreo solicitada",
        -9996: "El dispositivo de audio no está disponible",
        -9991: "El búfer solicitado es demasiado grande",
        -9990: "El búfer solicitado es demasiado pequeño",
        -9985: "La salida de audio está ocupada o no está disponible",
    }
    message = messages.get(code, "El controlador de audio rechazó la configuración")
    return f"{message} (PortAudio {code})" if code is not None else message


def main():
    guarded = guarded_entry()
    if guarded is not None:
        return guarded
    os.environ["SD_ENABLE_ASIO"] = "1"
    import numpy as np
    import sounddevice as sd
    try:
        import rtmidi
    except ImportError:
        rtmidi = None
    spec = importlib.util.spec_from_file_location("live_core", TOOLS / "live-core.py")
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    parser = argparse.ArgumentParser()
    parser.parse_args()
    host = None
    try:
        host = Host(core, sd, np, rtmidi)
        emit({"event": "ready", "pid": os.getpid(), "instrument": host.plugin_facts,
              "devices": host.devices(), "midiPorts": host.midi_ports(),
              "nativeMidiInput": rtmidi is not None, "midiInputsOpen": 0, "outputStreams": 0})
        while True:
            # A complete two-hour score may contain 65,536 bounded MIDI on/off messages.
            line = sys.stdin.buffer.readline(8388609)
            if not line:
                break
            if len(line) > 8388608:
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
                elif op == "devices":
                    result = {"devices": host.devices(rescan=host.stream is None),
                              "midiPorts": host.midi_ports()}
                elif op == "close":
                    result = host.close_stream()
                elif op in ("midi", "play", "stop", "panic", "pause", "resume", "gain", "bypass"):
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
                if isinstance(exc, sd.PortAudioError):
                    response["detail"] = audio_error_detail(exc)
                    response["code"] = "driver_rejected"
                elif isinstance(exc, (ValueError, RuntimeError)):
                    response["detail"] = str(exc)
                if isinstance(exc, RouteError):
                    response.update(code=exc.code, facts=exc.facts)
                emit(response)
                if getattr(host, "retired", False):
                    return 1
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

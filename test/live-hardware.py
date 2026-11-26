"""Bounded live hardware experiments. Never starts Node/Cantabile or a native MIDI input."""
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent.parent
# The maintainer's rig; other setups override these exact PortAudio names with environment variables.
DEVICES = {
    ("speakers", "asio"): os.environ.get("OIDO_TEST_SPEAKERS_ASIO", "Yamaha Steinberg USB ASIO"),
    ("speakers", "wasapi"): os.environ.get("OIDO_TEST_SPEAKERS_WASAPI", "Line (Clavinova)"),
    ("headphones", "asio"): os.environ.get("OIDO_TEST_HEADPHONES_ASIO", "Topping USB Audio Device"),
    ("headphones", "wasapi"): os.environ.get("OIDO_TEST_HEADPHONES_WASAPI", "Speakers (TOPPING USB DAC)"),
}


def output(route, api, **fields):
    """Host configure fields for a named test route ('speakers' or 'headphones')."""
    return dict(fields, api=api, device=DEVICES[(route, api)], label=route)


class Client:
    def __init__(self):
        command = [sys.executable, "-u", str(ROOT / "tools" / "live-host.py")]
        self.process = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                        text=True, encoding="utf-8")
        self.messages = queue.Queue()
        self.counter = 0
        self.events = []

        def read():
            for line in self.process.stdout:
                try:
                    self.messages.put(json.loads(line))
                except ValueError:
                    pass
            self.messages.put({"event": "eof"})
        self.reader = threading.Thread(target=read, daemon=True)
        self.reader.start()
        self.ready = self.messages.get(timeout=100)
        if self.ready.get("event") != "ready":
            self.close()
            raise RuntimeError("Host did not become ready")

    def request(self, op, **fields):
        self.counter += 1
        request = dict(fields, id=self.counter, op=op)
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()
        while True:
            response = self.messages.get(timeout=20)
            if response.get("id") == self.counter:
                return response
            self.events.append(response)
            if response.get("event") in ("fatal", "eof"):
                raise RuntimeError("Host stopped before replying")

    def close(self):
        if self.process.poll() is None:
            try:
                self.request("quit")
            except (OSError, RuntimeError, queue.Empty):
                self.process.stdin.close()
            try:
                self.process.wait(timeout=20)
            except subprocess.TimeoutExpired:
                # Only the worker this test created, never another instrument/application.
                worker = self.ready.get("pid") if hasattr(self, "ready") else None
                if worker:
                    subprocess.run(["powershell", "-NoProfile", "-Command",
                                    f"Stop-Process -Id {int(worker)} -ErrorAction SilentlyContinue"],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                self.process.wait(timeout=20)
        self.reader.join(timeout=2)
        while not self.messages.empty():
            self.events.append(self.messages.get_nowait())
        return {"exitCode": self.process.returncode,
                "preferencesUnchanged": any(e.get("event") == "guard" and
                                           e.get("preferencesUnchanged") for e in self.events)}


class Meter:
    def __init__(self, seconds):
        self.process = subprocess.Popen([
            "powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
            str(ROOT / "tools" / "audio-meter.ps1"), "-Seconds", str(seconds)],
            cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        if self.process.stdout.readline().strip() != "ready":
            self.process.wait(timeout=15)
            raise RuntimeError("Endpoint meter did not become ready")

    def finish(self):
        output, _ = self.process.communicate(timeout=120)
        if self.process.returncode:
            raise RuntimeError("Endpoint meter failed")
        return json.loads(output.strip().splitlines()[-1])


def require(response):
    if not response.get("ok"):
        raise RuntimeError(response.get("error", "Protocol command failed"))
    return response["result"]


def exercise(client, configuration, seconds):
    response = client.request("configure", **configuration)
    if not response["ok"]:
        return {"requested": configuration, "opened": False, "error": response.get("error")}
    meter = Meter(seconds + 3)
    notes = (38, 45, 50, 57, 60, 64, 67, 74, 81)
    events = []
    for start in range(0, (seconds - 2) * 1000, 350):
        for note in notes:
            events += [{"atMs": start, "bytes": [0x90, note, 72]},
                       {"atMs": start + 180, "bytes": [0x80, note, 64]}]
    started = time.perf_counter()
    require(client.request("midi", bytes=[0x90, 55, 64]))
    require(client.request("midi", bytes=[0xB0, 64, 127]))
    require(client.request("play", events=events))
    time.sleep(0.4)
    require(client.request("midi", bytes=[0x80, 55, 64]))
    for step in range(seconds // 2):
        target = started + (step + 1) * 2
        time.sleep(max(0, target - time.perf_counter()))
        require(client.request("midi", bytes=[0xB0, 64, (0, 64, 127, 0)[step % 4]]))
    status = require(client.request("status"))
    require(client.request("panic"))
    time.sleep(0.2)
    after_panic = require(client.request("status"))
    output = meter.finish()
    silent_meter = Meter(1).finish()
    return {
        "requested": configuration, "opened": True,
        "generatedMidi": {"chordNotes": list(notes), "scriptEvents": len(events),
                          "pedal64Values": [0, 64, 127], "physicalKeys": False},
        "status": status, "endpointMeter": output, "afterPanicEndpoint": silent_meter,
        "panicCleared": after_panic["lastOutputSamplePeak"] == 0 and
                        after_panic["pendingScriptEvents"] == 0 and
                        after_panic["heldLiveNoteCount"] == after_panic["heldScriptNoteCount"] == 0,
    }


def cancellation_checks(client):
    require(client.request("configure", **output("speakers", "wasapi", block=128, gain=0.08)))
    require(client.request("midi", messages=[[0x90, 60, 64], [0x90, 64, 64]]))
    events = [{"atMs": 0, "bytes": [0x90, 60, 72]},
              {"atMs": 5000, "bytes": [0x80, 60, 64]},
              {"atMs": 3000, "bytes": [0x90, 48, 72]},
              {"atMs": 4000, "bytes": [0x80, 48, 64]}]
    require(client.request("play", events=events))
    require(client.request("stop"))
    status = require(client.request("status"))
    assert status["heldLiveNoteCount"] == 2 and status["heldScriptNoteCount"] == 0
    assert status["pendingScriptEvents"] == 0
    invalid = client.request("play", events=[{"atMs": -1, "bytes": [0x90, 60, 72]}])
    assert not invalid["ok"]
    require(client.request("midi", messages=[[0x80, 60, 64], [0x80, 64, 64]]))
    require(client.request("panic"))
    time.sleep(0.1)
    status = require(client.request("status"))
    assert status["lastOutputSamplePeak"] == 0
    return {"stopPreservedLive": True, "pendingCancelled": True,
            "malformedRejected": True, "panicSilent": True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=int, default=12)
    cases = {
        "shared": output("speakers", "wasapi", block=128, gain=0.08),
        "yamaha64": output("speakers", "asio", block=64, gain=0.08),
        "yamaha128": output("speakers", "asio", block=128, gain=0.08),
        "native": output("speakers", "wasapi", exclusive=True, block=0, gain=0.08),
        "native-low": output("speakers", "wasapi", exclusive=True, block=0, latencyMs=3, gain=0.08),
        "topping64": output("headphones", "asio", block=64, gain=0.08),
        "topping-shared": output("headphones", "wasapi", block=128, gain=0.08),
    }
    parser.add_argument("--case", action="append", choices=cases)
    args = parser.parse_args()
    if not 6 <= args.seconds <= 60:
        parser.error("--seconds must be between 6 and 60")
    report = {
        "experiment": "Pianoteq VST3 live, one physical output at a time",
        "sampleRate": 44100, "noPhysicalListeningOrRoundTripTest": True,
        "startedAt": datetime.now().astimezone().isoformat(),
        "soundWindow": "User confirmed Edge suite stopped; no competing test playback",
        "baselineEndpoints": Meter(1).finish(), "runs": [],
    }
    client = None
    try:
        client = Client()
        report["ready"] = client.ready
        for case in args.case or ["shared", "yamaha64", "native", "native-low", "topping64", "topping-shared"]:
            report["runs"].append(exercise(client, cases[case], args.seconds))
        report["cancellation"] = cancellation_checks(client)
    finally:
        if client is not None:
            report["shutdown"] = client.close()
        report["finalEndpoints"] = Meter(1).finish()
        report["windowsDefaultUnchanged"] = (
            report["baselineEndpoints"]["defaultEndpoint"] == report["finalEndpoints"]["defaultEndpoint"])
        (ROOT / "test" / "out" / "live-hardware.json").write_text(
            json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({
        "report": "test\\out\\live-hardware.json",
        "runs": [{"requested": r["requested"], "opened": r["opened"],
                  "error": r.get("error"),
                  "callbackStatusFlags": r.get("status", {}).get("callbackStatusFlags"),
                  "processingExceededBlockBudget": r.get("status", {}).get("processingExceededBlockBudget"),
                  "callbackClockRatio": r.get("status", {}).get("callbackClockRatio"),
                  "callbackMs": r.get("status", {}).get("timings", {}).get("callbackMs"),
                  "endpointPeak": r.get("endpointMeter", {}).get("peak"),
                  "panicCleared": r.get("panicCleared")} for r in report["runs"]],
        "shutdown": report.get("shutdown"), "defaultUnchanged": report["windowsDefaultUnchanged"],
    }))


if __name__ == "__main__":
    main()

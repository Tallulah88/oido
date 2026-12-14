"""Real Node -> guarded VST -> Clavinova USB. Isolated progress; no physical MIDI input."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import threading
import uuid
import urllib.request
import urllib.error
import ctypes
from ctypes import wintypes

ROOT = Path(__file__).resolve().parent.parent
# The maintainer's rig; set these for another instrument's USB audio endpoint.
PIANO_ENDPOINT = os.environ.get("OIDO_TEST_SPEAKERS_WASAPI", "Line (Clavinova)")
PIANO_ENDPOINT_METER = os.environ.get("OIDO_TEST_SPEAKERS_METER", "Clavinova")
spec = importlib.util.spec_from_file_location("live_hardware", ROOT / "test" / "live-hardware.py")
hardware = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hardware)

def process_memory(pid):
    class Counters(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
            (name, ctypes.c_size_t) for name in ("peakWorking", "working", "peakPaged", "paged",
                                               "peakNonPaged", "nonPaged", "pagefile", "peakPagefile", "private")]
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    psapi = ctypes.WinDLL("psapi", use_last_error=True)
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    handle = kernel.OpenProcess(0x410, False, pid)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        values = Counters()
        values.cb = ctypes.sizeof(values)
        if not psapi.GetProcessMemoryInfo(handle, ctypes.byref(values), values.cb):
            raise ctypes.WinError(ctypes.get_last_error())
        return {"privateBytes": values.private, "workingSetBytes": values.working}
    finally:
        kernel.CloseHandle(handle)


def run(seconds, allow_missing=False, output=ROOT / "test" / "out" / "live-integration.json"):
    prefs = Path(os.environ["APPDATA"]) / "Modartt" / "Pianoteq93.prefs"
    original = hashlib.sha256(prefs.read_bytes()).digest()
    progress_file = ROOT / "data" / "progress.json"
    original_progress = progress_file.read_bytes() if progress_file.exists() else None
    with socket.socket() as reserve:
        reserve.bind(("127.0.0.1", 0))
        pt_port = reserve.getsockname()[1]
    private = Path(os.environ["LOCALAPPDATA"]) / "Oido" / "runtime" / f"pianoteq-{pt_port}.prefs"
    if private.exists():
        raise RuntimeError("Random test preferences already exist; retry without modifying them")
    report = {"physicalKeys": False, "seconds": seconds}
    def finish_report():
        report["preferencesUnchanged"] = hashlib.sha256(prefs.read_bytes()).digest() == original
        report["realProgressUnchanged"] = (progress_file.read_bytes() if progress_file.exists() else None) == original_progress
        assert report["preferencesUnchanged"] and report["realProgressUnchanged"]
        output.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(json.dumps({"nodeVstUsb": report.get("nodeVstUsb", True), "seconds": seconds,
            "endpoint": report.get("endpoint"), "unverifiedReason": report.get("unverifiedReason"),
            "restoredNativeHeadphones": True, "preferencesUnchanged": True, "realProgressUnchanged": True}))
    with tempfile.TemporaryDirectory(prefix="oido-live-integration-") as data:
        server = subprocess.Popen(["node", str(ROOT / "server.mjs"), "--port", "0",
                                   "--pianoteq-port", str(pt_port), "--data-dir", data],
                                  cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  text=True, encoding="utf-8")
        url = None
        meter = None

        headers = {"Content-Type": "application/json"}
        finished = threading.Event()

        def request(op, body=None, method="POST"):
            req = urllib.request.Request(url + op, method=method,
                data=json.dumps(body).encode() if body is not None else None,
                headers=headers)
            with urllib.request.urlopen(req, timeout=90) as response:
                return json.load(response)

        def configure(correction, gain_db=-22):
            return request("/api/live/configure", {"profile": {"id": "integration", "name": "Integration",
                "engine": "live", "api": "wasapi", "device": PIANO_ENDPOINT, "exclusive": False, "block": 128,
                "gainDb": gain_db, "correction": correction}})

        def status():
            return request("/api/live/status", method="GET")["info"]

        try:
            while True:
                line = server.stdout.readline()
                if not line:
                    raise RuntimeError("Isolated server did not start")
                if "Oído at " in line:
                    url = line.strip().split("Oído at ")[1].replace("localhost", "127.0.0.1")
                    break
            key = request("/api/audio/acquire", {"windowId": str(uuid.uuid4())})
            headers.update({"X-Oido-Window": key["windowId"], "X-Oido-Generation": key["generation"]})

            def renew():
                while not finished.wait(5):
                    try:
                        request("/api/audio/renew", key)
                    except OSError:
                        break

            threading.Thread(target=renew, daemon=True).start()
            present = any(d["api"] == "wasapi" and d["name"] == PIANO_ENDPOINT
                          for d in request("/api/live/devices", method="GET")["devices"])
            if present:
                configured = configure("ir/clp825-bass-boost.wav")
            else:
                if not allow_missing:
                    raise RuntimeError(f"{PIANO_ENDPOINT} is not connected")
                evidence = request("/api/diagnostics", method="GET")["live"]
                assert evidence["instrument"]["factoryParametersCompared"] == 215
                # The host stays warm here; its exit guard and finish_report's prefs hash cover preferences.
                native = request("/api/pianoteq/activate")
                assert native["state"] == "ready" and "TOPPING" in native["device"].upper(), native
                report.update(nodeVstUsb=False, unverifiedReason=f"{PIANO_ENDPOINT} unavailable; physical power/USB state not checked",
                              verifiedStartup=evidence["instrument"], restoredNativeHeadphones=native)
                request("/api/shutdown")
                server.wait(timeout=15)
                assert server.returncode == 0
                finish_report()
                return
            assert configured["state"] == "ready"
            assert not request("/api/diagnostics", method="GET")["pianoteq"]["owned"]
            assert configured["info"]["config"]["ir"]["wholeImpulseMaxError"] < 1e-6
            # in-place gain: applied by the running host, no stream reopen
            configuration_id = request("/api/live/status", method="GET")["configurationId"]
            assert request("/api/live/gain", {"gainDb": -24, "configurationId": configuration_id})["applied"] is True
            meter = hardware.Meter(seconds + 3)
            report["nativeMemory"] = []
            # Keep each command inside the app's 2048-note bound, even in the longer run.
            for start in range(0, seconds, 30):
                duration = min(30, seconds - start)
                events = [{"t": step * 0.35, "dur": 0.18, "notes": [38, 45, 50, 57, 60, 64, 67, 74, 81],
                           "vel": 0.6} for step in range(int(duration / 0.35))]
                request("/api/live/play", {"events": events})
                time.sleep(duration + 0.1)
                report["nativeMemory"].append({"seconds": start + duration, **process_memory(configured["workerPid"])})
            report["corrected"] = status()
            request("/api/live/stop?all")
            report["endpoint"] = meter.finish()
            meter = None
            report["afterPanic"] = hardware.Meter(1).finish()
            assert report["corrected"]["heldScriptNoteCount"] == 0
            assert report["corrected"]["callbackClockPacingOk"]
            assert not report["corrected"]["callbackError"]
            peaks = report["endpoint"]["peak"]
            assert max(v for k, v in peaks.items() if PIANO_ENDPOINT_METER in k) > 0
            assert max(v for k, v in peaks.items() if "TOPPING" in k) == 0
            assert max(report["afterPanic"]["peak"].values()) == 0
            request("/api/live/midi", {"bytes": [0x90, 55, 64]})
            for _ in range(20):
                request("/api/live/play", {"events": [{"t": 0, "dur": 0.5, "notes": [60, 64, 67]}]})
                request("/api/live/stop")
            assert status()["heldLiveNoteCount"] == 1
            request("/api/live/stop?all")
            after = status()
            assert after["heldLiveNoteCount"] == after["heldScriptNoteCount"] == after["pendingScriptEvents"] == 0
            report["scriptStopsPreservedLiveNote"] = True
            report["scriptCancellations"] = 20
            # Respect the explicit empty correction and uploaded corrections outside the project root.
            assert configure("")["info"]["config"]["ir"] is None
            upload = urllib.request.Request(url + "/api/ir?name=integration.wav",
                data=(ROOT / "public" / "ir" / "clp825.wav").read_bytes(), method="POST")
            with urllib.request.urlopen(upload, timeout=10) as response:
                added = json.load(response)
            assert configure(added["url"])["info"]["config"]["ir"]["wholeImpulseMaxError"] < 1e-6
            report["uploadedIrAndBypass"] = True
            native = request("/api/pianoteq/activate")
            assert native["state"] == "ready" and "TOPPING" in native["device"].upper(), native
            final = request("/api/diagnostics", method="GET")
            assert final["live"]["state"] == "off" and final["live"]["preferencesUnchanged"]
            assert final["pianoteq"]["owned"]
            report["restoredNativeHeadphones"] = native
            request("/api/shutdown")
            server.wait(timeout=15)
            assert server.returncode == 0
        finally:
            finished.set()
            if meter and meter.process.poll() is None:
                meter.process.terminate()
                meter.process.wait(timeout=5)
            if server.poll() is None:
                if url:
                    try:
                        request("/api/shutdown")
                        server.wait(timeout=15)
                    except (OSError, subprocess.TimeoutExpired):
                        subprocess.run(["taskkill", "/PID", str(server.pid), "/T", "/F"],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
                        server.wait(timeout=5)
            private.unlink(missing_ok=True)
    finish_report()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=int, default=30, choices=range(10, 121))
    parser.add_argument("--allow-missing-piano", action="store_true",
                        help="Verify startup/failure recovery only if the physical endpoint is absent; do not claim USB output")
    parser.add_argument("--output", type=Path, default=ROOT / "test" / "out" / "live-integration.json",
                        help="Write results separately from earlier measurements")
    args = parser.parse_args()
    run(args.seconds, args.allow_missing_piano, args.output)

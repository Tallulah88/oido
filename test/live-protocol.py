"""Focused protocol/ownership checks, including direct ASIO-to-ASIO switching and EOF."""
import importlib.util
import json
from pathlib import Path
import sys
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("live_hardware", ROOT / "test" / "live-hardware.py")
hardware = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hardware)


def main():
    report = {}
    client = hardware.Client()
    try:
        assert client.ready["outputStreams"] == 0
        assert client.ready["instrument"]["factoryParametersCompared"] == 215
        assert client.ready["instrument"]["maximumNormalizedFactoryDifference"] == 0
        hardware.require(client.request("configure", **hardware.output("speakers", "asio", block=64)))
        hardware.require(client.request("midi", messages=[
            [0x90, 60, 64], [0x90, 64, 64], [0xB0, 64, 127]]))
        time.sleep(0.1)
        status = hardware.require(client.request("status"))
        assert status["heldLiveNoteCount"] == 2
        hardware.require(client.request("midi", messages=[[0x80, 60, 64], [0x80, 64, 64]]))
        hardware.require(client.request("panic"))
        time.sleep(0.1)
        panic_status = hardware.require(client.request("status"))
        report["panicCallbackBudgetExceeded"] = panic_status["processingExceededBlockBudget"]
        report["panicOutputUnderflows"] = panic_status["reportedOutputUnderflows"]
        assert panic_status["lastOutputSamplePeak"] == 0
        hardware.require(client.request("configure", **hardware.output("headphones", "asio", block=64)))
        status = hardware.require(client.request("status"))
        assert status["active"] and status["config"]["ir"] is None
        report["directAsioSwitch"] = True
        hardware.require(client.request("configure", **hardware.output("speakers", "wasapi", block=128)))
        invalid = client.request("configure", **hardware.output("speakers", "wasapi", exclusive=True, block=128))
        assert not invalid["ok"] and invalid["error"] == "ValueError"
        status = hardware.require(client.request("status"))
        assert status["active"] and not status["config"]["exclusive"]
        report["badExclusivePacingConfigurationRefused"] = True
        report["simultaneousMidiBatch"] = True
        report["noCallbackError"] = status["callbackError"] is None
    finally:
        report["quit"] = client.close()
    client = hardware.Client()
    try:
        hardware.require(client.request("configure", **hardware.output("headphones", "asio", block=64)))
        client.process.stdin.close()
        client.process.wait(timeout=20)
    finally:
        report["eof"] = client.close()
    assert report["quit"]["exitCode"] == report["eof"]["exitCode"] == 0
    assert report["quit"]["preferencesUnchanged"] and report["eof"]["preferencesUnchanged"]
    (ROOT / "test" / "out" / "live-protocol.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()

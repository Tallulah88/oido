"""No-output-device probe of factory preset, licence behaviour, dynamics and pedals."""
import gc
import importlib.util
import json
import os
from pathlib import Path
import time
import subprocess
import sys

import numpy as np
import pedalboard

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True


def main():
    if os.environ.get("OIDO_LIVE_GUARDED") != "1":
        raise SystemExit(subprocess.call(
            [sys.executable, str(ROOT / "tools" / "live-guard.py"), str(__file__)]))
    spec = importlib.util.spec_from_file_location("live_core", ROOT / "tools" / "live-core.py")
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    try:
        plugin, metadata = core.factory_plugin()
    except RuntimeError as exc:
        if str(exc).startswith("Factory verification failed: "):
            print(str(exc), flush=True)
        else:
            print(json.dumps({"event": "probeFailure", "error": type(exc).__name__}), flush=True)
        raise SystemExit(1)
    facts = {
        **metadata,
        "event": "probe", "pedalboard": pedalboard.__version__,
        "instrument": plugin.is_instrument,
        "latencySamples": plugin.reported_latency_samples,
        "stateContainsExactPreset": core.exact_preset_in_state(plugin),
    }

    def render(messages, duration=2):
        return plugin(messages, duration=duration, sample_rate=44100,
                      buffer_size=128, reset=True)

    notes = (48, 60, 64, 67)
    on = [([0x90, n, 72], 0) for n in notes]
    off = [([0x80, n, 64], 0.4) for n in notes]
    started = time.perf_counter()
    dry = render(on + off)
    held = render(on + [([0xB0, 64, 127], 0.1)] + off + [([0xB0, 64, 0], 1.3)])
    sostenuto = render(on + [([0xB0, 66, 127], 0.1)] + off + [([0xB0, 66, 0], 1.3)])
    soft = render([([0xB0, 67, 127], 0)] + on + off + [([0xB0, 67, 0], 1.3)])
    rms = lambda x, start, end: float(np.sqrt(np.mean(x[:, int(start * 44100):int(end * 44100)] ** 2)))
    facts.update({
        "renderSeconds": time.perf_counter() - started,
        "finite": bool(np.isfinite(held).all()), "peak": float(np.max(np.abs(held))),
        "noPedalRmsAfterNoteOff": rms(dry, 0.6, 1.0),
        "sustainRmsAfterNoteOff": rms(held, 0.6, 1.0),
        "sostenutoRmsAfterNoteOff": rms(sostenuto, 0.6, 1.0),
        "sustainRmsAfterPedalRelease": rms(held, 1.75, 2),
        "softPedalDifferenceRms": float(np.sqrt(np.mean((soft - dry) ** 2))),
    })
    key_peaks = []
    for n in range(21, 109):
        x = render([([0x90, n, 72], 0), ([0x80, n, 64], 0.16)], 0.2)
        key_peaks.append(float(np.max(np.abs(x[:, :6000]))))
    quiet = render([([0x90, 60, 35], 0), ([0x80, 60, 64], 0.16)], 0.2)
    loud = render([([0x90, 60, 105], 0), ([0x80, 60, 64], 0.16)], 0.2)
    facts.update({
        "notesTested": 88, "silentKeys": [n for n, peak in zip(range(21, 109), key_peaks) if peak < 1e-6],
        "minimumKeyPeak": min(key_peaks),
        "velocity35Rms": rms(quiet, 0, 0.15), "velocity105Rms": rms(loud, 0, 0.15),
        "licenceEvidence": "Installed licensed plugin; all keys tested, not a licence-API assertion",
    })
    # Verify the app's actual channel separation in the instrument, not only scheduler counters.
    live_note = [([0x90, 60, 72], 0)]
    script_note = [([0x91, 60, 72], 0.3), ([0x81, 60, 64], 0.6)]
    reference = render(live_note)
    script_released = render(live_note + script_note)
    both_released = render(live_note + script_note + [([0x80, 60, 64], 0.6)])
    live_rms = rms(reference, 1.5, 2)
    retained_rms = rms(script_released, 1.5, 2)
    released_rms = rms(both_released, 1.5, 2)
    facts.update({
        "samePitchLiveReferenceRms": live_rms, "samePitchAfterScriptReleaseRms": retained_rms,
        "samePitchAfterBothReleaseRms": released_rms,
        "liveSurvivesScriptChannelRelease": retained_rms > live_rms * 0.5 and retained_rms > released_rms * 2,
    })
    timeline = core.Timeline()
    retrigger_messages = []
    for message, frames in [([0x90, 60, 72], 13230), ([0x90, 60, 72], 13230), ([0x80, 60, 64], 128)]:
        start = timeline.frame
        timeline.midi(message)
        retrigger_messages.extend((list(data), (start + offset) / 44100) for data, offset in timeline.block(frames))
    retrigger_released_rms = rms(render(retrigger_messages), 1.5, 2)
    facts.update({
        "duplicateLiveAttackAfterSingleReleaseRms": retrigger_released_rms,
        "duplicateLiveAttackReleased": not timeline.live and retrigger_released_rms < live_rms * 0.25,
    })
    del plugin
    gc.collect()
    print(json.dumps(facts), flush=True)
    (ROOT / "test" / "out" / "live-probe.json").write_text(
        json.dumps(facts, indent=2), encoding="utf-8")
    if not facts["stateContainsExactPreset"] or facts["silentKeys"] or not facts["liveSurvivesScriptChannelRelease"] or not facts["duplicateLiveAttackReleased"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

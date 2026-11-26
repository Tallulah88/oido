"""Offline proof of full Warm state restoration; opaque data stays in private runtime."""
import gc
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

import numpy as np

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent


def main():
    if os.environ.get("OIDO_LIVE_GUARDED") != "1":
        return subprocess.call([sys.executable, str(ROOT / "tools" / "live-guard.py"), str(__file__)])
    spec = importlib.util.spec_from_file_location("live_core", ROOT / "tools" / "live-core.py")
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    source = second = restarted = None
    report = {"physicalOutputStreamsOpened": 0, "offline": True}
    try:
        parameters, reference_facts = core.factory_reference()
        source = core.load_plugin(core.PLUGIN, initialization_timeout=20)
        core.compare_factory_parameters(source, parameters)
        state = source.raw_state
        metadata = core.make_snapshot_metadata(source, parameters, state)
        report.update(reference_facts, stateBytes=len(state),
                      factoryParametersCompared=len(parameters),
                      nativeParameterCount=len(metadata["nativeParameters"]))

        def change_own_parameter(plugin):
            parameter = next(p for p in plugin._parameters if p.name == "Dynamics")
            before = parameter.raw_value
            parameter.raw_value = before + 0.1 if before <= 0.8 else before - 0.1
            assert abs(parameter.raw_value - before) > 1e-4
            try:
                core.compare_factory_parameters(plugin, parameters)
            except RuntimeError:
                return {"parameter": parameter.name, "changeDetected": True}
            raise AssertionError("Temporary native voicing change was not detected")

        report["sameInstanceChange"] = change_own_parameter(source)
        report["sameInstanceRestore"] = core.restore_verified_state(source, state, metadata)
        assert core.exact_preset_in_state(source)
        metadata["sameInstanceVerified"] = True

        second = core.load_plugin(core.PLUGIN, initialization_timeout=20)
        report["secondInstanceChange"] = change_own_parameter(second)
        report["secondInstanceRestore"] = core.restore_verified_state(second, state, metadata)
        assert core.exact_preset_in_state(second)
        metadata["secondInstanceVerified"] = True
        messages = [(bytes([0x90, n, 72]), 0) for n in (48, 60, 64, 67)]
        messages += [(bytes([0x80, n, 64]), 0.1) for n in (48, 60, 64, 67)]
        audio = second(messages, duration=0.2, sample_rate=core.RATE, buffer_size=128, reset=False)
        assert audio.shape == (2, 8820) and np.isfinite(audio).all() and np.max(np.abs(audio)) > 1e-5
        report["secondInstanceOfflineRenderPeak"] = float(np.max(np.abs(audio)))
        source = second = None
        gc.collect()

        core.write_snapshot(state, metadata)
        saved_state, saved_metadata = core.read_snapshot()
        assert saved_state == state
        report["privatePersistenceHashVerified"] = True
        actual_load = core.load_plugin

        def changed_default(*args, **kwargs):
            plugin = actual_load(*args, **kwargs)
            change_own_parameter(plugin)
            return plugin

        with patch.object(core, "load_plugin", changed_default), patch.object(
                core, "factory_reference", side_effect=AssertionError("Snapshot path must not launch reference")):
            restarted, facts = core.factory_plugin()
        assert not facts["requiresOriginalWarmNativeDefault"] and facts["factoryPrivateSnapshot"]
        report["factoryRestoredChangedInitialStateWithoutReference"] = True
        report["factoryResult"] = facts
        core.compare_native_parameters(restarted, saved_metadata["nativeParameters"])
        assert core.exact_preset_in_state(restarted)
        report["allPassed"] = True
    finally:
        source = second = restarted = None
        gc.collect()
        report["privateReferenceFoldersRemaining"] = len(list(core.RUNTIME.glob("live-reference-*")))
        (ROOT / "test" / "out" / "live-state.json").write_text(
            json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

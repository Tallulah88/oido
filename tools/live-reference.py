"""Protected verification of private Warm restoration or the original bootstrap gate."""
import gc
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent


def main():
    if os.environ.get("OIDO_LIVE_GUARDED") != "1":
        return subprocess.call([sys.executable, str(ROOT / "tools" / "live-guard.py"), str(__file__)])
    spec = importlib.util.spec_from_file_location("live_core", ROOT / "tools" / "live-core.py")
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    plugin, facts = core.factory_plugin()
    del plugin
    gc.collect()
    facts["event"] = "reference"
    print(json.dumps(facts), flush=True)
    (ROOT / "test" / "out" / "live-reference.json").write_text(
        json.dumps(facts, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

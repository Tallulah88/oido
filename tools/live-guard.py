"""Run only our live probes while denying writes/deletes to Pianoteq93.prefs."""
import argparse
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


class PreferenceGuard:
    def __enter__(self):
        self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self.kernel.CreateFileW.argtypes = [
            wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
            wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
        ]
        self.kernel.CreateFileW.restype = wintypes.HANDLE
        self.kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        self.directory = Path(os.environ["APPDATA"]) / "Modartt"
        self.handles = []
        self.before = {}
        try:
            for path in [self.directory / "Pianoteq93.prefs"]:
                handle = self.kernel.CreateFileW(str(path), 0x80000000, 1, None, 3, 0, None)
                if handle == wintypes.HANDLE(-1).value:
                    raise RuntimeError("Cannot protect original preferences; no plugin was started")
                self.handles.append(handle)
                self.before[path] = hashlib.sha256(path.read_bytes()).digest()
            if not any(p.name == "Pianoteq93.prefs" for p in self.before):
                raise RuntimeError("Expected Pianoteq preferences are absent")
        except BaseException:
            for handle in self.handles:
                self.kernel.CloseHandle(handle)
            raise
        return self

    def __exit__(self, *_):
        try:
            self.unchanged = all(
                p.exists() and hashlib.sha256(p.read_bytes()).digest() == digest
                for p, digest in self.before.items()
            )
        finally:
            for handle in self.handles:
                self.kernel.CloseHandle(handle)
        if not self.unchanged:
            raise RuntimeError("Preference integrity failed")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("script")
    parser.add_argument("args", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    script = Path(args.script).resolve()
    tools = Path(__file__).resolve().parent
    if script.parent not in (tools, tools.parent / "test") or not script.name.startswith("live-"):
        parser.error("Only tools\\live-* or test\\live-* scripts can run under this guard")
    with PreferenceGuard() as guard:
        environment = dict(os.environ, OIDO_LIVE_GUARDED="1")
        result = subprocess.run([sys.executable, "-u", str(script), *args.args], env=environment)
    print(json.dumps({"event": "guard", "preferencesUnchanged": guard.unchanged}), flush=True)
    raise SystemExit(result.returncode)


if __name__ == "__main__":
    main()

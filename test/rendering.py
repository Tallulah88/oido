"""Opt-in regression: real offline Pianoteq render in a temporary library, then failure injection.
Never replaces the user's samples or progress. Requires the renderer's Python dependencies.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch
import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
sys.stdout.reconfigure(encoding='utf-8')


def main():
    prefs = Path(os.environ['APPDATA']) / 'Modartt' / 'Pianoteq93.prefs'
    original = hashlib.sha256(prefs.read_bytes()).digest()
    real_manifest = ROOT / 'public' / 'samples' / 'skex-warm' / 'manifest.json'
    library_before = real_manifest.read_bytes()
    spec = importlib.util.spec_from_file_location('oido_renderer', ROOT / 'tools' / 'render_samples.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with tempfile.TemporaryDirectory(prefix='oido-render-test-') as directory:
        module.ROOT = directory
        module.LOW = module.HIGH = 60
        library = Path(directory) / 'public' / 'samples' / 'probe'
        library.mkdir(parents=True)
        (library / 'manifest.json').write_text('{"previous":"preserved"}')
        with patch.object(sys, 'argv', ['render_samples.py', '--id', 'probe']):
            module.main()
        audio, rate = sf.read(library / '60.ogg', dtype='float32')
        assert rate == 48000 and len(audio) == int(6.5 * rate)
        assert np.isfinite(audio).all() and np.max(np.abs(audio)) > 0.01
        manifest = json.loads((library / 'manifest.json').read_text())
        assert manifest['preset'] == 'Shigeru Kawai SK-EX Warm'
        backup = next(library.parent.glob('probe.backup-*'))
        assert json.loads((backup / 'manifest.json').read_text())['previous'] == 'preserved'
        before = (library / '60.ogg').read_bytes()
        with patch.object(sys, 'argv', ['render_samples.py', '--id', 'probe']), \
                patch.object(module.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)), \
                patch.object(module.sf, 'read', return_value=(np.zeros((48000, 2), dtype='float32'), 48000)):
            try:
                module.main()
            except RuntimeError as error:
                assert 'silent' in str(error)
            else:
                raise AssertionError('Silent rendering must fail before replacing the library')
        assert (library / '60.ogg').read_bytes() == before
        assert not list(library.parent.glob('oido-library-*'))
        print(f'Render OK: real Do4, 6.5 s stereo, decoded peak {np.max(np.abs(audio)):.6f}; failed render preserved library')
    assert hashlib.sha256(prefs.read_bytes()).digest() == original
    assert real_manifest.read_bytes() == library_before
    print('Original Pianoteq preferences and real sample manifest unchanged')


if __name__ == '__main__':
    main()

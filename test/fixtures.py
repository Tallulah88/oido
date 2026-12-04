"""Synthetic stand-ins for the private assets (Pianoteq samples and room IRs) so the Edge suites run on a public clone.

The IRs are short decaying stereo impulses at 44.1 kHz: valid WAV files that exercise loading, convolution and the
per-profile correction logic. They are test files, not acoustic measurements. Without a samples manifest the app uses
its built-in synthetic piano, which is exactly the "no samples, no Pianoteq" start-up a public clone sees.
"""
import math
import struct
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PRIVATE_IR = ROOT / 'public' / 'ir' / 'clp825.wav'
PRIVATE_SAMPLES = ROOT / 'public' / 'samples' / 'skex-warm' / 'manifest.json'


def private_assets_present():
    return PRIVATE_IR.exists() and PRIVATE_SAMPLES.exists()


def synthetic_ir(path, seconds=0.25, rate=44100, tilt=0.0):
    frames = int(seconds * rate)
    out = bytearray()
    for i in range(frames):
        t = i / rate
        x = (1.0 if i == 0 else 0.0) + 0.08 * math.exp(-t * 30) * math.sin(2 * math.pi * (80 + tilt) * t)
        s = max(-32767, min(32767, int(x * 0.7 * 32767)))
        out += struct.pack('<hh', s, s)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(bytes(out))
    return path


def make_assets(directory):
    """Fill directory with ir/ (synthetic) and no samples/: returns the IR used by uploads."""
    directory = Path(directory)
    synthetic_ir(directory / 'ir' / 'clp825-bass-boost.wav', tilt=40)
    return synthetic_ir(directory / 'ir' / 'clp825.wav')

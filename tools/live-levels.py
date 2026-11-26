"""Offline level study of the real live chain: verified Warm Pianoteq VST3 -> correction IR -> gain.

Nothing is played: every scenario is rendered digitally. For each stage it reports sample peak, true peak
(4x band-limited oversampling, ITU-R BS.1770-4 style) and K-weighted loudness, then derives how much gain
each playing category allows before the output reaches -1 dBTP.

Categories:
  habitual  - ordinary practice and repertoire dynamics
  exigente  - demanding but musically plausible fortissimo, pedal and resonance build-up
  extremo   - artificial abuse (forearm clusters, all 88 keys); must stay safe, must not set the level

Usage: tools\\live-env\\Scripts\\python.exe tools\\live-levels.py [--json out.json] [--ir public\\ir\\x.wav ...]
"""
import argparse
import gc
import importlib.util
import json
import math
import os
from pathlib import Path
import random
import subprocess
import sys

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
RATE = 44100
TAIL = 3.0


# ---------------------------------------------------------------- measurement
def db(x):
    return 20 * math.log10(x) if x > 0 else -math.inf


def true_peak(audio, factor=4):
    """Band-limited 4x oversampled peak, computed in overlapping FFT chunks."""
    peak = 0.0
    chunk, pad = 1 << 16, 256
    for ch in audio:
        for start in range(0, len(ch), chunk):
            lo, hi = max(0, start - pad), min(len(ch), start + chunk + pad)
            seg = ch[lo:hi].astype(np.float64)
            spec = np.fft.rfft(seg)
            up = np.fft.irfft(spec, n=len(seg) * factor) * factor
            core = up[(start - lo) * factor:(start - lo + min(chunk, len(ch) - start)) * factor]
            peak = max(peak, float(np.max(np.abs(core))) if len(core) else 0.0)
    return peak


def _biquad_response(b, a, n):
    w = np.linspace(0, math.pi, n // 2 + 1)
    z = np.exp(-1j * w)
    return (b[0] + b[1] * z + b[2] * z * z) / (a[0] + a[1] * z + a[2] * z * z)


def k_weight(audio, rate=RATE):
    """BS.1770 K-weighting (pre-filter shelf + RLB high-pass) applied in the frequency domain."""
    # Shelf and RLB high-pass, derived for any rate (reproduces the published 48 kHz coefficients).
    G, Q, fc = 3.99984385397, 0.7071752369554193, 1681.9744509555319
    K = math.tan(math.pi * fc / rate); Vh = 10 ** (G / 20); Vb = Vh ** 0.4996667741545416
    b1 = [Vh + Vb * K / Q + K * K, 2 * (K * K - Vh), Vh - Vb * K / Q + K * K]
    a1 = [1 + K / Q + K * K, 2 * (K * K - 1), 1 - K / Q + K * K]
    Q, fc = 0.5003270373253953, 38.13547087613982
    K = math.tan(math.pi * fc / rate)
    b2 = [1.0, -2.0, 1.0]
    a2 = [1 + K / Q + K * K, 2 * (K * K - 1), 1 - K / Q + K * K]
    n = 1 << math.ceil(math.log2(audio.shape[1] + rate))
    h = _biquad_response(b1, a1, n) * _biquad_response(b2, a2, n)
    return np.fft.irfft(np.fft.rfft(audio.astype(np.float64), n=n, axis=1) * h, n=n, axis=1)[:, :audio.shape[1]]


def loudness(audio, rate=RATE):
    """Integrated (BS.1770 gated) and maximum short-term (3 s) loudness in LUFS."""
    k = k_weight(audio, rate)
    power = np.sum(k ** 2, axis=0)
    def blocks(size, step):
        n = int(size * rate); s = int(step * rate)
        csum = np.concatenate([[0.0], np.cumsum(power)])
        starts = np.arange(0, max(1, len(power) - n + 1), s)
        return (csum[np.minimum(starts + n, len(power))] - csum[starts]) / n
    to_lufs = lambda z: -0.691 + 10 * np.log10(np.maximum(z, 1e-20))
    momentary = blocks(0.4, 0.1)
    gated = momentary[to_lufs(momentary) > -70]
    if len(gated):
        gated = gated[to_lufs(gated) > to_lufs(np.mean(gated)) - 10]
    integrated = float(to_lufs(np.mean(gated))) if len(gated) else -math.inf
    short = float(np.max(to_lufs(blocks(3.0, 0.1))))
    return integrated, short


CLIP_GAINS = (0, -3, -6, -9)


def clipping(audio, gain_db):
    """What the host's full-scale safety net would really cut at this gain: samples and the longest run (ms)."""
    over = np.any(np.abs(audio) * 10 ** (gain_db / 20) > 1.0, axis=0)
    if not over.any():
        return {"samples": 0, "longestMs": 0.0}
    edges = np.diff(np.concatenate(([0], over.view(np.int8), [0])))
    runs = np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)
    return {"samples": int(over.sum()), "longestMs": round(1000 * int(runs.max()) / RATE, 2)}


def measure(audio):
    sp = float(np.max(np.abs(audio)))
    tp = true_peak(audio)
    integrated, short = loudness(audio)
    return {"samplePeakDb": round(db(sp), 2), "truePeakDb": round(db(tp), 2),
            "lufsIntegrated": round(integrated, 1), "lufsShortTermMax": round(short, 1),
            "peakToShortTermDb": round(db(tp) - short, 1),
            "clippedAtGainDb": {str(g): clipping(audio, g) for g in CLIP_GAINS}}


# ---------------------------------------------------------------- scenarios
class Score:
    def __init__(self, seed):
        self.events = []
        self.rng = random.Random(seed)

    def note(self, t, n, v, dur, humanize=True):
        if humanize:
            t = max(0.0, t + self.rng.uniform(-0.008, 0.008))
            v = v + self.rng.randint(-4, 4)
        v = max(1, min(127, int(v)))
        self.events.append((t, (0x90, n, v)))
        self.events.append((t + dur, (0x80, n, 64)))

    def chord(self, t, notes, v, dur):
        for n in notes:
            self.note(t, n, v, dur)

    def pedal(self, t, down):
        self.events.append((t, (0xB0, 64, 127 if down else 0)))

    def messages(self):
        events = sorted(self.events, key=lambda e: e[0])
        end = max(t for t, _ in events) + TAIL
        return [(bytes(m), t) for t, m in events], end


def scale(root, steps, intervals=(2, 2, 1, 2, 2, 2, 1)):
    out, n = [root], root
    for i in range(steps - 1):
        n += intervals[i % len(intervals)]
        out.append(n)
    return out


def scenarios():
    S = []

    s = Score(1)  # lyrical melody with accompaniment and legato pedal
    beat = 0.5
    melody = [72, 74, 76, 79, 77, 76, 74, 72, 71, 72, 74, 76, 74, 72, 71, 67]
    bass = [[48, 55, 64], [45, 52, 60], [41, 48, 57], [43, 50, 59]]
    for bar in range(8):
        t0 = bar * 4 * beat
        s.pedal(t0 + 0.05, True); s.pedal(t0 + 4 * beat - 0.03, False)
        for i, n in enumerate(bass[bar % 4] * 2):
            s.note(t0 + i * beat / 2, n, 45, beat / 2)
        for i in range(4):
            s.note(t0 + i * beat, melody[(bar * 4 + i) % len(melody)], 68, beat * 0.95)
    S.append(("habitual", "Melodía cantabile mf con acompañamiento y pedal", s))

    s = Score(2)  # two-hand scales in octaves, forte, no pedal
    t = 0.0
    for rep in range(3):
        up = scale(48, 15)
        for n in up + up[::-1][1:]:
            s.note(t, n, 80, 0.12); s.note(t, n + 12, 80, 0.12); t += 0.125
    S.append(("habitual", "Escalas en octavas f sin pedal", s))

    s = Score(3)  # chorale, mf, legato pedal
    chords = [[48, 55, 64, 72], [45, 57, 64, 72], [41, 57, 65, 69], [43, 55, 62, 71], [48, 55, 64, 72]]
    for i in range(10):
        t0 = i * 1.2
        s.pedal(t0 + 0.06, True); s.pedal(t0 + 1.17, False)
        s.chord(t0, chords[i % len(chords)], 70, 1.15)
    S.append(("habitual", "Coral de acordes mf con pedal", s))

    s = Score(4)  # what Oído itself asks for: answers and short phrases across the range
    for i, n in enumerate([36, 48, 55, 60, 64, 67, 72, 79, 84, 91, 96, 43, 62, 70]):
        s.note(i * 0.9, n, 88, 0.7)
    S.append(("habitual", "Respuestas de ejercicio f en todo el registro", s))

    s = Score(5)  # fortissimo chords, both hands, pedal per bar
    lh = [[36, 43, 48], [33, 40, 45], [29, 36, 41], [31, 38, 43]]
    rh = [[72, 76, 79, 84], [69, 72, 76, 81], [65, 69, 72, 77], [67, 71, 74, 79]]
    for i in range(12):
        t0 = i * 0.8
        s.pedal(t0 + 0.05, True); s.pedal(t0 + 0.77, False)
        s.chord(t0, lh[i % 4] + rh[i % 4], 115, 0.75)
    S.append(("exigente", "Acordes ff a dos manos (8 notas, vel. ~115) con pedal", s))

    s = Score(6)  # fast fortissimo octaves, pedal held per two beats
    t = 0.0
    seq = scale(36, 22) + scale(36, 22)[::-1]
    for i, n in enumerate(seq):
        if i % 8 == 0:
            s.pedal(t + 0.03, False); s.pedal(t + 0.06, True)
        s.note(t, n, 118, 0.2); s.note(t, n + 12, 118, 0.2)
        s.note(t, n + 24, 112, 0.2); s.note(t, n + 36, 112, 0.2)
        t += 0.21
    s.pedal(t, False)
    S.append(("exigente", "Octavas ff rápidas a dos manos con pedal", s))

    s = Score(7)  # low bells at full force with sustained pedal: resonance accumulation (Rachmaninoff C# minor)
    bells = [[21, 33], [25, 37], [28, 40]]
    s.pedal(0.02, True)
    for i in range(6):
        s.chord(i * 2.2, bells[i % 3], 124, 1.0)
        s.chord(i * 2.2 + 0.7, [61, 64, 68, 73, 76, 80], 112, 1.2)
    s.pedal(6 * 2.2 + 1, False)
    S.append(("exigente", "Graves ff a 124 con pedal mantenido (campanas)", s))

    s = Score(8)  # wide arpeggios over the whole keyboard, pedal held 8 s
    s.pedal(0.02, True)
    t = 0.0
    arp = [n + 12 * o for o in range(6) for n in (24, 28, 31)]
    for rep in range(2):
        for n in arp + arp[::-1]:
            s.note(t, n, 105, 0.15); t += 0.075
    s.pedal(t, False)
    S.append(("exigente", "Arpegios amplios f-ff con pedal mantenido", s))

    s = Score(9)  # repeated 10-note fortissimo chords at the top velocity (upper bound of plausible)
    for i in range(10):
        t0 = i * 0.6
        s.pedal(t0 + 0.04, True); s.pedal(t0 + 0.57, False)
        s.chord(t0, [28, 40, 47, 52, 56] + [64, 68, 71, 76, 80], 127, 0.55)
    s.pedal(6.5, False)
    S.append(("exigente", "Acordes de 10 notas a 127 repetidos con pedal (máximo plausible)", s))

    s = Score(10)  # loudest single attack per octave
    for i, n in enumerate(range(21, 109, 6)):
        s.note(i * 0.8, n, 127, 0.6, humanize=False)
    S.append(("exigente", "Nota aislada a 127 en cada registro", s))

    s = Score(11)  # forearm clusters with pedal
    s.pedal(0.02, True)
    for i in range(4):
        s.chord(i * 1.2, list(range(24, 48)), 127, 1.0)
        s.chord(i * 1.2 + 0.6, list(range(52, 76)), 127, 0.5)
    s.pedal(5.5, False)
    S.append(("extremo", "Racimos de antebrazo (24 teclas) a 127 con pedal", s))

    s = Score(12)
    s.pedal(0.0, True)
    for i in range(3):
        s.chord(i * 1.5, list(range(21, 109)), 127, 1.2)
    S.append(("extremo", "Las 88 teclas a 127 con pedal, tres veces", s))
    return S


# ---------------------------------------------------------------- study
def load_core():
    spec = importlib.util.spec_from_file_location("live_core", ROOT / "tools" / "live-core.py")
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)
    return core


def render(plugin, state, messages, seconds):
    type(plugin).raw_state.__set__(plugin, state)
    plugin.reset()
    audio = plugin(messages, duration=seconds, sample_rate=RATE, buffer_size=512, reset=False)
    if not np.isfinite(audio).all():
        raise RuntimeError("non-finite instrument audio")
    return audio


def corrected(core, path, audio):
    conv = core.ExactConvolver(path=str(path), block=512, rate=RATE)
    out = np.zeros_like(audio)
    for start in range(0, audio.shape[1] - audio.shape[1] % 512, 512):
        out[:, start:start + 512] = conv.process(np.ascontiguousarray(audio[:, start:start + 512]))
    return out


def main():
    if os.environ.get("OIDO_LIVE_GUARDED") != "1":
        raise SystemExit(subprocess.call([sys.executable, str(ROOT / "tools" / "live-guard.py"), str(__file__),
                                          *sys.argv[1:]]))
    parser = argparse.ArgumentParser()
    parser.add_argument("--json")
    parser.add_argument("--ir", nargs="*", default=None, help="IR files (default: every WAV in public/ir)")
    args = parser.parse_args()
    irs = [Path(p) for p in args.ir] if args.ir is not None else sorted((ROOT / "public" / "ir").glob("*.wav"))
    core = load_core()
    plugin, metadata = core.factory_plugin()
    state = plugin.raw_state
    report = {"plugin": metadata.get("plugin"), "version": metadata.get("version"), "preset": metadata.get("preset"),
              "rate": RATE, "irs": [p.name for p in irs], "scenarios": []}
    for category, name, score in scenarios():
        messages, seconds = score.messages()
        audio = render(plugin, state, messages, seconds)
        row = {"category": category, "name": name, "seconds": round(seconds, 1),
               "stages": {"instrumento": measure(audio)}}
        for ir in irs:
            row["stages"][ir.name] = measure(corrected(core, ir, audio))
        report["scenarios"].append(row)
        print(json.dumps({"category": category, "name": name,
                          **{k: (v["truePeakDb"], v["lufsShortTermMax"]) for k, v in row["stages"].items()}},
                         ensure_ascii=False), flush=True)
    # Allowed gain (dB) for each stage so that the loudest scenario of a category reaches -1 dBTP.
    summary = {}
    for stage in ["instrumento", *[p.name for p in irs]]:
        summary[stage] = {}
        for category in ("habitual", "exigente", "extremo"):
            peaks = [r["stages"][stage]["truePeakDb"] for r in report["scenarios"] if r["category"] == category]
            loud = [r["stages"][stage]["lufsShortTermMax"] for r in report["scenarios"] if r["category"] == category]
            summary[stage][category] = {"maxTruePeakDb": max(peaks), "maxShortTermLufs": max(loud),
                                        "gainTo-1dBTP": round(-1 - max(peaks), 1)}
    report["summary"] = summary
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    if args.json:
        Path(args.json).write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    del plugin
    gc.collect()


if __name__ == "__main__":
    main()

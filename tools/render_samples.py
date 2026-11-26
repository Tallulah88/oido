"""Render one sample per piano key with Pianoteq (offline, headless) for the web app.

Usage:  python tools/render_samples.py [--preset "Shigeru Kawai SK-EX Warm"] [--velocity 72]

Pianoteq renders a single MIDI file containing all 88 notes (spaced apart so each
note decays/damps before the next), then this script slices it into one OGG file
per key in public/samples/<id>/ plus a manifest.json. Requires: mido, numpy, soundfile.
"""
import argparse, json, os, re, subprocess, sys, tempfile
import mido, numpy as np, soundfile as sf

PIANOTEQ = r"C:\Program Files\Modartt\Pianoteq 9\Pianoteq 9.exe"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOW, HIGH = 21, 108
HOLD, SPACING, LEAD = 5.0, 8.0, 1.0    # seconds
SLICE = 6.5                             # seconds kept per note (includes ~1.5 s release)
SR = 48000


def build_midi(path, velocity):
    tpb = 960  # with default 120 bpm -> 1920 ticks per second
    tps = tpb * 2
    mid = mido.MidiFile(ticks_per_beat=tpb)
    tr = mido.MidiTrack(); mid.tracks.append(tr)
    for i, n in enumerate(range(LOW, HIGH + 1)):
        gap = LEAD if i == 0 else SPACING - HOLD
        tr.append(mido.Message('note_on', note=n, velocity=velocity, time=int(gap * tps)))
        tr.append(mido.Message('note_off', note=n, velocity=64, time=int(HOLD * tps)))
    tr.append(mido.Message('control_change', control=7, value=127, time=int((SPACING - HOLD) * tps)))
    mid.save(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--preset', default='Shigeru Kawai SK-EX Warm')
    ap.add_argument('--velocity', type=int, default=72)
    ap.add_argument('--id', default='skex-warm')
    a = ap.parse_args()

    out_dir = os.path.join(ROOT, 'public', 'samples', a.id)
    os.makedirs(out_dir, exist_ok=True)
    tmp = tempfile.mkdtemp()
    mid, wav = os.path.join(tmp, 'all.mid'), os.path.join(tmp, 'all.wav')
    build_midi(mid, a.velocity)
    print('Rendering with Pianoteq:', a.preset)
    subprocess.run([PIANOTEQ, '--headless', '--quiet', '--preset', a.preset, '--midi', mid,
                    '--wav', wav, '--rate', str(SR), '--bit-depth', '32'], check=True)
    x, sr = sf.read(wav, dtype='float32')
    assert sr == SR, sr
    peak = np.abs(x).max()
    gain = 10 ** (-1 / 20) / peak            # one global gain: keep natural balance between keys
    n_slice, fade = int(SLICE * sr), int(0.3 * sr)
    env = np.ones(n_slice, dtype='float32'); env[-fade:] = np.linspace(1, 0, fade) ** 2
    levels = {}
    for i, n in enumerate(range(LOW, HIGH + 1)):
        nominal = int((LEAD + i * SPACING) * sr)
        # find the actual onset (first sample above -60 dBFS) to keep attack tight
        win = np.abs(x[nominal - int(0.02 * sr): nominal + int(0.2 * sr)]).max(axis=1)
        idx = np.argmax(win > 1e-3)
        start = max(0, nominal - int(0.02 * sr) + idx - int(0.002 * sr))
        seg = x[start:start + n_slice] * gain * env[:, None]
        rms = float(np.sqrt((seg[:int(1.0 * sr)] ** 2).mean()))
        if rms < 1e-4:
            sys.exit(f'Note {n} is silent: is the instrument licensed (demo mode mutes keys)?')
        levels[n] = round(20 * np.log10(rms), 1)
        sf.write(os.path.join(out_dir, f'{n}.ogg'), seg, sr, format='OGG', subtype='VORBIS',
                 compression_level=0.35)
    manifest = {'id': a.id, 'preset': a.preset, 'velocity': a.velocity, 'low': LOW, 'high': HIGH,
                'format': 'ogg', 'duration': SLICE, 'rmsDb': levels}
    with open(os.path.join(out_dir, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, indent=1, ensure_ascii=False)
    print('OK ->', out_dir)


if __name__ == '__main__':
    main()

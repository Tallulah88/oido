"""Render one sample per piano key with Pianoteq (offline, headless) for the web app.

Usage:  python tools/render_samples.py [--preset "Shigeru Kawai SK-EX Warm"] [--velocity 72]

Pianoteq renders a single MIDI file containing all 88 notes (spaced apart so each
note decays/damps before the next), then this script slices it into one OGG file
per key in public/samples/<id>/ plus a manifest.json. Requires: mido, numpy, soundfile.
"""
import argparse, json, os, re, subprocess, sys, tempfile, time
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
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]*', a.id) or not 1 <= a.velocity <= 127:
        ap.error('Use a lowercase library id and a MIDI velocity from 1 to 127')
    parent = os.path.join(ROOT, 'public', 'samples')
    out_dir = os.path.join(parent, a.id)
    os.makedirs(parent, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='oido-render-') as tmp, \
            tempfile.TemporaryDirectory(prefix='oido-library-', dir=parent) as library:
        mid, wav, prefs = (os.path.join(tmp, n) for n in ['all.mid', 'all.wav', 'private.prefs'])
        subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                        os.path.join(os.path.dirname(__file__), 'prepare-pianoteq.ps1'),
                        '-Source', os.path.join(os.environ['APPDATA'], 'Modartt', 'Pianoteq93.prefs'),
                        '-Destination', prefs], check=True)
        build_midi(mid, a.velocity)
        print('Rendering with Pianoteq:', a.preset)
        subprocess.run([PIANOTEQ, '--headless', '--quiet', '--preset', a.preset,
                        '--prefs', prefs, '--prefs-read-only', '--midi', mid,
                        '--wav', wav, '--rate', str(SR), '--bit-depth', '32'], check=True)
        x, sr = sf.read(wav, dtype='float32')
        if sr != SR or not np.isfinite(x).all() or np.abs(x).max() <= 1e-8:
            raise RuntimeError('Invalid or silent render; existing samples were not replaced')
        gain = 10 ** (-1 / 20) / np.abs(x).max()
        n_slice, fade = int(SLICE * sr), int(0.3 * sr)
        env = np.ones(n_slice, dtype='float32'); env[-fade:] = np.linspace(1, 0, fade) ** 2
        levels = {}
        for i, n in enumerate(range(LOW, HIGH + 1)):
            nominal = int((LEAD + i * SPACING) * sr)
            win = np.abs(x[nominal - int(0.02 * sr): nominal + int(0.2 * sr)]).max(axis=1)
            idx = np.argmax(win > 1e-3)
            start = max(0, nominal - int(0.02 * sr) + idx - int(0.002 * sr))
            seg = x[start:start + n_slice] * gain * env[:, None]
            rms = float(np.sqrt((seg[:int(1.0 * sr)] ** 2).mean()))
            if len(seg) != n_slice or rms < 1e-4:
                raise RuntimeError(f'Note {n} is silent or truncated; existing samples were not replaced')
            levels[n] = round(20 * np.log10(rms), 1)
            sf.write(os.path.join(library, f'{n}.ogg'), seg, sr, format='OGG', subtype='VORBIS', compression_level=0.35)
        manifest = {'id': a.id, 'preset': a.preset, 'velocity': a.velocity, 'low': LOW, 'high': HIGH,
                    'format': 'ogg', 'duration': SLICE, 'rmsDb': levels}
        with open(os.path.join(library, 'manifest.json'), 'w', encoding='utf-8') as f:
            json.dump(manifest, f, indent=1, ensure_ascii=False)
        backup = out_dir + f'.backup-{time.time_ns()}'
        previous = os.path.exists(out_dir)
        if previous: os.rename(out_dir, backup)
        try: os.rename(library, out_dir)
        except OSError:
            if previous: os.rename(backup, out_dir)
            raise
        print('OK ->', out_dir)


if __name__ == '__main__':
    main()

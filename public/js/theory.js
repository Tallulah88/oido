// Pure music-theory helpers (no DOM, no audio) — unit tested in test/theory.test.mjs

export const NAMES = {
  es: ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'],
  en: ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'],
};

// Scale-degree labels by semitone offset from the tonic (major-key context).
export const DEGREES = ['1', '♭2', '2', '♭3', '3', '4', '♯4', '5', '♭6', '6', '♭7', '7'];
export const MAJOR = [0, 2, 4, 5, 7, 9, 11];

export const pc = (midi) => ((midi % 12) + 12) % 12;
export const octaveOf = (midi) => Math.floor(midi / 12) - 1; // scientific: 60 = Do4 (Do central)
export const isBlack = (midi) => [1, 3, 6, 8, 10].includes(pc(midi));

export function noteName(midi, system = 'es', withOctave = false) {
  const n = NAMES[system][pc(midi)];
  return withOctave ? `${n}${octaveOf(midi)}` : n;
}
export const pcName = (p, system = 'es') => NAMES[system][pc(p)];

/** Block-chord cadence I–IV–V–I (close voicing + bass) in the key of `tonic` (MIDI of tonic, ideally 55..66). */
export function cadence(t) {
  return [
    [t - 12, t, t + 4, t + 7],      // I
    [t - 19, t, t + 5, t + 9],      // IV
    [t - 17, t - 1, t + 2, t + 7],  // V
    [t - 12, t, t + 4, t + 7],      // I
  ];
}

/** Minor-key cadence i–iv–V–i (harmonic minor: major dominant with the raised leading tone). */
export function minorCadence(t) {
  return [
    [t - 12, t, t + 3, t + 7],      // i
    [t - 19, t, t + 5, t + 8],      // iv
    [t - 17, t - 1, t + 2, t + 7],  // V
    [t - 12, t, t + 3, t + 7],      // i
  ];
}

/**
 * Melodic resolution of `target` to the nearest tonic (functional ear training, à la Benbassat):
 * degrees 1..5 (offsets 0..7) step down to the tonic below/at, 6..7 (offsets 8..11) step up.
 * Chromatic notes first move by semitone to the diatonic neighbour in that direction.
 */
export function resolution(target, tonic) {
  const off = pc(target - tonic);
  const up = off >= 8;
  const path = [target];
  let cur = target;
  const goal = up ? target + (12 - off) : target - off;
  while (cur !== goal) {
    let next = cur;
    do { next += up ? 1 : -1; } while (!MAJOR.includes(pc(next - tonic)));
    path.push(next);
    cur = next;
  }
  return path;
}

export function median(arr) {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Tiny seedable PRNG so tests are deterministic. */
export function rng(seed = Date.now()) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

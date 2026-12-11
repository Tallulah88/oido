// One non-destructive transformation of the compiled written score. All consumers (SVG, audio, keyboard,
// practice, accompaniment and scoring) receive this same model, after form expansion and before section cuts.
import { KEYS, indexAttacks, markFreeEnding } from './score.js';

const STEPS = 'CDEFGAB', PC = [0, 2, 4, 5, 7, 9, 11];
const mod = (n, d) => ((n % d) + d) % d;
const tonic = (key) => ({ step: STEPS.indexOf(key[0]), pc: mod(PC[STEPS.indexOf(key[0])] + (key[1] === '#' ? 1 : key[1] === 'b' ? -1 : 0), 12) });
export const sameModeKeys = (key) => Object.keys(KEYS).filter((k) => k.endsWith('m') === key.endsWith('m'));

/** Nearest signed interval, keeping the source octave unless the student explicitly chooses more semitones. */
export function keyInterval(from, to) {
  if (!sameModeKeys(from).includes(to)) throw new Error('El transporte debe conservar el modo mayor o menor');
  const delta = mod(tonic(to).pc - tonic(from).pc, 12);
  return delta > 6 ? delta - 12 : delta;
}

/** A practical spelling for a chromatic target; preserve the original spelling at a unison/octave. */
export function keyBySemitones(key, semitones) {
  const pc = mod(tonic(key).pc + semitones, 12);
  if (pc === tonic(key).pc) return key;
  return sameModeKeys(key).filter((k) => tonic(k).pc === pc)
    .sort((a, b) => Math.abs(KEYS[a]) - Math.abs(KEYS[b]) || Math.abs(KEYS[a] - KEYS[key]) - Math.abs(KEYS[b] - KEYS[key]))[0];
}

export function songTransport(song, settings = {}) {
  const semitones = Number.isInteger(settings.songTranspose) && Math.abs(settings.songTranspose) <= 87 ? settings.songTranspose : 0;
  const proposed = settings.songTransposeKey;
  const key = sameModeKeys(song.key).includes(proposed) && mod(tonic(proposed).pc - tonic(song.key).pc - semitones, 12) === 0
    ? proposed : keyBySemitones(song.key, semitones);
  const active = semitones !== 0 || key !== song.key;
  return { original: song.key, key, semitones, active, scope: active ? `|transpose:${semitones}:${key}` : '' };
}

const cache = new WeakMap();
export function transposeScore(source, { key, semitones }) {
  if (!Object.hasOwn(KEYS, key) || !Number.isInteger(semitones) || Math.abs(semitones) > 87 ||
      key.endsWith('m') !== source.key.endsWith('m') || mod(tonic(key).pc - tonic(source.key).pc - semitones, 12)) {
    throw new Error('Tonalidad e intervalo de transporte incompatibles');
  }
  if (!semitones && key === source.key) return source;
  const variants = cache.get(source) ?? new Map(), id = `${semitones}:${key}`;
  if (variants.has(id)) return variants.get(id);
  const start = tonic(source.key), dest = tonic(key);
  const diatonic = dest.step - start.step + 7 * Math.round((semitones - (PC[dest.step] - PC[start.step])) / 12);
  const keyMap = new Map();
  for (const old of new Set(source.keyBars ?? [source.key])) {
    const t = tonic(old), step = mod(t.step + diatonic, 7), pc = mod(t.pc + semitones, 12);
    // Keep the modulation's diatonic relationship whenever a standard signature exists. Only a theoretical
    // signature (e.g. G-sharp major) is respelled enharmonically, with its notes moving to that spelling too.
    const candidates = sameModeKeys(old).filter((k) => tonic(k).pc === pc);
    const next = old === source.key ? key : candidates.find((k) => tonic(k).step === step)
      ?? candidates.sort((a, b) => Math.abs(KEYS[a]) - Math.abs(KEYS[b]))[0];
    const delta = tonic(next).step - step;
    const correction = delta > 3 ? delta - 7 : delta < -3 ? delta + 7 : delta;
    keyMap.set(old, { key: next, steps: diatonic + correction });
  }
  const at = (bar) => keyMap.get(source.keyBars?.[bar] ?? source.key);
  const pitch = (n, bar) => {
    const midi = n.midi + semitones, d = n.d + at(bar).steps, step = mod(d, 7), octave = Math.floor(d / 7);
    return { ...n, midi, d, step: STEPS[step], octave, alter: midi - (12 * (octave + 1) + PC[step]) };
  };
  const staves = source.staves.map((st) => ({ ...st, events: st.events.map((e) => ({
    ...e, notes: e.notes.map((n) => pitch(n, e.bar)),
    ...(e.ornament && { ornament: { ...e.ornament, note: pitch(e.ornament.note, e.bar) } }),
  })) }));
  // Across a modulation, a held/tied key keeps its original spelling until it is struck again.
  const cross = new Map();
  for (const st of staves) {
    let previous;
    for (const e of st.events) {
      for (const n of e.notes) {
        const from = n.crossTieFrom !== undefined ? cross.get(n.crossTieFrom) : n.tieIn && previous?.notes.find((p) => p.midi === n.midi);
        if (from) Object.assign(n, { step: from.step, alter: from.alter, octave: from.octave, d: from.d });
        if (n.crossTieTo !== undefined) cross.set(n.crossTieTo, n);
      }
      previous = e;
    }
  }
  // Cross-staff targets may be visited before their sources in staff order.
  for (const st of staves) for (const e of st.events) for (const n of e.notes) {
    const from = cross.get(n.crossTieFrom);
    if (from) Object.assign(n, { step: from.step, alter: from.alter, octave: from.octave, d: from.d });
  }
  const chordPitch = (n, bar) => {
    if (!n) return n;
    const full = { ...n, d: 28 + STEPS.indexOf(n.step), octave: 4, midi: 60 + PC[STEPS.indexOf(n.step)] + n.alter };
    const { step, alter } = pitch(full, bar);
    return { step, alter };
  };
  const c = { ...source, key, fifths: KEYS[key], staves,
    keyBars: source.keyBars.map((k) => keyMap.get(k).key),
    fifthsBars: source.keyBars.map((k) => KEYS[keyMap.get(k).key]),
    changes: source.changes?.map((m) => ({ ...m, ...(m.key && { key: at(m.bar).key }) })),
    chords: source.chords.map((ch) => ({ ...ch, root: chordPitch(ch.root, ch.bar), bass: chordPitch(ch.bass, ch.bar) })),
    ...(source.crossStaffTies && { crossStaffTies: source.crossStaffTies.map((tie, id) => {
      const n = cross.get(id);
      return { ...tie, pitch: `${n.step}${(n.alter < 0 ? 'b' : '#').repeat(Math.abs(n.alter))}${n.octave}` };
    }) }),
  };
  c.perf = indexAttacks(staves, c.holds, c.optionalNotes);
  const ending = source.perf.at(-1)?.freeEnding;
  if (ending) markFreeEnding(c, ending.pitchClasses.map((pc) => mod(pc + semitones, 12)), {
    bar: ending.bar, inBar: ending.inBar,
    requiredPitchClasses: ending.requiredPitchClasses.map((pc) => mod(pc + semitones, 12)),
  });
  if (variants.size >= 8) variants.delete(variants.keys().next().value);
  variants.set(id, c); cache.set(source, variants);
  return c;
}

/** Include optional and ornamental notes: these also sound in the model. Never fold out-of-range keys by an octave. */
export function pianoRange(compiled) {
  const outside = [];
  for (const st of compiled.staves) for (const e of st.events) {
    for (const n of [...e.notes, ...(e.ornament ? [e.ornament.note] : [])]) {
      if (n.midi < 21 || n.midi > 108) outside.push({ midi: n.midi, bar: e.bar });
    }
  }
  return outside;
}

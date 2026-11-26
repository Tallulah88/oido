import { EXERCISES } from './exercises.js';
import { emptyExerciseState } from './progress.js';

export const DEFAULTS = {
  output: 'pc', engine: 'auto', volume: 0.8, notation: 'es',
  keyMode: 'fixed', fixedKey: 'C', keyChangeEvery: 8, contextMode: 'always',
  range: 'narrow', sessionLength: 20, wash: false, autoNext: true,
  pianoOut: '', correction: 'ir/clp825-bass-boost.wav', monitor: true, monitorPiano: false,
  exactOctave: false, intervalMode: 'ascending', inversions: 'root', pedalControls: true,
};
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v, max = 1e8) => Number.isInteger(v) && v >= 0 ? Math.min(v, max) : 0;
const bounded = (v, lo, hi, fallback) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

/** Repair invalid fields, not a damaged JSON file. Recovery of the original file is the server's responsibility. */
export function normalizeProgress(raw) {
  if (!object(raw)) throw new Error('El progreso no es un objeto JSON');
  const s = { ...DEFAULTS, ...(object(raw.settings) ? raw.settings : {}) };
  if (s.engine === 'clavinova') { s.output = 'piano-internal'; s.engine = 'auto'; }
  if (s.engine === 'pianoteq') s.engine = 'auto';
  if (s.sink && /clavinova/i.test(s.sinkLabel ?? '')) s.output = 'piano';
  const enums = {
    output: ['pc', 'piano', 'piano-internal'], engine: ['auto', 'samples'],
    notation: ['es', 'en'], keyMode: ['fixed', 'random'], contextMode: ['always', 'keychange'],
    range: ['narrow', 'wide'], intervalMode: ['ascending', 'descending', 'harmonic'], inversions: ['root', 'mixed'],
    fixedKey: ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'],
  };
  for (const [k, choices] of Object.entries(enums)) if (!choices.includes(s[k])) s[k] = DEFAULTS[k];
  for (const k of ['wash', 'autoNext', 'monitor', 'monitorPiano', 'exactOctave', 'pedalControls']) {
    if (typeof s[k] !== 'boolean') s[k] = DEFAULTS[k];
  }
  s.volume = bounded(s.volume, 0, 1, DEFAULTS.volume);
  s.sessionLength = Math.round(bounded(s.sessionLength, 5, 200, DEFAULTS.sessionLength));
  s.keyChangeEvery = Math.round(bounded(s.keyChangeEvery, 2, 50, DEFAULTS.keyChangeEvery));
  s.pianoOut = typeof s.pianoOut === 'string' ? s.pianoOut.slice(0, 250) : '';
  s.correction = typeof s.correction === 'string' && /^(?:|(?:ir|user-ir)\/[^/\\]+\.wav)$/i.test(s.correction) ? s.correction : DEFAULTS.correction;
  const settings = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k]]));
  const exercises = {};
  for (const [id, ex] of Object.entries(EXERCISES)) {
    const old = object(raw.exercises?.[id]) ? raw.exercises[id] : {};
    const st = { ...emptyExerciseState(), ...old };
    st.level = Math.round(bounded(old.level, 0, ex.levels.length - 1, 0));
    st.maxLevel = Math.round(bounded(old.maxLevel, st.level, ex.levels.length - 1, st.level));
    st.total = count(old.total); st.correct = Math.min(st.total, count(old.correct));
    st.introduced = Array.isArray(old.introduced) ? old.introduced.filter((it) => ex.levels.at(-1).items.includes(it)) : [];
    st.items = {};
    for (const it of ex.levels.at(-1).items) {
      const v = old.items?.[it]; if (!object(v)) continue;
      st.items[it] = {
        n: count(v.n), ok: Math.min(count(v.n), count(v.ok)),
        hist: Array.isArray(v.hist) ? v.hist.filter((x) => x === 0 || x === 1).slice(-20) : [],
        rt: Array.isArray(v.rt) ? v.rt.filter((x) => Number.isFinite(x) && x >= 0 && x < 600000).slice(-10) : [],
        lastDay: typeof v.lastDay === 'string' ? v.lastDay : '',
        due: count(v.due, 1e14), interval: count(v.interval, 30),
      };
    }
    st.confusions = Object.fromEntries(Object.entries(object(old.confusions) ? old.confusions : {})
      .filter(([k, v]) => /^-?\d+>-?\d+$/.test(k) && Number.isInteger(v) && v > 0).slice(0, 512));
    st.recent = Array.isArray(old.recent) ? old.recent.filter((r) => object(r) && ex.levels.at(-1).items.includes(r.item) && [0, 1].includes(r.ok))
      .slice(-120).map((r) => ({ item: r.item, ok: r.ok, rt: Number.isFinite(r.rt) && r.rt >= 0 ? r.rt : null, assisted: !!r.assisted })) : [];
    exercises[id] = st;
  }
  const daily = Object.fromEntries(Object.entries(object(raw.daily) ? raw.daily : {})
    .filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && object(v))
    .map(([k, v]) => [k, { n: count(v.n), ok: Math.min(count(v.n), count(v.ok)) }]));
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.filter((v) => object(v) && EXERCISES[v.ex] && typeof v.date === 'string')
    .slice(-500).map((v) => ({ ex: v.ex, date: v.date, n: count(v.n), ok: Math.min(count(v.n), count(v.ok)), sec: count(v.sec), level: count(v.level), endLevel: count(v.endLevel ?? v.level) })) : [];
  return { version: 2, settings, exercises, daily, sessions };
}

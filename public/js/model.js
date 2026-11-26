import { EXERCISES } from './exercises.js';
import { emptyExerciseState, restoreContexts, CONTEXT_LIMIT } from './progress.js';
import { PROFILE_DEFAULTS, normalizeProfile } from './audio-profile.js';

export const DEFAULTS = {
  output: 'pc', volume: 0.8, notation: 'es',
  keyMode: 'fixed', fixedKey: 'C', keyChangeEvery: 8, contextMode: 'always',
  range: 'narrow', sessionLength: 20, wash: false, autoNext: true,
  audio: { pc: { ...PROFILE_DEFAULTS.pc }, piano: { ...PROFILE_DEFAULTS.piano } },
  strictLatency: true, midiIn: '', monitor: true, monitorPiano: false,
  exactOctave: false, exactInversion: false, intervalMode: 'ascending', inversions: 'root', pedalControls: true,
  readingClef: 'treble', rhythmMode: 'ear', rhythmBpm: 80,
  latencyChecks: [], // the player's own verdicts from the guided playing-latency check (no microphone)
};
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v, max = 1e8) => Number.isInteger(v) && v >= 0 ? Math.min(v, max) : 0;
const bounded = (v, lo, hi, fallback) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

/**
 * Per-output audio profiles. Older progress files stored one engine choice, a browser sink label and one speaker
 * correction; they are carried into the profiles so nobody loses a chosen correction or volume.
 */
export function migrateAudio(settings) {
  const old = object(settings) ? settings : {};
  if (object(old.audio)) return { pc: normalizeProfile(old.audio.pc, 'pc'), piano: normalizeProfile(old.audio.piano, 'piano') };
  const pc = { engine: old.engine === 'samples' ? 'samples' : 'live' };
  const piano = { engine: old.speakerEngine === 'samples' ? 'samples' : 'live' };
  if (typeof old.correction === 'string') piano.correction = old.correction;
  if (Number.isFinite(old.speakerGain)) piano.gain = old.speakerGain;
  return { pc: normalizeProfile(pc, 'pc'), piano: normalizeProfile(piano, 'piano') };
}

/** Repair invalid fields, not a damaged JSON file. Recovery of the original file is the server's responsibility. */
export function normalizeProgress(raw) {
  if (!object(raw)) throw new Error('El progreso no es un objeto JSON');
  if (Number.isFinite(raw.version) && raw.version > 4) {
    const error = new Error('Este progreso pertenece a una versión más nueva de Oído. No se modificará; usa esa versión.');
    error.code = 'UNSUPPORTED_VERSION'; error.status = 409; throw error;
  }
  const s = { ...DEFAULTS, ...(object(raw.settings) ? raw.settings : {}) };
  if (s.engine === 'clavinova') { s.output = 'piano-internal'; s.engine = 'auto'; }
  if (s.sink && /clavinova/i.test(s.sinkLabel ?? '')) s.output = 'piano';
  s.audio = migrateAudio(raw.settings);
  const enums = {
    output: ['pc', 'piano', 'piano-internal'],
    notation: ['es', 'en'], keyMode: ['fixed', 'random'], contextMode: ['always', 'keychange'],
    range: ['narrow', 'wide'], intervalMode: ['ascending', 'descending', 'harmonic'], inversions: ['root', 'mixed'],
    readingClef: ['treble', 'bass', 'mixed'], rhythmMode: ['ear', 'read'],
    fixedKey: ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'],
  };
  for (const [k, choices] of Object.entries(enums)) if (!choices.includes(s[k])) s[k] = DEFAULTS[k];
  for (const k of ['wash', 'autoNext', 'monitor', 'monitorPiano', 'exactOctave', 'exactInversion', 'pedalControls', 'strictLatency']) {
    if (typeof s[k] !== 'boolean') s[k] = DEFAULTS[k];
  }
  s.volume = bounded(s.volume, 0, 1, DEFAULTS.volume);
  s.midiIn = typeof s.midiIn === 'string' ? s.midiIn.slice(0, 200) : '';
  s.sessionLength = Math.round(bounded(s.sessionLength, 5, 200, DEFAULTS.sessionLength));
  s.keyChangeEvery = Math.round(bounded(s.keyChangeEvery, 2, 50, DEFAULTS.keyChangeEvery));
  s.rhythmBpm = Math.round(bounded(s.rhythmBpm, 40, 160, DEFAULTS.rhythmBpm));
  s.latencyChecks = (Array.isArray(s.latencyChecks) ? s.latencyChecks : []).filter((c) => object(c) &&
    ['immediate', 'slight', 'annoying'].includes(c.verdict) && typeof c.at === 'string').slice(-10).map((c) => ({
    at: c.at.slice(0, 40), verdict: c.verdict, output: typeof c.output === 'string' ? c.output.slice(0, 20) : '',
    route: typeof c.route === 'string' ? c.route.slice(0, 200) : '',
    midiToDacMs: Number.isFinite(c.midiToDacMs) ? Math.round(c.midiToDacMs * 10) / 10 : null }));
  const settings = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k]]));
  const exercises = {};
  for (const [id, ex] of Object.entries(EXERCISES)) {
    const old = object(raw.exercises?.[id]) ? raw.exercises[id] : {};
    const st = emptyExerciseState();
    st.level = Math.round(bounded(old.level, 0, ex.levels.length - 1, 0));
    st.maxLevel = Math.round(bounded(old.maxLevel, st.level, ex.levels.length - 1, st.level));
    st.total = count(old.total); st.correct = Math.min(st.total, count(old.correct));
    st.introduced = Array.isArray(old.introduced) ? [...new Set(old.introduced.filter((it) => ex.levels.at(-1).items.includes(it)))] : [];
    const repairItems = (items) => Object.fromEntries(ex.levels.at(-1).items.filter((it) => object(items?.[it])).map((it) => {
      const v = items[it];
      return [it, {
        n: count(v.n), ok: Math.min(count(v.n), count(v.ok)),
        hist: Array.isArray(v.hist) ? v.hist.filter((x) => x === 0 || x === 1).slice(-20) : [],
        rt: Array.isArray(v.rt) ? v.rt.filter((x) => Number.isFinite(x) && x >= 0 && x < 600000).slice(-10) : [],
        lastDay: typeof v.lastDay === 'string' ? v.lastDay : '',
        due: count(v.due, 1e14), interval: count(v.interval, 30),
        independentN: Math.min(count(v.n), count(v.independentN)),
        independentOk: Math.min(count(v.n), count(v.independentN), count(v.independentOk)),
        independentHist: Array.isArray(v.independentHist) ? v.independentHist.filter((x) => x === 0 || x === 1).slice(-20) : [],
        variants: Array.isArray(v.variants) ? [...new Set(v.variants.filter((x) => typeof x === 'string' && x.length < 250))].slice(-128) : [],
        exposureAt: count(v.exposureAt, 1e14), exposureScope: typeof v.exposureScope === 'string' ? v.exposureScope.slice(0, 200) : '',
      }];
    }));
    st.items = repairItems(old.items);
    const scoped = (value, level) => {
      const scope = typeof value === 'string' ? value.slice(0, 170) : '';
      return scope && !(raw.version >= 4) && !/\|level:\d+$/.test(scope) && Number.isInteger(level) && level >= 0 && level < ex.levels.length
        ? `${scope}|level:${level}` : scope;
    };
    st.confusions = Object.fromEntries(Object.entries(object(old.confusions) ? old.confusions : {})
      .filter(([k, v]) => /^-?\d+>-?\d+$/.test(k) && Number.isInteger(v) && v > 0).slice(0, 512));
    st.recent = Array.isArray(old.recent) ? old.recent.filter((r) => object(r) && ex.levels.at(-1).items.includes(r.item) && [0, 1].includes(r.ok))
      .slice(-Math.min(200, Math.max(120, 5 * ex.levels.at(-1).items.length))).map((r) => ({ item: r.item, ok: r.ok, rt: Number.isFinite(r.rt) && r.rt >= 0 ? r.rt : null, assisted: !!r.assisted,
        scope: scoped(r.scope, st.level), variant: typeof r.variant === 'string' ? r.variant.slice(0, 200) : '' })) : [];
    st.trials = Array.isArray(old.trials) ? old.trials.filter((r) => object(r) && ex.levels.at(-1).items.includes(r.item) &&
      [0, 1].includes(r.ok) && Number.isFinite(r.at) && r.at > 0).slice(-500).map((r) => ({
        item: r.item, ok: r.ok, rt: Number.isFinite(r.rt) && r.rt >= 0 && r.rt < 600000 ? r.rt : null, assisted: !!r.assisted,
        scope: scoped(r.scope, r.level), variant: typeof r.variant === 'string' ? r.variant.slice(0, 200) : '',
        kind: raw.version >= 4 && !r.assisted && ['delayed', 'transfer'].includes(r.kind) ? r.kind : 'practice',
        ...(['delayed', 'transfer'].includes(r.historicalKind) || (!(raw.version >= 4) && ['delayed', 'transfer'].includes(r.kind))
          ? { historicalKind: ['delayed', 'transfer'].includes(r.historicalKind) ? r.historicalKind : r.kind } : {}),
        at: Math.max(1, count(Math.round(r.at), 1e14)),
        source: ['midi', 'screen', 'unknown'].includes(r.source) ? r.source : 'unknown',
        errorPosition: Number.isInteger(r.errorPosition) && r.errorPosition >= 0 && r.errorPosition <= 200 ? r.errorPosition : null,
        level: Math.round(bounded(r.level, 0, ex.levels.length - 1, 0)),
        ...(object(r.timing) ? { timing: {
          count: count(r.timing.count, 32), expected: count(r.timing.expected, 32),
          tempoRatio: bounded(r.timing.tempoRatio, 0, 10, 0), maxBeatError: bounded(r.timing.maxBeatError, 0, 100, 0),
          issue: ['count', 'tempo', 'spacing', 'invalid', 'none'].includes(r.timing.issue) ? r.timing.issue : 'invalid',
        } } : {}),
      })) : [];
    if (object(old.contexts)) {
      st.contexts = Object.fromEntries(Object.entries(old.contexts)
        .filter(([scope, ctx]) => scope.startsWith(`${id}|`) && scope.length <= 200 && object(ctx))
        .sort(([, a], [, b]) => count(b.lastAt, 1e14) - count(a.lastAt, 1e14)).slice(0, CONTEXT_LIMIT)
        .map(([scope, ctx]) => [scope, { items: repairItems(ctx.items),
          introduced: Array.isArray(ctx.introduced) ? [...new Set(ctx.introduced.filter((it) => ex.levels.at(-1).items.includes(it)))] : [],
          lastAt: count(ctx.lastAt, 1e14) }]));
    } else restoreContexts(st, (scope) => scope.startsWith(`${id}|`) && /\|level:\d+$/.test(scope));
    exercises[id] = st;
  }
  const daily = Object.fromEntries(Object.entries(object(raw.daily) ? raw.daily : {})
    .filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && object(v))
    .map(([k, v]) => [k, { n: count(v.n), ok: Math.min(count(v.n), count(v.ok)) }]));
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.filter((v) => object(v) && EXERCISES[v.ex] && typeof v.date === 'string')
    .slice(-500).map((v) => ({ ex: v.ex, date: v.date, n: count(v.n), ok: Math.min(count(v.n), count(v.ok)), sec: count(v.sec),
      level: count(v.level, EXERCISES[v.ex].levels.length - 1), endLevel: count(v.endLevel ?? v.level, EXERCISES[v.ex].levels.length - 1),
      independentN: Math.min(count(v.n), count(v.independentN)), independentOk: Math.min(count(v.n), count(v.independentN), count(v.independentOk)),
      scope: typeof v.scope === 'string' ? v.scope.slice(0, 200) : '', mode: ['review', 'transfer'].includes(v.mode) ? v.mode : 'practice' })) : [];
  return { version: 4, settings, exercises, daily, sessions };
}

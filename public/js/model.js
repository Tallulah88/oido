import { EXERCISES } from './exercises.js';
import { emptyExerciseState, restoreContexts, CONTEXT_LIMIT } from './progress.js';
import { normalizeProfile, normalizeProfiles, gainToDb, DEFAULT_GAIN_DB } from './audio-profile.js';

const PROGRESS_VERSION = 6;
export const PROGRESS_LIMIT = 4_000_000;

export const DEFAULTS = {
  notation: 'es', theme: 'system',
  pauseOnFocusLoss: true,
  keyMode: 'fixed', fixedKey: 'C', keyChangeEvery: 8, contextMode: 'always',
  range: 'narrow', sessionLength: 20, wash: false, autoNext: true,
  profiles: [normalizeProfile({})], profile: 'main', // named audio output profiles and the active one
  strictLatency: true, midiIn: '',
  exactOctave: false, exactInversion: false, intervalMode: 'ascending', inversions: 'root', pedalControls: true,
  readingClef: 'treble', rhythmMode: 'ear', rhythmBpm: 80, readingMode: 'study', readingBpm: 60,
  song: 0, songMode: 'study', songTempo: 100, songHand: 'both', songSection: 'all', songClick: true, songAccomp: true, songGuide: false,
  songRepeats: 'auto', songOptional: 'free', // repeats played as written ('auto' follows the song format) and parenthesised notes
  songTranspose: 0, songTransposeKey: '',
  pianoteqPreset: null, // {name, bank} chosen in Sonido for the standalone engine; null = the default SK-EX Warm
  latencyChecks: [], // the player's own verdicts from the guided playing-latency check (no microphone)
};
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v, max = 1e8) => Number.isInteger(v) && v >= 0 ? Math.min(v, max) : 0;
const bounded = (v, lo, hi, fallback) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const ratio = (v) => Number.isFinite(v) ? Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000 : null;
/** Per-piece result: the three separate measures, the tempo actually played and what kind of check it was. */
function normalizeScore(v) {
  return { pitch: ratio(v.pitch), rhythm: ratio(v.rhythm), continuity: ratio(v.continuity), firstTry: ratio(v.firstTry),
    tempo: Number.isFinite(v.tempo) ? Math.round(bounded(v.tempo, 0, 400, 0)) : null, bpm: Math.round(bounded(v.bpm, 0, 400, 0)),
    mode: ['study', 'tempo', 'placement'].includes(v.mode) ? v.mode : 'tempo', pass: !!v.pass, delayed: !!v.delayed,
    stops: count(v.stops, 999), extras: count(v.extras, 999), missed: count(v.missed, 999), attacks: count(v.attacks, 999),
    worstBar: Number.isInteger(v.worstBar) && v.worstBar >= 0 && v.worstBar < 1000 ? v.worstBar : null };
}

/** Speaker gain a v6 file at its old 0.2 cap moves to: the old 0.25 sample ceiling clipped ff playing (see PHASE7). */
export const LEGACY_CAP_DB = -9;
const LEGACY_GAIN = { pc: 1, piano: 0.12 };

/**
 * Named output profiles. Files up to phase 6 had two fixed outputs (headphones/PC and the piano's speakers, plus the
 * piano's own sound over MIDI) with linear gains and global monitoring switches; they become ordinary, renameable
 * profiles with the same devices, drivers, corrections and monitoring. Older single-engine files are handled too.
 */
export function migrateAudio(settings) {
  const old = object(settings) ? settings : {};
  if (Array.isArray(old.profiles)) return normalizeProfiles(old.profiles, old.profile);
  if (!['audio', 'output', 'engine', 'speakerEngine', 'correction', 'speakerGain', 'sink'].some((k) => k in old)) return normalizeProfiles([]);
  const legacy = object(old.audio) ? old.audio : {
    pc: { engine: old.engine === 'samples' ? 'samples' : 'live' },
    piano: { engine: old.speakerEngine === 'samples' ? 'samples' : 'live',
      ...(typeof old.correction === 'string' ? { correction: old.correction } : {}),
      ...(Number.isFinite(old.speakerGain) ? { gain: old.speakerGain } : {}) },
  };
  let output = ['pc', 'piano', 'piano-internal'].includes(old.output) ? old.output : 'pc';
  if (old.engine === 'clavinova') output = 'piano-internal';
  if (old.sink && /clavinova/i.test(old.sinkLabel ?? '')) output = 'piano';
  const convert = (raw, target, name, monitor) => {
    const r = object(raw) ? raw : {};
    const gain = Number.isFinite(r.gain) ? Math.min(target === 'piano' ? 0.2 : 1, Math.max(0, r.gain)) : LEGACY_GAIN[target];
    // The old maximum of each output clipped plausible ff playing; it moves to the measured clean level instead.
    const gainDb = target === 'piano' && gain >= 0.2 ? LEGACY_CAP_DB : target === 'pc' && gain >= 1 ? DEFAULT_GAIN_DB : Math.round(gainToDb(gain) * 2) / 2;
    return normalizeProfile({ ...r, id: target, name, engine: ['live', 'standalone', 'samples'].includes(r.engine) ? r.engine : 'live',
      gainDb, monitor: typeof monitor === 'boolean' ? monitor : target === 'pc' });
  };
  const profiles = [convert(legacy.pc, 'pc', 'Auriculares', old.monitor)];
  const p = object(legacy.piano) ? legacy.piano : {};
  if (output === 'piano' || p.device || p.correction || (Number.isFinite(p.gain) && p.gain !== LEGACY_GAIN.piano) || p.engine === 'samples') {
    profiles.push(convert(p, 'piano', 'Altavoces del piano', old.monitorPiano));
  }
  if (output === 'piano-internal') profiles.push(normalizeProfile({ id: 'midi', name: 'Sonido propio del piano', engine: 'midi', monitor: false }));
  return normalizeProfiles(profiles, { pc: 'pc', piano: 'piano', 'piano-internal': 'midi' }[output]);
}

/** Repair invalid fields, not a damaged JSON file. Recovery of the original file is the server's responsibility. */
export function normalizeProgress(raw) {
  if (!object(raw)) throw new Error('El progreso no es un objeto JSON');
  if (Number.isFinite(raw.version) && raw.version > PROGRESS_VERSION) {
    const error = new Error('Este progreso pertenece a una versión más nueva de Oído. No se modificará; usa esa versión.');
    error.code = 'UNSUPPORTED_VERSION'; error.status = 409; throw error;
  }
  const s = { ...DEFAULTS, ...(object(raw.settings) ? raw.settings : {}) };
  Object.assign(s, migrateAudio(raw.settings));
  const enums = {
    notation: ['es', 'en'], theme: ['system', 'light', 'dark'], keyMode: ['fixed', 'random'], contextMode: ['always', 'keychange'],
    range: ['narrow', 'wide'], intervalMode: ['ascending', 'descending', 'harmonic'], inversions: ['root', 'mixed'],
    readingClef: ['treble', 'bass', 'mixed'], rhythmMode: ['ear', 'read'], readingMode: ['study', 'tempo'],
    songMode: ['study', 'tempo'], songHand: ['right', 'left', 'both'], songTempo: [50, 60, 70, 80, 90, 100, 110, 125],
    songRepeats: ['auto', 'expand', 'written'], songOptional: ['free', 'required'],
    fixedKey: ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'],
  };
  for (const [k, choices] of Object.entries(enums)) if (!choices.includes(s[k])) s[k] = DEFAULTS[k];
  for (const k of ['wash', 'autoNext', 'exactOctave', 'exactInversion', 'pedalControls', 'strictLatency', 'pauseOnFocusLoss', 'songClick', 'songAccomp', 'songGuide']) {
    if (typeof s[k] !== 'boolean') s[k] = DEFAULTS[k];
  }
  s.midiIn = typeof s.midiIn === 'string' ? s.midiIn.slice(0, 200) : '';
  s.song = Number.isInteger(s.song) && s.song >= 0 && s.song < 1e6 ? s.song : DEFAULTS.song;
  s.songSection = typeof s.songSection === 'string' && /^(all|x?\d{1,2})$/.test(s.songSection) ? s.songSection : 'all';
  s.songTranspose = Number.isInteger(s.songTranspose) && Math.abs(s.songTranspose) <= 87 ? s.songTranspose : 0;
  s.songTransposeKey = typeof s.songTransposeKey === 'string' && /^[A-G][#b]?m?$/.test(s.songTransposeKey) ? s.songTransposeKey : '';
  s.sessionLength = Math.round(bounded(s.sessionLength, 5, 200, DEFAULTS.sessionLength));
  s.keyChangeEvery = Math.round(bounded(s.keyChangeEvery, 2, 50, DEFAULTS.keyChangeEvery));
  s.rhythmBpm = Math.round(bounded(s.rhythmBpm, 40, 160, DEFAULTS.rhythmBpm));
  s.readingBpm = Math.round(bounded(s.readingBpm, 40, 120, DEFAULTS.readingBpm));
  s.pianoteqPreset = object(s.pianoteqPreset) && typeof s.pianoteqPreset.name === 'string' && s.pianoteqPreset.name && s.pianoteqPreset.name.length <= 200
    ? { name: s.pianoteqPreset.name, bank: typeof s.pianoteqPreset.bank === 'string' ? s.pianoteqPreset.bank.slice(0, 200) : '' } : null;
  s.latencyChecks = (Array.isArray(s.latencyChecks) ? s.latencyChecks : []).filter((c) => object(c) &&
    ['immediate', 'slight', 'annoying'].includes(c.verdict) && typeof c.at === 'string').slice(-10).map((c) => ({
    at: c.at.slice(0, 40), verdict: c.verdict, output: typeof c.output === 'string' ? c.output.slice(0, 40) : '',
    route: typeof c.route === 'string' ? c.route.slice(0, 200) : '',
    midiToDacMs: Number.isFinite(c.midiToDacMs) ? Math.round(c.midiToDacMs * 10) / 10 : null }));
  const settings = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k]]));
  const exercises = {};
  for (const [id, ex] of Object.entries(EXERCISES)) {
    const old = object(raw.exercises?.[id]) ? raw.exercises[id] : {};
    const st = emptyExerciseState();
    // Songs from the local library may not be loaded yet: their ids are kept when the exercise says they are valid.
    const known = (it) => ex.allItems.includes(it) || !!ex.validItem?.(it);
    st.level = Math.round(bounded(old.level, 0, ex.levels.length - 1, 0));
    st.maxLevel = Math.round(bounded(old.maxLevel, st.level, ex.levels.length - 1, st.level));
    st.total = count(old.total); st.correct = Math.min(st.total, count(old.correct));
    st.introduced = Array.isArray(old.introduced) ? [...new Set(old.introduced.filter(known))] : [];
    const itemKeys = (items) => object(items) ? [...new Set([...ex.allItems, ...Object.keys(items).map(Number).filter((it) => Number.isInteger(it) && known(it))])] : [];
    const repairItems = (items) => Object.fromEntries(itemKeys(items).filter((it) => object(items?.[it])).map((it) => {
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
    st.recent = Array.isArray(old.recent) ? old.recent.filter((r) => object(r) && known(r.item) && [0, 1].includes(r.ok))
      .slice(-Math.min(200, Math.max(120, 5 * ex.allItems.length))).map((r) => ({ item: r.item, ok: r.ok, rt: Number.isFinite(r.rt) && r.rt >= 0 ? r.rt : null, assisted: !!r.assisted,
        scope: scoped(r.scope, st.level), variant: typeof r.variant === 'string' ? r.variant.slice(0, 200) : '' })) : [];
    st.trials = Array.isArray(old.trials) ? old.trials.filter((r) => object(r) && known(r.item) &&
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
        ...(object(r.score) ? { score: normalizeScore(r.score) } : {}),
      })) : [];
    // Mastered levels are evidence, never a choice: up to v5 a level only advanced by itself after mastery, which the
    // session log records as endLevel > level; a level chosen by hand (maxLevel alone) is not marked as mastered.
    const mastered = Array.isArray(old.masteredLevels) ? old.masteredLevels
      : (Array.isArray(raw.sessions) ? raw.sessions : []).filter((v) => object(v) && v.ex === id && Number.isInteger(v.level) && Number.isInteger(v.endLevel))
        .flatMap((v) => Array.from({ length: Math.max(0, Math.min(8, v.endLevel - v.level)) }, (_, i) => v.level + i));
    st.masteredLevels = [...new Set(mastered.filter((l) => Number.isInteger(l) && l >= 0 && l < ex.levels.length))].sort((a, b) => a - b);
    st.placement = object(old.placement) && Number.isInteger(old.placement.level) && old.placement.level >= 0 && old.placement.level < ex.levels.length
      ? { level: old.placement.level, at: count(old.placement.at, 1e14),
        results: (Array.isArray(old.placement.results) ? old.placement.results : []).filter(object).slice(0, 10)
          .map((x) => ({ level: count(x.level, ex.levels.length - 1), pass: !!x.pass, value: bounded(x.value, 0, 1, 0) })) } : null;
    if (object(old.contexts)) {
      st.contexts = Object.fromEntries(Object.entries(old.contexts)
        .filter(([scope, ctx]) => scope.startsWith(`${id}|`) && scope.length <= 200 && object(ctx))
        .sort(([, a], [, b]) => count(b.lastAt, 1e14) - count(a.lastAt, 1e14)).slice(0, CONTEXT_LIMIT)
        .map(([scope, ctx]) => [scope, { items: repairItems(ctx.items),
          introduced: Array.isArray(ctx.introduced) ? [...new Set(ctx.introduced.filter(known))] : [],
          lastAt: count(ctx.lastAt, 1e14) }]));
    } else restoreContexts(st, (scope) => scope.startsWith(`${id}|`) && /\|level:\d+$/.test(scope));
    exercises[id] = st;
  }
  const daily = Object.fromEntries(Object.entries(object(raw.daily) ? raw.daily : {})
    .filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && object(v))
    .map(([k, v]) => [k, { n: count(v.n), ok: Math.min(count(v.n), count(v.ok)) }]));
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.filter((v) => object(v) && typeof v.ex === 'string' && Object.hasOwn(EXERCISES, v.ex) && typeof v.date === 'string')
    .slice(-500).map((v) => ({ ex: v.ex, date: v.date, n: count(v.n), ok: Math.min(count(v.n), count(v.ok)), sec: count(v.sec),
      level: count(v.level, EXERCISES[v.ex].levels.length - 1), endLevel: count(v.endLevel ?? v.level, EXERCISES[v.ex].levels.length - 1),
      independentN: Math.min(count(v.n), count(v.independentN)), independentOk: Math.min(count(v.n), count(v.independentN), count(v.independentOk)),
      scope: typeof v.scope === 'string' ? v.scope.slice(0, 200) : '', mode: ['review', 'transfer'].includes(v.mode) ? v.mode : 'practice' })) : [];
  return { version: PROGRESS_VERSION, settings, exercises, daily, sessions };
}

/** Restore only identifiable Oído backups. Ordinary saves and disk recovery still accept repaired fields. */
export function normalizeProgressBackup(raw) {
  if (!object(raw) || !object(raw.settings) || !object(raw.exercises) || !object(raw.daily) || !Array.isArray(raw.sessions) ||
    (raw.version !== undefined && (!Number.isInteger(raw.version) || raw.version < 1)) ||
    !Object.keys(EXERCISES).some((id) => object(raw.exercises[id]))) {
    const error = new Error('El archivo no contiene una copia de progreso de Oído');
    error.status = 400; throw error;
  }
  return normalizeProgress(raw);
}

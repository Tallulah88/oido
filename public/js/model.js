import { unpackProgress } from './progress-format.js';
import { normalizeReflections } from './interpretation.js';
import { normalizeWorkshops } from './workshop-catalog.js';
import { normalizeContinuation } from './continuation.js';
import { normalizePassages } from './passages.js';
import { normalizeTrace, normalizeLedger } from './learning-evidence.js';
import { normalizeRhythmEvidence } from './rhythm-evidence.js';
import { EXERCISES } from './exercises.js';
import { emptyExerciseState, restoreContexts, CONTEXT_LIMIT } from './progress.js';
import { normalizeProfile, normalizeProfiles, gainToDb, DEFAULT_GAIN_DB } from './audio-profile.js';

export const PROGRESS_VERSION = 7;
export const PROGRESS_LIMIT = 4_000_000;

export const DEFAULTS = {
  notation: 'es', theme: 'system',
  pauseOnFocusLoss: true,
  keyMode: 'fixed', fixedKey: 'C', keyChangeEvery: 8, contextMode: 'always',
  range: 'narrow', sessionLength: 20, wash: false, autoNext: true,
  profiles: [normalizeProfile({})], profile: 'main', // named audio output profiles and the active one
  strictLatency: true, midiIn: '', midiChannel: 0,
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
  const features = normalizeRhythmEvidence(v.features);
  return { pitch: ratio(v.pitch), rhythm: ratio(v.rhythm), continuity: ratio(v.continuity), firstTry: ratio(v.firstTry),
    ...(features ? { features } : {}),
    ...(v.measurement === 1 ? { measurement:1, requestedBpm:bounded(v.requestedBpm,0,500,null),
      playedBpm:bounded(v.playedBpm,0,1000,null), tempoRatio:bounded(v.tempoRatio,0,20,null) } : {}),
    ...(v.evidence === 1 ? { evidence: 1 } : {}),
    ...(typeof v.click === 'boolean' && typeof v.accomp === 'boolean' ? { click: v.click, accomp: v.accomp } : {}),
    tempo: Number.isFinite(v.tempo) ? bounded(v.tempo, 0, 400, 0) : null, bpm: bounded(v.bpm, 0, 400, 0),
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


function checkVersion(raw) {
  if (!Object.hasOwn(raw, 'version')) return;
  if (!Number.isSafeInteger(raw.version) || raw.version < 1) {
    throw Object.assign(new Error('Versión de progreso no reconocida. Se conserva el original.'), { code: 'INVALID_VERSION', status: 400 });
  }
  if (raw.version > PROGRESS_VERSION) {
    throw Object.assign(new Error('Este progreso pertenece a una versión más nueva de Oído. Ábrelo con esa versión.'),
      { code: 'UNSUPPORTED_VERSION', status: 409 });
  }
}

function normalizeSettings(input) {
  const s = { ...DEFAULTS, ...(object(input) ? input : {}) };
  Object.assign(s, migrateAudio(input));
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
  s.midiChannel = Number.isInteger(s.midiChannel) && s.midiChannel >= 0 && s.midiChannel <= 16 ? s.midiChannel : 0;
  s.midiIn = typeof s.midiIn === 'string' ? s.midiIn.slice(0, 200) : '';
  s.song = Number.isInteger(s.song) && s.song >= 0 && s.song < 1e6 ? s.song : DEFAULTS.song;
  s.songSection = typeof s.songSection === 'string' && /^(?:all|x?\d{1,5}|\d{1,2}(?:a|v\d{1,5}))$/.test(s.songSection) ? s.songSection : 'all';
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
  return Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k]]));
}

/** Internal constructor/repair. External documents must go through normalizeProgressBackup first. */
export function normalizeProgress(raw) {
  if (!object(raw)) throw new Error('El progreso no es un objeto JSON');
  checkVersion(raw);
  raw = unpackProgress(raw);
  const settings = normalizeSettings(raw.settings);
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
        repairDue: count(v.repairDue ?? (!v.interval ? v.due : 0), 1e14),
        reviewDue: count(v.reviewDue ?? (v.interval ? v.due : 0), 1e14),
        independentN: Math.min(count(v.n), count(v.independentN)),
        independentOk: Math.min(count(v.n), count(v.independentN), count(v.independentOk)),
        independentHist: Array.isArray(v.independentHist) ? v.independentHist.filter((x) => x === 0 || x === 1).slice(-20) : [],
        variants: Array.isArray(v.variants) ? [...new Set(v.variants.filter((x) => typeof x === 'string' && x.length < 250))].slice(-128) : [],
        ...(v.lessonAt && {lessonAt:count(v.lessonAt,1e14)}),
        exposureAt: count(v.exposureAt, 1e14), exposureScope: typeof v.exposureScope === 'string' ? v.exposureScope.slice(0, 200) : '',
      }];
    }));
    st.items = repairItems(old.items);
    const scoped = (value, level) => {
      const scope = typeof value === 'string' ? value.slice(0, raw.version >= 4 ? 200 : 170) : '';
      return scope && !(raw.version >= 4) && !/\|level:\d+$/.test(scope) && Number.isInteger(level) && level >= 0 && level < ex.levels.length
        ? `${scope}|level:${level}` : scope;
    };
    st.confusions = Object.fromEntries(Object.entries(object(old.confusions) ? old.confusions : {})
      .filter(([k, v]) => /^-?\d+>-?\d+$/.test(k) && Number.isInteger(v) && v > 0).slice(0, 512));
    const bassResults = (r) => id === 'progressions' && Array.isArray(r.bass) && r.bass.length >= 2 && r.bass.length <= 16 &&
      r.bass.every((p) => Array.isArray(p) && p.length === 2 && known(p[0]) && [0,1,null].includes(p[1])) &&
      r.bass.some(([code]) => code === r.item) && (!r.ok || r.bass.every(([,result]) => result === 1))
      ? { bass:r.bass.map(([code,result]) => [code,result]) } : {};
    const isLegacy = (r) => !(raw.version >= 7) || !!r.legacy;
    st.recent = Array.isArray(old.recent) ? old.recent.filter((r) => object(r) && known(r.item) && [0, 1].includes(r.ok))
      .slice(-Math.min(200, Math.max(120, 5 * ex.allItems.length))).map((r) => ({ item: r.item, ok: r.ok, rt: Number.isFinite(r.rt) && r.rt >= 0 ? r.rt : null, assisted: !!r.assisted,
        ...(isLegacy(r) && {legacy:true}), ...bassResults(r), scope: scoped(r.scope, st.level), variant: typeof r.variant === 'string' ? r.variant.slice(0, 240) : '' })) : [];
    const trialTrace = (r) => {
      const trace = !isLegacy(r) && normalizeTrace(r.trace);
      // A damaged observation or an explicit help flag cannot become independent evidence on reload.
      if (trace) return {trace,...(trace.help && {assisted:true})};
      return isLegacy(r) || Object.hasOwn(r,'trace') ? {legacy:true} : {};
    };
    st.trials = Array.isArray(old.trials) ? old.trials.filter((r) => object(r) && known(r.item) &&
      [0, 1].includes(r.ok) && Number.isFinite(r.at) && r.at > 0).slice(-500).map((r) => ({
        item: r.item, ok: r.ok, rt: Number.isFinite(r.rt) && r.rt >= 0 && r.rt < 600000 ? r.rt : null, assisted: !!r.assisted,
        scope: scoped(r.scope, r.level), variant: typeof r.variant === 'string' ? r.variant.slice(0, 240) : '',
        ...trialTrace(r), ...bassResults(r),
        kind: !isLegacy(r) && !r.assisted && !r.trace?.help && ['delayed','transfer'].includes(r.kind) &&
          (!Object.hasOwn(r,'trace') || normalizeTrace(r.trace)?.kind === r.kind) ? r.kind : 'practice',
        ...(['delayed', 'transfer'].includes(r.historicalKind) || (isLegacy(r) && ['delayed', 'transfer'].includes(r.kind))
          ? { historicalKind: ['delayed', 'transfer'].includes(r.historicalKind) ? r.historicalKind : r.kind } : {}),
        at: Math.max(1, count(Math.round(r.at), 1e14)),
        source: ['midi', 'screen', 'unknown'].includes(r.source) ? r.source : 'unknown',
        errorPosition: Number.isInteger(r.errorPosition) && r.errorPosition >= 0 && r.errorPosition <= 200 ? r.errorPosition : null,
        level: Math.round(bounded(r.level, 0, ex.levels.length - 1, 0)),
        ...(object(r.timing) ? { timing: {
          count: count(r.timing.count, 32), expected: count(r.timing.expected, 32),
          tempoRatio: bounded(r.timing.tempoRatio, 0, 10, null), basis: r.timing.basis === 'bpm' ? 'bpm' : 'period',
          maxBeatError: bounded(r.timing.maxBeatError, 0, 100, 0),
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
    st.prepared = Array.isArray(old.prepared) ? [...new Set(old.prepared.filter((k) =>
      typeof k === 'string' && k.startsWith(`${id}|`) && k.length <= 200))].slice(-64) : [];
    st.placement = object(old.placement) && Number.isInteger(old.placement.level) && old.placement.level >= 0 && old.placement.level < ex.levels.length
      ? { level: old.placement.level, at: count(old.placement.at, 1e14),
        ...(typeof old.placement.basis==='string' && old.placement.basis.startsWith(id+'|') && old.placement.basis.length<=200 && {basis:old.placement.basis}),
        passed: [...new Set((Array.isArray(old.placement.passed) ? old.placement.passed : [])
          .filter((l) => Number.isInteger(l) && l >= 0 && l < ex.levels.length))],
        results: (Array.isArray(old.placement.results) ? old.placement.results : []).filter(object).slice(0, 10)
          .map((x) => ({ level: count(x.level, ex.levels.length - 1), pass: !!x.pass, value: bounded(x.value, 0, 1, null) })) } : null;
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
    .map(([k, v]) => [k, { n: count(v.n), ok: Math.min(count(v.n), count(v.ok)),
      ...(Number.isInteger(v.independentN) ? { independentN: Math.min(count(v.n), count(v.independentN)),
        independentOk: Math.min(count(v.ok), count(v.n), count(v.independentN), count(v.independentOk)) } : {}) }]));
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.filter((v) => object(v) && typeof v.ex === 'string' && Object.hasOwn(EXERCISES, v.ex) && typeof v.date === 'string')
    .slice(-500).map((v) => ({ ex: v.ex, date: v.date, n: count(v.n), ok: Math.min(count(v.n), count(v.ok)), sec: count(v.sec),
      ...(Number.isInteger(v.activeSec) && v.activeSec>=0 && {activeSec:count(v.activeSec,86400)}),
      level: count(v.level, EXERCISES[v.ex].levels.length - 1), endLevel: count(v.endLevel ?? v.level, EXERCISES[v.ex].levels.length - 1),
      independentN: Math.min(count(v.n), count(v.independentN)), independentOk: Math.min(count(v.n), count(v.independentN), count(v.independentOk)),
      scope: typeof v.scope === 'string' ? v.scope.slice(0, 200) : '', mode: ['review', 'transfer'].includes(v.mode) ? v.mode : 'practice' })) : [];
  const ledger = normalizeLedger(raw.ledger, !Object.hasOwn(raw,'version') && !Object.hasOwn(raw,'exercises'));
  const passages = normalizePassages(raw.passages);
  const continuation = normalizeContinuation(raw.continuation, EXERCISES, normalizeSettings);
  const workshops = normalizeWorkshops(raw.workshops);
  const reflections = normalizeReflections(raw.reflections);
  return { version: PROGRESS_VERSION, settings, exercises, daily, sessions, ledger, ...(reflections.length && {reflections}), ...(workshops && {workshops}), ...(continuation && {continuation}), ...(passages.length && {passages}) };
}


/** Recognize the document before supplying defaults. Zero answers is a valid history. */
export function normalizeProgressBackup(raw) {
  if (object(raw)) checkVersion(raw);
  raw = unpackProgress(raw);
  const known = object(raw?.exercises) ? Object.keys(EXERCISES).filter((id) => Object.hasOwn(raw.exercises, id)) : [];
  const counter = (value) => Number.isSafeInteger(value) && value >= 0;
  const valid = (ex) => object(ex) && (Object.hasOwn(ex, 'total') || object(ex.items) || Array.isArray(ex.history)) &&
    (!Object.hasOwn(ex, 'total') || counter(ex.total)) && (!Object.hasOwn(ex, 'correct') || counter(ex.correct)) &&
    (!Object.hasOwn(ex, 'items') || object(ex.items)) && (!Object.hasOwn(ex, 'history') || Array.isArray(ex.history)) &&
    (ex.correct ?? 0) <= (ex.total ?? 0);
  if (!object(raw) || !object(raw.settings) || !object(raw.daily) || !Array.isArray(raw.sessions) ||
    !known.length || !known.every((id) => valid(raw.exercises[id]))) {
    throw Object.assign(new Error('El archivo no contiene una copia de progreso de Oído reconocible.'),
      { code: 'INVALID_PROGRESS', status: 400 });
  }
  return normalizeProgress(raw);
}

// Adaptive item selection, mastery tracking and level progression. Pure logic (no DOM).
import { RETRIEVAL_GAP } from './learning-evidence.js';
import { median } from './theory.js';
import { rhythmGoals, rhythmReadiness } from './rhythm-evidence.js';

export const HISTORY = 20;          // per-item recent answers kept
export const MASTERY = { accuracy: 0.9, minPerItem: 3, perItem: 0.8 };
export const DELAYED_GAP = RETRIEVAL_GAP;
export const CONTEXT_LIMIT = 32;
const DAY_MS = 86400000;
export const REVIEW_DAYS = Object.freeze([1,3,7,14,30]);
const nextDue = (s) => s.repairDue || s.reviewDue || 0;

export function emptyExerciseState() {
  return { level: 0, maxLevel: 0, masteredLevels: [], placement: null, items: {}, contexts: {}, confusions: {}, recent: [], trials: [], total: 0, correct: 0 };
}

export function learningContext(state, scope, now = Date.now()) {
  const contexts = (state.contexts ??= {});
  if (!Object.hasOwn(contexts, scope)) {
    Object.defineProperty(contexts, scope, { value: { items: {}, introduced: [], lastAt: now }, enumerable: true, configurable: true, writable: true });
    if (Object.keys(contexts).length > CONTEXT_LIMIT) {
      const oldest = Object.keys(contexts).filter((k) => k !== scope).sort((a, b) => contexts[a].lastAt - contexts[b].lastAt)[0];
      delete contexts[oldest];
    }
  }
  contexts[scope].lastAt = Math.max(contexts[scope].lastAt, now);
  return contexts[scope];
}

export function itemHistory(state, item, scope) {
  return (scope === undefined ? state.items : Object.hasOwn(state.contexts ?? {}, scope) ? state.contexts[scope].items : {})?.[item];
}

function itemStats(state, key, scope, now) {
  const items = scope ? learningContext(state, scope, now).items : state.items;
  return (items[key] ??= { n: 0, ok: 0, hist: [], rt: [], independentHist: [], variants: [], independentN: 0, independentOk: 0,
    due: 0, interval: 0, repairDue:0, reviewDue:0, lastDay: '', exposureAt: 0, exposureScope: '' });
}

/** Classify before playing. An abandoned/replayed question still counts as an exposure, not a retention test. */
export function trialKind(state, item, scope, variant, now = Date.now()) {
  const s = itemHistory(state, item, scope);
  if (!s?.independentOk) return 'practice';
  if (!state.trials?.some((t) => t.item === item && t.scope === scope && t.variant === String(variant) &&
      t.ok && !t.assisted && !t.legacy)) return 'practice';
  return s.exposureScope === scope && s.exposureAt > 0 && now - s.exposureAt >= DELAYED_GAP ? 'delayed' : 'practice';
}

export function recordExposure(state, item, scope, now = Date.now(), { defer = true, lesson = false } = {}) {
  for (const s of [itemStats(state, item), ...(scope ? [itemStats(state, item, scope, now)] : [])]) {
    s.exposureAt = Math.max(s.exposureAt ?? 0, now); s.exposureScope = scope;
    if (lesson) s.lessonAt = now;
    if (defer && s.reviewDue) {
      s.reviewDue = Math.max(s.reviewDue,now + Math.max(1,s.interval)*DAY_MS);
      s.due = nextDue(s);
    }
  }
}

function updateItem(s, { ok, rtMs, assisted, now, trace }) {
  s.n++; if (ok) s.ok++;
  s.hist.push(ok ? 1 : 0); if (s.hist.length > HISTORY) s.hist.shift();
  if (ok && !assisted && Number.isFinite(rtMs) && rtMs >= 0) { s.rt.push(Math.round(rtMs)); if (s.rt.length > 10) s.rt.shift(); }
  if (!assisted) {
    s.independentN = (s.independentN ?? 0) + 1;
    s.independentOk = (s.independentOk ?? 0) + (ok ? 1 : 0);
    (s.independentHist ??= []).push(ok ? 1 : 0);
    s.independentHist = s.independentHist.slice(-HISTORY);
    // Old variant lists survive migration. Trial history and the exposure registry are
    // authoritative now. Do not retain duplicate copies of each scope+variant per item.
  }
  const day = todayKey(new Date(now));
  // Capture due status before exposing the new example. A repair is distinct from a later retrieval check.
  const due = trace ? trace.reviewDue && trace.kind === 'delayed' : s.reviewDue && now >= s.reviewDue;
  if (!assisted) {
    if (!ok) {
      s.interval = 0;
      s.repairDue = now + 300000;
    } else {
      const current = REVIEW_DAYS.indexOf(s.interval);
      s.interval = current < 0 ? 1 : due && s.lastDay !== day && !s.repairDue ? REVIEW_DAYS[Math.min(current+1,4)] : s.interval;
      s.repairDue = 0;
    }
    s.lastDay = day;
  }
  s.reviewDue = now + Math.max(1,s.interval)*DAY_MS;
  s.due = nextDue(s);
}

// The selection item just chose the template. A phrase is one observation per
// distinct bass context. A certain error wins, otherwise ambiguity abstains.
export function itemResults({ item, ok, bass }) {
  if (!bass) return [[item, Number(ok)]];
  const grouped = new Map();
  for (const [code, result] of bass) {
    if (!grouped.has(code) || result === 0 || (result === null && grouped.get(code) === 1)) grouped.set(code, result);
  }
  return [...grouped].filter(([, result]) => result !== null);
}

/** Rebuild only from retained, explicitly contextual trials. Unknown old exposure is treated conservatively. */
export function restoreContexts(state, accepts = () => true) {
  for (const r of state.trials) {
    if (!r.scope || !accepts(r.scope)) continue;
    const ctx = learningContext(state, r.scope, r.at);
    if (r.legacy && r.scope.startsWith('progressions|')) continue;
    for (const [code, result] of itemResults(r)) {
      const s = itemStats(state, code, r.scope, r.at);
      updateItem(s, { ...r, ok: !!result, rtMs: r.bass ? null : r.rt, now: r.at });
      s.exposureScope = r.scope;
      s.exposureAt = Math.max(r.at, state.items[code]?.exposureAt ?? 0);
      if (state.introduced?.includes(code) && !ctx.introduced.includes(code)) ctx.introduced.push(code);
    }
  }
}

/** Record a first-attempt answer; historical totals never select a different context's practice. */
export function recordAnswer(state, { item, answer, ok, rtMs, assisted = false, now = Date.now(),
  scope = '', variant = '', kind = 'practice', source = 'unknown', errorPosition = null, level = state.level, timing = null, score = null, trace = null, bass = null }) {
  if (trace && state.trials?.some((t) => t.trace?.id === trace.id)) return;
  for (const [code, result] of itemResults({ item, ok, bass })) {
    const args = { ok: !!result, rtMs: bass ? null : rtMs, assisted, now, scope, variant,
      trace: code === item ? trace : { reviewDue:false } };
    updateItem(itemStats(state, code), args);
    if (scope) updateItem(itemStats(state, code, scope, now), args);
    recordExposure(state, code, scope, now, {defer:false});
  }
  if (!bass && !ok && answer !== undefined && answer !== item) {
    const k = `${item}>${answer}`;
    state.confusions[k] = (state.confusions[k] ?? 0) + 1;
  }
  const rt = Number.isFinite(rtMs) && rtMs >= 0 ? Math.round(rtMs) : null;
  state.recent.push({ item, ok: ok ? 1 : 0, rt, assisted, scope, variant: String(variant), ...(bass && { bass }) });
  const recentLimit = Math.min(200, Math.max(120, 5 * Object.keys(state.items).length));
  if (state.recent.length > recentLimit) state.recent.shift();
  (state.trials ??= []).push({ item, ok: ok ? 1 : 0, rt, assisted, scope, variant: String(variant), ...(bass && { bass }),
    kind: assisted || !['delayed','transfer'].includes(kind) ? 'practice' : kind, at: now, ...(trace && {trace}), source, errorPosition, level, ...(timing ? { timing } : {}), ...(score ? { score } : {}) });
  state.trials = state.trials.slice(-500);
  state.total++; if (ok) state.correct++;
}

/** Recent accuracy of an item in [0,1] (Laplace-smoothed so unseen items count as uncertain). */
export function itemAccuracy(state, item, scope) {
  const h = itemHistory(state, item, scope)?.independentHist ?? [];
  const last = h.slice(-10);
  return (last.reduce((a, b) => a + b, 0) + 1) / (last.length + 2);
}

/**
 * Weighted random choice favouring weak / new items (spaced re-exposure of difficult pitches),
 * never the same item 3 times in a row.
 */
export function pickItem(state, items, rand = Math.random, lastItems = [], now = Date.now(), scope) {
  if (!items.length) throw new Error('El ejercicio no tiene elementos');
  const weights = items.map((it) => {
    const acc = itemAccuracy(state, it, scope);
    const st = itemHistory(state, it, scope);
    const seen = st?.n ?? 0;
    let w = 1 + 4 * (1 - acc) ** 2 + (seen < 5 ? 1 : 0);
    if (st?.due && st.due <= now) w += 2;
    const coverage = state.recent.filter((r) => !r.legacy && items.includes(r.item) && !r.assisted && (scope === undefined || r.scope === scope))
      .slice(-Math.max(20, 5 * items.length)).filter((r) => itemResults(r).some(([code]) => code === it)).length;
    w += 2 * Math.max(0, MASTERY.minPerItem - coverage);
    const l = lastItems.length;
    if (items.length > 1 && l >= 2 && lastItems[l - 1] === it && lastItems[l - 2] === it) w = 0;
    else if (l >= 1 && lastItems[l - 1] === it) w *= 0.5;
    return w;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (let i = 0; i < items.length; i++) { r -= weights[i]; if (r < 0) return items[i]; }
  return items[items.length - 1];
}

/**
 * Has the user mastered the current item set? Uses the answers since the level started:
 * window = max(20, 5·k) answers, ≥90 % correct, each item seen ≥3 times with ≥80 % correct.
 * Assisted answers are excluded. Response speed is reported separately, not used as a motor-skill gate.
 */
export function masteryStatus(state, items, scope, rule = MASTERY) {
  const r0 = { ...MASTERY, ...rule };
  const win = r0.window ?? Math.max(20, 5 * items.length);
  const minPer = Math.min(r0.minPerItem, Math.floor(win / Math.max(1, items.length)));
  const available = (state.trials?.length ? state.trials : state.recent).filter((r) => items.includes(r.item) && !r.assisted && !r.legacy && (scope === undefined || r.scope === scope));
  const rec = available.slice(-win);
  const acc = rec.length ? rec.reduce((a, r) => a + r.ok, 0) / rec.length : 0;
  const per = Object.fromEntries(items.map((it) => [it, []]));
  for (const r of rec) for (const [code, result] of itemResults(r)) per[code]?.push(result);
  const itemsOk = items.every((it) => per[it].length >= minPer &&
    per[it].filter(Boolean).length / per[it].length >= r0.perItem);
  const rts = rec.filter((r) => r.ok && r.rt != null).map((r) => r.rt);
  const med = median(rts);
  // Some phrases have no opportunity to demonstrate a feature. Count its last evaluable phrases, even outside the global window.
  const features = r0.rhythmFeatures ? rhythmReadiness(available, rhythmGoals(items)) : [];
  const mastered = rec.length >= win && acc >= r0.accuracy && itemsOk && features.every((g) => g.ready);
  const overall = Math.min(1, rec.length / win) * Math.min(1, acc / r0.accuracy);
  const coverage = features.map((g) => Math.min(1, g.successes / 3, g.patterns / 2));
  const progress = mastered ? 1 : Math.min(0.99, overall, ...coverage);
  return { mastered, accuracy: acc, answered: rec.length, needed: win, medianMs: med, progress, features };
}

export function evidenceSummary(state, scope) {
  const independent = (state.trials ?? []).filter((r) => !r.assisted && !r.legacy && (scope === undefined || r.scope === scope));
  const summarize = (records) => ({ n: records.length, ok: records.reduce((n, r) => n + r.ok, 0),
    days: new Set(records.map((r) => r.trace?.day ?? todayKey(new Date(r.at)))).size });
  return { independent: summarize(independent), delayed: summarize(independent.filter((r) => r.kind === 'delayed')),
    transfer: summarize(independent.filter((r) => r.kind === 'transfer')) };
}

/** Each dimension has its own denominator. An unobservable skill is not a zero. */
export function performanceSummary(list) {
  const dimension = (key) => {
    const values = list.map((r) => r.score[key]).filter(Number.isFinite);
    return { n:values.length, mean:values.length ? values.reduce((a,b) => a+b,0)/values.length : null };
  };
  return { n:list.length, pass:list.filter((t) => t.ok).length,
    days:new Set(list.map((t) => t.trace?.day ?? todayKey(new Date(t.at)))).size,
    pitch:dimension('pitch'), rhythm:dimension('rhythm'), continuity:dimension('continuity'), firstTry:dimension('firstTry') };
}

export function performanceLabel(g) {
  if (!g?.n) return '—';
  const fields = [['pitch','alturas'],['rhythm','ritmo'],['continuity','continuidad'],['firstTry','primer intento']];
  const parts = fields.filter(([k]) => g[k].n).map(([k,label]) =>
    `${label} ${Math.round(g[k].mean*100)} %${g[k].n === g.n ? '' : ` (n=${g[k].n})`}`);
  return [`${g.pass}/${g.n} superadas en ${g.days} ${g.days === 1 ? 'día' : 'días'}`,...parts].join(' · ');
}

export function pieceLearning(state, level, mode, scope) {
  const rec = (state.trials ?? []).filter((t) => t.score && !t.assisted && !t.legacy && t.level === level && t.score.mode !== 'placement'
    && (scope === undefined || t.scope === scope) && (mode === undefined || t.score.mode === mode));
  if (!rec.length) return null;
  const day = (t) => t.trace?.day ?? todayKey(new Date(t.at));
  const firstDay = day(rec[0]);
  const group = (kind) => performanceSummary(rec.filter((t) => t.kind === kind && t.trace?.kind === kind));
  return { initial:performanceSummary(rec.filter((t) => day(t) === firstDay && !['delayed','transfer'].includes(t.kind))),
    delayed:group('delayed'), transfer:group('transfer'), practice:performanceSummary(rec), firstDay };
}

/**
 * Choose the practised level. Evidence is kept: every answer carries its level in its scope, so coming back to a level
 * continues its own window. Choosing a higher level never marks the skipped ones as mastered (only markMastered does).
 */
export function setLevel(state, level) {
  state.level = level;
  state.maxLevel = Math.max(state.maxLevel, level);
}

export function markMastered(state, level, scope) {
  if (scope) state.prepared = [...new Set([...(state.prepared ?? []),scope])].slice(-64);
  const set = new Set(state.masteredLevels ?? []); set.add(level);
  state.masteredLevels = [...set].sort((a, b) => a - b);
}

/**
 * The level to suggest: the first one not mastered, or the placement result when it is higher. Never a level above
 * the placement or the mastered path, so a recommendation is always backed by evidence.
 */
export function recommendLevel(state, levels) {
  const mastered = new Set(state.masteredLevels ?? []);
  let next = 0;
  while (next < levels - 1 && mastered.has(next)) next++;
  const placed = Number.isInteger(state.placement?.level) ? state.placement.level : -1;
  return Math.min(levels - 1, Math.max(next, placed));
}

/**
 * Where a placement test sends the learner. It starts at the first piece level and stops at the first read that is
 * not clean: that level is the recommendation. When not even the first piece passes, the test says nothing above the
 * learner's own progression, so the recommendation is that progression, capped at the first piece level.
 */
export function placementRecommendation(state, levels, firstPiece, results) {
  const passed = results.filter((r) => r.ok).map((r) => r.level);
  if (passed.length) return { level: Math.min(levels - 1, results.at(-1).level), passed };
  return { level: Math.min(recommendLevel(state, levels), firstPiece), passed };
}

export function todayKey(d = new Date()) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

/** Consecutive practice days ending today (or yesterday, if today has no practice yet). */
export function streak(daily, today = new Date()) {
  let d = new Date(today); let n = 0;
  if (!daily[todayKey(d)]) d.setDate(d.getDate() - 1);
  while (daily[todayKey(d)]?.n > 0) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

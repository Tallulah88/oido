// Adaptive item selection, mastery tracking and level progression. Pure logic (no DOM).
import { median } from './theory.js';

export const HISTORY = 20;          // per-item recent answers kept
export const MASTERY = { accuracy: 0.9, minPerItem: 3, perItem: 0.8 };
export const DELAYED_GAP = 20 * 60 * 60 * 1000;
export const CONTEXT_LIMIT = 32;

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
    due: 0, interval: 0, lastDay: '', exposureAt: 0, exposureScope: '' });
}

/** Classify before playing. An abandoned/replayed question still counts as an exposure, not a retention test. */
export function trialKind(state, item, scope, variant, now = Date.now()) {
  const s = itemHistory(state, item, scope);
  if (!s?.independentOk) return 'practice';
  if (!(s.variants ?? []).includes(`${scope}:${variant}`)) return 'transfer';
  return s.exposureScope === scope && s.exposureAt > 0 && now - s.exposureAt >= DELAYED_GAP ? 'delayed' : 'practice';
}

export function recordExposure(state, item, scope, now = Date.now()) {
  for (const s of [itemStats(state, item), ...(scope ? [itemStats(state, item, scope, now)] : [])]) {
    s.exposureAt = Math.max(s.exposureAt ?? 0, now); s.exposureScope = scope;
  }
}

function updateItem(s, { ok, rtMs, assisted, now, scope, variant }) {
  s.n++; if (ok) s.ok++;
  s.hist.push(ok ? 1 : 0); if (s.hist.length > HISTORY) s.hist.shift();
  if (ok && !assisted && Number.isFinite(rtMs) && rtMs >= 0) { s.rt.push(Math.round(rtMs)); if (s.rt.length > 10) s.rt.shift(); }
  if (!assisted) {
    s.independentN = (s.independentN ?? 0) + 1;
    s.independentOk = (s.independentOk ?? 0) + (ok ? 1 : 0);
    (s.independentHist ??= []).push(ok ? 1 : 0);
    s.independentHist = s.independentHist.slice(-HISTORY);
    if (scope && variant !== '') {
      const key = `${scope}:${variant}`;
      if (!(s.variants ??= []).includes(key)) s.variants.push(key);
      s.variants = s.variants.slice(-128);
    }
  }
  const day = todayKey(new Date(now));
  if (!ok || (!assisted && s.lastDay !== day)) {
    s.interval = ok ? Math.min(30, Math.max(1, (s.interval ?? 0) * 2 + 1)) : 0;
    s.due = now + (ok ? s.interval * 86400000 : 300000);
    s.lastDay = day;
  } else if (assisted && !s.due) { s.interval = 0; s.due = now + 300000; }
}

/** Rebuild only from retained, explicitly contextual trials. Unknown old exposure is treated conservatively. */
export function restoreContexts(state, accepts = () => true) {
  for (const r of state.trials) {
    if (!r.scope || !accepts(r.scope)) continue;
    const ctx = learningContext(state, r.scope, r.at);
    const s = itemStats(state, r.item, r.scope, r.at);
    updateItem(s, { ...r, ok: !!r.ok, rtMs: r.rt, now: r.at });
    s.exposureScope = r.scope;
    s.exposureAt = Math.max(r.at, state.items[r.item]?.exposureAt ?? 0);
    if (state.introduced?.includes(r.item) && !ctx.introduced.includes(r.item)) ctx.introduced.push(r.item);
  }
}

/** Record a first-attempt answer; historical totals never select a different context's practice. */
export function recordAnswer(state, { item, answer, ok, rtMs, assisted = false, now = Date.now(),
  scope = '', variant = '', kind = 'practice', source = 'unknown', errorPosition = null, level = state.level, timing = null, score = null }) {
  const args = { ok, rtMs, assisted, now, scope, variant };
  updateItem(itemStats(state, item), args);
  if (scope) updateItem(itemStats(state, item, scope, now), args);
  if (!ok && answer !== undefined && answer !== item) {
    const k = `${item}>${answer}`;
    state.confusions[k] = (state.confusions[k] ?? 0) + 1;
  }
  const rt = Number.isFinite(rtMs) && rtMs >= 0 ? Math.round(rtMs) : null;
  state.recent.push({ item, ok: ok ? 1 : 0, rt, assisted, scope, variant: String(variant) });
  const recentLimit = Math.min(200, Math.max(120, 5 * Object.keys(state.items).length));
  if (state.recent.length > recentLimit) state.recent.shift();
  (state.trials ??= []).push({ item, ok: ok ? 1 : 0, rt, assisted, scope, variant: String(variant),
    kind: assisted ? 'practice' : kind, at: now, source, errorPosition, level, ...(timing ? { timing } : {}), ...(score ? { score } : {}) });
  state.trials = state.trials.slice(-500);
  recordExposure(state, item, scope, now);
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
    const coverage = state.recent.filter((r) => items.includes(r.item) && !r.assisted && (scope === undefined || r.scope === scope))
      .slice(-Math.max(20, 5 * items.length)).filter((r) => r.item === it).length;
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
  const rec = (state.trials?.length ? state.trials : state.recent).filter((r) => items.includes(r.item) && !r.assisted && (scope === undefined || r.scope === scope)).slice(-win);
  const acc = rec.length ? rec.reduce((a, r) => a + r.ok, 0) / rec.length : 0;
  const per = Object.fromEntries(items.map((it) => [it, rec.filter((r) => r.item === it)]));
  const itemsOk = items.every((it) => per[it].length >= minPer &&
    per[it].filter((r) => r.ok).length / per[it].length >= r0.perItem);
  const rts = rec.filter((r) => r.ok && r.rt != null).map((r) => r.rt);
  const med = median(rts);
  const mastered = rec.length >= win && acc >= r0.accuracy && itemsOk;
  return { mastered, accuracy: acc, answered: rec.length, needed: win, medianMs: med, progress: Math.min(1, rec.length / win) * Math.min(1, acc / r0.accuracy) };
}

export function evidenceSummary(state, scope) {
  const independent = (state.trials ?? []).filter((r) => !r.assisted && (scope === undefined || r.scope === scope));
  const summarize = (records) => ({ n: records.length, ok: records.reduce((n, r) => n + r.ok, 0),
    days: new Set(records.map((r) => todayKey(new Date(r.at)))).size });
  return { independent: summarize(independent), delayed: summarize(independent.filter((r) => r.kind === 'delayed')),
    transfer: summarize(independent.filter((r) => r.kind === 'transfer')) };
}

/** One number per scored piece: the mean of the separate scores at tempo, the first-try share in study. */
export const pieceValue = (s) => (s.mode === 'study' || s.mode === 'placement'
  ? s.firstTry ?? null
  : [s.pitch, s.rhythm, s.continuity].every(Number.isFinite) ? (s.pitch + s.rhythm + s.continuity) / 3 : null);

/**
 * Learning comparison for one piece level, without help, from the kept trials:
 * - initial: the first practice day of the level (new pieces);
 * - delayed: the same piece seeds played again on a later day (spaced re-test of practised material);
 * - transfer: new pieces of the same level on any later day (unseen material of comparable difficulty).
 * Separated by mode, because tempo and study scores are not comparable.
 */
export function pieceLearning(state, level, mode) {
  const rec = (state.trials ?? []).filter((t) => t.score && !t.assisted && t.level === level && t.score.mode !== 'placement'
    && (mode === undefined || (mode === 'study') === (t.score.mode === 'study')));
  if (!rec.length) return null;
  const firstDay = todayKey(new Date(rec[0].at));
  const sum = (list) => {
    const v = list.map((t) => pieceValue(t.score)).filter((x) => x !== null);
    return { n: list.length, pass: list.filter((t) => t.ok).length, mean: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null,
      days: new Set(list.map((t) => todayKey(new Date(t.at)))).size };
  };
  const later = rec.filter((t) => todayKey(new Date(t.at)) !== firstDay);
  return { initial: sum(rec.filter((t) => todayKey(new Date(t.at)) === firstDay)), delayed: sum(later.filter((t) => t.score.delayed)),
    transfer: sum(later.filter((t) => !t.score.delayed)), firstDay };
}

/**
 * Choose the practised level. Evidence is kept: every answer carries its level in its scope, so coming back to a level
 * continues its own window. Choosing a higher level never marks the skipped ones as mastered (only markMastered does).
 */
export function setLevel(state, level) {
  state.level = level;
  state.maxLevel = Math.max(state.maxLevel, level);
}

export function markMastered(state, level) {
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

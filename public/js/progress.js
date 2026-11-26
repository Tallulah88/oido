// Adaptive item selection, mastery tracking and level progression. Pure logic (no DOM).
import { median } from './theory.js';

export const HISTORY = 20;          // per-item recent answers kept
export const MASTERY = { accuracy: 0.9, minPerItem: 3, perItem: 0.8 };
export const DELAYED_GAP = 20 * 60 * 60 * 1000;
export const CONTEXT_LIMIT = 32;

export function emptyExerciseState() {
  return { level: 0, maxLevel: 0, items: {}, contexts: {}, confusions: {}, recent: [], trials: [], total: 0, correct: 0 };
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
  scope = '', variant = '', kind = 'practice', source = 'unknown', errorPosition = null, level = state.level, timing = null }) {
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
    kind: assisted ? 'practice' : kind, at: now, source, errorPosition, level, ...(timing ? { timing } : {}) });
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
export function masteryStatus(state, items, scope) {
  const win = Math.max(20, 5 * items.length);
  const rec = state.recent.filter((r) => items.includes(r.item) && !r.assisted && (scope === undefined || r.scope === scope)).slice(-win);
  const acc = rec.length ? rec.reduce((a, r) => a + r.ok, 0) / rec.length : 0;
  const per = Object.fromEntries(items.map((it) => [it, rec.filter((r) => r.item === it)]));
  const itemsOk = items.every((it) => per[it].length >= MASTERY.minPerItem &&
    per[it].filter((r) => r.ok).length / per[it].length >= MASTERY.perItem);
  const rts = rec.filter((r) => r.ok && r.rt != null).map((r) => r.rt);
  const med = median(rts);
  const mastered = rec.length >= win && acc >= MASTERY.accuracy && itemsOk;
  return { mastered, accuracy: acc, answered: rec.length, needed: win, medianMs: med, progress: Math.min(1, rec.length / win) * Math.min(1, acc / MASTERY.accuracy) };
}

export function evidenceSummary(state, scope) {
  const independent = (state.trials ?? []).filter((r) => !r.assisted && (scope === undefined || r.scope === scope));
  const summarize = (records) => ({ n: records.length, ok: records.reduce((n, r) => n + r.ok, 0),
    days: new Set(records.map((r) => todayKey(new Date(r.at)))).size });
  return { independent: summarize(independent), delayed: summarize(independent.filter((r) => r.kind === 'delayed')),
    transfer: summarize(independent.filter((r) => r.kind === 'transfer')) };
}

export function setLevel(state, level) {
  state.level = level;
  state.maxLevel = Math.max(state.maxLevel, level);
  state.recent = [];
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

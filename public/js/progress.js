// Adaptive item selection, mastery tracking and level progression. Pure logic (no DOM).
import { median } from './theory.js';

export const HISTORY = 20;          // per-item recent answers kept
export const MASTERY = { accuracy: 0.9, minPerItem: 3 };

export function emptyExerciseState() {
  return { level: 0, maxLevel: 0, items: {}, confusions: {}, recent: [], total: 0, correct: 0 };
}

function itemStats(state, key) {
  return (state.items[key] ??= { n: 0, ok: 0, hist: [], rt: [] });
}

/** Record a first-attempt answer. `answerKey` is what the user played (for confusion stats). */
export function recordAnswer(state, { item, answer, ok, rtMs, assisted = false, now = Date.now() }) {
  const s = itemStats(state, item);
  s.n++; if (ok) s.ok++;
  s.hist.push(ok ? 1 : 0); if (s.hist.length > HISTORY) s.hist.shift();
  if (ok && !assisted && Number.isFinite(rtMs) && rtMs >= 0) { s.rt.push(Math.round(rtMs)); if (s.rt.length > 10) s.rt.shift(); }
  const day = todayKey(new Date(now));
  if (!ok || (!assisted && s.lastDay !== day)) {
    s.interval = ok ? Math.min(30, Math.max(1, (s.interval ?? 0) * 2 + 1)) : 0;
    s.due = now + (ok ? s.interval * 86400000 : 300000);
    s.lastDay = day;
  } else if (assisted && !s.due) { s.interval = 0; s.due = now + 300000; }
  if (!ok && answer !== undefined && answer !== item) {
    const k = `${item}>${answer}`;
    state.confusions[k] = (state.confusions[k] ?? 0) + 1;
  }
  state.recent.push({ item, ok: ok ? 1 : 0, rt: Number.isFinite(rtMs) && rtMs >= 0 ? Math.round(rtMs) : null, assisted });
  if (state.recent.length > 120) state.recent.shift();
  state.total++; if (ok) state.correct++;
}

/** Recent accuracy of an item in [0,1] (Laplace-smoothed so unseen items count as uncertain). */
export function itemAccuracy(state, item) {
  const h = state.items[item]?.hist ?? [];
  const last = h.slice(-10);
  return (last.reduce((a, b) => a + b, 0) + 1) / (last.length + 2);
}

/**
 * Weighted random choice favouring weak / new items (spaced re-exposure of difficult pitches),
 * never the same item 3 times in a row.
 */
export function pickItem(state, items, rand = Math.random, lastItems = [], now = Date.now()) {
  if (!items.length) throw new Error('El ejercicio no tiene elementos');
  const weights = items.map((it) => {
    const acc = itemAccuracy(state, it);
    const seen = state.items[it]?.n ?? 0;
    let w = 1 + 4 * (1 - acc) ** 2 + (seen < 5 ? 1 : 0);
    if (state.items[it]?.due && state.items[it].due <= now) w += 2;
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
 * window = max(20, 3·k) answers, ≥90 % correct, each item seen ≥3 times with ≥2/3 correct,
 * Assisted answers are excluded. Response speed is reported separately, not used as a motor-skill gate.
 */
export function masteryStatus(state, items) {
  const win = Math.max(20, 3 * items.length);
  const rec = state.recent.filter((r) => items.includes(r.item) && !r.assisted).slice(-win);
  const acc = rec.length ? rec.reduce((a, r) => a + r.ok, 0) / rec.length : 0;
  const per = Object.fromEntries(items.map((it) => [it, rec.filter((r) => r.item === it)]));
  const itemsOk = items.every((it) => per[it].length >= MASTERY.minPerItem &&
    per[it].filter((r) => r.ok).length / per[it].length >= 2 / 3);
  const rts = rec.filter((r) => r.ok && r.rt != null).map((r) => r.rt);
  const med = median(rts);
  const mastered = rec.length >= win && acc >= MASTERY.accuracy && itemsOk;
  return { mastered, accuracy: acc, answered: rec.length, needed: win, medianMs: med, progress: Math.min(1, rec.length / win) * Math.min(1, acc / MASTERY.accuracy) };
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

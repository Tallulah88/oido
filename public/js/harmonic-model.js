// Four-part teaching examples. These constraints belong to this short tonal corpus,
// not to arbitrary imported music or to the student's own interpretation.
import { pc } from './theory.js';

function positions({ code, bass, pcs }) {
  // The leading tone is already in the bass of V⁶.
  const orders = code === 19 ? [[pcs[0], pcs[2], pcs[0]], [pcs[2], pcs[0], pcs[2]]]
    : [0, 1, 2].map((r) => [...pcs.slice(r), ...pcs.slice(0, r)]);
  // In I⁶ and ii⁶ the bass already supplies the third. Allow doubling the
  // root or fifth to keep all three upper voices close on the way to V.
  if (code === 12 || code === 14) orders.push([pcs[0], pcs[2], pcs[0]], [pcs[2], pcs[0], pcs[2]]);
  const out = [];
  for (let b = 36; b <= 54; b++) if (pc(b) === bass) {
    for (const [low, mid, top] of orders) {
      for (let l = 55 + pc(low - 55); l <= 79; l += 12) {
        if (l - b < 3 || l - b > 24) continue;
        const m = l + (pc(mid - l) || 12), h = m + (pc(top - m) || 12);
        if (h <= 79 && h - l <= 12) out.push([b, l, m, h]);
      }
    }
  }
  return out;
}

function motion(x, y, tonic, from, to) {
  const d = y.map((n, i) => n - x[i]);
  if (d.some((n) => Math.abs(n) > 7)) return Infinity;
  if (from === 0 && to === 19 && d[0] !== -1) return Infinity;
  for (let i = 0; i < 4; i++) {
    const degree = pc(x[i] - tonic);
    if ((from === 19 || from === 7) && to === 0 && degree === 11 && d[i] !== 1) return Infinity;
    if (from === 24 && to === 7) {
      if (degree === 7 && d[i] !== 0 || degree === 0 && d[i] !== -1 ||
          (degree === 3 || degree === 4) && d[i] !== 2 - degree) return Infinity;
    }
    for (let j = 0; j < i; j++) {
      const interval = pc(x[i] - x[j]);
      if ((interval === 0 || interval === 7) && interval === pc(y[i] - y[j]) && d[i] * d[j] > 0) return Infinity;
    }
  }
  if (d.slice(1).reduce((sum, n) => sum + Math.abs(n), 0) > 12) return Infinity;
  const steps = d.reduce((sum, n) => sum + Math.abs(n), 0);
  return steps === 0 && from === to ? 100 : 10 * steps;
}

/** Cheapest path to each possible last voicing. Integer costs (×3) give stable ties. */
export function realize(tonic, chords, perfect = false) {
  let frontier = [{ cost: 0, path: [] }];
  for (const [i, chord] of chords.entries()) {
    const next = [];
    for (const y of positions(chord)) {
      const [b, l, m, h] = y;
      if (perfect && i === chords.length - 1 && pc(h - tonic) !== 0) continue;
      const register = 3 * Math.abs(b - 45) + Math.abs(l + m + h - 198) + 15 * Math.max(0, l - b - 16);
      let best = Infinity, path;
      for (const candidate of frontier) {
        const move = i ? motion(candidate.path.at(-1), y, tonic, chords[i - 1].code, chord.code) : 0;
        const cost = candidate.cost + register + 3 * move;
        if (cost < best) { best = cost; path = candidate.path; }
      }
      if (path) next.push({ cost: best, path: [...path, y] });
    }
    if (!next.length) return null;
    frontier = next;
  }
  return frontier.sort((a, b) => a.cost - b.cost)[0].path;
}

// Levenshtein suffix costs form a DAG. Traverse every optimal edge once. A missed
// note between two identical bass notes needn't say which of the two was wrong.
export function alignBass(expected, played) {
  const m = expected.length, n = played.length;
  const costs = Array.from({ length: m + 1 }, () => new Array(n + 1));
  const diff = (i, j) => Number(expected[i] !== played[j]);
  for (let i = m; i >= 0; i--) for (let j = n; j >= 0; j--) {
    costs[i][j] = i === m ? n - j : j === n ? m - i :
      Math.min(1 + costs[i + 1][j], 1 + costs[i][j + 1], diff(i, j) + costs[i + 1][j + 1]);
  }
  const reached = Array.from({ length: m + 1 }, () => new Set());
  const alternatives = expected.map(() => new Set());
  reached[0].add(0);
  for (let i = 0; i <= m; i++) for (const j of reached[i]) {
    const cost = costs[i][j];
    if (j < n && cost === 1 + costs[i][j + 1]) reached[i].add(j + 1);
    if (i === m) continue;
    if (cost === 1 + costs[i + 1][j]) { alternatives[i].add(null); reached[i + 1].add(j); }
    if (j < n && cost === diff(i, j) + costs[i + 1][j + 1]) {
      alternatives[i].add(played[j]);
      reached[i + 1].add(j + 1);
    }
  }
  const positions = alternatives.map((options, i) => {
    const good = options.has(expected[i]);
    return { result: good && options.size > 1 ? null : Number(good),
      heard: options.size === 1 ? [...options][0] : undefined };
  });
  return { ok: costs[0][0] === 0, positions };
}

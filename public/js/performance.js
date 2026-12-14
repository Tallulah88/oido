// Score-following for multi-bar reading and rhythm. Times are note-on milliseconds from the performer's MIDI stream.
// Only relative timing is graded: a constant output/input latency shifts every onset equally and cancels out.

import { ornamentFigure } from './score.js';

export const CHORD_MS = 90;
export const ALIGNMENT_LIMIT = 1_000_000;
export const CAPTURE_LIMIT = 32768;

function checkAlignment(rows, columns, budget) {
  if (rows * columns > budget) {
    throw Object.assign(new Error('Esta toma requiere comparar demasiados ataques. Prueba una sección más corta. No se ha puntuado.'), { code: 'ALIGNMENT_LIMIT' });
  }
}
export const TEMPO_RANGE = Object.freeze([0.88, 1.12]);
export const withinTempo = (ratio, range = TEMPO_RANGE) =>
  Number.isFinite(ratio) && ratio >= range[0] - 1e-9 && ratio <= range[1] + 1e-9;

/** Group simultaneous key presses (a chord is never perfectly together on a real keyboard). */
export function groupOnsets(notes, gap = CHORD_MS) {
  const sorted = [...notes].sort((a, b) => a.t - b.t);
  const groups = [];
  for (const n of sorted) {
    const g = groups.at(-1);
    if (g && n.t - g.first <= gap && !g.notes.includes(n.midi)) { g.notes.push(n.midi); g.times.push(n.t); }
    else groups.push({ first: n.t, notes: [n.midi], times: [n.t] });
  }
  return groups.map((g, j) => ({
    j, t: g.times.reduce((a,b) => a+b, 0) / g.times.length,
    points:g.notes.map((midi,k) => ({midi,t:g.times[k]})), notes:g.notes.sort((a,b) => a-b),
  }));
}

const setDiff = (a, b) => a.filter((x) => !b.includes(x));
// Only optional tones of this very attack may be ignored inside a chord.
const tolerated = (e, midi) => !e.notes.includes(midi) && e.optional?.includes(midi);
const allowedPitch = (e, midi) => e.freeEnding ? e.freeEnding.pitchClasses.includes(midi % 12) : e.notes.includes(midi) || tolerated(e, midi);

function pitchCost(e, played, wildcard = false) {
  if (wildcard) return 0;
  if (e.freeEnding) {
    const classes = [...new Set(played.map((m) => m % 12))], extra = setDiff(classes, e.freeEnding.pitchClasses).length;
    const required = e.freeEnding.requiredPitchClasses;
    const missing = required
      ? e.freeEnding.needed === 1 ? Number(!required.some((pc) => classes.includes(pc)))
        : setDiff(required, classes).length
      : Math.max(0, e.freeEnding.needed - (classes.length - extra));
    return (missing + extra) / (e.freeEnding.needed + classes.length);
  }
  const counted = e.optional ? played.filter((m) => !tolerated(e, m)) : played;
  const missing = setDiff(e.notes, counted).length, extra = setDiff(counted, e.notes).length;
  return (missing + extra) / (e.notes.length + counted.length || 1); // a wrong single note costs 1, less than missing + extra (2)
}

/** Only complete, adjacent realizations may collapse into a structural attack. */
export function chordWindow(quarter, untilNext = Infinity) {
  return Math.min(450, 0.75 * quarter, 0.7 * untilNext);
}

function ornamentSpan(e, P, j) {
  if (!e.figures?.length) return null;
  const start = P[j].points[0].t;
  // Accept one exact realization at this onset or leave every hit for normal scoring.
  // Never remove all occurrences of an auxiliary pitch elsewhere in the phrase.
  const steps = e.figures.flatMap((f) => f.steps);
  const main = new Set(e.figures.map((f) => f.midi));
  const other = e.notes.filter((m) => !main.has(m));
  const wanted = steps.length + other.length;
  const hits = [];
  for (let k=j; k<P.length && hits.length < wanted; k++) {
    hits.push(...P[k].points);
    if (hits.length !== wanted) continue;
    const available = hits.slice();
    for (const {midi,offset,tolerance} of steps) {
      const index = available.findIndex((p) => p.midi === midi && Math.abs(p.t-start-offset) <= tolerance);
      if (index < 0) return null;
      available.splice(index,1);
    }
    if (!other.every(m => available.some(p => p.midi === m && p.t-start <= e.gap))) return null;
    return {last:k, t:start, raw:e.notes, notes:e.notes, points:hits, ornament:true, mergedAt:e.ordinal};
  }
  return null;
}

function completeSpan(e, P, j) {
  const first = P[j];
  if (e.slot) return first.raw.every(m => e.notes.includes(m)) ? first : null;
  if (e.freeEnding) return pitchCost(e,first.raw) === 0 ? first : null;
  const ornament = ornamentSpan(e,P,j);
  if (ornament) return ornament;
  if (pitchCost(e,first.raw) === 0) return e.rolls ? {...first,t:first.points[0].t} : first;
  if (e.notes.length < 2 || !first.raw.every(m => allowedPitch(e,m))) return null;
  const keys = new Set(first.raw), start = first.points[0].t;
  for (let k=j+1; k<P.length; k++) {
    const group = P[k];
    if (group.points.at(-1).t - start > e.window + 1e-6) break;
    if (group.raw.some(m => keys.has(m) || !allowedPitch(e,m))) break;
    for (const m of group.raw) keys.add(m);
    if (!e.notes.every(m => keys.has(m))) continue;
    const notes = [...keys].sort((a,b) => a-b);
    return {last:k, t:start, notes, raw:notes, points:P.slice(j,k+1).flatMap(g => g.points), mergedAt:e.ordinal};
  }
  return null;
}

// Order-preserving maximum of compulsory matches. Nearby embellishments must never displace a required key.
// A regular complete reading takes a single pass, including very long scores.
function foldGestures(rows, P, budget) {
  if (!P.length || !rows.some(e => !e.slot && (e.figures || e.notes.length > 1))) return P;
  const reindex = (groups) => groups.map((g,j) => ({...g,j}));
  for (const list of [rows, rows.filter(e => !e.slot)]) {
    const groups = [];
    let j=0;
    for (const e of list) {
      if (j === P.length) break;
      const span = completeSpan(e, P, j);
      if (!span) break;
      groups.push(span);
      j = (span.last ?? j)+1;
    }
    if (groups.length === list.length && j === P.length) return reindex(groups);
  }
  checkAlignment(rows.length,P.length,budget);
  const width = P.length + 1, choices = new Uint16Array(rows.length*width);
  let below = new Float64Array(width), here = new Float64Array(width);
  const weight = rows.length+1;
  for (let i=rows.length-1;i>=0;i--) {
    const e = rows[i];
    for (let j=P.length-1;j>=0;j--) {
      const span = completeSpan(e,P,j), end = (span?.last ?? j)+1;
      const match = span ? below[end] + (e.slot ? 1 : weight) : -1;
      // Prefer the unmerged next obligation on a tie (a shared note with no second strike).
      const best = here[j] = Math.max(below[j],here[j+1],match);
      choices[i*width+j] = best === below[j] ? 0 : best === match ? end-j+1 : 1;
    }
    [below,here] = [here,below];
  }
  const groups = [];
  let i=0, j=0;
  while (j<P.length && i<rows.length) {
    const step = choices[i*width+j];
    if (!step) i++;
    else if (step === 1) groups.push(P[j++]);
    else {
      groups.push(completeSpan(rows[i++], P, j));
      j += step-1;
    }
  }
  return reindex(groups.concat(P.slice(j)));
}

function gestureObservations(e, group) {
  const result = [];
  for (const r of e.rolls ?? []) {
    const points = group.points.filter(p => r.notes.includes(p.midi));
    if (points.length < 2 || !r.notes.filter(n => e.notes.includes(n)).every(n => group.raw.includes(n))) continue;
    const spread = points.at(-1).t - points[0].t;
    const direction = points.slice(1).some((p,k) => p.t-points[k].t < 12) ? 'uncertain'
      : points.slice(1).every((p,k) => p.midi > points[k].midi) ? 'up'
      : points.slice(1).every((p,k) => p.midi < points[k].midi) ? 'down' : 'mixed';
    result.push({kind:'roll', id:r.id, joint:r.joint, expected:r.direction, direction, spread,
      different:r.direction !== 'plain' && direction !== 'uncertain' && r.direction !== direction});
  }
  const block = group.points.filter(p => e.notes.includes(p.midi) && !e.rolled?.includes(p.midi));
  if (block.length > 1) {
    const spread = block.at(-1).t - block[0].t;
    result.push({kind:'block',spread,extended:spread>e.gap});
  }
  return result;
}

/** Timing cost of playing beat interval db as dt ms at the assumed tempo. A long gap is a stop, not a misplaced note. */
function timeCost(dev, tol) {
  if (dev >= 1) return 0.35;
  const a = Math.abs(dev);
  if (a <= tol) return 0;
  // Grows past 1 for deviations near a whole beat, so an extra attack plus a missing one (cost 2) is preferred over
  // shifting every following attack by a beat: an isolated error must not become a chain of timing errors.
  return Math.min(1.5, ((a - tol) / 0.5) * 0.9);
}

const WINDOW = 10;
function expressionBounds(events, windows) {
  if (!windows.length) return () => null;
  const cache = new Map();
  return (from, to) => {
    const key = from * events.length + to;
    if (cache.has(key)) return cache.get(key);
    const start = events[from].beat, end = events[to].beat;
    let early = 0, late = 0, fermata = false, release = false;
    for (const w of windows) {
      const overlap = Math.max(0, Math.min(end, w.end) - Math.max(start, w.start));
      early += overlap * w.faster;
      late += overlap * w.slower;
      if (overlap > 0 && w.fermata) {
        fermata = true;
        // Only the gap between consecutive written attacks can be attributed to a fermata.
        if (to === from + 1 && end >= w.end - 1e-9) release = true;
      }
    }
    const limits = early || late ? { early, late, fermata, release } : null;
    if (to - from <= WINDOW) cache.set(key, limits);
    return limits;
  };
}

const beyond = (dev, bounds) => (bounds.release ? 0 : Math.max(0, dev - bounds.late)) + Math.min(0, dev + bounds.early);

function align(E, P, spb, tol, wildcard, holds, bounds, endingGroups) {
  const n = E.length, m = P.length, INF = 1e9;
  const dp = Array.from({ length: n }, () => new Float64Array(m).fill(INF));
  const from = Array.from({ length: n }, () => new Int32Array(m).fill(-1));
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const ending = i === n - 1 ? endingGroups?.[j] : null;
    const pc = pitchCost(E[i], ending?.notes ?? P[j].notes, wildcard);
    let best = i + j + pc, arg = -1; // everything before (i, j) is missing/extra
    for (let i2 = Math.max(0, i - WINDOW); i2 < i; i2++) {
      const flexible = bounds(i2, i);
      for (let j2 = Math.max(0, j - WINDOW); j2 < j; j2++) {
        if (dp[i2][j2] >= INF) continue;
        const dev = (P[j].t - P[j2].t) / spb - (E[i].beat - E[i2].beat);
        // After a fermata the next attack may come at any later time.
        const held = holds[i] > holds[i2] && dev > -tol;
        const c = dp[i2][j2] + (i - i2 - 1) + (j - j2 - 1) + pc + (held ? 0 : timeCost(flexible ? beyond(dev, flexible) : dev, tol));
        if (c < best) { best = c; arg = i2 * m + j2; }
      }
    }
    dp[i][j] = best; from[i][j] = arg;
  }
  let best = n + m, end = -1;
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const last = i === n - 1 ? endingGroups?.[j].last ?? j : j;
    const c = dp[i][j] + (n - 1 - i) + (m - 1 - last);
    if (c < best) { best = c; end = i * m + j; }
  }
  const pairs = [];
  for (let k = end; k >= 0; k = from[Math.floor(k / m)][k % m]) pairs.unshift([Math.floor(k / m), k % m]);
  return { cost: best, pairs };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };

export function toleranceBeats(perf, spb) {
  const iois = perf.slice(1).map((e, i) => e.beat - perf[i].beat).filter((d) => d > 0);
  const minIoi = iois.length ? Math.min(...iois) : 1;
  return Math.max(Math.min(0.2, 0.45 * minIoi), 45 / spb);
}

// Match written optional-only attacks without letting them change the pulse or the denominator.
// An in-order pass avoids a matrix for exact readings. Otherwise the ordered pitch anchors prioritize
// compulsory groups, then optional matches. Timing is checked against compulsory attacks only.
function slotAnchors(rows, P, budget) {
  const match = (e, g) => e.slot ? g.raw.every((m) => e.notes.includes(m)) : pitchCost(e, g.raw) === 0;
  const compulsory = rows.filter((e) => !e.slot);
  for (const list of [rows, compulsory]) {
    if (list.length === P.length && list.every((e, i) => match(e, P[i]))) {
      return list.flatMap((e, i) => e.slot ? [] : [{ e, j:i }]);
    }
  }
  checkAlignment(rows.length, P.length, budget);
  const width = P.length + 1;
  const steps = new Uint8Array((rows.length + 1) * width);
  const scores = new Int32Array(width);
  for (let i = 1; i <= rows.length; i++) {
    let diagonal = 0;
    for (let j = 1; j <= P.length; j++) {
      const row = rows[i-1], saved = scores[j];
      const both = match(row, P[j-1]) ? diagonal + (row.slot ? 1 : rows.length + 1) : -1;
      const best = Math.max(both, saved, scores[j-1]);
      steps[i*width+j] = best === both ? 3 : best === saved ? 1 : 2;
      scores[j] = best;
      diagonal = saved;
    }
  }
  const anchors = [];
  let i = rows.length, j = P.length;
  while (i && j) {
    const step = steps[i*width+j];
    if (step === 3 && !rows[i-1].slot) anchors.push({ e:rows[i-1], j:j-1 });
    if (step & 1) i--;
    if (step & 2) j--;
  }
  return anchors.reverse();
}

function resolveOptionalGroups(rows, P, target, limits, guided, budget) {
  if (!P.length) return P;
  const anchors = slotAnchors(rows, P, budget);
  if (!anchors.length) return P; // No independent clock anchor to attribute a key to an optional position.
  const intervals = [];
  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i-1], b = anchors[i];
    const ms = (P[b.j].t - P[a.j].t) / (b.e.beat - a.e.beat);
    if (ms > 0 && target/ms >= limits[0] && target/ms <= limits[1]) intervals.push(ms);
  }
  const spb = !guided && intervals.length ? median(intervals) : target;
  const byGroup = new Map(anchors.map((a) => [a.j, a.e]));
  const removed = new Set();
  let minIndex = 0, k = 0;
  for (const [i,row] of rows.entries()) {
    if (!row.slot) continue;
    while (k < anchors.length && anchors[k].e.beat < row.beat) k++;
    // A neighbouring required unison is itself ambiguous. Prefer a different-key anchor when possible.
    const candidates = anchors.slice(Math.max(0,k-3), k+3);
    const distance = (a) => Math.abs(a.e.beat - row.beat);
    const shared = (a) => a.e.notes.every((m) => row.notes.includes(m));
    candidates.sort((a,b) => Number(shared(a)) - Number(shared(b)) || distance(a) - distance(b));
    const anchor = candidates[0];
    const when = P[anchor.j].t + (row.beat - anchor.e.beat) * spb;
    const space = Math.min(row.beat - (rows[i-1]?.beat ?? -Infinity), (rows[i+1]?.beat ?? Infinity) - row.beat);
    const margin = Math.min(0.45 * space * spb, Math.max(45, 0.2 * spb));
    let best = -1, deviation = Infinity;
    for (let j = minIndex; j < P.length && P[j].t <= when + margin; j++) {
      const diff = Math.abs(P[j].t - when);
      if (diff > margin || diff >= deviation || !P[j].raw.every((m) => row.notes.includes(m))) continue;
      const obligation = byGroup.get(j);
      if (obligation && (anchor.j === j || Math.abs(P[j].t - P[anchor.j].t - (obligation.beat - anchor.e.beat) * spb) <= margin)) continue;
      best = j; deviation = diff;
    }
    if (best >= 0) { removed.add(best); minIndex = best + 1; }
  }
  return P.filter((g) => !removed.has(g.j)).map((g,j) => ({ ...g,j }));
}

/**
 * Compare a continuous performance with the expected attacks.
 * perf: [{beat, notes, bar, inBar}] · played: [{t, midi}] · bpm: requested tempo · barBeats (or barStarts, when the metre
 * changes) for locating extras.
 */
export function scorePerformance(perf, played, options = {}) {
  return comparePerformance(perf,played,options,true);
}

function comparePerformance(perf, played, options, fold) {
  const { bpm, barBeats = 4, wildcard = false, tempoRange = TEMPO_RANGE, pickup = 0, barStarts = null, shortExcerpt = false, pace, expression = [], boundedHolds = false, guided = false, entryTime = null, budget = ALIGNMENT_LIMIT } = options;
  const E = perf.map((e) => ({ ...e, beat: pace ? pace.toPaced(e.beat) : e.beat, notes: wildcard ? [0] : e.notes }));
  const bounds = expressionBounds(E, expression);
  // holds[i]: fermatas passed before attack i (prefix count), so "a fermata lies between i2 and i" is one comparison.
  const holds = new Int32Array(E.length);
  if (!boundedHolds) for (let i = 1; i < E.length; i++) holds[i] = holds[i - 1] + (E[i].afterHold ? 1 : 0);
  const shift = pickup ? barBeats - pickup : 0;
  const n = E.length, target = 60000 / bpm;
  // Keys closer than this are one chord. At fast tempos written sixteenths come closer than 90 ms, so the window
  // shrinks to under half the shortest written interval, including 32nds at high tempos.
  const slots = (groups) => (groups ?? []).map((s) => ({ slot:true, notes:s.notes, beat: pace ? pace.toPaced(s.beat) : s.beat }));
  const rows = wildcard ? E : E.flatMap((e) => [...slots(e.before),e,...slots(e.after)]);
  const iois = rows.slice(1).map((e, i) => e.beat - rows[i].beat).filter((d) => d > 0);
  const gap = Math.min(CHORD_MS, 0.45 * (iois.length ? Math.min(...iois) : 1) * target / tempoRange[1]);
  const raw = groupOnsets(played, gap).map((g) => ({ ...g, notes: wildcard ? [0] : g.notes, raw: g.notes }));
  if (!wildcard) for (const [i,e] of E.entries()) {
    const untilNext = E[i+1] ? (E[i+1].beat-e.beat)*target : Infinity;
    const elapsed = (beats) => (pace ? pace.toPaced(perf[i].beat+beats)-e.beat : beats)*target;
    const localQuarter = elapsed(Math.min(e.dur || 1,1))/Math.min(e.dur || 1,1);
    e.ordinal = i; e.gap = gap; e.window = chordWindow(localQuarter,untilNext);
    if (e.ornaments) e.figures = e.ornaments.map(o => {
      const {figures,part} = ornamentFigure(o,target,elapsed(o.dur),untilNext);
      const tolerance = Math.min(70,part*0.36);
      return {midi:o.midi,steps:[...figures,o.midi].map((midi,k) => ({midi,offset:k*part,tolerance}))};
    });
  }
  const groups = wildcard || !fold ? raw : foldGestures(rows, raw, budget);
  const P = rows.length === E.length ? groups : resolveOptionalGroups(rows, groups, target, tempoRange, guided, budget);
  // Align a rolled ending at its first strike, not at the note that happens to complete the triad.
  const rollWindow = Math.max(220, Math.min(450, 0.75 * target));
  const endingGroups = !wildcard && E.at(-1)?.freeEnding ? P.map((g, j) => {
    const notes = new Set(g.raw);
    let last = j;
    while (last + 1 < P.length && P[last + 1].t - g.t <= rollWindow) {
      for (const midi of P[++last].raw) notes.add(midi);
    }
    return { last, notes: [...notes].sort((a, b) => a - b) };
  }) : null;
  const report = (pairs, spb) => {
    // A temporal realignment can disagree with the preliminary pitch match. Do not forgive
    // an ornament at another occurrence or remove a note needed by the next group.
    if (fold && groups.some(g => g.mergedAt !== undefined)) {
      const byIndex = new Map(pairs);
      if (groups.some(g => g.mergedAt !== undefined && P[byIndex.get(g.mergedAt)]?.mergedAt !== g.mergedAt)) {
        return comparePerformance(perf,played,options,false);
      }
    }
    const r = finish(E, P, pairs, guided ? target : spb, spb, bpm, barBeats, wildcard, tempoRange, holds, shift,
      barStarts, shortExcerpt, pace, bounds, shortExcerpt && !guided, endingGroups);
    // Software timestamps alone cannot separate the player's phase from device latency. Never grade this field.
    if (guided && Number.isFinite(entryTime)) {
      for (const e of r.events) if (Number.isFinite(e.attackTime)) {
        e.phaseMs = e.attackTime - entryTime - E[e.i].beat * target;
      }
    }
    return r;
  };
  if (!P.length || !n) return report([], target);
  // A clean, in-order read needs no search over alternate alignments.
  if (n === P.length && E.every((e, i) => pitchCost(e, P[i].notes, wildcard) === 0)) {
    const pairs = E.map((_, i) => [i, i]);
    const spb = estimateSpb(E, P, pairs, holds, bounds) ?? target, tol = toleranceBeats(E, spb);
    const error = (i) => {
      const interval = E[i].beat - E[i - 1].beat, dev = (P[i].t - P[i - 1].t) / spb - interval;
      const flexible = bounds(i - 1, i);
      return Math.abs(flexible ? beyond(dev, flexible) : dev);
    };
    if (E.every((e, i) => !i || holds[i] !== holds[i - 1]
      || error(i) <= tol)) return report(pairs, spb);
  }
  checkAlignment(n, P.length, budget);
  let bestRun = null;
  for (const f of [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.45]) {
    const spb = target / f, run = align(E, P, spb, toleranceBeats(E, spb), wildcard, holds, bounds, endingGroups);
    if (!bestRun || run.cost < bestRun.cost - 1e-9) bestRun = { ...run, spb };
  }
  // Refine the tempo from what was matched, then realign once with it.
  const spb = estimateSpb(E, P, bestRun.pairs, holds, bounds) ?? (expression.length ? target : bestRun.spb);
  const final = align(E, P, spb, toleranceBeats(E, spb), wildcard, holds, bounds, endingGroups);
  const pairs = final.cost <= bestRun.cost + 1e-9 ? final.pairs : bestRun.pairs;
  return report(pairs, estimateSpb(E, P, pairs, holds, bounds) ?? spb);
}

function estimateSpb(E, P, pairs, holds, bounds) {
  const ratios = [];
  for (let k = 1; k < pairs.length; k++) {
    const [i0, j0] = pairs[k - 1], [i1, j1] = pairs[k];
    const db = E[i1].beat - E[i0].beat, dt = P[j1].t - P[j0].t;
    if (db > 0 && dt > 0 && holds[i1] === holds[i0] && !bounds(i0, i1)) ratios.push(dt / db);
  }
  if (!ratios.length) return null;
  // The median ignores a pause that is much longer than the written interval.
  return median(ratios);
}

function finish(E, P, pairs, spb, playedSpb, bpm, barBeats, wildcard, tempoRange, holds, shift, barStarts, shortExcerpt, pace, bounds, localPulse, endingGroups) {
  const n = E.length, tol = toleranceBeats(E, spb);
  const usedP = new Set(pairs.map(([, j]) => j));
  const events = E.map((e, i) => ({ i, bar: e.bar, inBar: e.inBar, beat: pace ? pace.toWritten(e.beat) : e.beat,
    expected: e.notes, status: 'missed', played: [], dev: null }));
  // Segments restart after a stop so one pause does not make everything after it "late".
  const segs = [];
  const localTiming = new Map();
  // A single fast ornament must not tighten the tolerance of a whole song.
  const timingTolerance = (i) => {
    if (!shortExcerpt) return tol;
    const left = i > 0 ? E[i].beat - E[i - 1].beat : Infinity;
    const right = i + 1 < n ? E[i + 1].beat - E[i].beat : Infinity;
    return Math.max(Math.min(0.2, 0.45 * Math.min(left, right)), 45 / spb);
  };
  let stops = 0, longFermatas = 0, hesitations = 0, gaps = 0, steadyGaps = 0, expressiveGaps = 0;
  for (let k = 0; k < pairs.length; k++) {
    const [i, j] = pairs[k];
    if (k) {
      const [i0, j0] = pairs[k - 1];
      const interval = E[i].beat - E[i0].beat, dev = (P[j].t - P[j0].t) / spb - interval;
      if (i === i0+1) events[i].intervalDev = dev;
      // A written pause (fermata) restarts the timing reference without counting as a stop.
      if (holds[i] > holds[i0]) {
        if (dev < -tol) localTiming.set(i, dev);
        segs.push([[i, j]]); continue;
      }
      gaps++;
      const flexible = bounds(i0, i);
      if (flexible) {
        expressiveGaps++;
        const excess = beyond(dev, flexible);
        localTiming.set(i, Math.abs(excess) > Math.min(tol, interval * 0.15) ? excess : 0);
        if (excess >= 1) { stops++; if (flexible.fermata) longFermatas++; }
        else if (excess >= 0.5) hesitations++;
        segs.push([[i, j]]);
        continue;
      }
      steadyGaps++;
      if (dev >= 1) { stops++; if (shortExcerpt) localTiming.set(i, dev); segs.push([]); }
      else if (dev >= 0.5) hesitations++;
      if (localPulse && E[i].bar !== E[i0].bar) {
        // With no guide, phase accumulated in an earlier bar isn't an error in this one.
        // Still check the interval over the barline so a misplaced downbeat isn't excused.
        localTiming.set(i, Math.abs(dev) > timingTolerance(i) ? dev : 0);
        if (dev < 1) segs.push([]);
      } else if (localPulse && i === i0 + 1 && Math.abs(dev) > timingTolerance(i)) {
        // Centering a bar must not hide a compressed or stretched written subdivision.
        localTiming.set(i, dev);
      }
    }
    if (!segs.length) segs.push([]);
    segs.at(-1).push([i, j]);
  }
  for (const seg of segs) {
    const offset = median(seg.map(([i, j]) => P[j].t - E[i].beat * spb));
    for (const [i, j] of seg) events[i].dev = (P[j].t - offset - E[i].beat * spb) / spb;
  }
  let pitchOk = 0, timeOk = 0;
  const onTime = (i) => localTiming.has(i) ? localTiming.get(i) === 0 : Math.abs(events[i].dev) <= timingTolerance(i);
  for (const [i, j] of pairs) {
    const ev = events[i], ending = i === n - 1 ? endingGroups?.[j] : null;
    const got = ending?.notes ?? P[j].raw;
    if (ending) for (let k = j + 1; k <= ending.last; k++) usedP.add(k);
    ev.attackTime = P[j].t;
    ev.played = got;
    if (!wildcard && !ending && P[j].ornament && P[j].mergedAt === i) ev.ornament = true;
    else if (!wildcard && !ending && E[i].notes.length > 1) ev.gestures = gestureObservations(E[i],P[j]);
    const pitchGood = pitchCost(E[i], got, wildcard) === 0;
    const partial = !pitchGood && !wildcard && got.some((m) => allowedPitch(E[i], m));
    if (pitchGood) pitchOk++;
    // A long-short pair with an on-grid third attack is a recovery. Do not count that return as another phase error.
    const prev = events[i-1];
    if (localPulse && localTiming.has(i) && localTiming.get(i) && prev && ['late','early'].includes(prev.status) &&
        Math.abs(ev.dev) <= timingTolerance(i) && Math.abs(ev.intervalDev + prev.intervalDev) <= timingTolerance(i) &&
        Math.sign(ev.intervalDev) !== Math.sign(prev.intervalDev) && !bounds(i-1,i) && !holds[i] && !prev.recovered) {
      localTiming.set(i,0);
      ev.recovered = true;
    }
    if (onTime(i)) timeOk++;
    if (localTiming.has(i)) ev.dev = localTiming.get(i);
    ev.status = !pitchGood ? (partial ? 'partial' : 'wrong') : onTime(i) ? 'ok' : ev.dev > 0 ? 'late' : 'early';
  }
  const extras = [];
  for (const g of P) if (!usedP.has(g.j)) {
    extras.push(locateExtra(g, E, P, pairs, spb, barBeats, shift, barStarts, pace));
  }
  const measured = steadyGaps > 0 && (pairs.length >= 3 || shortExcerpt && n === 2);
  const tempoRatio = measured ? (60000 / playedSpb) / bpm : null;
  const tempoOk = withinTempo(tempoRatio, tempoRange);
  const denomP = n + (wildcard ? 0 : extras.length);
  const pitchScore = wildcard ? null : (denomP ? pitchOk / denomP : 0);
  const rhythmScore = shortExcerpt && n === 1 ? null : n ? timeOk / (n + (wildcard ? extras.length : 0)) : 0;
  const continuity = gaps ? Math.max(0, 1 - (stops + 0.5 * hesitations) / gaps) : (pairs.length ? 1 : 0);
  const missed = events.filter((e) => e.status === 'missed').length;
  const tooShort = shortExcerpt && n > 0 && pairs.length === n && steadyGaps === 0;
  const ending = E.at(-1)?.freeEnding ? events.at(-1) : null;
  const correctEnding = !ending || wildcard || pitchCost(E.at(-1), ending.played) === 0;
  const pass = correctEnding && (wildcard || pitchScore >= 0.9) && (rhythmScore === null || rhythmScore >= 0.85) && stops === 0
    && (tempoOk || tooShort) && missed <= Math.floor(n * 0.1);
  const byBar = new Map();
  for (const e of events) if (e.status !== 'ok') byBar.set(e.bar, (byBar.get(e.bar) ?? 0) + 1);
  for (const x of extras) if (x.bar !== null) byBar.set(x.bar, (byBar.get(x.bar) ?? 0) + 1);
  const worstBar = [...byBar.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
  return { events, extras, pitchScore, rhythmScore, continuity, stops, longFermatas, hesitations, tempoRatio, tempoOk, pass, worstBar, missed, expressiveGaps,
    bpmPlayed: measured ? 60000 / playedSpb : null, tolerance: tol };
}

function locateExtra(g, E, P, pairs, spb, barBeats, shift = 0, barStarts = null, pace) {
  // Position from the nearest matched neighbour, so the report says "extra key in bar 3, beat 2".
  let ref = null;
  for (const [i, j] of pairs) if (!ref || Math.abs(P[j].t - g.t) < Math.abs(P[ref[1]].t - g.t)) ref = [i, j];
  if (!ref) return { t: g.t, notes: g.raw, bar: null, beat: null };
  const at = E[ref[0]].beat + (g.t - P[ref[1]].t) / spb;
  const beat = pace ? pace.toWritten(at) : at;
  // With metre changes the bar comes from the bar starts (piece beats, bar 0 of a pickup starts before beat 0).
  if (barStarts?.length) {
    const pos = Math.round(Math.max(0, beat) * 2) / 2;
    let bar = 0;
    while (bar + 1 < barStarts.length && barStarts[bar + 1] <= pos + 1e-9) bar++;
    return { t: g.t, notes: g.raw, bar, beat: pos - barStarts[bar] + 1 };
  }
  // Written position from the start of bar 0 (a pickup bar starts `shift` beats before the first attack).
  const clamped = Math.max(0, Math.round(Math.max(0, beat) * 2) / 2) + shift;
  const bar = Math.floor(clamped / barBeats + 1e-9);
  return { t: g.t, notes: g.raw, bar, beat: clamped - bar * barBeats + 1 };
}

/**
 * Free-tempo study: the cursor waits on each attack. Wrong keys flag the event once (first-try accuracy) and are
 * otherwise ignored; a chord counts when every note has been pressed since the cursor arrived.
 */
export class StudyFollower {
  constructor(perf, { holdChord = false } = {}) {
    this.perf = perf; this.i = 0; this.got = new Set(); this.errors = perf.map(() => 0); this.holdChord = holdChord;
    this.openSlot();
  }
  openSlot(carry = []) {
    const e = this.current;
    this.options = [...carry];
    if (!e) return;
    for (const slot of e.before ?? []) for (const midi of slot.notes) this.options.push({ midi, slot });
    for (const midi of e.optional ?? []) this.options.push({ midi, slot: e, simultaneous: true });
    for (const o of e.ornaments ?? []) if (o.kind === 'g') this.options.push({midi:o.auxiliary,slot:e});
  }
  canOmit(midi) {
    return this.options.some((option) => option.midi === midi);
  }
  release(midi) {
    if (this.holdChord && !this.current?.freeEnding && !this.current?.rolled?.includes(midi)) return this.got.delete(midi);
    return false;
  }
  resetChord() { this.got.clear(); this.ornamentTail = null; }
  get done() { return this.i >= this.perf.length; }
  get current() { return this.perf[this.i]; }
  press(midi) {
    if (this.done) return { type: 'done' };
    const e = this.perf[this.i];
    const required = e.freeEnding ? allowedPitch(e, midi) : e.notes.includes(midi);
    // Without a clock, the next written key always takes priority. Each departure from
    // a principal may consume at most the single neighbour and return heard in the model.
    if (!required && this.ornamentTail?.[0] === midi) {
      this.ornamentTail.shift();
      return {type:'partial', i:this.i, ornament:true};
    }
    this.ornamentTail = null;
    if (!required || this.got.has(midi)) {
      const index = this.options.findIndex((option) => option.midi === midi);
      if (index >= 0) {
        const [{ slot }] = this.options.splice(index, 1);
        return { type: 'partial', i: this.i, optional: slot };
      }
    }
    if (!required) {
      if (e.freeEnding) this.resetChord();
      else if (e.rolled) for (const note of e.rolled) this.got.delete(note);
      this.errors[this.i]++;
      return { type: 'wrong', i: this.i, errors: this.errors[this.i] };
    }
    this.got.add(midi);
    const ornament = e.ornaments?.find(o => o.midi === midi && o.kind !== 'g');
    if (ornament) this.ornamentTail = [ornament.auxiliary,midi];
    if (pitchCost(e, [...this.got]) === 0) {
      const i = this.i; this.i++; this.got = new Set();
      // The order of a chord is arbitrary. With no clock, two neighbouring identical keys are ambiguous.
      // Keep at most the unspent occurrences for this gap. They expire at the next required attack.
      const carry = this.options.filter((o) => !o.carried && (o.simultaneous || e.notes.includes(o.midi)))
        .map((o) => ({ ...o, carried: true }));
      this.openSlot(carry);
      return { type: this.done ? 'done' : 'advance', i, clean: this.errors[i] === 0 };
    }
    return { type: 'partial', i: this.i };
  }
  get firstTry() { return this.errors.slice(0, this.i).filter((x) => x === 0).length / Math.max(1, this.perf.length); }
  barsWithErrors() { return [...new Set(this.perf.filter((e, i) => this.errors[i] > 0).map((e) => e.bar))]; }
}

// Score-following for multi-bar reading and rhythm. Times are note-on milliseconds from the performer's MIDI stream.
// Only relative timing is graded: a constant output/input latency shifts every onset equally and cancels out.

export const CHORD_MS = 90;
export const TEMPO_RANGE = Object.freeze([0.88, 1.12]);

/** Group simultaneous key presses (a chord is never perfectly together on a real keyboard). */
export function groupOnsets(notes, gap = CHORD_MS) {
  const sorted = [...notes].sort((a, b) => a.t - b.t);
  const groups = [];
  for (const n of sorted) {
    const g = groups.at(-1);
    if (g && n.t - g.first <= gap && !g.notes.includes(n.midi)) { g.notes.push(n.midi); g.times.push(n.t); }
    else groups.push({ first: n.t, notes: [n.midi], times: [n.t] });
  }
  return groups.map((g, j) => ({ j, t: g.times.reduce((a, b) => a + b, 0) / g.times.length, notes: g.notes.sort((a, b) => a - b) }));
}

const setDiff = (a, b) => a.filter((x) => !b.includes(x));
// Optional (parenthesised) notes and an optional-only attack just before are accepted but never required.
const tolerated = (e, midi) => e.optional?.includes(midi) || e.optionalBefore?.includes(midi);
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
  const counted = e.optional || e.optionalBefore ? played.filter((m) => !tolerated(e, m)) : played;
  const missing = setDiff(e.notes, counted).length, extra = setDiff(counted, e.notes).length;
  return (missing + extra) / (e.notes.length + counted.length || 1); // a wrong single note costs 1, less than missing + extra (2)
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

/**
 * Compare a continuous performance with the expected attacks.
 * perf: [{beat, notes, bar, inBar}] · played: [{t, midi}] · bpm: requested tempo · barBeats (or barStarts, when the metre
 * changes) for locating extras.
 */
export function scorePerformance(perf, played, { bpm, barBeats = 4, wildcard = false, tempoRange = TEMPO_RANGE, pickup = 0, barStarts = null, shortExcerpt = false, pace, expression = [], boundedHolds = false, guided = false } = {}) {
  const E = perf.map((e) => ({ ...e, beat: pace ? pace.toPaced(e.beat) : e.beat, notes: wildcard ? [0] : e.notes }));
  const bounds = expressionBounds(E, expression);
  // holds[i]: fermatas passed before attack i (prefix count), so "a fermata lies between i2 and i" is one comparison.
  const holds = new Int32Array(E.length);
  if (!boundedHolds) for (let i = 1; i < E.length; i++) holds[i] = holds[i - 1] + (E[i].afterHold ? 1 : 0);
  const shift = pickup ? barBeats - pickup : 0;
  const n = E.length, target = 60000 / bpm;
  // Keys closer than this are one chord. At fast tempos written sixteenths come closer than 90 ms, so the window
  // shrinks to under half the shortest written interval, including 32nds at high tempos.
  const iois = E.slice(1).map((e, i) => e.beat - E[i].beat).filter((d) => d > 0);
  const gap = Math.min(CHORD_MS, 0.45 * (iois.length ? Math.min(...iois) : 1) * target / tempoRange[1]);
  const P = groupOnsets(played, gap).map((g) => ({ ...g, notes: wildcard ? [0] : g.notes, raw: g.notes }));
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
  const report = (pairs, spb) => finish(E, P, pairs, guided ? target : spb, spb, bpm, barBeats, wildcard, tempoRange, holds, shift,
    barStarts, shortExcerpt, pace, bounds, shortExcerpt && !guided, endingGroups);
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
    const pitchGood = pitchCost(E[i], got, wildcard) === 0;
    const partial = !pitchGood && !wildcard && got.some((m) => allowedPitch(E[i], m));
    if (pitchGood) pitchOk++;
    if (onTime(i)) timeOk++;
    if (localTiming.has(i)) ev.dev = localTiming.get(i);
    ev.status = !pitchGood ? (partial ? 'partial' : 'wrong') : onTime(i) ? 'ok' : ev.dev > 0 ? 'late' : 'early';
  }
  // A rolled chord that fell into two groups: the leftover group only completes the previous chord.
  const extras = [];
  for (const g of P) {
    if (usedP.has(g.j)) continue;
    const prev = pairs.filter(([, j]) => j < g.j).at(-1);
    const following = pairs.find(([, j]) => j > g.j);
    // An attack written only with optional notes was not expected, but playing it is not an extra key.
    if (!wildcard && following && g.raw.every((x) => E[following[0]].optionalBefore?.includes(x))) continue;
    if (!wildcard && prev) {
      const ev = events[prev[0]], gp = P[prev[1]];
      const expected = E[ev.i];
      if (!expected.freeEnding && g.t - gp.t < 220 && g.raw.every((x) => allowedPitch(expected, x) && !ev.played.includes(x))) {
        const wasCorrect = pitchCost(expected, ev.played) === 0;
        ev.played = [...ev.played, ...g.raw].sort((a, b) => a - b);
        // Completed but with a wrong key still in it: the chord is not right, only no longer incomplete.
        if (pitchCost(expected, ev.played) === 0) {
          if (!wasCorrect) pitchOk++;
          ev.status = onTime(ev.i) ? 'ok' : ev.dev > 0 ? 'late' : 'early';
        } else ev.status = 'partial';
        continue;
      }
    }
    extras.push(locateExtra(g, E, P, pairs, spb, barBeats, shift, barStarts, pace));
  }
  const measured = steadyGaps > 0 && (pairs.length >= 3 || shortExcerpt && n === 2);
  const tempoRatio = measured ? (60000 / playedSpb) / bpm : null;
  const tempoOk = tempoRatio !== null && tempoRatio >= tempoRange[0] && tempoRatio <= tempoRange[1];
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
  }
  release(midi) {
    if (this.holdChord && !this.current?.freeEnding && !this.current?.rolled?.includes(midi)) return this.got.delete(midi);
    return false;
  }
  resetChord() { this.got.clear(); }
  get done() { return this.i >= this.perf.length; }
  get current() { return this.perf[this.i]; }
  press(midi) {
    if (this.done) return { type: 'done' };
    const e = this.perf[this.i];
    if (!allowedPitch(e, midi)) {
      if (e.freeEnding) this.resetChord();
      else if (e.rolled) for (const note of e.rolled) this.got.delete(note);
      this.errors[this.i]++;
      return { type: 'wrong', i: this.i, errors: this.errors[this.i] };
    }
    this.got.add(midi);
    if (pitchCost(e, [...this.got]) === 0) {
      const i = this.i; this.i++; this.got = new Set();
      return { type: this.done ? 'done' : 'advance', i, clean: this.errors[i] === 0 };
    }
    return { type: 'partial', i: this.i };
  }
  get firstTry() { return this.errors.slice(0, this.i).filter((x) => x === 0).length / Math.max(1, this.perf.length); }
  barsWithErrors() { return [...new Set(this.perf.filter((e, i) => this.errors[i] > 0).map((e) => e.bar))]; }
}

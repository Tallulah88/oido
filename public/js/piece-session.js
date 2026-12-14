// Pure logic for multi-bar pieces in the trainer: scripts, statuses, localized feedback and the next action.
// No DOM. The scorer lives in performance.js and the notation in score.js.
import { pieceScript, spelled, keyName, barNo, barLabel, heldBeat, inHold, barLen, barTime, barPulse, tempoUnit, indexAttacks, markFreeEnding, tempoAt, tempoTrack, pacedBeat, writtenBeat, writtenHeldBeat, expressionWindows, dynamicAt, performanceOrder, hasForm } from './score.js';
import { noteName } from './theory.js';
import { TEMPO_RANGE } from './performance.js';

const click = (t, accent) => ({ t, notes: [accent ? 88 : 84], dur: 0.08, vel: accent ? 0.5 : 0.4 });

/** One bar of clicks (and optionally the subdivisions, softer) before the piece; `beats` extends it up to a pickup. */
export function countIn(barBeats, bpm, { subdivide = false, at = 0, beats = barBeats, pulse = 1 } = {}) {
  const beat = 60 / bpm, events = [];
  for (let i = 0; i < beats; i += pulse) {
    events.push(click(at + i * beat, i % barBeats === 0));
    if (subdivide) for (const step of pulse === 1.5 ? [0.5, 1] : [0.5]) {
      if (i + step < beats) events.push({ t: at + (i + step) * beat, notes: [84], dur: 0.05, vel: 0.22 });
    }
  }
  return events;
}

/** Beats of count-in before the first attack: a whole bar, plus the start of the pickup bar when there is one. */
export const leadBeats = (c) => barLen(c, 0) + (c.pickup ? barLen(c, 0) - c.pickup : 0);

const openingRubato = (c) => /\brubato\b/i.test(c.openingTempoText ?? '');
const qualitativeTempo = (c) => !!c.tempoDirections?.length || !!c.uncertainTempoAtStart || openingRubato(c);

export function songTiming(c, guided) {
  const expression = guided ? [] : expressionWindows(c, { includeFermatas: true });
  const qualitative = qualitativeTempo(c);
  const advisory = !guided && qualitative;
  const steady = !c.expression?.length && !c.holds?.length && !qualitative;
  const toPaced = guided && c.holds?.length ? (beat) => heldBeat(c, beat) : (beat) => pacedBeat(c, beat);
  const toWritten = guided ? (beat) => writtenHeldBeat(c, beat) : (beat) => writtenBeat(c, beat);
  const referenceEnd = heldBeat(c, c.totalBeats);
  const extra = guided ? 0 : expressionWindows(c).reduce((n, w) => n + (w.end - w.start) * w.slower, 0);
  // Don't close the input before a performance the evaluator can accept has reached the written end.
  const endBeat = guided ? referenceEnd : (referenceEnd + extra) / TEMPO_RANGE[0];
  // Neither an internal fermata nor a qualitative instruction supplies a reliable deadline.
  const lastAttack = c.perf.at(-1)?.beat ?? 0;
  const manualFinish = advisory || (!guided && (c.holds ?? []).some((h) => h.end <= lastAttack + 1e-9));
  return { guided: !!guided, followClock: guided || steady, pace: { toPaced, toWritten }, expression, endBeat, manualFinish, advisory };
}

/**
 * Clicks on every beat of the piece itself (accent on each downbeat, following metre changes), silent inside a fermata
 * and resuming after the model's lengthened pause. t is relative to the piece's first beat.
 */
export function pieceClicks(c, bpm) {
  const beat = 60 / bpm, out = [];
  const starts = c.barStarts ?? Array.from({ length: c.bars }, (_, b) => b * c.barBeats - (c.pickup ? c.barBeats - c.pickup : 0));
  for (let bar = 0; bar < c.bars; bar++) {
    for (let j = 0; j < barLen(c, bar); j += barPulse(c, bar)) {
      const b = starts[bar] + j;
      if (b < -1e-9 || b > c.totalBeats - 1e-9 || inHold(c, b)) continue;
      out.push({ ...click(heldBeat(c, b) * beat, j === 0), vel: j === 0 ? 0.34 : 0.24 });
    }
  }
  return out;
}

// Only bounded and otherwise unquantified directions colour the expressive demonstration.
// All other routes (including literal listening) use the score clock without an additional curve.
function listeningSpans(c, secondsPerBeat) {
  const changes = { pocoAdagio: 0.15, pocoAllegro: -0.12, accel: -0.16, rit: 0.16, moltoRit: 0.28 };
  const directions = c.tempoDirections ?? [];
  const point = (m) => Math.max(0, c.barStarts[m.bar] + (m.beat ?? 1) - 1);
  return directions.flatMap((m, i) => {
    const { kind } = m;
    if (!Object.hasOwn(changes, kind)) return [];
    const start = point(m);
    const end = Math.min(directions[i + 1] ? point(directions[i + 1]) : Infinity,
      c.tempo?.changes.find((mark) => mark.beat > start + 1e-9)?.beat ?? Infinity);
    if (!Number.isFinite(end) || end <= start + 1e-9 ||
        c.tempo?.ramps?.some((r) => r.start < end - 1e-9 && r.end > start + 1e-9)) return [];
    return [{ start: heldBeat(c, start) * secondsPerBeat, end: heldBeat(c, end) * secondsPerBeat, change: changes[kind],
      ramp: kind === 'accel' || kind === 'rit' || kind === 'moltoRit' }];
  });
}
export const hasListeningVariation = (c) => !!c && listeningSpans(c, 1).length > 0;
function listeningClock(c, secondsPerBeat) {
  const spans = listeningSpans(c, secondsPerBeat);
  return (t) => t + spans.reduce((extra, { start, end, change, ramp }) => {
    const len = end - start, elapsed = Math.max(0, Math.min(len, t - start));
    return extra + change * (ramp ? elapsed ** 2 / (2 * len) : elapsed);
  }, 0);
}

/**
 * What sounds before the player answers. Study: nothing. Reading at tempo: one bar of count-in, and the answer window
 * opens just before the downbeat (an early entry is valid). Ear-mode rhythm: count-in, model, and the player enters
 * when ready (the scorer is independent of the entry offset, so it never needs the click as a reference).
 * Songs at tempo may keep a metronome (q.click) and an accompaniment (q.accomp: the other hand, compiled) sounding
 * during the take: those events run past responseAt, and `continues` tells the caller not to wait for them.
 */
export function pieceQuestionScript(q, { model = false, subdivide = false, literal = false, requiredOnly = false, followForm = false } = {}) {
  const c = q.compiled, beat = 60 / q.bpm;
  if (q.mode === 'study' && !model) return { events: [], endAt: 0, responseAt: 0 };
  const lb = leadBeats(c), offset = lb * beat;
  const lead = countIn(barLen(c, 0), q.bpm, { subdivide, beats: lb, pulse: barPulse(c, 0) });
  const audible = model || !q.visualOnly;
  const along = [];
  if (!model && q.click) along.push(...pieceClicks(c, q.bpm));
  // The model plays the accompaniment too, so «Escuchar» sounds like the whole song.
  if (q.accomp && !requiredOnly) along.push(...pieceScript(q.accomp, q.bpm, { velocity: model ? 0.6 : 0.5, playedPart: c }));
  const clock = model && q.song && !literal && !requiredOnly ? listeningClock(c, beat) : (t) => t;
  const shift = ({ t, dur, tieProgress, ...event }) => {
    const start = clock(t);
    return { ...event, t: offset + start, dur: clock(t + dur) - start,
      ...(tieProgress ? { tieProgress: { ...tieProgress, segments: tieProgress.segments.map((segment) => ({
        ...segment, start: clock(t + segment.start) - start, end: clock(t + segment.end) - start,
      })) } } : {}) };
  };
  let end = offset + clock(heldBeat(c, c.totalBeats) * beat);
  const shifted = along.map(shift);
  if (!audible) {
    const responseAt = Math.min(lead.at(-1).t + 0.12, offset - beat * 0.08);
    return { events: [...lead, ...shifted], endAt: along.length ? end : offset, responseAt, continues: along.length > 0,
      entryAt: offset, scoreEndAt: end };
  }
  const trackScore = model && q.song;
  let notes = pieceScript(c, q.bpm, { rollArpeggios: trackScore, trackScore, requiredOnly }).map((e) => ({ ...shift(e), notes: q.wildcard ? [60] : e.notes }));
  let demonstration = null;
  if (trackScore) {
    const written = c.barStarts.map((beatAt) => offset + clock(heldBeat(c, Math.max(0, beatAt)) * beat));
    const barTimes = [], barOrder = [];
    if (followForm && !requiredOnly && hasForm(c)) {
      const original = notes, writtenEnd = end;
      notes = [];
      end = offset;
      const append = (from, until) => {
        if (from === until) return;
        const start = written[from], stop = written[until] ?? writtenEnd;
        for (let bar = from; bar < until; bar++) {
          barOrder.push(bar);
          barTimes.push(end + (written[bar] - start));
        }
        for (const e of original) if (e.t >= start && e.t < stop) {
          const dur = Math.min(e.dur, stop - e.t);
          notes.push({ ...e, t: end + (e.t - start), dur,
            ...(e.tieProgress ? { tieProgress: { ...e.tieProgress, segments: e.tieProgress.segments
              .filter((segment) => segment.start < dur && segment.end > 0)
              .map((segment) => ({ ...segment, start: Math.max(0, segment.start), end: Math.min(dur, segment.end) })) } } : {}) });
        }
        end += stop - start;
      };
      // Contiguous runs of the performance order; a run that reaches the written end keeps its outgoing sound.
      const order = performanceOrder(c);
      for (let k = 0; k < order.length;) {
        let j = k;
        while (j + 1 < order.length && order[j + 1].bar === order[j].bar + 1) j++;
        append(order[k].bar, order[j].bar + 1);
        k = j + 1;
      }
    }
    demonstration = { notes, barTimes: barTimes.length ? barTimes : written, barOrder, tieProgress: tieProgressEvents(notes) };
  }
  return { events: [...lead, ...notes.map(({ attack, tieProgress, ...event }) => event), ...shifted], endAt: end, responseAt: end, demonstration };
}

/** Ordered written tie-head transitions; the same ref can recur when a passage repeats. */
export function tieProgressEvents(notes) {
  const transitions = [];
  for (const event of notes) for (const segment of event.tieProgress?.segments ?? []) {
    transitions.push({ at: event.t + segment.start, ...segment, state: 'sounding' });
    transitions.push({ at: event.t + segment.end, ...segment, state: 'complete' });
  }
  return transitions.sort((a, b) => a.at - b.at ||
    Number(a.state !== 'complete') - Number(b.state !== 'complete') || a.ref.localeCompare(b.ref));
}

/** One bar (or a few) as a stand-alone exercise, rebased to start at beat 0: the correction loop's material. */
export function barExtract(compiled, from, to = from, { restartTies = false } = {}) {
  const bb = compiled.barBeats, inRange = (e) => e.bar >= from && e.bar <= to;
  const shift = compiled.pickup ? bb - compiled.pickup : 0;
  const starts = compiled.barStarts ?? Array.from({ length: compiled.bars }, (_, b) => b * bb - shift);
  const lens = compiled.barLens ?? Array(compiled.bars).fill(bb);
  // A pickup only survives when the extract starts with it; otherwise the extract starts on a downbeat.
  const pickup = from === 0 ? compiled.pickup ?? 0 : 0;
  const base = from === 0 ? 0 : starts[from];
  // Songs can rearticulate notes tied in from outside the excerpt; outgoing ties always end at the cut.
  const sources = new Set(), targets = new Set();
  if (compiled.crossStaffTies?.length) {
    for (const st of compiled.staves) for (const e of st.events) if (inRange(e)) for (const n of e.notes) {
      if (n.crossTieFrom !== undefined) targets.add(n.crossTieFrom);
      if (n.crossTieTo !== undefined) sources.add(n.crossTieTo);
    }
  }
  const staves = compiled.staves.map((st) => {
    const events = st.events.filter(inRange);
    return { ...st, events: events.map((e, index) => ({ ...e, index, bar: e.bar - from, beat: e.beat - base,
      notes: compiled.crossStaffTies?.length || index === 0 || index === events.length - 1 ? e.notes.map((n) => ({ ...n,
        ...(n.tieIn && restartTies && (n.crossTieFrom === undefined ? index === 0 : !sources.has(n.crossTieFrom)) && { restarted:true }),
        tieIn: n.tieIn && (!restartTies || (n.crossTieFrom === undefined ? index > 0 : sources.has(n.crossTieFrom))),
        tieOut: n.tieOut && (n.crossTieTo === undefined ? index < events.length - 1 : targets.has(n.crossTieTo)),
      })) : e.notes })) };
  });
  const totalBeats = starts[to] + lens[to] - base;
  const holds = (compiled.holds ?? []).filter((h) => h.end > base + 1e-9 && h.beat < base + totalBeats - 1e-9)
    .map((h) => {
      const start = Math.max(base, h.beat), end = Math.min(base + totalBeats, h.end);
      return { beat: start - base, end: end - base, extra: h.extra * (end - start) / (h.end - h.beat) };
    });
  const perf = indexAttacks(staves, holds, compiled.optionalNotes);
  const chords = (compiled.chords ?? []).filter(inRange).map((ch) => ({ ...ch, bar: ch.bar - from, beat: ch.beat - base }));
  const expression = compiled.expression?.filter((x) => x.from <= to && x.to >= from)
    .map((x) => ({ ...x, from: Math.max(x.from, from) - from, to: Math.min(x.to, to) - from,
      ...(x.from < from && { fromBeat: undefined }), ...(x.to > to && { toBeat: undefined }) }));
  const tempo = compiled.tempo && tempoTrack(tempoAt(compiled, base), compiled.tempo.changes
    .filter((m) => inRange(m) && m.beat > base + 1e-9)
    .map((m) => ({ ...m, bar: m.bar - from, beat: m.beat - base })));
  const slice = (arr) => arr?.slice(from, to + 1);
  const tempoDirections = compiled.tempoDirections?.filter(inRange).map((m) => ({ ...m, bar: m.bar - from }));
  const preceding = compiled.tempoDirections?.findLast((m) => m.bar < from);
  const dynamics = compiled.dynamics?.filter(inRange).map((m) => ({ ...m, bar: m.bar - from, beat: m.beat - base }));
  const slurs = compiled.slurs?.filter((m) => m.start.bar <= to && m.end.bar >= from).map((m) => ({
    ...m,
    start: m.start.bar < from ? { bar: 0, inBar: 0, open: true } : { ...m.start, bar: m.start.bar - from },
    end: m.end.bar > to ? { bar: to - from, inBar: lens[to], open: true } : { ...m.end, bar: m.end.bar - from },
  }));
  const wedges = compiled.wedges?.filter((m) => m.start.beat < base + totalBeats - 1e-9 && m.end.beat > base + 1e-9)
    .map((m) => ({ ...m, start: { ...m.start, beat: m.start.beat - base, bar: Math.max(0, m.start.bar - from), open: m.start.open || m.start.bar < from },
      end: { ...m.end, beat: m.end.beat - base, bar: Math.min(to - from, m.end.bar - from), open: m.end.open || m.end.bar > to } }));
  const wedgePlayback = Object.fromEntries(['left', 'right'].map((hand) => [hand, (compiled.wedgePlayback?.[hand] ?? [])
    .filter((m) => m.from < base + totalBeats && m.to > base).map((m) => ({ ...m, from: m.from - base, to: m.to - base }))]));
  const partialBars = compiled.partialBars?.filter(inRange).map((m) => ({ ...m, bar: m.bar - from }));
  const repeats = compiled.repeats?.filter((m) => m.from >= from && (m.end ?? m.secondEndingEnd ?? m.to) <= to)
    .map((m) => ({ ...m, from: m.from - from, to: m.to - from, ...(m.end != null && { end: m.end - from }),
      ...(m.firstEnding != null && { firstEnding: m.firstEnding - from, secondEndingEnd: m.secondEndingEnd - from }),
      ...(m.endings && { endings: m.endings.map((x) => ({ ...x, from: x.from - from, to: x.to - from })) }) }));
  const pedal = compiled.pedal?.filter((m) => m.start.beat < base + totalBeats - 1e-9 && m.end.beat > base + 1e-9)
    .map((m) => ({ start: { ...m.start, bar: Math.max(0, m.start.bar - from), beat: Math.max(0, m.start.beat - base), open: !!m.start.open || m.start.beat < base - 1e-9 },
      end: { ...m.end, bar: Math.min(to - from, m.end.bar - from), beat: Math.min(totalBeats, m.end.beat - base), open: !!m.end.open || m.end.beat > base + totalBeats + 1e-9 } }));
  if (tempo && compiled.tempo?.ramps) {
    // A ramp cut by the excerpt keeps the tempo it had reached at the cut.
    const ramps = compiled.tempo.ramps.filter((r) => r.end > base + 1e-9 && r.start < base + totalBeats - 1e-9).map((r) => {
      const f = (beat) => r.f0 + (r.f1 - r.f0) * (beat - r.start) / (r.end - r.start);
      const start = Math.max(r.start, base), end = Math.min(r.end, base + totalBeats);
      return { start: start - base, end: end - base, f0: f(start), f1: f(end) };
    });
    if (ramps.length) tempo.ramps = ramps;
  }
  const initialDynamics = Object.fromEntries(['left', 'right'].map((hand) => [hand, dynamicAt(compiled, hand, base - 1e-6)]));
  // An excerpt must not silently reinstate strict grading while a prior direction might still apply.
  const uncertainTempoAtStart = preceding ? preceding.kind !== 'aTempo'
    : !!compiled.uncertainTempoAtStart || (from > 0 && openingRubato(compiled));
  const restartedTies = staves.some((st) => st.events.some((e) => e.notes.some((n) => n.restarted)));
  const cut = { ...compiled, restartedTies, pickup, bars: to - from + 1, totalBeats, perf, staves, holds, chords, tempo, expression, tempoDirections, dynamics, slurs, wedges, wedgePlayback, partialBars, repeats, pedal, markers: [], jumps: [], initialDynamics, uncertainTempoAtStart,
    ...(compiled.barNumbers ? { barNumbers: slice(compiled.barNumbers), barPasses: slice(compiled.barPasses) } : {}),
    openingTempoText: from === 0 ? compiled.openingTempoText : undefined, fromBar: (compiled.fromBar ?? 0) + from,
    firstBarNumber: (compiled.firstBarNumber ?? 1) + from, barBeats: lens[from], time: barTime(compiled, from), timeBars: slice(compiled.timeBars),
    ...(compiled.keyBars ? { key: compiled.keyBars[from], keyBars: slice(compiled.keyBars), fifths: compiled.fifthsBars[from], fifthsBars: slice(compiled.fifthsBars) } : {}),
    barLens: lens.slice(from, to + 1), barStarts: starts.slice(from, to + 1).map((s) => s - base) };
  if (compiled.swingCells) cut.swingCells = compiled.swingCells.filter((cell) => cell.start < base + totalBeats && cell.end > base)
    .map((cell) => ({ ...cell, start: cell.start - base, end: cell.end - base }));
  const ending = compiled.perf.at(-1)?.freeEnding;
  if (ending && to === compiled.bars - 1) {
    markFreeEnding(cut, ending.pitchClasses, {
      bar: ending.bar - from, inBar: ending.inBar, requiredPitchClasses: ending.requiredPitchClasses,
    });
  }
  return cut;
}

/**
 * How long to wait after the last key before a take at tempo is closed (ms). Before the performance looks complete:
 * a long grace (a stop is not the end). Afterwards: 1.5 beats, but never before the next written attack that is still
 * due at the estimated position, because extra keys or a split chord inflate the onset count early.
 */
export function silenceWait(perf, played, bpm) {
  const beat = 60000 / bpm;
  let onsets = 0, prev = -Infinity;
  for (const p of played) { if (p.t - prev > 90) onsets++; prev = p.t; }
  const span = (perf.at(-1).beat - perf[0].beat) * beat, elapsed = played.at(-1).t - played[0].t;
  if (!(onsets >= perf.length && elapsed >= 0.85 * span)) return Math.max(5 * beat, 4000);
  const pos = perf[0].beat + elapsed / beat, due = perf.find((p) => p.beat > pos + 0.25);
  return Math.max(1.5 * beat, due ? (due.beat - pos + 1) * beat : 0);
}

/** Status per expected attack for the engraver (ok · wrong · partial · missed · timing). */
export function statusMap(result) {
  return Object.fromEntries(result.events.map((e) => [e.i, ['late', 'early'].includes(e.status) ? 'timing' : e.status]));
}

export function beatLabel(inBar) {
  const beat = Math.floor(inBar + 1e-9), part = inBar - beat;
  for (const third of [1, 2]) {
    if (Math.abs(part - third / 3) < 0.002) return `pulso ${beat + 1} (${third + 1}.ª parte del tresillo)`;
  }
  if (part < 0.002) return `pulso ${beat + 1}`;
  if (Math.abs(part - 0.5) < 0.002) return `pulso ${beat + 1} y`;
  if (Math.abs(part - 0.25) < 0.002) return `pulso ${beat + 1} (2.ª semicorchea)`;
  if (Math.abs(part - 0.75) < 0.002) return `pulso ${beat + 1} (4.ª semicorchea)`;
  for (const n of [8, 12, 16, 24]) {
    const k = Math.round(part*n);
    if (Math.abs(part-k/n) < 0.002) return `pulso ${beat + 1} + ${k}/${n}`;
  }
  return `pulso ${beat + 1} + ${part.toLocaleString('es',{maximumFractionDigits:3})}`;
}
export const PRACTICE_TEMPOS = [40, 50, 60, 66, 72, 80, 90, 100, 110, 120, 140, 160];
export const lowerTempo = (bpm) => PRACTICE_TEMPOS.filter((t) => t < bpm).at(-1) ?? null;
export function tempoText(c, bpm) {
  const pulse = barPulse(c, 0), [n,d] = barTime(c, 0);
  const number = (x) => x.toLocaleString('es', { maximumFractionDigits: 2 });
  const compound = pulse === 1.5 ? ` · ${n}/${d} en ${n/3} grupos de tres · ${number(bpm/pulse)} negras con puntillo/min` : '';
  return `${number(bpm)} ${tempoUnit(c)}${compound}`;
}
export const attackLocation = (c, bar, inBar) => {
  const pulse = barPulse(c, bar);
  if (pulse === 1) return `compás ${barLabel(c, bar)}, ${beatLabel(inBar)}`;
  const beat = Math.floor((inBar + 1e-9) / pulse), offset = inBar - beat * pulse;
  const subdivision = Math.round(offset * 2);
  const detail = offset < 1e-9 ? '' : Math.abs(offset - subdivision / 2) < 0.002
    ? `, ${subdivision + 1}.ª corchea` : `, ${Math.round(offset * 1000) / 1000} negras desde el pulso`;
  return `compás ${barLabel(c, bar)}, pulso ${beat + 1}${detail}`;
};

/** Written names of an expected attack (as spelled in the score, so B♭ stays B♭). */
export function expectedNames(compiled, perfEvent, sys = 'es') {
  if (perfEvent.freeEnding) return perfEvent.freeEnding.pitchClasses.map((pc) => noteName(60 + pc, sys));
  const notes = [];
  for (const [s, e] of perfEvent.refs ?? []) for (const n of compiled.staves[s].events[e].notes) {
    if (!n.tieIn && perfEvent.notes.includes(n.midi) && !notes.some((x) => x.midi === n.midi)) notes.push(n);
  }
  // Low to high, like the played notes, so «tocaste X-Y; está escrito Z-W» compares note by note.
  return notes.length ? notes.sort((a, b) => a.midi - b.midi).map((n) => `${spelled(n, sys)}${n.octave}`) : perfEvent.notes.map((m) => noteName(m, sys, true));
}

function subdivisionReview(events, compiled) {
  let checked = 0;
  const problems = [];
  for (let i = 1; i < events.length - 1; i++) {
    const a = events[i - 1], b = events[i], c = events[i + 1];
    // Compare a subdivision against two played anchors, not against a tempo chosen for the whole take.
    if (a.bar !== b.bar || c.bar !== b.bar || ![a, b, c].every((e) => ['ok', 'early', 'late'].includes(e.status))) continue;
    const span = c.inBar - a.inBar, elapsed = c.attackTime - a.attackTime;
    if (span <= 0 || span > 1 + 1e-9 || elapsed <= 0) continue;
    if (compiled.holds?.some((h) => h.beat < c.beat && h.end > a.beat)
      || compiled.tempo?.changes.some((m) => m.beat > a.beat && m.beat < c.beat)) continue;
    const left = b.inBar - a.inBar, ratio = left / span;
    const error = b.attackTime - a.attackTime - ratio * elapsed;
    const limit = Math.max(45, 0.45 * Math.min(ratio, 1 - ratio) * elapsed);
    checked++;
    if (Math.abs(error) > limit) problems.push({ ...b, early: error < 0 });
  }
  return { checked, problems };
}

/**
 * Turn a scored performance into: three separate scores, up to four located problems (each one only once: an isolated
 * error never makes the rest of the bar wrong, because the scorer aligns instead of comparing positions), and one
 * concrete next action aimed at the worst bar.
 */
export function pieceFeedback(result, q, sys = 'es') {
  const c = q.compiled, bars = c.bars, advisory = !!q.timing?.advisory;
  const subdivision = advisory ? subdivisionReview(result.events, c) : null;
  const problems = [];
  for (const e of result.events) {
    const p = c.perf[e.i];
    if (e.status === 'missed') problems.push({ bar: e.bar, inBar: e.inBar, kind: 'missed',
      text: `${attackLocation(c, e.bar, e.inBar)}: falta ${q.wildcard ? 'un ataque' : p.freeEnding
        ? p.freeEnding.needed === 1 ? 'una nota del acorde de cierre' : 'el acorde de cierre'
        : expectedNames(c, p, sys).join('-')}` });
    else if (e.status === 'wrong' || e.status === 'partial') problems.push({ bar: e.bar, inBar: e.inBar, kind: 'pitch',
      text: `${attackLocation(c, e.bar, e.inBar)}: tocaste ${e.played.map((m) => noteName(m, sys, true)).join('-')}; ${p.freeEnding
        ? p.freeEnding.needed === 1 ? 'elige una nota del acorde' : 'el cierre de esta práctica reconoce las notas obligatorias del acorde'
        : 'está escrito'} ${expectedNames(c, p, sys).join('-')}` });
    else if (!advisory && (e.status === 'late' || e.status === 'early')) {
      const phase = Number.isFinite(e.phaseMs);
      const next = result.events[e.i+1];
      const recovered = next?.recovered || phase && Number.isFinite(next?.phaseMs) &&
        Math.abs(next.phaseMs) < result.tolerance * 60000/q.bpm && Math.abs(next.phaseMs) < Math.abs(e.phaseMs)/2;
      const interval = e.intervalDev ?? e.dev;
      const detail = phase ? `${e.phaseMs > 0 ? 'después' : 'antes'} de la guía (${Math.round(Math.abs(e.phaseMs))} ms, orientativo)`
        : `intervalo ${interval > 0 ? 'largo' : 'corto'} (${Math.abs(interval).toFixed(2)} negras)`;
      problems.push({ bar:e.bar, inBar:e.inBar, kind:'timing',
        text: `${attackLocation(c,e.bar,e.inBar)} · ${detail}${recovered ? ' · recuperaste el pulso en el siguiente ataque' : ''}` });
    }
  }
  for (const e of subdivision?.problems ?? []) problems.push({ bar: e.bar, inBar: e.inBar, kind: 'timing',
    text: `${attackLocation(c, e.bar, e.inBar)}: subdivisión ${e.early ? 'adelantada' : 'retrasada'} entre los ataques vecinos` });
  for (const x of result.extras) {
    const reattack = q.tieReattacks?.find((a) => a.bar === x.bar && Math.abs(a.inBar - ((x.beat ?? 1) - 1)) < 0.3 && x.notes.includes(a.midi));
    problems.push({ bar: x.bar ?? 0, inBar: ((x.beat ?? 1) - 1), kind: 'extra',
      text: x.bar === null ? 'ataques sin relación con la partitura' : reattack
        ? `${attackLocation(c, x.bar, x.beat - 1)}: reatacaste ${noteName(reattack.midi, sys, true)}; debía seguir ligada`
        : `${attackLocation(c, x.bar, x.beat - 1)}: ${q.wildcard ? 'ataque de más' : `tecla de más (${x.notes.map((m) => noteName(m, sys, true)).join('-')})`}` });
  }
  problems.sort((a, b) => a.bar - b.bar || a.inBar - b.inBar);
  const counts = problems.reduce((m, p) => ({ ...m, [p.kind]: (m[p.kind] ?? 0) + 1 }), {});
  const scores = [
    ...(q.wildcard ? [] : [{ id: 'pitch', label: 'Alturas', value: result.pitchScore }]),
    ...(advisory ? [] : [{ id: 'rhythm', label: 'Ritmo', value: result.rhythmScore },
      { id: 'continuity', label: 'Continuidad', value: result.continuity }]),
  ];
  const played = result.bpmPlayed ?? null;
  let tempo = advisory ? subdivision.checked
    ? `Subdivisión: ${subdivision.checked - subdivision.problems.length} de ${subdivision.checked} ataques comparables encajaron entre sus vecinos. Esta revisión no juzga el fraseo.`
    : 'No hubo suficientes ataques comparables dentro de un pulso para revisar la subdivisión. Esta revisión no juzga el fraseo.'
    : q.timing?.guided && qualitativeTempo(c)
      ? 'El ritmo se compara con la guía elegida, no con una única interpretación de las indicaciones.'
    : played === null ? (result.expressiveGaps ? 'Sin tempo medio medido: pasaje expresivo' : 'tempo sin medir (muy pocos ataques)')
    : `${tempoText(c,played)}${c.tempo?.changes.length ? ' equivalentes al tempo inicial' : ''} (pedido ${q.bpm})${result.tempoOk ? '' : result.tempoRatio < 1 ? ' · más lento de lo pedido' : ' · más rápido de lo pedido'}`;
  const entry = result.events[0]?.phaseMs;
  if (!advisory && q.timing?.guided) {
    tempo += Number.isFinite(entry)
      ? ` · Entrada respecto a la guía ${Math.round(entry) > 0 ? '+' : ''}${Math.round(entry)} ms. Orientativa, incluye la latencia del equipo y no puntúa.${q.entryClock?.basis==='host' && Number.isFinite(q.entryClock.uncertaintyMs) ? ` Margen estimado al sincronizar los relojes ±${Math.ceil(q.entryClock.uncertaintyMs)} ms.` : ''}`
      : ' · Desfase de entrada sin medir.';
  }
  const focusBar = advisory ? (problems.find((p) => p.kind !== 'timing') ?? problems[0])?.bar ?? null
    : result.worstBar !== null && result.worstBar < bars ? result.worstBar : null;
  let action, kind;
  const nothing = !result.events.some((e) => e.status !== 'missed');
  if (nothing) { kind = 'listen'; action = 'No se reconocieron ataques. Escucha la entrada y empieza donde suene la primera nota del modelo.'; }
  else if (advisory) {
    kind = focusBar === null ? 'listen' : 'bar';
    action = focusBar === null ? 'Lee las indicaciones de tempo y vuelve a tocar la frase buscando un pulso reconocible entre ellas.'
      : problems.some((p) => p.kind !== 'timing')
        ? `Revisa las notas del compás ${barLabel(c, focusBar)} a tu ritmo y vuelve a tocar la frase.`
        : `Prueba el compás ${barLabel(c, focusBar)} contando su subdivisión y vuelve a incorporarlo a la frase.`;
    problems.sort((a, b) => Number(a.kind === 'timing') - Number(b.kind === 'timing'));
  }
  else if (result.stops) {
    const lower = q.song ? q.slowerBpm : lowerTempo(q.bpm);
    kind = lower && lower < q.bpm && !result.longFermatas ? 'slower' : 'bar';
    action = result.longFermatas
      ? `${result.longFermatas === 1 ? 'Un calderón superó' : `${result.longFermatas} calderones superaron`} el margen de esta práctica.${result.stops > result.longFermatas ? ' También hubo pausas largas fuera de los calderones.' : ''} No es un juicio sobre tu fraseo.`
      : `Te detuviste ${result.stops === 1 ? 'una vez' : `${result.stops} veces`}. ${kind === 'slower'
        ? `Repite a ${tempoText(c,lower)} y sigue adelante aunque falles una nota.`
        : 'Ensaya sin prisa la unión entre los dos ataques alrededor de la pausa. Después vuelve a tocar la frase.'}`;
  } else if (!result.tempoOk && played !== null) {
    kind = 'tempo';
    action = `Escucha otra vez la entrada y cuenta un compás entero antes de empezar; mantén ${q.bpm} ${tempoUnit(c)}.`;
  } else if (focusBar !== null && (counts.timing ?? 0) + (counts.extra ?? 0) + (q.wildcard ? counts.missed ?? 0 : 0) >= (counts.pitch ?? 0) + (q.wildcard ? 0 : counts.missed ?? 0)) {
    kind = 'bar';
    const groups = barPulse(c,focusBar) === 1.5 ? 'en grupos de tres («1 y a, 2 y a…»)' : 'en voz alta («1 y 2 y…»)';
    action = `Repite el compás ${barLabel(c, focusBar)} contando la subdivisión ${groups} y después toda la frase.`;
  } else if (focusBar !== null) {
    kind = 'bar';
    const key = c.keyBars?.[focusBar] ?? c.key;
    action = `Practica el compás ${barLabel(c, focusBar)} a tempo libre${key && key !== 'C' ? ` (armadura de ${keyName(key)})` : ''} y vuelve a tocar la frase entera.`;
  } else { kind = 'next'; action = result.pass ? 'Sigue con una pieza nueva.' : 'Repite la frase entera una vez más.'; }
  const gestures = [];
  for (const event of result.events) for (const g of event.gestures ?? []) {
    const place = attackLocation(c,event.bar,event.inBar), spread = Math.round(g.spread);
    if (g.kind === 'block' && g.extended) gestures.push(
      `${place} · Acorde extendido (${spread} ms). Prueba a apoyar las teclas juntas.`);
    else if (g.different) gestures.push(
      `${place} · Arpegio en sentido diferente. Prueba de ${g.expected === 'up' ? 'grave a agudo' : 'agudo a grave'}.`);
  }
  if (gestures.length) gestures.push('El gesto se comenta por separado de las alturas.');
  const ornaments = result.events.filter(e => e.ornament).length;
  if (ornaments) gestures.push(`${ornaments === 1 ? 'Adorno reconocido' : `${ornaments} adornos reconocidos`}. El ritmo se mide desde el inicio de la figura.`);
  const featureDetails = gestures.length > 3 ? [gestures[0],gestures[1],'Revisa los gestos por separado de las alturas.'] : gestures;
  return { scores, tempo, problems, featureDetails, shown: problems.slice(0, 4), more: Math.max(0, problems.length - 4), action, kind, focusBar, counts, advisory };
}

/** Study (free tempo): first-try accuracy and the bars that needed more than one try. */
export function studyFeedback(follower, q) {
  const bars = follower.barsWithErrors();
  const pct = Math.round(follower.firstTry * 100);
  return { firstTry: follower.firstTry, bars,
    text: `${pct} % de los ataques a la primera${bars.length ? ` · revisa ${bars.length === 1 ? 'el compás' : 'los compases'} ${bars.map((b) => barLabel(q.compiled, b)).join(', ')}` : ''}`,
    action: bars.length ? `Toca otra vez ${bars.length === 1 ? `el compás ${barLabel(q.compiled, bars[0])}` : `los compases ${bars.map((b) => barLabel(q.compiled, b)).join(', ')}`} mirando antes de tocar, y luego prueba la pieza a tempo.`
      : !follower.done ? 'Quedaron notas sin tocar. Repite la toma o elige una sección más corta.'
        : q.mode === 'study' ? 'Lectura limpia. Prueba ahora la lectura continua a tempo.' : '' };
}

/** A study read counts as independent success when almost every attack was right first time. */
export const STUDY_PASS = 0.9;

/**
 * Piece levels: a pass is already a strict, multi-part criterion on 15–60 attacks, so the level asks for consistency over
 * fewer, varied pieces rather than 20 answers: the last 8 pieces of the level (≥3 per item shown), ≥75 % passed.
 */
export const PIECE_RULE = { window: 8, accuracy: 0.75, minPerItem: 3, perItem: 0.6 };
export const PHRASE_RULE = { rhythmFeatures: true, window: 12, accuracy: 0.8, minPerItem: 3, perItem: 0.66 };

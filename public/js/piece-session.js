// Pure logic for multi-bar pieces in the trainer: scripts, statuses, localized feedback and the next action.
// No DOM. The scorer lives in performance.js and the notation in score.js.
import { pieceScript, spelled, keyName } from './score.js';
import { noteName } from './theory.js';

const click = (t, accent) => ({ t, notes: [accent ? 88 : 84], dur: 0.08, vel: accent ? 0.5 : 0.4 });

/** One bar of clicks (and optionally the subdivisions, softer) before the piece. */
export function countIn(barBeats, bpm, { subdivide = false, at = 0 } = {}) {
  const beat = 60 / bpm, events = [];
  for (let i = 0; i < barBeats; i++) {
    events.push(click(at + i * beat, i === 0));
    if (subdivide) events.push({ t: at + (i + 0.5) * beat, notes: [84], dur: 0.05, vel: 0.22 });
  }
  return events;
}

/**
 * What sounds before the player answers. Study: nothing. Reading at tempo: one bar of count-in, and the answer window
 * opens just before the downbeat (an early entry is valid). Ear-mode rhythm: count-in, model, and the player enters
 * when ready (the scorer is independent of the entry offset, so it never needs the click as a reference).
 */
export function pieceQuestionScript(q, { model = false, subdivide = false } = {}) {
  const c = q.compiled, beat = 60 / q.bpm;
  if (q.mode === 'study' && !model) return { events: [], endAt: 0, responseAt: 0 };
  const lead = countIn(c.barBeats, q.bpm, { subdivide });
  const audible = model || !q.visualOnly;
  if (!audible) return { events: lead, endAt: c.barBeats * beat, responseAt: (c.barBeats - 1) * beat + 0.12 };
  const offset = c.barBeats * beat;
  const notes = pieceScript(c, q.bpm).map((e) => ({ ...e, t: e.t + offset, notes: q.wildcard ? [60] : e.notes }));
  const end = offset + c.totalBeats * beat;
  return { events: [...lead, ...notes], endAt: end, responseAt: end };
}

/** One bar (or a few) as a stand-alone exercise, rebased to start at beat 0: the correction loop's material. */
export function barExtract(compiled, from, to = from) {
  const bb = compiled.barBeats, inRange = (e) => e.bar >= from && e.bar <= to;
  // Every cross-reference (perf → staff event, staff event → perf) is renumbered, not only the positions.
  const evMap = compiled.staves.map(() => new Map());
  const staves = compiled.staves.map((st, s) => ({ ...st, events: st.events.filter(inRange)
    .map((e, k) => { evMap[s].set(e.index ?? st.events.indexOf(e), k); return { ...e, index: k, bar: e.bar - from, beat: e.beat - from * bb }; }) }));
  const perfMap = new Map();
  const perf = compiled.perf.filter(inRange).map((e, i) => {
    perfMap.set(e.i, i);
    return { ...e, i, bar: e.bar - from, beat: e.beat - from * bb,
      ...(e.refs ? { refs: e.refs.map(([s, k]) => [s, evMap[s].get(k)]).filter(([, k]) => k !== undefined) } : {}) };
  });
  for (const st of staves) for (const e of st.events) {
    if (e.perf === undefined) continue;
    if (perfMap.has(e.perf)) e.perf = perfMap.get(e.perf); else delete e.perf;
  }
  // A tie that leaves the extract has nothing to land on: the excerpt ends with the note's written length.
  for (const st of staves) {
    const last = st.events.at(-1);
    if (last?.notes.some((n) => n.tieOut)) st.events[st.events.length - 1] = { ...last, notes: last.notes.map((n) => ({ ...n, tieOut: false })) };
  }
  return { ...compiled, bars: to - from + 1, totalBeats: (to - from + 1) * bb, perf, staves, fromBar: from };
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
  const beat = Math.floor(inBar + 1e-9), frac = Math.round((inBar - beat) * 4);
  return `pulso ${beat + 1}${frac === 2 ? ' y' : frac === 1 ? ' (1.ª semicorchea)' : frac === 3 ? ' (última semicorchea)' : ''}`;
}
const where = (bar, inBar) => `compás ${bar + 1}, ${beatLabel(inBar)}`;

/** Written names of an expected attack (as spelled in the score, so B♭ stays B♭). */
export function expectedNames(compiled, perfEvent, sys = 'es') {
  const notes = [];
  for (const [s, e] of perfEvent.refs ?? []) for (const n of compiled.staves[s].events[e].notes) if (!n.tieIn) notes.push(n);
  // Low to high, like the played notes, so «tocaste X-Y; está escrito Z-W» compares note by note.
  return notes.length ? notes.sort((a, b) => a.midi - b.midi).map((n) => `${spelled(n, sys)}${n.octave}`) : perfEvent.notes.map((m) => noteName(m, sys, true));
}

/**
 * Turn a scored performance into: three separate scores, up to four located problems (each one only once: an isolated
 * error never makes the rest of the bar wrong, because the scorer aligns instead of comparing positions), and one
 * concrete next action aimed at the worst bar.
 */
export function pieceFeedback(result, q, sys = 'es') {
  const c = q.compiled, bars = c.bars;
  const problems = [];
  for (const e of result.events) {
    const p = c.perf[e.i];
    if (e.status === 'missed') problems.push({ bar: e.bar, inBar: e.inBar, kind: 'missed',
      text: `${where(e.bar, e.inBar)}: falta ${q.wildcard ? 'un ataque' : expectedNames(c, p, sys).join('-')}` });
    else if (e.status === 'wrong' || e.status === 'partial') problems.push({ bar: e.bar, inBar: e.inBar, kind: 'pitch',
      text: `${where(e.bar, e.inBar)}: tocaste ${e.played.map((m) => noteName(m, sys, true)).join('-')}; está escrito ${expectedNames(c, p, sys).join('-')}` });
    else if (e.status === 'late' || e.status === 'early') problems.push({ bar: e.bar, inBar: e.inBar, kind: 'timing',
      text: `${where(e.bar, e.inBar)}: ${e.status === 'late' ? 'tarde' : 'pronto'} (${Math.abs(e.dev).toFixed(2)} pulsos)` });
  }
  for (const x of result.extras) problems.push({ bar: x.bar ?? 0, inBar: ((x.beat ?? 1) - 1), kind: 'extra',
    text: x.bar === null ? 'ataques sin relación con la partitura' : `${where(x.bar, x.beat - 1)}: ${q.wildcard ? 'ataque de más' : `tecla de más (${x.notes.map((m) => noteName(m, sys, true)).join('-')})`}` });
  problems.sort((a, b) => a.bar - b.bar || a.inBar - b.inBar);
  const counts = problems.reduce((m, p) => ({ ...m, [p.kind]: (m[p.kind] ?? 0) + 1 }), {});
  const scores = [
    ...(q.wildcard ? [] : [{ id: 'pitch', label: 'Alturas', value: result.pitchScore }]),
    { id: 'rhythm', label: 'Ritmo', value: result.rhythmScore },
    { id: 'continuity', label: 'Continuidad', value: result.continuity },
  ];
  const played = result.bpmPlayed ? Math.round(result.bpmPlayed) : null;
  const tempo = played === null ? 'tempo sin medir (muy pocos ataques)'
    : `${played} pulsos/min (pedido ${q.bpm})${result.tempoOk ? '' : result.tempoRatio < 1 ? ' · más lento de lo pedido' : ' · más rápido de lo pedido'}`;
  const focusBar = result.worstBar !== null && result.worstBar < bars ? result.worstBar : null;
  let action, kind;
  const nothing = !result.events.some((e) => e.status !== 'missed');
  if (nothing) { kind = 'listen'; action = 'No se reconoció la pieza. Escucha la entrada, cuenta un compás y empieza en el primer pulso.'; }
  else if (result.stops) {
    kind = 'slower';
    action = `Te detuviste ${result.stops === 1 ? 'una vez' : `${result.stops} veces`}. Repite a ${Math.max(40, q.bpm - 12)} pulsos/min y sigue adelante aunque falles una nota: la continuidad se entrena así.`;
  } else if (!result.tempoOk && played !== null) {
    kind = 'tempo';
    action = `Escucha otra vez la entrada y cuenta un compás entero antes de empezar; mantén ${q.bpm} pulsos/min.`;
  } else if (focusBar !== null && (counts.timing ?? 0) + (counts.extra ?? 0) + (q.wildcard ? counts.missed ?? 0 : 0) >= (counts.pitch ?? 0) + (q.wildcard ? 0 : counts.missed ?? 0)) {
    kind = 'bar';
    action = `Repite el compás ${focusBar + 1} contando la subdivisión en voz alta («1 y 2 y…») y después toda la frase.`;
  } else if (focusBar !== null) {
    kind = 'bar';
    action = `Practica el compás ${focusBar + 1} a tempo libre${c.fifths ? ` (armadura de ${keyName(c.key)})` : ''} y vuelve a tocar la frase entera.`;
  } else { kind = 'next'; action = result.pass ? 'Sigue con una pieza nueva.' : 'Repite la frase entera una vez más.'; }
  return { scores, tempo, problems, shown: problems.slice(0, 4), more: Math.max(0, problems.length - 4), action, kind, focusBar, counts };
}

/** Study (free tempo): first-try accuracy and the bars that needed more than one try. */
export function studyFeedback(follower, q) {
  const bars = follower.barsWithErrors();
  const pct = Math.round(follower.firstTry * 100);
  return { firstTry: follower.firstTry, bars,
    text: `${pct} % de los ataques a la primera${bars.length ? ` · revisa ${bars.length === 1 ? 'el compás' : 'los compases'} ${bars.map((b) => b + 1).join(', ')}` : ''}`,
    action: bars.length ? `Toca otra vez ${bars.length === 1 ? `el compás ${bars[0] + 1}` : `los compases ${bars.map((b) => b + 1).join(', ')}`} mirando antes de tocar, y luego prueba la pieza a tempo.`
      : q.mode === 'study' ? 'Lectura limpia. Prueba ahora la lectura continua a tempo.' : '' };
}

/** A study read counts as independent success when almost every attack was right first time. */
export const STUDY_PASS = 0.9;

/**
 * Piece levels: a pass is already a strict, multi-part criterion on 15–60 attacks, so the level asks for consistency over
 * fewer, varied pieces rather than 20 answers: the last 8 pieces of the level (≥3 per item shown), ≥75 % passed.
 */
export const PIECE_RULE = { window: 8, accuracy: 0.75, minPerItem: 3, perItem: 0.6 };
export const PHRASE_RULE = { window: 12, accuracy: 0.8, minPerItem: 3, perItem: 0.66 };

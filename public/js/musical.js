import { naturalMidi, staffPosition } from './notation.js';
import { noteName } from './theory.js';

const TREBLE = [28, 32, 35, 29, 30, 31, 33, 34, 36, 37, 38, 39, 40, 41, 42];
const BASS = [28, 24, 21, 27, 26, 25, 23, 22, 20, 19, 18, 17, 16, 15, 14];
const clefOf = (item) => item < 15 ? 'treble' : 'bass';
const indexOf = (item) => (item < 15 ? TREBLE : BASS)[item % 15];
const readingNote = (item) => naturalMidi(indexOf(item));
const ids = (n) => [...Array.from({ length: n }, (_, i) => i), ...Array.from({ length: n }, (_, i) => i + 15)];
const event = (t, note, dur, vel = 0.75) => ({ t, notes: [note], dur, vel });

export const reading = {
  id: 'reading', title: 'Partitura y piano', inputMode: 'sequence', visualOnly: true,
  subtitle: 'Aprende referencias en claves de sol y fa, lee por pasos y saltos y toca frases nuevas. Sin oír la respuesta antes.',
  levels: [{ items: ids(3) }, { items: ids(11) }, { items: ids(15) }, { items: ids(15) }],
  itemLabel(item, sys = 'es') { return `${item < 15 ? 'Sol' : 'Fa'} · ${noteName(readingNote(item), sys, true)}`; },
  levelLabel(level) { return ['Tres referencias por clave', 'Líneas y espacios', 'Líneas adicionales', 'Frases de tres notas'][level]; },
  itemsFor(settings, level) {
    return this.levels[level].items.filter((it) => settings.readingClef === 'mixed' || clefOf(it) === settings.readingClef);
  },
  newQuestion(ctx) {
    const item = ctx.pick(ctx.items), index = indexOf(item), clef = clefOf(item);
    let indices = [index];
    if (ctx.state.level === 3) {
      const patterns = [[0, 1, 2], [0, -1, -2], [0, 2, 1], [0, -2, -1], [0, 0, 1], [0, 1, -1]];
      const lo = clef === 'treble' ? 28 : 14, hi = clef === 'treble' ? 42 : 28;
      const valid = patterns.filter((p) => p.every((d) => index + d >= lo && index + d <= hi));
      indices = valid[Math.floor(ctx.rand() * valid.length)].map((d) => index + d);
    }
    const targets = indices.map(naturalMidi);
    return { item, clef, targets, target: targets[0], visualOnly: true, variant: targets.join(',') };
  },
  lessonQuestion(item) { return { item, clef: clefOf(item), targets: [readingNote(item)], target: readingNote(item) }; },
  lessonText(q, sys) {
    const anchor = q.clef === 'treble' ? 67 : 53;
    return `${noteName(q.target, sys, true)}: ${staffPosition(q.target, q.clef)}. La clave señala ${noteName(anchor, sys, true)} en la ${q.clef === 'treble' ? 'segunda' : 'cuarta'} línea. Un paso entre línea y espacio es una nota natural; un salto entre líneas o espacios salta una nota. Busca la tecla y tócala: no necesitas mantener una posición fija de la mano.`;
  },
  evaluate(q, notes) {
    const errorPosition = q.targets.findIndex((n, i) => notes[i] !== n);
    return { ok: notes.length === q.targets.length && errorPosition === -1, answer: q.item, errorPosition };
  },
  questionScript() { return { events: [], targetAt: 0 }; },
  correctionScript(q) { return { events: q.targets.map((n, i) => event(i * 0.7, n, 0.55)), endAt: q.targets.length * 0.7 }; },
  introScript(item) { return [event(0, readingNote(item), 1.2)]; },
  resolutionScript() { return []; },
  describe(q, sys) { return q.targets.map((n) => noteName(n, sys, true)).join(' → '); },
  answerText(q, notes, sys) {
    const i = q.targets.findIndex((n, j) => notes[j] !== n);
    return i < 0 ? 'La frase tiene otra longitud' : `Nota ${i + 1}: tocaste ${noteName(notes[i], sys, true)}; lee ${staffPosition(q.targets[i], q.clef)}. Se exige también la octava.`;
  },
  contextText(q) { return `Clave de ${q.clef === 'treble' ? 'sol' : 'fa'} · alturas exactas · ritmo libre`; },
  prompt: 'Lee y toca, una nota cada vez',
  hasContext: false,
};

const RHYTHM_NAMES = ['Pulso regular', 'Notas de dos pulsos', 'Dos corcheas', 'Dos pares de corcheas', 'Huecos entre ataques', 'Negra con puntillo'];
const cellsFrom = (durations, rests = []) => {
  let at = 0;
  return durations.map((dur, i) => { const cell = { at, dur, rest: rests.includes(i) }; at += dur; return cell; });
};
export function rhythmQuestion(item, settings, rand = Math.random) {
  let cells;
  const slot = Math.floor(rand() * 4);
  if (item === 0) cells = cellsFrom([1, 1, 1, 1]);
  else if (item === 1) cells = cellsFrom(slot % 2 ? [1, 1, 2] : [2, 1, 1]);
  else if (item === 2 || item === 3) {
    const pairs = item === 2 ? [slot] : [slot, (slot + 2) % 4];
    cells = cellsFrom(Array.from({ length: 4 }, (_, i) => pairs.includes(i) ? [0.5, 0.5] : [1]).flat());
  } else if (item === 4) cells = cellsFrom([1, 1, 1, 1], [slot % 2 + 1]);
  else if (item === 5) cells = cellsFrom(slot % 2 ? [1, 1, 1.5, 0.5] : [1.5, 0.5, 1, 1]);
  else throw new Error('Patrón rítmico desconocido');
  const onsets = cells.filter((c) => !c.rest).map((c) => c.at);
  return { item, cells, onsets, beatMs: 60000 / settings.rhythmBpm, bpm: settings.rhythmBpm,
    visualOnly: settings.rhythmMode === 'read', target: 60, targets: onsets.map(() => 60),
    variant: cells.map((c) => `${c.dur}${c.rest ? 'r' : ''}`).join(',') };
}

/** Constant transport latency disappears; tempo and normalized interval errors remain separate. */
export function evaluateRhythm(q, times) {
  const base = { count: times.length, expected: q.onsets.length, tempoRatio: 0, maxBeatError: 0, issue: 'invalid' };
  if (!times.every(Number.isFinite) || times.some((t, i) => i && t <= times[i - 1])) return { ok: false, answer: q.item, timing: base };
  if (times.length !== q.onsets.length) return { ok: false, answer: q.item, timing: { ...base, issue: 'count' } };
  const elapsed = times.map((t) => t - times[0]), denominator = q.onsets.reduce((sum, b) => sum + b * b, 0);
  const beat = q.onsets.reduce((sum, b, i) => sum + b * elapsed[i], 0) / denominator;
  if (!(beat > 0)) return { ok: false, answer: q.item, timing: base };
  const errors = elapsed.slice(1).map((t, i) => Math.abs((t - elapsed[i]) / beat - (q.onsets[i + 1] - q.onsets[i])));
  const maxBeatError = Math.max(...errors), tempoRatio = beat / q.beatMs;
  const tolerance = Math.max(0.16, 40 / beat);
  const issue = tempoRatio < 0.88 - 1e-9 || tempoRatio > 1.12 + 1e-9 ? 'tempo' : maxBeatError > tolerance ? 'spacing' : 'none';
  const error = errors.findIndex((e) => e > tolerance);
  return { ok: issue === 'none', answer: q.item, errorPosition: error < 0 ? null : error + 1,
    timing: { ...base, tempoRatio, maxBeatError, issue } };
}

export const rhythm = {
  id: 'rhythm', title: 'Pulso y ritmo', inputMode: 'rhythm', listenWhole: true,
  subtitle: 'Escucha o lee un compás y reprodúcelo en cualquier tecla. Aprende pulso, subdivisiones y puntillos con comentarios precisos.',
  levels: [{ items: [0] }, { items: [0, 1, 2] }, { items: [0, 1, 2, 3, 4] }, { items: [0, 1, 2, 3, 4, 5] }],
  itemLabel: (item) => RHYTHM_NAMES[item] ?? 'Ritmo',
  levelLabel: (level) => ['Pulso de cuatro tiempos', 'Blancas y corcheas', 'Subdivisiones y huecos', 'Puntillos'][level],
  newQuestion(ctx) { return rhythmQuestion(ctx.pick(ctx.items), ctx.settings, ctx.rand); },
  lessonQuestion(item, settings) { return rhythmQuestion(item, settings, () => 0.1); },
  lessonText() { return 'Cuenta «1, 2, 3, 4» y divide cada pulso en «número-y» para las corcheas. Una blanca dura dos pulsos y la negra con puntillo uno y medio. Tras cuatro pulsos de entrada, escucha el modelo y prueba en cualquier tecla. Se comprueban ataques, no duración de la tecla ni pedal. La presentación no puntúa.'; },
  questionScript(q, { model = false } = {}) {
    const beat = q.beatMs / 1000;
    const count = Array.from({ length: 4 }, (_, i) => event(i * beat, i ? 84 : 88, 0.1, 0.45));
    const audible = !q.visualOnly || model;
    return { events: [...count, ...(audible ? q.cells.filter((c) => !c.rest).map((c) => event((4 + c.at) * beat, 60, c.dur * beat * 0.75)) : [])],
      targetAt: 4 * beat, endAt: (audible ? 8 : 4) * beat,
      // Open after the last count-in click, not at the downbeat: a slightly early entry is valid.
      responseAt: audible ? 8 * beat : 3 * beat + 0.12 };
  },
  correctionScript(q) { return this.questionScript(q, { model: true }); },
  introScript(item, ctx) { return this.correctionScript(rhythmQuestion(item, ctx.settings, () => 0.1)).events; },
  evaluate: evaluateRhythm,
  resolutionScript() { return []; },
  describe(q) { return `${RHYTHM_NAMES[q.item]} · ${q.bpm} pulsos/min · ${q.onsets.length} ataques`; },
  answerText(q, times) {
    const { timing: t } = evaluateRhythm(q, times);
    if (t.issue === 'count') return `Tocaste ${times.length} ataques; el modelo tiene ${q.onsets.length}. Cuenta también los huecos.`;
    if (t.issue === 'tempo') return `El pulso fue ${t.tempoRatio > 1 ? 'más lento' : 'más rápido'} que ${q.bpm}/min. Mantén el tempo de entrada (margen del 12 %).`;
    if (t.issue === 'spacing') return `Una separación entre ataques se desvió ${t.maxBeatError.toFixed(2)} pulsos. Cuenta las subdivisiones, no aceleres para compensar.`;
    return 'Tiempos no válidos. Repite una tecla cada vez.';
  },
  contextText(q) { return `4/4 · ${q.bpm} pulsos/min · ${q.visualOnly ? 'leer' : 'escuchar'} · entra cuando quieras`; },
  prompt: 'Repite el compás en cualquier tecla; empieza cuando quieras',
  hasContext: false,
};

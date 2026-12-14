import { naturalMidi, staffPosition } from './notation.js';
import { noteName } from './theory.js';
import { readingPiece, rhythmPiece, LEVEL_SPECS, pieceVariant, variantSeed } from './pieces.js';
import { keyName, compilePiece } from './score.js';
import { PIECE_RULE, PHRASE_RULE } from './piece-session.js';
import { DELAYED_GAP, masteryStatus } from './progress.js';
import { dueMaterial } from './learning-evidence.js';
import { withinTempo } from './performance.js';
import { rhythmOpportunities } from './rhythm-evidence.js';

const TREBLE = [28, 32, 35, 29, 30, 31, 33, 34, 36, 37, 38, 39, 40, 41, 42];
const BASS = [28, 24, 21, 27, 26, 25, 23, 22, 20, 19, 18, 17, 16, 15, 14];
const clefOf = (item) => item === 100 ? 'treble' : item === 101 ? 'bass' : item === 102 ? 'grand' : item < 15 ? 'treble' : 'bass';
const indexOf = (item) => (item < 15 ? TREBLE : BASS)[item % 15];
const readingNote = (item) => naturalMidi(indexOf(item));
const ids = (n) => [...Array.from({ length: n }, (_, i) => i), ...Array.from({ length: n }, (_, i) => i + 15)];
const event = (t, note, dur, vel = 0.75) => ({ t, notes: [note], dur, vel });
const PIECE_LABELS = { 100: 'Fragmento · clave de sol', 101: 'Fragmento · clave de fa', 102: 'Dos manos' };

/**
 * Seed for a new piece. Once per session, a piece played without help at least DELAYED_GAP ago (and only once) comes
 * back unchanged: the same material on another day is the retention check; every other piece is new (transfer).
 */
export function pieceSeed(ctx, item, kind = 'reading') {
  const now = ctx.now ?? Date.now();
  if (ctx.session && !ctx.session.delayedUsed && ctx.scope) {
    // Only variants of the current generator revision: an older seed now builds a different piece.
    const trials = (ctx.state.trials ?? []).filter((r) => r.item === item && r.scope === ctx.scope && variantSeed(kind, r.variant) !== null);
    const byVariant = new Map();
    for (const r of trials) byVariant.set(r.variant, [...(byVariant.get(r.variant) ?? []), r]);
    const due = [...byVariant.entries()].filter(([, rs]) => {
      const success = rs.findLast((t) => !t.assisted && t.ok && !t.legacy);
      if (!success) return false;
      if (ctx.ledger) return dueMaterial(ctx.ledger, success.trace, ctx.session.id, now);
      return rs.length === 1 && now-success.at >= DELAYED_GAP;
    }).sort((a,b) => a[1].at(-1).at - b[1].at(-1).at)[0];
    if (due) { ctx.session.delayedUsed = true; return { seed: variantSeed(kind, due[0]), delayed: true }; }
  }
  return { seed: 1 + Math.floor(ctx.rand() * 2 ** 31), delayed: false };
}

const pieceIntro = {
  4: 'Fragmentos de cuatro compases en Do, Sol o Fa mayor, en una clave. Antes de tocar, mira 10 segundos: la armadura, el compás, dónde empieza y si hay saltos. Después toca sin detenerte: una nota equivocada se marca sola y no arrastra al resto.',
  5: 'Ahora hay tonalidades menores y con más alteraciones, puntillos, silencios y alguna ligadura. Recuerda que la alteración vale todo el compás. En la lectura a tempo se puntúan por separado alturas, ritmo y continuidad.',
  6: 'Doble pentagrama: la mano derecha lee la melodía en clave de sol y la izquierda notas largas o intervalos en clave de fa. Lee primero el bajo de cada compás: sostiene la armonía. Si cuesta, practica a tempo libre o por manos.',
  7: 'Fragmentos de ocho compases a dos manos, con la izquierda en movimiento. Mira la forma (qué compases se parecen) antes de empezar y mantén el pulso aunque falles.',
};

export const reading = {
  id: 'reading', title: 'Partitura y piano', inputMode: 'sequence', visualOnly: true,
  subtitle: 'De las notas de referencia a fragmentos de varios compases con armaduras y dos manos. Estudio a tempo libre o lectura continua a tempo.',
  levels: [{ items: ids(3) }, { items: ids(11) }, { items: ids(15) }, { items: ids(15) },
    { items: [100, 101], piece: true }, { items: [100, 101], piece: true }, { items: [102], piece: true }, { items: [102], piece: true }],
  itemLabel(item, sys = 'es') { return PIECE_LABELS[item] ?? `${item < 15 ? 'Sol' : 'Fa'} · ${noteName(readingNote(item), sys, true)}`; },
  levelLabel(level) {
    return ['Tres referencias por clave', 'Líneas y espacios', 'Líneas adicionales', 'Frases de tres notas', 'Fragmentos de cuatro compases',
      'Tonalidades, alteraciones y puntillos', 'Doble pentagrama', 'Ocho compases a dos manos'][level];
  },
  levelDetail(level) {
    const spec = LEVEL_SPECS[level];
    if (!spec) return level < 3 ? 'Notas sueltas: busca la tecla sin prisa.' : 'Tres notas por pasos y saltos.';
    return `${spec.bars} compases · ${spec.keys.map(keyName).slice(0, 4).join(', ')}${spec.keys.length > 4 ? '…' : ''} · ${spec.hands === 2 ? 'dos manos' : 'una mano'}`;
  },
  masteryRule(level) { return this.levels[level].piece ? PIECE_RULE : undefined; },
  itemsFor(settings, level) {
    return this.levels[level].items.filter((it) => it === 102 || settings.readingClef === 'mixed' || clefOf(it) === settings.readingClef);
  },
  newQuestion(ctx) {
    const item = ctx.pick(ctx.items), index = indexOf(item), clef = clefOf(item);
    const level = ctx.state.level;
    if (this.levels[level].piece) {
      const { seed, delayed } = pieceSeed(ctx, item);
      const { compiled } = readingPiece(level, item, seed);
      return { item, piece: true, compiled, seed, delayed, variant: pieceVariant('reading', seed), mode: ctx.settings.readingMode,
        bpm: ctx.settings.readingBpm, visualOnly: true, wildcard: false, clef };
    }
    let indices = [index];
    if (level === 3) {
      const patterns = [[0, 1, 2], [0, -1, -2], [0, 2, 1], [0, -2, -1], [0, 0, 1], [0, 1, -1]];
      const lo = clef === 'treble' ? 28 : 14, hi = clef === 'treble' ? 42 : 28;
      const valid = patterns.filter((p) => p.every((d) => index + d >= lo && index + d <= hi));
      indices = valid[Math.floor(ctx.rand() * valid.length)].map((d) => index + d);
    }
    const targets = indices.map(naturalMidi);
    return { item, clef, targets, target: targets[0], visualOnly: true, variant: targets.join(',') };
  },
  pieceIntro(item, level) {
    const { compiled } = readingPiece(level, item, 7);
    return { text: pieceIntro[level], compiled };
  },
  lessonQuestion(item) { return item >= 100 ? null : { item, clef: clefOf(item), targets: [readingNote(item)], target: readingNote(item) }; },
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

const RHYTHM_NAMES = ['Pulso regular', 'Notas de dos pulsos', 'Dos corcheas', 'Dos pares de corcheas', 'Huecos entre ataques', 'Negra con puntillo',
  'Frase con silencios', 'Silencios de corchea', 'Síncopas y ligaduras', 'Semicorcheas', 'Frase de cuatro compases'];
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
  const base = { count: times.length, expected: q.onsets.length, tempoRatio: null, basis: 'bpm', maxBeatError: 0, issue: 'invalid' };
  if (!times.every(Number.isFinite) || times.some((t, i) => i && t <= times[i - 1])) return { ok: false, answer: q.item, timing: base };
  if (times.length !== q.onsets.length) return { ok: false, answer: q.item, timing: { ...base, issue: 'count' } };
  const elapsed = times.map((t) => t - times[0]), denominator = q.onsets.reduce((sum, b) => sum + b * b, 0);
  const beat = q.onsets.reduce((sum, b, i) => sum + b * elapsed[i], 0) / denominator;
  if (!(beat > 0) || !Number.isFinite(beat)) return { ok: false, answer: q.item, timing: base };
  const errors = elapsed.slice(1).map((t, i) => Math.abs((t - elapsed[i]) / beat - (q.onsets[i + 1] - q.onsets[i])));
  const maxBeatError = Math.max(...errors), tempoRatio = q.beatMs / beat;
  const tolerance = Math.max(0.16, 40 / beat);
  const issue = !withinTempo(tempoRatio) ? 'tempo' : maxBeatError > tolerance ? 'spacing' : 'none';
  const error = errors.findIndex((e) => e > tolerance);
  return { ok: issue === 'none', answer: q.item, errorPosition: error < 0 ? null : error + 1,
    timing: { ...base, tempoRatio, maxBeatError, issue } };
}

// Lessons are deliberate demonstrations. A review item or a random seed can omit the new figure.
const silenceBar = 'C4q rq C4e C4e C4q';
const tiedBar = 'C4e C4e~ C4e C4e C4q C4q';
const sixteenthsBar = 'C4s C4s C4s C4s C4q C4e C4e C4q';
const phraseLessons = [
  [`${silenceBar} | C4q C4q C4h`,
    'Cuenta en voz baja «1 y 2 y 3 y 4 y». En el segundo pulso no toques. Entra en el tercero y toca también su segunda mitad.'],
  [`${tiedBar} | C4e C4q C4e C4h`,
    'Entra en la segunda mitad del primer pulso y deja sonar la nota ligada hasta la mitad del segundo. Cuenta el dos sin volver a tocar. Escucha cómo la negra del segundo compás produce la misma síncopa.'],
  [`${sixteenthsBar} | C4e C4s C4s C4q C4h`,
    'Toca las cuatro semicorcheas iniciales sobre un solo pulso. Cuenta «1 e y a». En el segundo compás escucha dónde se unen una corchea y dos semicorcheas.'],
  [`${silenceBar} | ${tiedBar} | ${sixteenthsBar} | C4q C4q C4h`,
    'Mantén cuatro compases seguidos. Primero el silencio, después la ligadura, luego las semicorcheas y al final un cierre. Si te pierdes, sigue contando y vuelve al comienzo del compás siguiente.'],
];

export const rhythm = {
  id: 'rhythm', title: 'Pulso y ritmo', inputMode: 'rhythm', listenWhole: true,
  subtitle: 'Escucha o lee un compás y reprodúcelo en cualquier tecla. Aprende pulso, subdivisiones y puntillos con comentarios precisos.',
  levels: [{ items: [0] }, { items: [0, 1, 2] }, { items: [0, 1, 2, 3, 4] }, { items: [0, 1, 2, 3, 4, 5] },
    { items: [6, 7], piece: true }, { items: [6, 7, 8], piece: true }, { items: [7, 8, 9], piece: true }, { items: [8, 9, 10], piece: true }],
  itemLabel: (item) => RHYTHM_NAMES[item] ?? 'Ritmo',
  levelLabel: (level) => ['Pulso de cuatro tiempos', 'Blancas y corcheas', 'Subdivisiones y huecos', 'Puntillos',
    'Frases con silencios', 'Síncopas y ligaduras', 'Semicorcheas', 'Frases de cuatro compases'][level],
  levelDetail: (level) => level < 4 ? 'Un compás de 4/4.' : `${level === 7 ? 'Cuatro' : 'Dos'} compases · se puntúan ataques, colocación y tempo por separado`,
  masteryRule(level) { return this.levels[level].piece ? PHRASE_RULE : undefined; },
  newQuestion(ctx) {
    const item = ctx.pick(ctx.items);
    if (!this.levels[ctx.state.level].piece) return rhythmQuestion(item, ctx.settings, ctx.rand);
    const draw = pieceSeed(ctx, item, 'rhythm');
    const delayed = draw.delayed;
    let seed = draw.seed, { compiled } = rhythmPiece(item, seed);
    // Keep scheduled replays exact. After one window, prefer a missing figure on the next draw of its own item.
    if (!delayed && ctx.scope && ctx.state.trials?.length >= PHRASE_RULE.window && !ctx.session?.placement) {
      const ms = masteryStatus(ctx.state, ctx.items, ctx.scope, PHRASE_RULE);
      const gap = ms.features.find((g) => g.item === item && !g.ready);
      if (ms.answered === ms.needed && gap) {
        for (let n = 0; n < 8 && !rhythmOpportunities(compiled).some((o) => o.kind === gap.kind); n++) {
          seed = 1 + Math.floor(ctx.rand() * 2 ** 31);
          compiled = rhythmPiece(item, seed).compiled;
        }
      }
    }
    const opportunities = rhythmOpportunities(compiled);
    const focus = item === 8 ? (opportunities.some(o=>o.kind==='tie') ? 'síncopa con ligadura' : 'síncopa sin ligadura') : RHYTHM_NAMES[item];
    return { item, piece: true, compiled, seed, delayed, focus, variant: pieceVariant('rhythm', seed), mode: 'tempo', bpm: ctx.settings.rhythmBpm,
      visualOnly: ctx.settings.rhythmMode === 'read', wildcard: true, target: 60 };
  },
  pieceIntro(_item, level) {
    const [voice, text] = phraseLessons[level - 4];
    const compiled = compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'rhythm', hand: 'any', voice }] });
    return { compiled, text };
  },
  lessonQuestion(item, settings) { return item >= 6 ? null : rhythmQuestion(item, settings, () => 0.1); },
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
    if (t.issue === 'tempo') return `El pulso fue ${t.tempoRatio < 1 ? 'más lento' : 'más rápido'} que ${q.bpm}/min. Mantén el tempo de entrada (margen del 12 %).`;
    if (t.issue === 'spacing') return `Una separación entre ataques se desvió ${t.maxBeatError.toFixed(2)} pulsos. Cuenta las subdivisiones, no aceleres para compensar.`;
    return 'Tiempos no válidos. Repite una tecla cada vez.';
  },
  contextText(q) { return `4/4 · ${q.bpm} pulsos/min · ${q.visualOnly ? 'leer' : 'escuchar'} · entra cuando quieras`; },
  prompt: 'Repite el compás en cualquier tecla; empieza cuando quieras',
  hasContext: false,
};

// Exercise definitions. Each exercise is pure logic + a playback "script" (list of timed events).
// Interface (so future exercises — intervals, chords, melodies — plug in the same way):
//   id, title, subtitle, levels[{items, label}], itemLabel(item, sys)
//   newQuestion(ctx) -> question;  evaluate(q, midi) -> {ok, answer}
//   questionScript(q, {withContext}) / contextScript(q) / resolutionScript(q) / introScript(item, ctx)
//   targetsFor(q) -> MIDI notes to highlight when revealing
import { pc, pcName, DEGREES, cadence, resolution, noteName } from './theory.js';

const ev = (t, notes, dur, vel = 1) => ({ t, notes: [].concat(notes), dur, vel });

// ───────────────────────── Functional (scale degree in a key) ─────────────────────────
const FUNC_ORDER = [[0, 7], [4], [5], [2], [9], [11], [10], [3], [8], [6], [1]];
const cumulative = (order) => order.map((_, i) => order.slice(0, i + 1).flat());

export const TONICS = { C: 60, 'D♭': 61, D: 62, 'E♭': 63, E: 64, F: 65, 'F♯': 66, G: 55, 'A♭': 56, A: 57, 'B♭': 58, B: 59 };

export const functional = {
  id: 'functional',
  title: 'Notas en una tonalidad',
  subtitle: 'Oye una cadencia, identifica el grado de la nota y tócala. Desarrolla el oído relativo, el más útil para tocar.',
  levels: cumulative(FUNC_ORDER).map((items) => ({ items })),
  itemLabel: (item) => DEGREES[item],
  levelLabel(level, sys = 'es') {
    const add = FUNC_ORDER[level];
    if (level === 0) return 'Grados 1 y 5';
    return `+ grado ${add.map((x) => DEGREES[x]).join(', ')}`;
  },
  /** ctx: {state, items, pick(items), settings, rand, session} */
  newQuestion(ctx) {
    const { settings, session, rand } = ctx;
    // key: fixed, or random and changing every N questions (new cadence then)
    if (!session.tonic || (settings.keyMode === 'random' && session.sinceKeyChange >= settings.keyChangeEvery)) {
      const keys = Object.keys(TONICS);
      const prev = session.tonic;
      do { session.key = settings.keyMode === 'random' ? keys[Math.floor(rand() * keys.length)] : settings.fixedKey; }
      while (settings.keyMode === 'random' && TONICS[session.key] === prev && keys.length > 1);
      session.tonic = TONICS[session.key];
      session.sinceKeyChange = 0;
      session.keyChanged = true;
    } else session.keyChanged = false;
    session.sinceKeyChange++;
    const item = ctx.pick(ctx.items);
    // octave placement: narrow = the octave above the tonic; wide = from tonic-12 to tonic+23
    const octaves = settings.range === 'wide' ? [-12, 0, 12] : [0];
    const target = session.tonic + item + octaves[Math.floor(rand() * octaves.length)];
    return { item, target, tonic: session.tonic, key: session.key, keyChanged: session.keyChanged };
  },
  evaluate(q, midi) {
    const answer = pc(midi - q.tonic);
    return { ok: answer === q.item, answer, exactOctave: midi === q.target };
  },
  contextScript(q) {
    return cadence(q.tonic).map((ch, i) => ev(i * 0.62, ch, i === 3 ? 1.0 : 0.6, 0.55));
  },
  questionScript(q, { withContext }) {
    const pre = withContext ? this.contextScript(q) : [];
    const t0 = withContext ? 2.9 : 0;
    return { events: [...pre, ev(t0, q.target, 1.6, 1)], targetAt: t0 };
  },
  resolutionScript(q) {
    const path = resolution(q.target, q.tonic);
    return path.map((n, i) => ev(i * 0.38, n, i === path.length - 1 ? 1.1 : 0.4, 0.8));
  },
  introScript(item, ctx) {
    const t = TONICS[ctx.settings.fixedKey] ?? 60;
    const q = { tonic: t, target: t + item };
    return [...this.contextScript(q), ev(2.9, q.target, 1.0), ev(4.2, q.target, 1.0),
      ...this.resolutionScript(q).map((e) => ({ ...e, t: e.t + 5.4 }))];
  },
  describe(q, sys) { return `${DEGREES[q.item]} · ${noteName(q.target, sys)}`; },
  answerText(q, midi, sys) { return `${DEGREES[pc(midi - q.tonic)]} (${noteName(midi, sys)})`; },
  contextText(q, sys) { return `Tonalidad: ${pcName(q.tonic, sys)} mayor`; },
  hasContext: true,
};

// ───────────────────────── Absolute pitch (note name, no reference) ─────────────────────────
// Start with maximally distant pitch classes (easy to tell apart), then fill in.
const ABS_ORDER = [[0, 6], [9], [3], [4], [10], [7], [1], [2], [8], [5], [11]];

export const absolute = {
  id: 'absolute',
  title: 'Nota absoluta',
  subtitle: 'Sin referencia: reconoce cada nota por su "color". Empieza con dos notas y añade otra cuando domines las anteriores.',
  levels: cumulative(ABS_ORDER).map((items) => ({ items })),
  itemLabel: (item, sys = 'es') => pcName(item, sys),
  levelLabel(level, sys = 'es') {
    if (level === 0) return `${pcName(0, sys)} y ${pcName(6, sys)}`;
    return `+ ${ABS_ORDER[level].map((x) => pcName(x, sys)).join(', ')}`;
  },
  newQuestion(ctx) {
    const { settings, rand } = ctx;
    const item = ctx.pick(ctx.items);
    const [lo, hi] = settings.range === 'wide' ? [2, 6] : [3, 5]; // octaves
    const oct = lo + Math.floor(rand() * (hi - lo + 1));
    return { item, target: 12 * (oct + 1) + item };
  },
  evaluate(q, midi) {
    const answer = pc(midi);
    return { ok: answer === q.item, answer, exactOctave: midi === q.target };
  },
  contextScript() { return []; },
  questionScript(q) { return { events: [ev(0, q.target, 1.8, 1)], targetAt: 0 }; },
  resolutionScript() { return []; },
  introScript(item) {
    return [48, 60, 72].map((b, i) => ev(i * 1.3, b + item, 1.1));
  },
  /** Short random chromatic flourish that "washes out" the previous pitch (limits relative-pitch cues). */
  washScript(rand) {
    return Array.from({ length: 6 }, (_, i) => ev(i * 0.07, 50 + Math.floor(rand() * 30), 0.25, 0.35));
  },
  describe(q, sys) { return noteName(q.target, sys); },
  answerText(q, midi, sys) { return noteName(midi, sys); },
  contextText() { return ''; },
  hasContext: false,
};

export const EXERCISES = { functional, absolute };

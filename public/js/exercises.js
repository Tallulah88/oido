// Exercise definitions. Each exercise is pure logic + a playback "script" (list of timed events).
// Interface (so future exercises — intervals, chords, melodies — plug in the same way):
//   id, title, subtitle, levels[{items, label}], itemLabel(item, sys)
//   newQuestion(ctx) -> question;  evaluate(q, midi) -> {ok, answer}
//   questionScript(q, {withContext}) / contextScript(q) / resolutionScript(q) / introScript(item, ctx)
//   targetsFor(q) -> MIDI notes to highlight when revealing
import { pc, pcName, DEGREES, cadence, resolution, noteName, MAJOR } from './theory.js';
import { reading, rhythm } from './musical.js';
import { apply } from './apply.js';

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
      const available = keys.filter((k) => TONICS[k] !== prev);
      session.key = settings.keyMode === 'random' ? available[Math.floor(rand() * available.length)] : settings.fixedKey;
      session.tonic = TONICS[session.key];
      session.sinceKeyChange = 0;
      session.keyChanged = true;
    } else session.keyChanged = false;
    session.sinceKeyChange++;
    const item = ctx.pick(ctx.items);
    // octave placement: narrow = the octave above the tonic; wide = from tonic-12 to tonic+23
    const octaves = settings.range === 'wide' ? [-12, 0, 12] : [0];
    const target = session.tonic + item + octaves[Math.floor(rand() * octaves.length)];
    return { item, target, tonic: session.tonic, key: session.key, keyChanged: session.keyChanged, exact: !!settings.exactOctave,
      variant: settings.range === 'wide' ? `${session.tonic}:${target}` : session.tonic };
  },
  evaluate(q, midi) {
    const answer = pc(midi - q.tonic);
    return { ok: answer === q.item && (!q.exact || midi === q.target), answer, exactOctave: midi === q.target };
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
  describe(q, sys) { return `${DEGREES[q.item]} · ${noteName(q.target, sys, q.exact)}`; },
  answerText(q, midi, sys) {
    const degree = pc(midi - q.tonic);
    if (q.exact && degree === q.item) return 'El grado es correcto; busca la misma altura en otra octava.';
    return `${DEGREES[degree]} (${noteName(midi, sys, q.exact)})`;
  },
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
    return { item, target: 12 * (oct + 1) + item, exact: !!settings.exactOctave };
  },
  evaluate(q, midi) {
    const answer = pc(midi);
    return { ok: answer === q.item && (!q.exact || midi === q.target), answer, exactOctave: midi === q.target };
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
  describe(q, sys) { return noteName(q.target, sys, q.exact); },
  answerText(q, midi, sys) {
    return q.exact && pc(midi) === q.item ? 'El nombre es correcto; busca la misma altura en otra octava.' : noteName(midi, sys, q.exact);
  },
  contextText() { return ''; },
  hasContext: false,
};

const INTERVALS = ['Unísono', '2.ª menor', '2.ª mayor', '3.ª menor', '3.ª mayor', '4.ª justa', 'Tritono', '5.ª justa', '6.ª menor', '6.ª mayor', '7.ª menor', '7.ª mayor', 'Octava'];
const INTERVAL_ORDER = [[7, 12], [4, 3], [5], [2], [9, 8], [1], [10, 11], [6], [0]];
export const intervals = {
  id: 'intervals', title: 'Intervalos al piano',
  subtitle: 'Escucha dos notas y reproduce la segunda desde una referencia conocida. Cambia la raíz: aprende la distancia, no una melodía memorizada.',
  levels: cumulative(INTERVAL_ORDER).map((items) => ({ items })),
  itemLabel: (item) => INTERVALS[item] ?? 'Fuera del intervalo',
  levelLabel(level) { return this.levels[level].items.map(this.itemLabel).join(' · '); },
  newQuestion(ctx) {
    const item = ctx.pick(ctx.items);
    const anchor = 55 + Math.floor(ctx.rand() * 12);
    const direction = ctx.settings.intervalMode === 'descending' ? -1 : 1;
    return { item, anchor, target: anchor + direction * item, direction, mode: ctx.settings.intervalMode,
      prompt: ctx.settings.intervalMode === 'harmonic' ? `Toca la nota más aguda en su octava exacta${ctx.items.includes(0) ? ' (si oyes un unísono, toca la referencia)' : ''}`
        : 'Toca la segunda nota, en su octava exacta' };
  },
  evaluate(q, midi) { const answer = (midi - q.anchor) * q.direction; return { ok: answer === q.item, answer }; },
  questionScript(q) {
    return q.mode === 'harmonic'
      ? { events: [ev(0, [...new Set([q.anchor, q.target])], 1.5, 0.85)], targetAt: 0 }
      : { events: [ev(0, q.anchor, 0.8, 0.85), ev(1.0, q.target, 1.3, 0.85)], targetAt: 1.0 };
  },
  introScript(item, { settings } = {}) {
    const q = { anchor: 60, target: 60 + (settings?.intervalMode === 'descending' ? -item : item), mode: settings?.intervalMode };
    return this.questionScript(q).events;
  },
  resolutionScript() { return []; },
  describe(q, sys) { return `${INTERVALS[q.item]} · ${noteName(q.target, sys, true)}`; },
  answerText(q, midi, sys) { return `${noteName(midi, sys, true)} · ${this.itemLabel((midi - q.anchor) * q.direction)}`; },
  contextText(q, sys) { return `Referencia: ${noteName(q.anchor, sys, true)} · ${q.direction < 0 ? 'descendente' : q.mode === 'harmonic' ? 'simultáneo' : 'ascendente'}`; },
  prompt: 'Toca la segunda nota, en su octava exacta',
  introText: 'Escucha la distancia desde la referencia. Toca la nota objetivo a la altura que oíste, incluso si cae en una octava distinta de la referencia.',
  hasContext: false,
};

const CHORDS = [
  { name: 'Mayor', offsets: [0, 4, 7], explanation: 'Tercera mayor y quinta justa.' },
  { name: 'Menor', offsets: [0, 3, 7], explanation: 'Tercera menor y quinta justa. Compara el cambio de la tercera respecto al mayor.' },
  { name: 'Disminuido', offsets: [0, 3, 6], explanation: 'Tercera menor y quinta disminuida.' },
  { name: 'Aumentado', offsets: [0, 4, 8], explanation: 'Tercera mayor y quinta aumentada.' },
  { name: 'Séptima mayor', offsets: [0, 4, 7, 11], explanation: 'Tríada mayor más séptima mayor, a once semitonos de la raíz.' },
  { name: 'Séptima menor', offsets: [0, 3, 7, 10], explanation: 'Tríada menor más séptima menor, a diez semitonos de la raíz.' },
  { name: 'Séptima dominante', offsets: [0, 4, 7, 10], explanation: 'Tríada mayor más séptima menor. Puede funcionar como dominante y resolver a una tónica; aquí reconocemos su estructura, no su función en una progresión.' },
  { name: 'Semidisminuido', offsets: [0, 3, 6, 10], explanation: 'Tríada disminuida más séptima menor. No es una séptima completamente disminuida.' },
];
export const chords = {
  id: 'chords', title: 'Acordes e inversiones', inputMode: 'chord',
  subtitle: 'Escucha y reproduce tríadas y cuatro tipos de séptima. Aprende sus componentes, compara sus colores y practica inversiones.',
  levels: [{ items: [0, 1] }, { items: [0, 1, 2] }, { items: [0, 1, 2, 3] },
    { items: [0, 1, 2, 3, 4, 5] }, { items: [0, 1, 2, 3, 4, 5, 6, 7] }],
  itemLabel: (item) => CHORDS[item]?.name ?? 'Otro acorde',
  levelLabel(level) { return this.levels[level].items.map(this.itemLabel).join(' · '); },
  newQuestion(ctx) {
    const item = ctx.pick(ctx.items), root = 48 + Math.floor(ctx.rand() * 12);
    const inversion = ctx.settings.inversions === 'mixed' ? Math.floor(ctx.rand() * CHORDS[item].offsets.length) : 0;
    const targets = CHORDS[item].offsets.map((n, i) => root + n + (i < inversion ? 12 : 0)).sort((a, b) => a - b);
    return { item, root, inversion, targets, target: targets[0], exactBass: !!ctx.settings.exactInversion, variant: `${root}:${inversion}`,
      prompt: `Toca las ${targets.length} clases de nota del acorde y mantenlas un instante` };
  },
  evaluate(q, notes) {
    const pcs = [...new Set(notes.map((n) => pc(n - q.root)))].sort((a, b) => a - b);
    const answer = CHORDS.findIndex((c) => c.offsets.join(',') === pcs.join(','));
    const bassOk = !q.exactBass || (notes.length > 0 && pc(Math.min(...notes)) === pc(q.targets[0]));
    return { ok: answer === q.item && bassOk, answer, bassOk };
  },
  questionScript(q) { return { events: [ev(0, q.targets, 1.8, 0.85)], targetAt: 0 }; },
  lessonQuestion(item) {
    const targets = CHORDS[item].offsets.map((n) => 60 + n);
    return { item, root: 60, inversion: 0, targets, target: 60, exactBass: false };
  },
  lessonText(q) {
    return `${CHORDS[q.item].explanation} Escucha cada componente y después el acorde completo. Toca y mantén sus ${q.targets.length} clases de nota; duplicar una octava no añade otra clase. Esta presentación no puntúa.`;
  },
  correctionScript(q) {
    return { events: [...q.targets.map((n, i) => ev(i * 0.5, n, 0.4, 0.75)), ev(q.targets.length * 0.5 + 0.3, q.targets, 1.6, 0.8)] };
  },
  introScript(item) { return this.correctionScript(this.lessonQuestion(item)).events; },
  resolutionScript() { return []; },
  describe(q, sys) { return `${pcName(q.root, sys)} · ${this.itemLabel(q.item)}${q.exactBass ? ` · bajo ${pcName(q.targets[0], sys)}` : ''}`; },
  answerText(q, notes, sys) {
    const result = this.evaluate(q, notes);
    return result.answer === q.item && !result.bassOk ? `El acorde es correcto; el bajo era ${pcName(q.targets[0], sys)}`
      : notes.map((n) => noteName(n, sys)).join(' · ');
  },
  contextText(q, sys) { return `Raíz: ${pcName(q.root, sys)} · ${q.targets.length} clases de nota · ${q.exactBass ? 'reproduce también la inversión (nota más grave)' : `${q.inversion ? `${q.inversion}.ª inversión` : 'posición fundamental'} · se aceptan otras octavas`}`; },
  prompt: 'Toca todas las notas y mantenlas un instante',
  introText: 'Escucha el color de la tríada. Reproduce sus tres notas; las octavas y duplicaciones no cambian su identidad.',
  hasContext: false,
};

const CONTOURS = ['Sube', 'Baja', 'Sube y baja', 'Baja y sube', 'Notas repetidas'];
const scaleNote = (degree) => 12 * Math.floor(degree / 7) + MAJOR[((degree % 7) + 7) % 7];
export const melodies = {
  id: 'melodies', title: 'Memoria de melodías', inputMode: 'sequence', listenWhole: true,
  subtitle: 'Escucha una frase completa y reprodúcela de memoria. Cambian las notas y la tonalidad; responde sin pistas visuales.',
  levels: [{ items: [0, 1], length: 3 }, { items: [0, 1, 2, 3], length: 4 }, { items: [0, 1, 2, 3, 4], length: 5 }],
  itemLabel: (item) => CONTOURS[item] ?? 'Otra dirección',
  levelLabel(level) { return `${this.levels[level].length} notas · ${this.levels[level].items.map(this.itemLabel).join(' / ')}`; },
  newQuestion(ctx) {
    const item = ctx.pick(ctx.items), length = this.levels[ctx.state?.level ?? 0].length;
    const anchor = 55 + Math.floor(ctx.rand() * 12);
    const startDegree = Math.floor(ctx.rand() * 3);
    let degree = startDegree;
    const offsets = [scaleNote(degree)];
    const turn = 1 + Math.floor(ctx.rand() * (length - 2));
    for (let i = 1; i < length; i++) {
      const step = 1 + (ctx.rand() < 0.3 ? 1 : 0);
      const sign = item === 1 || (item === 2 && i > turn) || (item === 3 && i <= turn) ? -1 : 1;
      degree += item === 4 && i === turn ? 0 : sign * step;
      offsets.push(scaleNote(degree));
    }
    const targets = offsets.map((n) => anchor + n - offsets[0]);
    return { item, anchor, targets, target: targets[0], variant: `${anchor}:${offsets.map((n) => n - offsets[0]).join(',')}` };
  },
  evaluate(q, notes) {
    const errorPosition = q.targets.findIndex((n, i) => notes[i] !== n);
    return { ok: notes.length === q.targets.length && errorPosition === -1, answer: q.item,
      errorPosition: errorPosition < 0 && notes.length !== q.targets.length ? q.targets.length : errorPosition };
  },
  questionScript(q) { return { events: q.targets.map((n, i) => ev(i * 0.6, n, 0.45, 0.85)), targetAt: 0 }; },
  introScript(item, ctx) {
    const q = this.newQuestion({ ...ctx, state: { level: ctx.state?.level ?? 0 }, items: [item], pick: () => item, rand: () => 0.4 });
    return this.questionScript(q).events;
  },
  resolutionScript() { return []; },
  describe(q, sys) { return q.targets.map((n) => noteName(n, sys, true)).join(' → '); },
  answerText(q, notes, sys) {
    const i = q.targets.findIndex((n, index) => notes[index] !== n);
    if (i < 0) return 'La frase tiene otra longitud';
    return `Nota ${i + 1}: tocaste ${noteName(notes[i], sys, true)}; era ${noteName(q.targets[i], sys, true)}`;
  },
  contextText(q, sys) { return `Primera nota: ${noteName(q.anchor, sys, true)} · ${q.targets.length} notas · misma octava · ritmo libre`; },
  prompt: 'Reproduce la frase completa, una nota cada vez',
  introText: 'Escucha toda la frase antes de tocar. Recuerda su dirección y sus distancias, no solo las teclas. La primera nota es una referencia; aquí se evalúa el orden y la altura, no el ritmo.',
  hasContext: false,
};

export const EXERCISES = { functional, intervals, chords, melodies, reading, rhythm, apply, absolute };

// Every item any level can ask (pieces add items that are not in the last level).
for (const ex of Object.values(EXERCISES)) ex.allItems = [...new Set(ex.levels.flatMap((l) => l.items))].sort((a, b) => a - b);

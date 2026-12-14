// Exercise definitions. Each exercise is pure logic + a playback "script" (list of timed events).
// Interface (so future exercises — intervals, chords, melodies — plug in the same way):
//   id, title, subtitle, levels[{items, label}], itemLabel(item, sys)
//   newQuestion(ctx) -> question;  evaluate(q, midi) -> {ok, answer}
//   questionScript(q, {withContext}) / contextScript(q) / resolutionScript(q) / introScript(item, ctx)
//   targetsFor(q) -> MIDI notes to highlight when revealing
import { pc, pcName, DEGREES, cadence, minorCadence, resolution, noteName, MAJOR } from './theory.js';
import { degreePitch, spelled } from './score.js';
import { realize, alignBass } from './harmonic-model.js';
import { reading, rhythm } from './musical.js';
import { apply } from './apply.js';
import { songs } from './songs.js';

const ev = (t, notes, dur, vel = 1) => ({ t, notes: [].concat(notes), dur, vel });

// ───────────────────────── Functional (scale degree in a key) ─────────────────────────
const FUNC_ORDER = [[0, 7], [4], [5], [2], [9], [11], [10], [3], [8], [6], [1]];
const cumulative = (order) => order.map((_, i) => order.slice(0, i + 1).flat());

export const TONICS = { C: 60, 'D♭': 61, D: 62, 'E♭': 63, E: 64, F: 65, 'F♯': 66, G: 55, 'A♭': 56, A: 57, 'B♭': 58, B: 59 };

// DEGREES names the written step (e.g. ♯4, not ♭5) for each intentional chromatic target.
export function tonalName(key, tonic, midi, sys = 'es', octave = false, degree) {
  const step = degree ?? Number(DEGREES[pc(midi - tonic)].at(-1));
  const n = degreePitch(key ?? pcName(tonic, 'en'), step, midi);
  if (!n) return noteName(midi, sys, octave);
  return spelled(n, sys) + (octave ? n.octave : '');
}

export const tonicName = (key, sys, midi = TONICS[key]) => tonalName(key, midi, midi, sys, false, 1);
const inKey = (q, n, sys, octave = false) => tonalName(q.key, q.tonic, n, sys, octave);

/** Key of the session: fixed, or random and changing every N questions (a new cadence is played then). */
function nextKey({ settings, session, rand }) {
  if (!session.tonic || (settings.keyMode === 'random' && session.sinceKeyChange >= settings.keyChangeEvery)) {
    const keys = Object.keys(TONICS);
    const prev = session.tonic;
    const available = keys.filter((k) => TONICS[k] !== prev);
    session.key = settings.keyMode === 'random' ? available[Math.floor(rand() * available.length)] : settings.fixedKey;
    session.tonic = TONICS[session.key] ?? 60;
    session.sinceKeyChange = 0;
    session.keyChanged = true;
  } else session.keyChanged = false;
  session.sinceKeyChange++;
}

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
    nextKey(ctx);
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
  introTextFor(item, settings, sys) {
    const key = settings.fixedKey, tonic = TONICS[key] ?? 60;
    const target = tonalName(key, tonic, tonic + item, sys);
    return `En ${tonicName(key, sys, tonic)} mayor, el grado <b>${DEGREES[item]}</b> es ${target}. Escúchalo y sigue una forma de volver a la tónica.`;
  },
  describe(q, sys) { return `${DEGREES[q.item]} · ${inKey(q, q.target, sys, q.exact)}`; },
  answerText(q, midi, sys) {
    const degree = pc(midi - q.tonic);
    if (q.exact && degree === q.item) return 'El grado es correcto; busca la misma altura en otra octava.';
    if (!MAJOR.includes(degree)) return `Tecla a ${degree} ${degree === 1 ? 'semitono' : 'semitonos'} sobre la tónica, sin contar octavas`;
    return `${DEGREES[degree]} (${inKey(q, midi, sys, q.exact)})`;
  },
  contextText(q, sys) { return `Tonalidad: ${tonicName(q.key, sys, q.tonic)} mayor`; },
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
  pitchName(q, midi, sys, octave = true) {
    const index = CHORDS[q.item].offsets.indexOf(pc(midi - q.root));
    return index < 0 ? noteName(midi, sys, octave) : tonalName(pcName(q.root, 'en'), q.root, midi, sys, octave, 1 + 2 * index);
  },
  describe(q, sys) { return `${pcName(q.root, sys)} · ${this.itemLabel(q.item)}${q.exactBass ? ` · bajo ${this.pitchName(q, q.targets[0], sys, false)}` : ''}`; },
  answerText(q, notes, sys) {
    const result = this.evaluate(q, notes);
    return result.answer === q.item && !result.bassOk ? `El acorde es correcto; el bajo era ${this.pitchName(q, q.targets[0], sys, false)}`
      : notes.map((n) => this.pitchName(q, n, sys, false)).join(' · ');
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
    const tonic = anchor - offsets[0];
    const key = Object.keys(TONICS).find((k) => pc(TONICS[k]) === pc(tonic));
    return { item, anchor, targets, tonic, key, target: targets[0], variant: `${anchor}:${offsets.map((n) => n - offsets[0]).join(',')}` };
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
  pitchName(q, midi, sys) {
    return q.tonic != null && MAJOR.includes(pc(midi - q.tonic)) ? inKey(q, midi, sys, true) : noteName(midi, sys, true);
  },
  describe(q, sys) { return q.targets.map((n) => this.pitchName(q, n, sys)).join(' → '); },
  answerText(q, notes, sys) {
    const i = q.targets.findIndex((n, index) => notes[index] !== n);
    if (i < 0) return 'La frase tiene otra longitud';
    return `Nota ${i + 1}: tocaste ${this.pitchName(q, notes[i], sys)}; era ${this.pitchName(q, q.targets[i], sys)}`;
  },
  contextText(q, sys) { return `Primera nota: ${this.pitchName(q, q.anchor, sys)} · ${q.targets.length} notas · cada nota en el registro en que sonó · ritmo libre`; },
  prompt: 'Reproduce la frase completa, una nota cada vez',
  introText: 'Escucha toda la frase antes de tocar. Recuerda su dirección y sus distancias, no solo las teclas. La primera nota es una referencia; aquí se evalúa el orden y la altura, no el ritmo.',
  hasContext: false,
};

// ───────────────────────── Progressions (harmonic function of each chord, heard through the bass) ─────────────────────────
// Items are chord codes: root (semitones above the tonic) + 12 × inversion, so root-position codes are plain roots
// (e.g. 12 = I⁶, 19 = V⁶, 24 = I⁶₄). Minor-mode items add MINOR_ITEM so they keep their own statistics.
const MINOR_ITEM = 100;
const INV_MARK = ['', '⁶', '⁶₄'];
const chordRoot = (code) => code % 12, chordInv = (code) => Math.floor(code / 12) % 3;
const ROMAN = {
  major: ['I', '♭II', 'ii', '♭III', 'iii', 'IV', '♯IV', 'V', '♭VI', 'vi', '♭VII', 'vii°'],
  minor: ['i', '♭II', 'ii°', 'III', '♮iii', 'iv', '♯iv', 'V', 'VI', '♮vi', 'VII', 'vii°'],
};
// Triads by root offset; the minor dominant is major (harmonic minor), as in the context cadence.
const TRIADS = {
  major: { 0: [0, 4, 7], 2: [2, 5, 9], 4: [4, 7, 11], 5: [5, 9, 12], 7: [7, 11, 14], 9: [9, 12, 16], 11: [11, 14, 17] },
  minor: { 0: [0, 3, 7], 2: [2, 5, 8], 3: [3, 7, 10], 5: [5, 8, 12], 7: [7, 11, 14], 8: [8, 12, 15], 10: [10, 14, 17] },
};
const PROG_LEVELS = [
  { items: [0, 7], templates: [[0, 7, 0], [0, 7, 0, 7], [0, 0, 7, 0]] },
  { items: [0, 5, 7], templates: [[0, 5, 7, 0], [0, 5, 0], [0, 5, 0, 7], [0, 5, 0, 7, 0]] },
  { items: [0, 5, 7, 9], templates: [[0, 9, 5, 7], [0, 7, 9, 5], [0, 5, 7, 9], [0, 9, 5, 0], [0, 9, 5, 7, 0]] },
  { items: [0, 2, 5, 7, 9], templates: [[0, 2, 7, 0], [0, 9, 2, 7], [0, 5, 2, 7], [0, 9, 2, 7, 0], [0, 2, 7, 9]] },
  { items: [0, 5, 7, 8].map((d) => d + MINOR_ITEM), minor: true,
    templates: [[0, 5, 7, 0], [0, 8, 5, 7], [0, 7, 0], [0, 5, 0, 7], [0, 5, 7, 8], [0, 8, 5, 7, 0]] },
  // Inversions make the bass line move by step: the bass is what the learner plays (Chenette 2021; Karpinski).
  { items: [0, 2, 5, 7, 9, 12, 14, 19, 24],
    templates: [[0, 19, 0], [0, 19, 0, 7], [0, 14, 7, 0], [0, 12, 5, 7, 0], [0, 12, 14, 7, 0], [0, 5, 24, 7, 0],
      [0, 14, 24, 7, 0], [0, 19, 0, 14, 7], [0, 12, 14, 24, 7, 0], [0, 9, 14, 7, 0]] },
];
const MINOR_LEVEL = PROG_LEVELS.findIndex((l) => l.minor);
const FUNCTION_TEXT = {
  0: ['tónica', 'el punto de reposo. En este final V–I los acordes están en posición fundamental y la voz superior llega a la tónica. Es una <b>cadencia auténtica perfecta</b>.', [0, 7, 0]],
  7: ['dominante', 'la tensión que pide volver a I. Si la frase se detiene en V queda abierta: es una <b>semicadencia</b>.', [0, 0, 7]],
  5: ['subdominante', 'se aleja de la tónica sin la urgencia de V; prepara la dominante o vuelve a I. Aquí el cierre IV–I forma una <b>cadencia plagal</b> («amén»).', [0, 5, 0]],
  9: ['relativo menor de la tónica', 'comparte dos notas con I y suena a reposo oscurecido. Si V va a vi en lugar de a I, la resolución engaña: <b>cadencia rota</b>.', [0, 5, 7, 9]],
  2: ['predominante', 'como IV, prepara la dominante. ii–V–I es uno de los giros más frecuentes de la música tonal, del coral al jazz.', [0, 2, 7, 0]],
  [MINOR_ITEM]: ['tónica menor', 'el reposo en modo menor. La dominante sigue siendo mayor (con sensible), por eso V–i suena tan conclusivo.', [0, 7, 0]],
  [MINOR_ITEM + 5]: ['subdominante menor', 'iv es menor: aporta el color oscuro del modo y prepara la dominante.', [0, 5, 7, 0]],
  [MINOR_ITEM + 7]: ['dominante', 'mayor también en menor, gracias a la sensible elevada. Detenerse en V es una <b>semicadencia</b>.', [0, 5, 7]],
  [MINOR_ITEM + 8]: ['submediante', 'acorde mayor sobre el sexto grado. V–VI es la <b>cadencia rota</b> del modo menor.', [0, 5, 7, 8]],
  12: ['tónica en primera inversión', 'la tercera del acorde en el bajo (Mi en Do mayor). Sigue siendo tónica, pero menos estable: deja que el bajo camine (I–I⁶–IV) sin cambiar de función.', [0, 12, 5, 7, 0]],
  19: ['dominante en primera inversión', 'la sensible en el bajo, medio tono por debajo de la tónica, a la que sube con fuerza. I–V⁶–I es un bordado del bajo muy frecuente.', [0, 19, 0]],
  14: ['predominante en primera inversión', 'el cuarto grado en el bajo, como IV, pero con color menor. ii⁶–V–I es la preparación de cadencia más común del repertorio clásico.', [0, 14, 7, 0]],
  24: ['seis-cuatro cadencial', 'tónica sobre el bajo de la dominante: suena a V con dos apoyaturas que resuelven (6–5 y 4–3). El bajo no cambia al llegar a V; escucha cómo se mueven las voces de arriba.', [0, 5, 24, 7, 0]],
};
const chordLabel = (code, minor) => ROMAN[minor ? 'minor' : 'major'][chordRoot(code)] + INV_MARK[chordInv(code)];
/** Bass offset above the tonic of a chord code: its root, third or fifth depending on the inversion. */
function bassOffset(code, minor) {
  const root = chordRoot(code), triad = TRIADS[minor ? 'minor' : 'major'][root] ?? [root, root + 4, root + 7];
  return pc(triad[chordInv(code)]);
}

// Cache the small, finite teaching bank. Return a copy so a lesson cannot alter a later test.
const realizations = new Map();
function voiceProgression(tonic, minor, degrees) {
  const key = [pc(tonic), minor, ...degrees].join(':');
  if (!realizations.has(key)) {
    const triads = TRIADS[minor ? 'minor' : 'major'];
    const chords = degrees.map((code) => ({ code, bass: pc(tonic + bassOffset(code, minor)),
      pcs: triads[chordRoot(code)].map((x) => pc(tonic + x)) }));
    const perfect = degrees.at(-2) === 7 && degrees.at(-1) === 0;
    const path = realize(tonic, chords, perfect);
    if (!path) throw new RangeError('Sin realización didáctica para esta progresión');
    if (realizations.size >= 512) realizations.delete(realizations.keys().next().value);
    realizations.set(key, path);
  }
  return realizations.get(key).map(([bass, ...upper]) => ({ bass, upper }));
}

function cadenceName({ degrees, minor, tonic, chords, phraseEnd }) {
  const [a, b] = degrees.slice(-2);
  const pair = `${chordLabel(a, minor)}–${chordLabel(b, minor)}`;
  if (!phraseEnd) return `enlace ${pair}`;
  if (b === 7) return 'semicadencia (reposo en V)';
  if (chordRoot(a) === 7 && chordRoot(b) === 0) {
    const perfect = a === 7 && b === 0 && pc(chords.at(-1).upper.at(-1) - tonic) === 0;
    return perfect ? `cadencia perfecta (auténtica, ${pair} con la tónica arriba)` : `cadencia imperfecta (${pair})`;
  }
  if (a === 5 && b === 0) return `cadencia plagal (${pair})`;
  if (a === 7 && b === (minor ? 8 : 9)) return `cadencia rota (${pair})`;
  return 'final abierto';
}

export const progressions = {
  id: 'progressions', title: 'Progresiones y cadencias', inputMode: 'sequence', listenWhole: true, hasContext: true,
  subtitle: 'Reproduce el bajo en cualquier octava. Después escucha cómo las voces superiores cambian la armonía sobre un mismo bajo.',
  levels: PROG_LEVELS.map(({ items }) => ({ items })),
  itemLabel(item) { return item >= MINOR_ITEM ? (item === MINOR_ITEM + 7 ? 'V (m)' : ROMAN.minor[pc(item - MINOR_ITEM)]) : chordLabel(item, false); },
  levelLabel(level) {
    return ['I y V', '+ IV (subdominante)', '+ vi (relativo menor)', '+ ii (predominante)', 'Modo menor: i, iv, V, VI',
      'Inversiones: I⁶, V⁶, ii⁶, I⁶₄'][level] ?? `Nivel ${level + 1}`;
  },
  levelDetail: (level) => PROG_LEVELS[level]?.items.some((it) => it < MINOR_ITEM && chordInv(it))
    ? 'Toca la nota real del bajo de cada acorde (en una inversión no es la fundamental), en orden y en cualquier octava.'
    : 'Toca la fundamental (el bajo) de cada acorde, en orden y en cualquier octava.',
  build(tonic, item, degrees, key) {
    const minor = item >= MINOR_ITEM;
    const chords = voiceProgression(tonic, minor, degrees);
    const targets = chords.map((c) => c.bass);
    return { item, tonic, key, minor, degrees, chords, phraseEnd: true, targets, target: targets[0], variant: `${tonic}:${minor ? 'm' : 'M'}:${degrees.join(',')}` };
  },
  templatesFor(item, level) {
    const minor = item >= MINOR_ITEM, offset = minor ? item - MINOR_ITEM : item;
    let at = minor ? MINOR_LEVEL : Math.min(Math.max(0, level), PROG_LEVELS.length - 1);
    while (!minor && PROG_LEVELS[at].minor) at--; // a major item asked on the minor level uses the previous major level
    const allowed = PROG_LEVELS[at].items.map((it) => (minor ? it - MINOR_ITEM : it));
    const pool = PROG_LEVELS.slice(0, at + 1).filter((l) => !!l.minor === minor).flatMap((l) => l.templates)
      .filter((t) => t.includes(offset) && t.every((d) => allowed.includes(d)));
    return pool.length ? pool : PROG_LEVELS.flatMap((l) => (!!l.minor === minor ? l.templates : [])).filter((t) => t.includes(offset));
  },
  newQuestion(ctx) {
    const { session, rand } = ctx;
    nextKey(ctx);
    const item = ctx.pick(ctx.items), minor = item >= MINOR_ITEM;
    // A change of mode needs the new cadence even if the key stays.
    if (session.progressionMinor !== undefined && session.progressionMinor !== minor) session.keyChanged = true;
    session.progressionMinor = minor;
    const pool = this.templatesFor(item, ctx.state?.level ?? 0);
    const q = this.build(session.tonic, item, pool[Math.floor(rand() * pool.length)], session.key);
    return { ...q, keyChanged: session.keyChanged };
  },
  evaluate(q, notes) {
    const expected = q.degrees.map((d) => bassOffset(d, q.minor));
    const { ok, positions } = alignBass(expected, notes.map((n) => pc(n - q.tonic)));
    const offset = q.minor ? MINOR_ITEM : 0;
    const bass = positions.map(({ result }, i) => [offset + q.degrees[i], result]);
    const i = positions.findIndex((p) => p.result === 0);
    const heard = positions[i]?.heard;
    const answer = bass[i]?.[0] === q.item && Number.isInteger(heard) ? heard + offset : q.item;
    return { ok, errorPosition: i, heard, answer, bass };
  },
  contextScript(q) {
    return (q.minor ? minorCadence : cadence)(q.tonic).map((ch, i) => ev(i * 0.62, ch, i === 3 ? 1.0 : 0.6, 0.55));
  },
  progressionScript(q, start = 0) {
    return q.chords.flatMap((c, i) => {
      const last = i === q.chords.length - 1, t = start + i * 1.05;
      // The bass is slightly louder: it is what the learner answers.
      return [ev(t, c.upper, last ? 1.7 : 0.95, 0.6), ev(t, c.bass, last ? 1.7 : 0.95, 0.85)];
    });
  },
  questionScript(q, { withContext = false } = {}) {
    const t0 = withContext ? 3.2 : 0;
    return { events: [...(withContext ? this.contextScript(q) : []), ...this.progressionScript(q, t0)], targetAt: t0,
      endAt: t0 + (q.chords.length - 1) * 1.05 + 1.7 };
  },
  /** The progression, then its bass line alone: the line the learner has to play. */
  correctionScript(q) {
    const start = (q.chords.length - 1) * 1.05 + 2.2;
    const bass = q.targets.map((n, i) => ev(start + i * 0.7, n, 0.6, 0.9));
    return { events: [...this.progressionScript(q), ...bass], endAt: start + q.targets.length * 0.7 };
  },
  lessonQuestion(item, settings = {}) {
    const offset = item >= MINOR_ITEM ? item - MINOR_ITEM : item;
    const degrees = FUNCTION_TEXT[item]?.[2] ?? [0, offset, 0];
    return this.build(TONICS[settings.fixedKey] ?? 60, item, degrees, settings.fixedKey);
  },
  lessonText(q, sys) {
    const [name, text] = FUNCTION_TEXT[q.item] ?? ['', ''];
    return `<b>${this.itemLabel(q.item)}</b> · ${name}: ${text} Escucha la progresión ${this.romans(q).join('–')}
      en ${tonicName(q.key, sys, q.tonic)} ${q.minor ? 'menor' : 'mayor'} y después toca el bajo de cada acorde, en orden.`;
  },
  introScript(item, ctx) { return this.correctionScript(this.lessonQuestion(item, ctx.settings)).events; },
  resolutionScript() { return []; },
  pitchName(q, midi, sys, octave = true) {
    return inKey(q, midi, sys, octave);
  },
  romans(q) { return q.degrees.map((d) => chordLabel(d, q.minor)); },
  describe(q, sys) {
    return `${this.romans(q).join('–')} · ${q.targets.map((n) => inKey(q, n, sys)).join(' ')} · ${cadenceName(q)}`;
  },
  answerText(q, notes, sys) {
    const { errorPosition: i, heard } = this.evaluate(q, notes);
    if (i < 0) return notes.length === q.targets.length ? 'Compara el recorrido del bajo con el modelo'
      : `La progresión tiene ${q.targets.length} acordes. Has tocado ${notes.length} notas`;
    const expected = `${inKey(q, q.targets[i], sys)} (${chordLabel(q.degrees[i], q.minor)})`;
    if (heard === null) return `Falta el bajo del acorde ${i + 1} · ${expected}`;
    if (heard === undefined) return `Escucha el bajo del acorde ${i + 1} · ${expected}`;
    const played = inKey(q, q.tonic + heard, sys);
    return `Acorde ${i + 1}: tocaste ${played}; el bajo era ${expected}`;
  },
  contextText(q, sys) {
    return `Tonalidad: ${tonicName(q.key, sys, q.tonic)} ${q.minor ? 'menor' : 'mayor'} · ${q.targets.length} acordes`;
  },
  prompt: 'Reproduce el bajo de cada acorde, en orden (cualquier octava)',
};

export const EXERCISES = { functional, intervals, chords, progressions, melodies, reading, rhythm, apply, songs, absolute };

// Every item any level can ask (pieces add items that are not in the last level).
for (const ex of Object.values(EXERCISES)) ex.allItems = [...new Set(ex.levels.flatMap((l) => l.items))].sort((a, b) => a - b);

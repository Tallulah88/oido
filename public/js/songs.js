// Songs: popular public-domain tunes in Oído's own simple arrangements, by level, plus a local library (data/songs/*.json)
// for the player's own transcriptions. A song is practised whole or by sections, with either hand or both, in two ways:
//   study («A mi ritmo»): the score waits as long as needed for each note or chord (StudyFollower);
//   tempo («Con ritmo»): count-in, optional metronome and the other hand as accompaniment, scored by performance.js.
import { compilePiece, handPiece, keyName, barNo, barLabel, KEYS, indexAttacks, markFreeEnding, EXPRESSION, TEMPO_DIRECTIONS, tempoUnit, hasForm, unfoldPiece } from './score.js';
import { barExtract } from './piece-session.js';
import { songTransport, transposeScore, pianoRange } from './transpose.js';

/** Newest song format this version reads. Files without «format» are format 1 and keep their original behaviour. */
export const SONG_FORMAT = 3;
export const SONG_LEVELS = ['Iniciación · mano derecha', 'Dos manos · bajos sencillos', 'Acompañamiento con acordes', 'Avanzado'];
export const SONG_TEMPOS = [50, 60, 70, 80, 90, 100, 110, 125];

const JOY_A = 'E4q/3 E4q F4q G4q | G4q F4q E4q D4q | C4q/1 C4q D4q E4q | E4q. D4e D4h | E4q/3 E4q F4q G4q | G4q F4q E4q D4q | C4q/1 C4q D4q E4q | D4q. C4e C4h';
const JOY_B = 'D4q/2 D4q E4q C4q | D4q E4e F4e E4q C4q | D4q E4e F4e E4q D4q | C4q/2 D4q/3 G3h/1';
const JOY_A2 = 'E4q/3 E4q F4q G4q | G4q F4q E4q D4q | C4q/1 C4q D4q E4q | D4q. C4e C4h';
const JOY_RH = `${JOY_A} | ${JOY_B} | ${JOY_A2}`;
const JOY_CHORDS = 'C | G | C | G | C | G | C | G C | G | G C | G | C G | C | G | C | G C';
const TWINKLE_A = 'C4q/1 C4q G4q/4 G4q | A4q/5 A4q G4h/4 | F4q/4 F4q E4q/3 E4q | D4q/2 D4q C4h/1';
const TWINKLE_B = 'G4q/5 G4q F4q/4 F4q | E4q/3 E4q D4h/2';
const SILENT_RH = 'G4q./3 A4e/4 G4q | E4h./1 | G4q./3 A4e/4 G4q | E4h./1 | D5h/5 D5q | B4h./3 | C5h/4 C5q | G4h./1 | '
  + 'A4h/2 A4q | C5q./4 B4e A4q | G4q./2 A4e/3 G4q/2 | E4h./1 | A4h/2 A4q | C5q./4 B4e A4q | G4q./2 A4e/3 G4q/2 | E4h./1 | '
  + 'D5h/4 D5q | F5q./5 D5e B4q/2 | C5h./3 | E5h./5 | C5q./5 G4e/3 E4q/1 | G4q./5 F4e/4 D4q/2 | C4h.~/1 | C4h.^';
// Left-hand patterns of level 2: bass + close chord, the inversion chosen so the hand barely moves.
const W = { C: 'C3q/5 [E3 G3]q/31 [E3 G3]q', F: 'C3q/5 [F3 A3]q/21 [F3 A3]q', G: 'B2q/5 [D3 G3]q/31 [D3 G3]q',
  G7: 'B2q/5 [F3 G3]q/21 [F3 G3]q', C7: 'C3q/5 [E3 Bb3]q/41 [E3 Bb3]q' };
const SILENT_LH = ['C', 'C', 'C', 'C', 'G', 'G7', 'C', 'C', 'F', 'F', 'C', 'C', 'F', 'F', 'C', 'C', 'G', 'G7', 'C', 'C', 'C', 'G7']
  .map((k) => W[k]).join(' | ') + ' | [C3 E3 G3]h.~/531 | [C3 E3 G3]h.^';

/** Built-in catalogue (ids 0–99). Every tune is public domain; the arrangements are written for Oído. */
export const BUILTIN_SONGS = [
  { id: 0, level: 0, title: 'Himno de la alegría', composer: 'L. van Beethoven (Sinfonía n.º 9)', key: 'C', time: [4, 4], bpm: 100,
    rh: JOY_RH, chords: JOY_CHORDS,
    notes: 'Casi todo va por grados conjuntos con la mano quieta en Do-Sol. Las frases 1, 2 y 4 son iguales salvo el final: compáralas antes de tocar.' },
  { id: 1, level: 0, title: 'Estrellita', composer: 'Tradicional (Ah! vous dirai-je, maman)', key: 'C', time: [4, 4], bpm: 90,
    rh: `${TWINKLE_A} | ${TWINKLE_B} | ${TWINKLE_B} | ${TWINKLE_A}`,
    chords: 'C | F C | F C | G C | C F | C G | C F | C G | C | F C | F C | G C',
    notes: 'Forma A B B A: aprende la primera línea y ya sabes la mitad. El salto Do-Sol del principio es una quinta: mano abierta, sin mirar el teclado.' },
  { id: 2, level: 0, title: 'Fray Santiago', composer: 'Tradicional (Frère Jacques)', key: 'C', time: [4, 4], bpm: 100,
    rh: 'C4q/1 D4q/2 E4q/3 C4q/1 | C4q D4q E4q C4q | E4q/3 F4q/4 G4h/5 | E4q F4q G4h | G4e/4 A4e/5 G4e/4 F4e/3 E4q/2 C4q/1 | G4e/4 A4e/5 G4e/4 F4e/3 E4q/2 C4q/1 | C4q/2 G3q/1 C4h/2 | C4q G3q C4h',
    chords: 'C | C | C | C | C | C | C G | C',
    notes: 'Cada compás se repite dos veces: la primera vez léelo, la segunda tócalo sin mirar. Las corcheas del compás 5 van al doble de velocidad que las negras.' },
  { id: 3, level: 0, title: 'Au clair de la lune', composer: 'Tradicional francesa', key: 'C', time: [4, 4], bpm: 90,
    rh: 'C4q/1 C4q C4q D4q/2 | E4h/3 D4h/2 | C4q/1 E4q/3 D4q/2 D4q | C4w/1 | C4q/1 C4q C4q D4q/2 | E4h/3 D4h/2 | C4q/1 E4q/3 D4q/2 D4q | C4w/1 | '
      + 'D4q/5 D4q D4q D4q | A3h/2 A3h | D4q/5 C4q/4 B3q/3 A3q/2 | G3w/1 | C4q/1 C4q C4q D4q/2 | E4h/3 D4h/2 | C4q/1 E4q/3 D4q/2 D4q | C4w/1',
    chords: 'C | C G | C G | C | C | C G | C G | C | G | Dm | G | G | C | C G | C G | C',
    notes: 'La parte central baja una posición: el pulgar pasa a Sol. Fíjate en el cambio de digitación del compás 9 antes de empezar.' },

  { id: 10, level: 1, title: 'Himno de la alegría a dos manos', composer: 'L. van Beethoven', key: 'C', time: [4, 4], bpm: 92,
    rh: JOY_RH, chords: JOY_CHORDS,
    lh: 'C3w/1 | G2w/5 | C3w/1 | G2w/5 | C3w | G2w | C3w | G2h C3h | G2w | G2h C3h | G2w | C3h G2h | C3w | G2w | C3w | G2h C3h',
    notes: 'La izquierda solo cambia entre Do y Sol (fundamentales de tónica y dominante). Practica primero la izquierda sola contando 4 pulsos por redonda.' },
  { id: 11, level: 1, title: 'Jingle Bells', composer: 'J. L. Pierpont', key: 'C', time: [4, 4], bpm: 120,
    rh: 'E4q/3 E4q E4h | E4q E4q E4h | E4q G4q/5 C4q./1 D4e/2 | E4w/3 | F4q/4 F4q F4q. F4e | F4q E4q E4q E4e E4e | E4q D4q D4q E4q | D4h G4h/5 | '
      + 'E4q/3 E4q E4h | E4q E4q E4h | E4q G4q/5 C4q./1 D4e/2 | E4w/3 | F4q/4 F4q F4q F4q | F4q E4q E4q E4e E4e | G4q/5 G4q F4q/4 D4q/2 | C4w/1',
    lh: 'C3w/5 | C3w | C3w | C3w | F3w/2 | C3w/5 | D3w/4 | G3w/1 | C3w/5 | C3w | C3w | C3w | F3w/2 | C3w/5 | G3w/1 | C3w/5',
    chords: 'C | C | C | C | F | C | D7 | G | C | C | C | C | F | C | G7 | C',
    notes: 'Mano izquierda en posición Do-Sol: Do con el 5, Fa con el 2, Sol con el 1. La negra con puntillo del compás 3 dura tres corcheas: cuenta «1 y 2 y 3 y».' },
  { id: 12, level: 1, title: 'Cumpleaños feliz', composer: 'M. J. Hill y P. S. Hill', key: 'C', time: [3, 4], bpm: 100, pickup: 1,
    rh: 'G4e/1 G4e | A4q/2 G4q/1 C5q/4 | B4h/3 G4e/1 G4e | A4q/2 G4q/1 D5q/5 | C5h/4 G4e/1 G4e | G5q/5 E5q/3 C5q/1 | B4q/3 A4q/2 F5e/5 F5e | E5q/4 C5q/2 D5q/3 | C5h./2',
    lh: 'rq | C3h./1 | G2h./5 | G2h. | C3h./1 | C3h. | F2h./5 | C3h/1 G2q/5 | C3h./1',
    chords: '% | C | G7 | G7 | C | C | F | C G7@3 | C',
    notes: 'Empieza con anacrusa: la cuenta previa llega hasta el tercer pulso y tus dos corcheas son el «y» de ese pulso. Compás de 3/4: «1 2 3».' },
  { id: 13, level: 1, title: 'When the Saints Go Marching In', composer: 'Tradicional (espiritual)', key: 'C', time: [4, 4], bpm: 110, pickup: 3,
    rh: 'C4q/1 E4q/3 F4q/4 | G4w/5 | rq C4q/1 E4q/3 F4q/4 | G4w/5 | rq C4q/1 E4q/3 F4q/4 | G4h/5 E4h/3 | C4h/1 E4h/3 | D4w/2 | '
      + 'rq E4q/3 E4q D4q/2 | C4h./1 C4q | E4h/3 G4h/5 | G4q F4h./4 | rh E4q/3 F4q/4 | G4h/5 E4h/3 | C4h/1 D4h/2 | C4w/1',
    lh: 'rh. | C3w/5 | C3w | C3w | C3w | C3w | C3w | G2w/5 | G2w | C3w/5 | C3w | F2w/5 | F2w | C3w/5 | C3h G2h | C3w',
    chords: '% | C | C | C | C | C | C | G7 | G7 | C | C7 | F | F | C | C G7 | C',
    notes: 'Los silencios de negra al principio de los compases 2 y 4 son parte del ritmo: cuéntalos en voz alta para no adelantarte.' },
  { id: 14, level: 1, title: 'We Wish You a Merry Christmas (fácil)', composer: 'Tradicional inglesa', key: 'C', time: [3, 4], bpm: 120, pickup: 1,
    rh: 'G4q/1 | C5q/4 C5e D5e/5 C5e/4 B4e/3 | A4q/2 A4q A4q | D5q/5 D5e E5e D5e C5e | B4q/3 G4q/1 G4q | E5q/4 E5e F5e/5 E5e/4 D5e/3 | C5q/2 A4q/1 G4e G4e | A4q/2 D5q/5 B4q/3 | C5h./4',
    lh: 'rq | C3h./1 | F2h./4 | D3h./2 | G2h./5 | E3h./2 | A2h./4 | D3h/2 G2q/5 | C3h./1',
    chords: '% | C | F | D7 | G | E7 | Am | Dm G7@3 | C',
    notes: 'La izquierda dibuja el círculo de quintas: Do-Fa, Re-Sol, Mi-La. Cada bajo resuelve una quinta abajo en el siguiente acorde.' },

  { id: 20, level: 2, title: 'Amazing Grace', composer: 'Tradicional (letra de J. Newton)', key: 'C', time: [3, 4], bpm: 80, pickup: 1,
    rh: 'G4q/1 | C5h/3 E5e/5 C5e/3 | E5h/5 D5q/4 | C5h/3 A4q/2 | G4h/1 G4q | C5h/3 E5e/5 C5e/3 | E5h/5 D5q/4 | G5h.~/5 | G5h E5q/3 | '
      + 'G5h/5 E5e/3 C5e/1 | E5h/3 D5q/2 | C5h/3 A4q/2 | G4h/1 G4q | C5h/3 E5e/5 C5e/3 | E5h/5 D5q/4 | C5h./3^',
    lh: `rq | ${W.C} | ${W.C} | ${W.F} | ${W.C} | ${W.C} | ${W.G} | ${W.G} | ${W.G7} | ${W.C} | ${W.C7} | ${W.F} | ${W.C} | ${W.C} | ${W.G7} | [C3 E3 G3]h./531^`,
    chords: '% | C | C | F/C | C | C | G/B | G/B | G7/B | C | C7 | F/C | C | C | G7/B | C',
    notes: 'La izquierda usa inversiones para no saltar: Fa/Do y Sol/Si quedan a un dedo de Do. El calderón final (𝄐) se sostiene lo que quieras; la app espera.' },
  { id: 21, level: 2, title: 'Noche de paz', composer: 'F. X. Gruber', key: 'C', time: [3, 4], bpm: 72,
    rh: SILENT_RH, lh: SILENT_LH,
    chords: 'C | C | C | C | G/B | G7/B | C | C | F/C | F/C | C | C | F/C | F/C | C | C | G/B | G7/B | C | C | C | G7/B | C | C',
    notes: 'Ritmo de vals lento: el primer pulso del compás pesa más. El ritmo negra con puntillo + corchea se repite en casi todas las frases.' },

  { id: 30, level: 3, title: 'Minueto en Sol', composer: 'C. Petzold (Cuaderno de Anna Magdalena Bach)', key: 'G', time: [3, 4], bpm: 100,
    rh: 'D5q/5 G4e/1 A4e/2 B4e/3 C5e/4 | D5q/5 G4q/1 G4q | E5q/5 C5e/2 D5e/3 E5e/4 F#5e/5 | G5q/5 G4q/1 G4q | C5q/4 D5e/5 C5e/4 B4e/3 A4e/2 | B4q/3 C5e/4 B4e/3 A4e/2 G4e/1 | F#4q/2 G4e/1 A4e/2 B4e/3 G4e/1 | A4h./2 | '
      + 'D5q/5 G4e/1 A4e/2 B4e/3 C5e/4 | D5q/5 G4q/1 G4q | E5q/5 C5e/2 D5e/3 E5e/4 F#5e/5 | G5q/5 G4q/1 G4q | C5q/4 D5e/5 C5e/4 B4e/3 A4e/2 | B4q/3 C5e/4 B4e/3 A4e/2 G4e/1 | A4q/2 B4e/3 A4e/2 G4e/1 F#4e/2 | G4h./1',
    lh: 'G3h/5 A3q/4 | B3h./3 | C4h./2 | B3h./3 | A3h./4 | G3h./5 | D4q/1 B3q/3 G3q/5 | D4q/1 D3q/5 C4q/2 | '
      + 'B3h/3 A3q/4 | G3q/5 B3q/3 G3q/5 | C4h./2 | B3q/3 C4e/2 B3e/3 A3e/4 G3e/5 | A3h/4 F#3q/5 | G3h/4 B3q/2 | C4q/1 D4q/1 D3q/5 | G3h/1 G2q/5',
    chords: 'G | G | C | G | Am | G | D | D | G | G | C | G | Am | G | D D7@3 | G',
    notes: 'Dos voces independientes: estudia cada mano por separado a tu ritmo y después júntalas despacio. Fa♯ está en la armadura: no aparece escrito, pero se toca.' },
];

const str = (v, max, field, required = false) => {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new Error(`«${field}» debe ser texto`);
  const text = v.trim();
  if (required && !text) throw new Error(`Falta «${field}»`);
  if (text.length > max) throw new Error(`«${field}» admite como máximo ${max} caracteres`);
  return text;
};

/**
 * The piece model score.js understands: right hand in treble clef, left hand in bass clef (both overridable). rh2/lh2 are
 * second voices written on the same staff; changes use printed bar numbers (the first full bar is 1).
 */
export function songPiece(song) {
  const staves = [];
  for (const [lane, clef, channel, staff] of [['rh', 'treble', 'right', 'upper'], ['lh', 'bass', 'left', 'lower']]) {
    const base = { clef: song[`${lane}Clef`] ?? clef, hand: channel,
      ...(song.practiceGrouping === 'staff' && { practiceStaff: staff }) };
    if (song[lane]) staves.push({ ...base, voice: song[lane] });
    if (song[lane] && song[`${lane}2`]) staves.push({ ...base, voice: song[`${lane}2`], layer: 2 });
  }
  const first = song.pickup ? 0 : 1;
  const point = (m) => ({ bar: m.bar - first, inBar: (m.beat ?? 1) - 1 });
  return { key: song.key, time: song.time, title: song.title, pickup: song.pickup ?? 0, bpm: song.bpm, ...(song.chords ? { chords: song.chords } : {}),
    format: song.format ?? 1,
    ...(song.openingTempoText ? { openingTempoText: song.openingTempoText } : {}),
    ...(song.tempoDirections?.length ? { tempoDirections: song.tempoDirections.map((m) => ({ ...m, bar: m.bar - first })) } : {}),
    ...(song.expression?.length ? { expression: song.expression.map((x) => ({ ...x, from: x.from - first, to: x.to - first })) } : {}),
    ...(song.tempoChanges?.length ? { tempoChanges: song.tempoChanges.map((m) => ({ bar: m.bar - first, inBar: (m.beat ?? 1) - 1, bpm: m.bpm })) } : {}),
    ...(song.dynamics?.length ? { dynamics: song.dynamics.map((m) => ({ bar: m.bar - first, inBar: m.beat - 1, kind: m.kind, hand: m.hand })) } : {}),
    ...(song.partialBars?.length ? { partialBars: song.partialBars.map((m) => ({ ...m, bar: m.bar - first })) } : {}),
    ...(song.repeats?.length ? { repeats: song.repeats.map((m) => ({ ...m, from: m.from - first, to: m.to - first,
      ...(m.firstEnding != null && { firstEnding: m.firstEnding - first, secondEndingEnd: m.secondEndingEnd - first }),
      ...(m.endings && { endings: m.endings.map((x) => ({ ...x, from: x.from - first, to: x.to - first })) }) })) } : {}),
    ...(song.markers?.length ? { markers: song.markers.map((m) => ({ ...m, bar: m.bar - first })) } : {}),
    ...(song.jumps?.length ? { jumps: song.jumps.map((m) => ({ ...m, bar: m.bar - first })) } : {}),
    ...(song.pedal?.length ? { pedal: song.pedal.map((m) => ({ start: point(m.start), end: point(m.end) })) } : {}),
    ...(song.jointArpeggios?.length ? { jointArpeggios: song.jointArpeggios.map((m) => ({ ...point(m), ...(m.direction && { direction: m.direction }) })) } : {}),
    ...(song.swing ? { swing: song.swing } : {}),
    ...(song.crossStaffTies?.length ? { crossStaffTies: song.crossStaffTies.map(({ pitch, start, end }) => ({
      pitch, start: { ...start, bar: start.bar - first, inBar: start.beat - 1 },
      end: { ...end, bar: end.bar - first, inBar: end.beat - 1 },
    })) } : {}),
    ...Object.fromEntries(['slurs', 'wedges'].filter((key) => song[key]?.length).map((key) => [key,
      song[key].map(({ start, end, ...m }) => ({ ...m, start: { bar: start.bar - first, inBar: start.beat - 1 },
        end: { bar: end.bar - first, inBar: end.beat - 1 } }))])),
    ...(song.changes?.length ? { changes: song.changes.map((ch) => ({ ...ch, bar: ch.bar - first })) } : {}), staves };
}
export const songHands = (song, how = {}) => song.crossStaffTies?.length ? ['both']
  : ['right', 'left'].filter((part) => {
    const compiled = compiledSong(song, 'both', how);
    return song.practiceGrouping === 'staff'
      ? compiled.staves.some((st) => st.practiceStaff === staffForPart(part) && st.events.some((e) =>
        e.notes.some((n) => !n.tieIn && (!n.optional || compiled.optionalNotes === 'required'))))
      : compiled.perf.some((e) => e.hands.includes(part));
  });

const staffLabels = { right: 'pentagrama superior', left: 'pentagrama inferior', both: 'ambos pentagramas' };
export const songPracticeLabel = (song, part) => (song.practiceGrouping === 'staff' ? staffLabels : HAND_LABEL)[part];

function freeEndingHeadsAt(compiled, beat) {
  const heads = [];
  for (const st of compiled.staves) for (const e of st.events) {
    const starts = Math.abs(e.beat - beat) < 1e-9;
    const sustains = e.beat < beat - 1e-9 && e.beat + e.dur > beat + 1e-9;
    if (starts || sustains) for (const note of e.notes) heads.push({ note, attack: starts && !note.tieIn });
  }
  return heads;
}

function applyFreeEnding(compiled, format) {
  const lastBar = compiled.bars - 1;
  if (format < 3) {
    const attacks = compiled.perf.filter((e) => e.bar === lastBar);
    const pcs = [...new Set(attacks[0]?.notes.map((m) => m % 12))];
    if (attacks.length !== 1 || attacks[0].inBar !== 0 || attacks[0].dur !== compiled.barLens.at(-1)
        || pcs.length !== 3 || !pcs.some((r) =>
          pcs.includes((r + 7) % 12) && (pcs.includes((r + 4) % 12) || pcs.includes((r + 3) % 12)))) {
      throw new Error('«freeEnding» necesita un único acorde mayor o menor que ocupe el compás final');
    }
    if (!markFreeEnding(compiled, pcs, attacks[0])) throw new Error('«freeEnding» no contiene un ataque final obligatorio.');
    return;
  }
  const writtenAttacks = compiled.staves.flatMap((st) => st.events.filter((e) => e.notes.some((n) => !n.tieIn)));
  const lastWrittenBeat = Math.max(...writtenAttacks.map((e) => e.beat));
  const ending = compiled.perf.at(-1);
  if (!Number.isFinite(lastWrittenBeat) || !ending || ending.bar !== lastBar || Math.abs(ending.beat - lastWrittenBeat) > 1e-9) {
    throw new Error(`«freeEnding» necesita que el último ataque obligatorio esté en el compás final (${compiled.firstBarNumber + lastBar}).`);
  }
  const heads = freeEndingHeadsAt(compiled, ending.beat);
  const pcs = [...new Set(heads.map(({ note }) => note.midi % 12))];
  const required = heads.filter(({ note, attack }) => attack && (!note.optional || compiled.optionalNotes === 'required'));
  if (pcs.length < 2 || !required.length) {
    throw new Error(`«freeEnding» necesita un acorde final con dos o más clases de altura y al menos un ataque obligatorio (compás ${compiled.firstBarNumber + lastBar}).`);
  }
  if (!markFreeEnding(compiled, pcs, ending)) throw new Error('«freeEnding» no contiene un ataque final obligatorio.');
}

/**
 * Check a song (built-in or from the local library) and return a clean copy. Every problem is a Spanish message that
 * names the field or bar, so a hand-written JSON file can be fixed from the error alone.
 */
export function validateSong(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('La canción no es un objeto JSON');
  const song = {
    title: str(raw.title, 80, 'title', true), composer: str(raw.composer, 120, 'composer'), arranger: str(raw.arranger, 120, 'arranger'),
    source: str(raw.source, 200, 'source'), notes: str(raw.notes, 600, 'notes'),
    level: raw.level ?? 1, key: raw.key ?? 'C', time: raw.time ?? [4, 4], bpm: raw.bpm ?? 80, pickup: raw.pickup ?? 0,
    rh: str(raw.rh, 20000, 'rh'), lh: str(raw.lh, 20000, 'lh'), chords: str(raw.chords, 8000, 'chords'),
    rh2: str(raw.rh2, 20000, 'rh2'), lh2: str(raw.lh2, 20000, 'lh2'),
  };
  if (raw.practiceGrouping !== undefined) {
    if (raw.practiceGrouping !== 'staff') throw new Error('«practiceGrouping» debe ser "staff"');
    song.practiceGrouping = raw.practiceGrouping;
  }
  if (raw.format !== undefined && (!Number.isInteger(raw.format) || raw.format < 1 || raw.format > SONG_FORMAT)) {
    throw new Error(`«format» debe ser un entero de 1 a ${SONG_FORMAT} (esta versión de Oído entiende hasta el ${SONG_FORMAT})`);
  }
  if (raw.format !== undefined) song.format = raw.format;
  const format = song.format ?? 1;
  const v2 = (field) => { if (format < 2) throw new Error(`«${field}» requiere "format": 2 o posterior`); };
  if (!Number.isInteger(song.level) || song.level < 0 || song.level >= SONG_LEVELS.length) throw new Error(`«level» debe ser un número de 0 a ${SONG_LEVELS.length - 1}`);
  if (!Object.hasOwn(KEYS, song.key)) throw new Error(`Tonalidad no admitida: ${song.key}`);
  if (!Array.isArray(song.time) || song.time.length !== 2) throw new Error('«time» debe ser [numerador, denominador], por ejemplo [3, 4] o [6, 8]');
  if (!Number.isFinite(song.bpm) || song.bpm < 30 || song.bpm > 260) throw new Error('«bpm» debe estar entre 30 y 260');
  song.bpm = Math.round(song.bpm);
  if (raw.openingTempoText !== undefined) {
    const openingTempoText = str(raw.openingTempoText, 48, 'openingTempoText');
    if (openingTempoText) song.openingTempoText = openingTempoText;
  }
  if (!song.rh && !song.lh) throw new Error('Hace falta al menos una mano («rh» o «lh»)');
  for (const k of ['rhClef', 'lhClef']) if (raw[k] !== undefined) {
    if (!['treble', 'bass'].includes(raw[k])) throw new Error(`«${k}» debe ser "treble" o "bass"`);
    song[k] = raw[k];
  }
  if (!song.chords) delete song.chords;
  for (const [k, hand] of [['rh2', 'rh'], ['lh2', 'lh']]) {
    if (!song[k]) delete song[k];
    else if (!song[hand]) throw new Error(`«${k}» es una segunda voz y necesita «${hand}»`);
  }
  if (raw.changes !== undefined) {
    if (!Array.isArray(raw.changes) || raw.changes.length > 100) throw new Error('«changes» debe ser una lista (como mucho 100 cambios)');
    song.changes = raw.changes.map((ch) => {
      if (!ch || typeof ch !== 'object' || !Number.isInteger(ch.bar)) throw new Error('Cada cambio necesita «bar» (número de compás)');
      if (ch.key === undefined && ch.time === undefined) throw new Error(`El cambio del compás ${ch.bar} no cambia nada («key» o «time»)`);
      return { bar: ch.bar, ...(ch.key !== undefined ? { key: ch.key } : {}), ...(ch.time !== undefined ? { time: ch.time } : {}) };
    });
  }
  if (raw.tempoChanges !== undefined) {
    if (!Array.isArray(raw.tempoChanges) || raw.tempoChanges.length > 100) throw new Error('«tempoChanges» debe ser una lista (como mucho 100 cambios)');
    song.tempoChanges = raw.tempoChanges.map((m) => {
      if (!m || !Number.isInteger(m.bar) || (m.beat !== undefined && !Number.isFinite(m.beat))
        || !Number.isInteger(m.bpm) || m.bpm < 30 || m.bpm > 260) {
        throw new Error('Cada cambio de tempo necesita «bar», «bpm» entero entre 30 y 260 y, opcionalmente, «beat»');
      }
      return { bar: m.bar, beat: m.beat ?? 1, bpm: m.bpm };
    });
  }
  if (raw.partialBars !== undefined) {
    if (!Array.isArray(raw.partialBars) || raw.partialBars.length > 100) throw new Error('Se admiten hasta 100 compases parciales.');
    song.partialBars = raw.partialBars.map((m) => {
      if (!m || !Number.isInteger(m.bar) || !Number.isFinite(m.beats)) throw new Error('Compás parcial no válido.');
      return { bar: m.bar, beats: m.beats };
    });
  }
  if (raw.repeats !== undefined) {
    if (!Array.isArray(raw.repeats) || raw.repeats.length > 100) throw new Error('Se admiten hasta 100 tramos de repetición.');
    song.repeats = raw.repeats.map((m) => {
      if (!m || !Number.isInteger(m.from) || !Number.isInteger(m.to) || !Number.isInteger(m.times) ||
          typeof m.explicitStart !== 'boolean') throw new Error('Tramo de repetición no válido: necesita «from», «to», «times» y «explicitStart».');
      if ((m.firstEnding !== undefined || m.secondEndingEnd !== undefined) &&
          (!Number.isInteger(m.firstEnding) || !Number.isInteger(m.secondEndingEnd))) throw new Error('Casillas de repetición no válidas.');
      if (m.open !== undefined) v2('repeats.open');
      if (m.endings !== undefined) {
        v2('repeats.endings');
        if (!Array.isArray(m.endings) || m.endings.length > 8) throw new Error(`Repetición del compás ${m.from}: «endings» debe ser una lista de casillas.`);
      }
      return { from: m.from, to: m.to, times: m.times, explicitStart: m.explicitStart,
        ...(m.firstEnding !== undefined && { firstEnding: m.firstEnding, secondEndingEnd: m.secondEndingEnd }),
        ...(m.open !== undefined && { open: m.open }),
        ...(m.endings !== undefined && { endings: m.endings.map((x) => ({ from: x?.from, to: x?.to, passes: x?.passes })) }) };
    });
  }
  if (raw.markers !== undefined) {
    v2('markers');
    if (!Array.isArray(raw.markers) || raw.markers.length > 8) throw new Error('«markers» debe ser una lista (como mucho 8 marcas)');
    song.markers = raw.markers.map((m) => ({ bar: m?.bar, kind: m?.kind }));
  }
  if (raw.jumps !== undefined) {
    v2('jumps');
    if (!Array.isArray(raw.jumps)) throw new Error('«jumps» debe ser una lista');
    song.jumps = raw.jumps.map((m) => ({ bar: m?.bar, kind: m?.kind, ...(m?.until !== undefined && { until: m.until }),
      ...(m?.withRepeats !== undefined && { withRepeats: m.withRepeats }) }));
  }
  if (raw.swing !== undefined) {
    v2('swing');
    if (!raw.swing || typeof raw.swing !== 'object') throw new Error('«swing» debe ser un objeto, por ejemplo {"unit": "e", "ratio": "triplet"}');
    song.swing = { unit: raw.swing.unit ?? 'e', ratio: raw.swing.ratio ?? 'triplet' };
  }
  if (raw.dynamics !== undefined) {
    if (!Array.isArray(raw.dynamics) || raw.dynamics.length > 300) throw new Error('Se admiten hasta 300 dinámicas.');
    const seen = new Set();
    song.dynamics = raw.dynamics.map((m) => {
      if (!m || !Number.isInteger(m.bar) || !Number.isFinite(m.beat ?? 1) || typeof m.kind !== 'string' ||
          (m.hand !== undefined && !['left', 'right'].includes(m.hand))) throw new Error('Dinámica no válida.');
      const key = `${m.bar}:${m.beat ?? 1}:${m.hand ?? ''}`;
      if (seen.has(key)) throw new Error(`Hay dos dinámicas para la misma mano y posición en el compás ${m.bar}.`);
      seen.add(key);
      return { bar: m.bar, beat: m.beat ?? 1, kind: m.kind, ...(m.hand && { hand: m.hand }) };
    });
  }
  const spanPoint = (m) => {
    if (!m || !Number.isInteger(m.bar) || !Number.isFinite(m.beat) || m.beat < 1) throw new Error('Extremo de indicación musical no válido.');
    return { bar: m.bar, beat: m.beat };
  };
  if (raw.crossStaffTies !== undefined) {
    if (!Array.isArray(raw.crossStaffTies) || raw.crossStaffTies.length > 2000) throw new Error('Se admiten hasta 2000 ligaduras entre pentagramas.');
    const endpoint = (point) => {
      if (!['rh', 'rh2', 'lh', 'lh2'].includes(point?.lane)) throw new Error('Voz no válida en una ligadura entre pentagramas.');
      return { ...spanPoint(point), lane: point.lane };
    };
    song.crossStaffTies = raw.crossStaffTies.map((tie) => {
      if (typeof tie?.pitch !== 'string') throw new Error('Falta la altura de una ligadura entre pentagramas.');
      return { pitch: tie.pitch, start: endpoint(tie.start), end: endpoint(tie.end) };
    });
  }
  if (raw.slurs !== undefined) {
    if (!Array.isArray(raw.slurs) || raw.slurs.length > 1000) throw new Error('Se admiten hasta 1000 ligaduras de fraseo.');
    song.slurs = raw.slurs.map((m) => {
      if (!m || !['left', 'right'].includes(m.hand) || ![1, 2].includes(m.voice) ||
          (m.side !== undefined && !['above', 'below'].includes(m.side))) throw new Error('Ligadura de fraseo no válida.');
      return { hand: m.hand, voice: m.voice, start: spanPoint(m.start), end: spanPoint(m.end), ...(m.side && { side: m.side }) };
    });
  }
  if (raw.wedges !== undefined) {
    if (!Array.isArray(raw.wedges) || raw.wedges.length > 500) throw new Error('Se admiten hasta 500 reguladores.');
    song.wedges = raw.wedges.map((m) => {
      if (!m || !['crescendo', 'diminuendo'].includes(m.kind) || (m.hand !== undefined && !['right', 'left'].includes(m.hand))
          || (m.niente !== undefined && typeof m.niente !== 'boolean')) throw new Error('Regulador no válido.');
      return { kind: m.kind, start: spanPoint(m.start), end: spanPoint(m.end),
        ...(m.hand && { hand: m.hand }), ...(m.niente && { niente: true }) };
    });
  }
  if (raw.pedal !== undefined) {
    v2('pedal');
    if (!Array.isArray(raw.pedal) || raw.pedal.length > 2000) throw new Error('«pedal» debe ser una lista (como mucho 2000 pedales)');
    song.pedal = raw.pedal.map((m) => ({ start: spanPoint(m?.start), end: spanPoint(m?.end) }));
  }
  if (raw.jointArpeggios !== undefined) {
    v2('jointArpeggios');
    if (!Array.isArray(raw.jointArpeggios) || raw.jointArpeggios.length > 500) throw new Error('«jointArpeggios» debe ser una lista (como mucho 500)');
    song.jointArpeggios = raw.jointArpeggios.map((m) => ({ ...spanPoint({ beat: 1, ...m }), ...(m.direction !== undefined && { direction: m.direction }) }));
  }
  let compiled = compilePiece(songPiece(song)); // throws with the bar that does not add up
  if (!compiled.perf.length) throw new Error(compiled.staves.some((st) => st.events.some((e) => e.notes.length))
    ? 'Solo hay notas opcionales. La canción necesita al menos un ataque obligatorio para poder practicarla.'
    : 'La canción no tiene ninguna nota');
  song.bars = compiled.bars;
  if (raw.freeEnding !== undefined) {
    if (raw.freeEnding !== true) throw new Error('«freeEnding» solo admite true');
    song.freeEnding = true;
    applyFreeEnding(compiled, format);
  }
  if (raw.tempoDirections !== undefined) {
    const first = compiled.firstBarNumber, last = first + compiled.bars - 1;
    if (!Array.isArray(raw.tempoDirections) || raw.tempoDirections.length > 100) throw new Error('«tempoDirections» debe ser una lista (como mucho 100 indicaciones)');
    song.tempoDirections = raw.tempoDirections.map((m, i) => {
      if (!m || !Object.hasOwn(TEMPO_DIRECTIONS, m.kind) || !Number.isInteger(m.bar) || m.bar < first || m.bar > last) {
        throw new Error(`Indicación de tempo no válida: comprueba «kind» y el compás (${first}–${last})`);
      }
      if (m.beat !== undefined) {
        v2('tempoDirections.beat');
        const bar = m.bar - first, min = bar === 0 && compiled.pickup ? compiled.barBeats - compiled.pickup : 0;
        if (!Number.isFinite(m.beat) || m.beat - 1 < min - 1e-6 || m.beat - 1 > compiled.barLens[bar] + 1e-6) {
          throw new Error(`«tempoDirections[${i}].beat» de la indicación de tempo fuera del compás ${m.bar}.`);
        }
      }
      return { bar: m.bar, kind: m.kind, ...(m.beat !== undefined && m.beat !== 1 && { beat: m.beat }) };
    }).sort((a, b) => a.bar - b.bar);
    if (song.tempoDirections.some((m, i, all) => i && m.bar === all[i - 1].bar)) throw new Error('«tempoDirections» admite una indicación por compás');
    compiled.tempoDirections = song.tempoDirections.map((m) => ({ ...m, bar: m.bar - first }));
  }
  if (raw.expression !== undefined) {
    const first = compiled.firstBarNumber, last = first + compiled.bars - 1;
    if (!Array.isArray(raw.expression) || raw.expression.length > 40) throw new Error('«expression» debe ser una lista (como mucho 40 pasajes)');
    song.expression = raw.expression.map((x) => {
      if (!x || !Object.hasOwn(EXPRESSION, x.kind) || !Number.isInteger(x.from) || !Number.isInteger(x.to)
        || x.from < first || x.to > last || x.from > x.to) throw new Error(`Pasaje expresivo no válido: usa «rit», «rall», «accel» o «rubato» y compases entre ${first} y ${last}`);
      const extra = {};
      for (const key of ['fromBeat', 'toBeat', 'target', 'hold']) if (x[key] !== undefined) {
        v2(`expression.${key}`);
        if (key === 'hold' ? typeof x.hold !== 'boolean' : !Number.isFinite(x[key])) throw new Error(`«${key}» del pasaje expresivo del compás ${x.from} no es válido`);
        if (key !== 'hold' && x.kind === 'rubato') throw new Error(`«${key}» no se aplica a rubato (compás ${x.from})`);
        extra[key] = x[key];
      }
      return { kind: x.kind, from: x.from, to: x.to, ...extra };
    }).sort((a, b) => a.from - b.from);
    if (song.expression.some((x, i, a) => i && x.from <= a[i - 1].to)) throw new Error('Los pasajes expresivos no pueden solaparse');
    compiled.expression = song.expression.map((x) => ({ ...x, from: x.from - first, to: x.to - first }));
  }
  if (format >= 2 && (song.expression || song.tempoDirections)) {
    // Real tempo ramps depend on the expression and a tempo marks: compile again with them.
    compiled = compilePiece(songPiece(song));
    if (song.freeEnding) applyFreeEnding(compiled, format);
  }
  song.sections = [];
  if (raw.sections !== undefined) {
    if (!Array.isArray(raw.sections) || raw.sections.length > 40) throw new Error('«sections» debe ser una lista (como mucho 40 secciones)');
    const first = compiled.firstBarNumber, last = first + compiled.bars - 1;
    for (const s of raw.sections) {
      const name = str(s?.name, 60, 'sections.name', true);
      if (!Number.isInteger(s.from) || !Number.isInteger(s.to) || s.from < first || s.to > last || s.from > s.to) {
        throw new Error(`La sección «${name}» debe ir de un compás a otro entre ${first} y ${last}`);
      }
      song.sections.push({ name, from: s.from - first, to: s.to - first });
    }
  }
  compiledSongs.set(song, { both: compiled });
  return song;
}

const compiledSongs = new WeakMap();
/** Whether some note is played by the hand of the other staff (per-note «:lh»/«:rh» or a whole token moved). */
const mixedHands = (c) => c.staves.some((st) => st.events.some((e) => e.notes.some((n) => n.hand && n.hand !== st.hand)));
/**
 * A song compiled for practice. options.unfold plays the written repeats, endings and jumps in order (bars keep their
 * printed numbers and pass); options.optional 'required' expects parenthesised notes like any other.
 */
function compiledSong(song, hand = 'both', { unfold = false, optional = 'free' } = {}) {
  const parts = compiledSongs.get(song) ?? {};
  if (!parts.both) parts.both = compilePiece(songPiece(song));
  const key = `${hand}|${unfold ? 'x' : ''}|${optional}`;
  if (key === 'both||free') { compiledSongs.set(song, parts); return parts.both; }
  if (!parts[key]) {
    let piece = songPiece(song);
    if (optional === 'required') piece.optionalNotes = 'required';
    if (unfold && hasForm(parts.both)) piece = unfoldPiece(piece, compilePiece(piece));
    const whole = hand === 'both' ? null : compiledSong(song, 'both', { unfold, optional });
    const c = hand === 'both' ? compilePiece(piece)
      : compilePiece(handPiece(piece, hand, song.practiceGrouping === 'staff' ? staffForPart(hand) : undefined, { mixed: mixedHands(parts.both) }));
    if (whole) {
      c.holds = whole.holds;
      if (whole.swingCells) c.swingCells = whole.swingCells;
      c.perf = indexAttacks(c.staves, c.holds, c.optionalNotes);
    }
    const last = whole?.perf.at(-1)?.freeEnding ?? parts.both.perf.at(-1)?.freeEnding;
    if (last && (!piece.unfolded || piece.freeEndingAllowed)) {
      markFreeEnding(c, last.pitchClasses, {
        bar: piece.unfolded ? c.bars - 1 : last.bar, inBar: last.inBar,
        ...(hand !== 'both' && { requiredPitchClasses: last.requiredPitchClasses }),
      });
    }
    parts[key] = c;
  }
  compiledSongs.set(song, parts);
  return parts[key];
}
/** The song has repeats, endings or jumps that change the order of bars when played. */
export const songHasForm = (song) => hasForm(compiledSong(song));

/** Practice sections: the whole song, the written ones, or phrases of 4 bars (8 in long songs; a pickup joins the first). */
export function songSections(song, compiled = compiledSong(song)) {
  const all = { id: 'all', name: 'Toda la canción', from: 0, to: compiled.bars - 1 };
  const label = (from, to) => {
    if (compiled.barPasses) return from === to ? `Compás ${barLabel(compiled, from)}` : `Compases ${barLabel(compiled, from)}–${barLabel(compiled, to)}`;
    const first = barNo(compiled, from), last = barNo(compiled, to);
    if (last === 0) return 'Anacrusa';
    if (first === last) return `Compás ${first}`;
    return `${first === 0 ? 'Anacrusa y compases 1' : `Compases ${first}`}–${last}`;
  };
  // IDs 0,1,… still identify the first occurrence of a named section. Extra
  // occurrences use their position in the actual traversal, not the printed bar.
  const list = [];
  for (const [index, section] of (song.sections ?? []).entries()) {
    const { from, to } = section;
    const visits = [];
    if (!compiled.barPasses) visits.push({ from, to });
    else for (let i=0; i<compiled.bars; i++) {
      const first = compiled.barPasses[i];
      if (first.bar !== from) continue;
      let j = i;
      while (j+1 < compiled.bars) {
        const pass = compiled.barPasses[j+1];
        if (pass.bar <= from || pass.bar > to || (pass.back ?? null) !== (first.back ?? null)) break;
        j++;
      }
      visits.push({ from:i, to:j });
    }
    const names = visits.map((v, k) => ({ ...v, id:k ? `${index}v${v.from}` : String(index),
      name: `${section.name}${visits.length > 1 ? ` · visita ${k+1}/${visits.length}` : ''} (${label(v.from,v.to).toLowerCase()})` }));
    list.push(...names);
    if (visits.length > 1 && visits.every((v,k) => !k || visits[k-1].to + 1 === v.from)) {
      list.push({ id:`${index}a`, from:visits[0].from, to:visits.at(-1).to, name:`${section.name} · todas las visitas seguidas` });
    }
  }
  const prefix = compiled.barPasses ? 'x' : '';
  if (!list.length && compiled.bars > 8) {
    const p = compiled.pickup ? 1 : 0, n = compiled.bars - p, size = n > 24 ? 8 : 4;
    for (let start = p; start < compiled.bars; start += size) {
      const from = start === p ? 0 : start;
      let to = Math.min(compiled.bars - 1, start + size - 1);
      if (compiled.bars - 1 - to <= Math.floor(size / 4)) to = compiled.bars - 1; // never leave a 1-bar scrap at the end
      list.push({ from, to, name: label(from, to), auto: true });
      if (to === compiled.bars - 1) break;
    }
  }
  return [all, ...list.map(({ auto, ...s }, i) => ({ ...s, id: s.id ?? `${auto ? prefix : ''}${i}` }))];
}

// ───────────────────────────── catalogue + local library ─────────────────────────────
const SONGS = new Map();
const BUILTIN_LEVELS = SONG_LEVELS.map(() => []);
for (const raw of BUILTIN_SONGS) {
  const song = Object.assign(validateSong(raw), { id: raw.id, builtin: true });
  SONGS.set(song.id, song); BUILTIN_LEVELS[song.level].push(song.id);
}
export const songById = (id) => SONGS.get(Number(id)) ?? null;
export const allSongs = () => [...SONGS.values()];

/** Stable id for a library file: the JSON's own id (1000–999999) or a hash of the file name. */
function libraryId(file, raw, taken) {
  let id = Number.isInteger(raw?.id) && raw.id >= 1000 && raw.id < 1e6 ? raw.id : null;
  if (id === null) {
    let h = 2166136261;
    for (const ch of String(file)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
    id = 1000 + (h % 900000);
  }
  while (taken.has(id)) id = id + 1 >= 1e6 ? 1000 : id + 1;
  return id;
}

/**
 * Replace the local library: [{file, song}] from GET /api/songs. Invalid entries are reported, never fatal.
 * Returns {added: [ids], errors: [{file, error}]}.
 */
export function registerLibrary(entries = []) {
  for (const s of [...SONGS.values()]) if (!s.builtin) SONGS.delete(s.id);
  const levels = BUILTIN_LEVELS.map((l) => [...l]);
  const added = [], errors = [];
  const ordered = [...entries].sort((a,b) => Number(!!b.uuid) - Number(!!a.uuid) ||
    String(a.file).localeCompare(String(b.file)) || (a.file < b.file ? -1 : 1));
  for (const { file = '', song: raw, id, uuid, revision, unverified } of ordered) {
    try {
      if (uuid && (!Number.isInteger(id) || id < 1000 || id >= 1e6 || SONGS.has(id) ||
          !/^[a-f0-9-]{36}$/.test(uuid) || !/^r1-[a-f0-9]{64}$/.test(revision))) throw new Error('Identidad de arreglo no válida.');
      const song = Object.assign(validateSong(raw), { id: uuid ? id : libraryId(file, raw, SONGS), file, builtin:false,
        ...(uuid ? {uuid,revision} : {}), ...(unverified ? {unverified:true} : {}) });
      SONGS.set(song.id, song); levels[song.level].push(song.id); added.push(song.id);
    } catch (e) { errors.push({ file, error: e.message }); }
  }
  songs.levels.forEach((l, i) => { l.items = levels[i]; });
  songs.allItems = [...SONGS.keys()].sort((a, b) => a - b);
  return { added, errors };
}

/** The song a setting points at, or the first of the level when it is unknown (a library file was removed). */
export function currentSong(settings, level) {
  const s = songById(settings.song);
  return s && (level === undefined || s.level === level) ? s : songById(songs.levels[level ?? 0].items[0]);
}

/** How a song is played in practice: repeats expand by default from format 2; optional-note attacks can be required. */
export function songPlayback(song, settings = {}) {
  const form = songHasForm(song);
  const unfold = form && (settings.songRepeats === 'expand' || (settings.songRepeats !== 'written' && song.format >= 2));
  const optional = settings.songOptional === 'required' ? 'required' : 'free';
  return { form, unfold, optional, hasOptional: compiledSong(song).staves.some((st) => st.events.some((e) => e.notes.some((n) => n.optional))) };
}

/**
 * Everything one take needs: the played hand(s) of the chosen section, the other hand as accompaniment, tempo and mode.
 */
export function songMaterial(song, settings) {
  const transport = songTransport(song, settings);
  const transported = (c) => transposeScore(c, transport);
  const playback = songPlayback(song, settings), how = { unfold: playback.unfold, optional: playback.optional };
  const hands = songHands(song, how);
  const hand = hands.length === 1 ? hands[0] : hands.includes(settings.songHand) ? settings.songHand : 'both';
  // With only one compulsory hand, still let the student play the other hand's written optional notes.
  const part = hands.length === 1 && playback.hasOptional && how.optional === 'free' ? 'both' : hand;
  const full = transported(compiledSong(song, part, how));
  const other = hand !== 'both' && hands.length === 2 ? transported(compiledSong(song, hand === 'right' ? 'left' : 'right', how)) : null;
  const cut = (c, s) => s.id === 'all' ? c : barExtract(c, s.from, s.to, { restartTies: true });
  // Preserve section ids when filtering so saved takes still refer to the same section.
  const sections = songSections(song, compiledSong(song, 'both', how)).filter((s) => s.id === 'all' || full.perf.some((e) => e.bar >= s.from && e.bar <= s.to)
    || full.staves.some((st) => st.events.find((e) => e.bar === s.from)?.notes.some((n) => n.tieIn)));
  const requested = String(settings.songSection ?? 'all');
  const matched = sections.find((s) => s.id === requested);
  // A safe preview is still useful, but a missing section must not start a different take.
  const section = matched ?? sections[0];
  const compiled = cut(full, section);
  const tempo = SONG_TEMPOS.includes(settings.songTempo) ? settings.songTempo : 100;
  const mode = settings.songMode === 'tempo' ? 'tempo' : 'study';
  const model = hand === 'both' ? compiled : cut(transported(compiledSong(song, 'both', how)), section);
  return { song, hand, hands, sections, section, selectionUnavailable: !matched, compiled, mode, tempo, playback, transport, outside: pianoRange(model),
    bpm: compiled.tempo.bpm * tempo / 100,
    accomp: other && settings.songAccomp !== false ? cut(other, section) : null,
    model,
    click: settings.songClick !== false };
}

/** Immutable location for a take, including repeated bars and cuts of cuts. */
export function songRoute(m, c = m.compiled) {
  const bars = Array.from({length:c.bars}, (_, bar) => {
    const visit = c.barPasses?.[bar], position = (c.fromBar ?? 0) + bar;
    return Object.freeze({ position, source:visit?.bar ?? position, printed:barNo(c,bar),
      visit:visit?.nth ?? 1, total:visit?.of ?? 1, back:visit?.back ?? null });
  });
  return Object.freeze({ id:m.song.uuid ?? m.song.id, revision:m.song.revision, expanded:m.playback.unfold,
    from:bars[0]?.position, to:bars.at(-1)?.position, bars:Object.freeze(bars) });
}

export const HAND_LABEL = { right: 'mano derecha', left: 'mano izquierda', both: 'las dos manos' };
const staffForPart = (part) => part === 'right' ? 'upper' : 'lower';

export function songVariant(m, tempo = m.tempo) {
  const arrangement = m.song.uuid ? `|${m.song.uuid}|${m.song.revision}` : '';
  const boundaries = m.section.id === 'all' ? '' : `|cut:${m.section.from}-${m.section.to}`;
  return `${m.hand}|${m.section.id}|${tempo}${m.playback.unfold ? '|rep' : ''}${m.playback.hasOptional && m.playback.optional === 'required' ? '|opt' : ''}${m.transport.scope}${boundaries}${arrangement}`;
}

/** Never infer independence for recordings made before automatic help was tracked. */
export function songHistory(trials, m) {
  const songTakes = trials.filter((t) => t.item === m.song.id && t.score);
  const known = songTakes.filter((t) => t.score.evidence === 1 && !m.song.unverified &&
    (!m.song.uuid || t.variant?.endsWith(`|${m.song.uuid}|${m.song.revision}`)));
  const here = known.filter((t) => t.score.mode === m.mode && t.variant === songVariant(m)
    && (m.mode === 'study' || (t.score.click === m.click && t.score.accomp === !!m.accomp)));
  const independent = here.filter((t) => !t.assisted);
  // A record always refers to the entire arrangement under the same playback policy.
  const fullHand = m.hands.length === 2 ? 'both' : m.hands[0];
  const whole = m.hand === fullHand && m.section.id === 'all' && m.mode === 'tempo';
  const records = whole ? known.filter((t) => t.ok && !t.assisted && t.score.mode === 'tempo' && t.score.pass &&
    t.score.click === m.click && t.score.accomp === false && Number.isFinite(t.score.bpm) &&
    SONG_TEMPOS.some((tempo) => t.variant === songVariant(m, tempo) &&
      t.score.bpm === m.compiled.tempo.bpm * tempo / 100)) : [];
  return { total: songTakes.length, historical: songTakes.length - known.length, attempts: here.length,
    independent: independent.length, passed: independent.filter((t) => t.ok).length,
    best: records.length ? Math.max(...records.map((t) => t.score.bpm)) : null };
}

export const songs = {
  id: 'songs', title: 'Canciones', inputMode: 'piece', visualOnly: true, manualLevels: true, introOnce: true,
  subtitle: 'Canciones populares por niveles: a tu ritmo (la partitura te espera) o con ritmo, con metrónomo y la otra mano de acompañamiento.',
  levels: BUILTIN_LEVELS.map((items) => ({ items: [...items], piece: true })),
  // Library ids are kept in the progress file even while data/songs is not loaded.
  validItem: (it) => Number.isInteger(it) && it >= 0 && it < 1e6,
  itemsFor: (settings, level) => [currentSong(settings, level).id],
  itemLabel: (item) => songById(item)?.title ?? `Canción ${item}`,
  levelLabel: (level) => SONG_LEVELS[level],
  levelDetail: (level) => `${songs.levels[level].items.length} canciones · ${songs.levels[level].items.map((id) => songById(id)?.title).join(', ')}`,
  // Readiness of the chosen song in the chosen way of playing: the last 4 independent takes, 3 of them passed.
  masteryRule: () => ({ window: 4, accuracy: 0.75, minPerItem: 0, perItem: 0 }),
  newQuestion(ctx) {
    const song = currentSong(ctx.settings, ctx.state.level), m = songMaterial(song, ctx.settings);
    if (m.selectionUnavailable) throw new Error('La sección elegida ya no está disponible. Elige otra sección.');
    return { item: song.id, piece: true, song: true, material: m, route:songRoute(m), compiled: m.compiled, mode: m.mode, bpm: m.bpm,
      accomp: m.mode === 'tempo' ? m.accomp : null, click: m.mode === 'tempo' && m.click,
      variant: songVariant(m),
      visualOnly: true, wildcard: false, target: 60 };
  },
  pieceIntro(item, level, settings) {
    const song = settings ? currentSong(settings, level) : songById(item);
    const full = transposeScore(compiledSong(song), songTransport(song, settings));
    return { compiled: barExtract(full, 0, Math.min(full.bars - 1, (full.pickup ? 1 : 0) + 3)), bpm: song.bpm,
      text: song.crossStaffTies?.length
        ? 'Esta pieza se practica con ambos pentagramas: algunas ligaduras pasan de uno al otro. Mantén la nota ligada sin volver a pulsarla. Empieza <b>A mi ritmo</b> y después prueba <b>Con ritmo</b> a un tempo más lento.'
        : song.practiceGrouping === 'staff'
          ? 'Puedes practicar por pentagramas: el pentagrama por sí solo no indica qué mano debe tocar cada nota. <b>A mi ritmo</b> espera cada ataque; <b>Con ritmo</b> permite ajustar el tempo y escuchar el otro pentagrama.'
          : 'Elige la canción, la mano y la sección en la tarjeta. <b>A mi ritmo</b>: la partitura espera todo lo que necesites en cada nota o acorde y te muestra el nombre si fallas dos veces. <b>Con ritmo</b>: hay una cuenta previa, metrónomo opcional y, si tocas una sola mano, la otra suena de acompañamiento; puedes bajar o subir el tempo. Lo que más ayuda: primero manos separadas a tu ritmo, después juntas despacio y, al final, subir poco a poco hacia el tempo recomendado.' };
  },
  lessonQuestion: () => null,
  describe: (q) => `${q.material.song.title} · ${keyName(q.compiled.key)}`,
  contextText(q) {
    const m = q.material, c = m.compiled;
    return [m.song.title, keyName(c.key), c.time.join('/'), songPracticeLabel(m.song, m.hand), m.section.id === 'all' ? `${c.bars - Number(!!c.pickup)} compases${c.pickup ? ' y anacrusa' : ''}${m.playback.unfold ? ' con repeticiones' : ''}` : m.section.name,
      ...(c.restartedTies ? ['Vuelve a pulsar la entrada ligada al comenzar este corte'] : []),
      m.mode === 'study' ? 'a mi ritmo' : `${m.bpm} ${tempoUnit(c)}${c.tempo.changes.length ? ' al inicio' : ''} (${m.tempo} %)`].join(' · ');
  },
  questionScript: () => ({ events: [], endAt: 0 }),
  resolutionScript: () => [],
  prompt: 'Toca la canción',
  hasContext: false,
};

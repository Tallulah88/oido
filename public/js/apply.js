// Musical application: short original pieces that join the skills. One question walks one piece through
// hear the pattern → recognise it in the score → right hand slowly → left hand slowly → both hands at tempo.
// Only the last step is scored and stored; the earlier ones are guided practice.
import { compilePiece, handPiece, keyName, pieceScript } from './score.js';
import { PIECE_RULE } from './piece-session.js';

/** Original material (written for Oído). Each has a one-bar pattern and two written distractors for recognition. */
export const APPLY_PIECES = [
  { title: 'Escalera', key: 'C', time: [4, 4], bpm: 66, patternBar: 1,
    rh: 'C4q D4q E4q C4q | E4q F4q G4h | G4e A4e G4e F4e E4q C4q | D4q B3q C4h',
    lh: 'C3h G3h | C3h E3h | F3h G3h | G2h C3h',
    distractors: ['E4q D4q C4h', 'E4h F4q G4q'] },
  { title: 'Vals', key: 'G', time: [3, 4], bpm: 80, patternBar: 1,
    rh: 'G4h B4q | D5q B4e C5e D5q | C5q B4q A4q | G4h.',
    lh: 'G2q [B2 D3]q [B2 D3]q | G2q [B2 D3]q [B2 D3]q | D3q [F#3 A3]q [F#3 A3]q | G2h.',
    distractors: ['D5q. C5e B4q', 'D5e C5e B4q D5q'] },
  { title: 'Canción', key: 'Dm', time: [4, 4], bpm: 63, patternBar: 1,
    rh: 'D4q E4q F4q A4q | A4q. G4e F4q E4q | D4q F4q E4q C#4q | D4w',
    lh: 'D3w | F3h A2h | Bb2h A2h | D3w',
    distractors: ['A4q G4q F4q E4q', 'A4q. Bb4e A4q G4q'] },
  { title: 'Marcha', key: 'F', time: [4, 4], bpm: 72, patternBar: 1,
    rh: 'C5q A4q F4q A4q | F4e G4e A4e Bb4e C5q rq | D5q C5q Bb4q G4q | F4h. rq',
    lh: 'F3h C3h | F3h C3h | Bb2h C3h | F2h. rq',
    distractors: ['F4e G4e A4e G4e F4q rq', 'F4q A4q C5q rq'] },
];

// A second location for each piece. Only the matching sound (including rhythm)
// determines the answer. Button position is sampled independently of this choice.
const alternate = [
  { bar:0, others:['C4q D4q F4q C4q','C4q E4q D4q C4q'] },
  { bar:2, others:['C5q A4q B4q','C5h A4q'] },
  { bar:2, others:['D4q F4q E4q C4q','D4q E4q F4q C#4q'] },
  { bar:0, others:['C5q A4q G4q A4q','C5q F4q A4q A4q'] },
];

export function optionOrder(length, rand=Math.random) {
  const values=Array.from({length},(_,i)=>i);
  for (let i=values.length-1;i>0;i--) {
    const j=Math.floor(rand()*(i+1));
    [values[i],values[j]]=[values[j],values[i]];
  }
  return values;
}
export function auralSignature(compiled) {
  return JSON.stringify(pieceScript(compiled,60).map(e=>[e.t,e.dur,e.notes]));
}

const pieceOf = (p) => ({ key: p.key, time: p.time, title: p.title,
  staves: [{ clef: 'treble', hand: 'right', voice: p.rh }, { clef: 'bass', hand: 'left', voice: p.lh }] });
const barOf = (voice, bar) => voice.split('|')[bar].trim();
const oneBar = (p, voice) => compilePiece({ key: p.key, time: p.time, staves: [{ clef: 'treble', hand: 'right', voice }] });

export function applyMaterial(item, useAlternate = false) {
  const p = APPLY_PIECES[item];
  const piece = pieceOf(p), compiled = compilePiece(piece);
  const {bar,others}=useAlternate?alternate[item]:{bar:p.patternBar,others:p.distractors};
  const voice = barOf(p.rh,bar);
  const target = {voice,compiled:oneBar(p,voice)};
  const options = [target,...others.map(v=>({voice:v,compiled:oneBar(p,v)}))];
  if (new Set(options.map(o=>auralSignature(o.compiled))).size!==options.length) {
    throw new Error('El motivo tiene más de una respuesta que suena igual.');
  }
  return { p, piece, compiled, right: compilePiece(handPiece(piece, 'right')), left: compilePiece(handPiece(piece, 'left')),
    motif:bar,pattern:target.compiled,target,options };
}

export const APPLY_STEPS = [
  { id: 'hear', label: 'Escucha el motivo' },
  { id: 'recognise', label: 'Encuéntralo en la partitura' },
  { id: 'right', label: 'Mano derecha despacio' },
  { id: 'left', label: 'Mano izquierda despacio' },
  { id: 'both', label: 'Las dos manos a tempo' },
];

export const apply = {
  id: 'apply', title: 'Aplicación musical', inputMode: 'piece', visualOnly: true,
  subtitle: 'Piezas breves originales: oye un motivo, reconócelo escrito, tócalo por manos y después la pieza entera a tempo.',
  levels: [{ items: [0, 1], piece: true }, { items: [0, 1, 2, 3], piece: true }],
  itemLabel: (item) => APPLY_PIECES[item]?.title ?? 'Pieza',
  levelLabel: (level) => ['Do y Sol mayor', 'También Re menor y Fa mayor'][level],
  levelDetail: (level) => `${level ? 4 : 2} piezas de cuatro compases a dos manos · ${(level ? APPLY_PIECES : APPLY_PIECES.slice(0, 2)).map((p) => keyName(p.key)).join(', ')}`,
  masteryRule: () => ({ ...PIECE_RULE, window: 6, minPerItem: 1, perItem: 0.5 }),
  newQuestion(ctx) {
    const item = ctx.pick(ctx.items), m = applyMaterial(item,ctx.rand()<0.5);
    const order = optionOrder(m.options.length,ctx.rand);
    return { item, piece: true, apply: true, compiled: m.compiled, material: m, step: 0, order,
      variant: m.p.title, mode: 'tempo', bpm: m.p.bpm, visualOnly: true, wildcard: false, target: 60 };
  },
  pieceIntro(item) {
    return { compiled: applyMaterial(item).compiled,
      text: 'Cada pieza se trabaja en cinco pasos: oír el motivo, encontrarlo escrito, tocar cada mano despacio y unir las dos manos a tempo. Si ya puedes juntarlas, no necesitas repetir las dos por separado. Solo se registra el conjunto como interpretación preparada. Si te atascas, la app propone volver al compás o a la mano que falla.' };
  },
  lessonQuestion: () => null,
  describe: (q) => `${q.material.p.title} · ${keyName(q.material.p.key)} · ${q.material.p.time[0]}/4`,
  contextText: (q) => `${q.material.p.title} · ${keyName(q.material.p.key)} · ${q.material.p.bpm} pulsos/min`,
  questionScript: () => ({ events: [], endAt: 0 }),
  resolutionScript: () => [],
  prompt: 'Sigue los pasos de la pieza',
  hasContext: false,
};

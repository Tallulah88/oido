// Multi-bar scores: a compact text notation, a compiler to timed performance events and an SVG engraver.
// Pitch tokens are spelled absolutely (F#4 is F sharp even in G major); the engraver decides which accidentals to print.
//   C4q  quarter · F#4e eighth · Bb3h. dotted half · [C4 E4 G4]h chord · rq rest · E4q~ tie into the next event · | bar

const STEPS = 'CDEFGAB';
const STEP_PC = [0, 2, 4, 5, 7, 9, 11];
const STEP_NAMES = { es: ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'], en: [...STEPS] };
/** Name as written (B♭ stays B♭ even though it is the A♯ key). */
const accidentalName = (alter) => ({ 1: '♯', [-1]: '♭', 2: '𝄪', [-2]: '𝄫', 0: '' }[alter]
  ?? (alter > 0 ? '♯' : '♭').repeat(Math.abs(alter)));
export const spelled = (n, sys = 'es') => STEP_NAMES[sys][STEPS.indexOf(n.step)] + accidentalName(n.alter);
/** Spell a known diatonic degree at its actual sounding MIDI pitch. The octave belongs to the written letter. */
export function degreePitch(key, degree, midi) {
  const root = STEPS.indexOf(key?.[0]);
  if (root < 0 || !Number.isInteger(degree) || degree < 1 || !Number.isInteger(midi)) return null;
  const index = (root + degree - 1) % 7;
  const natural = STEP_PC[index];
  const alter = ((midi - natural + 6) % 12 + 12) % 12 - 6;
  if (Math.abs(alter) > 2) return null;
  return { step: STEPS[index], alter, octave: (midi - natural - alter) / 12 - 1, midi };
}

export const DUR = { m: 32, l: 16, d: 8, w: 4, h: 2, q: 1, e: 0.5, s: 0.25, t: 0.125,
  u: 1 / 16, v: 1 / 32, a: 1 / 64, b: 1 / 128, c: 1 / 256 };
export const KEYS = { C: 0, G: 1, D: 2, A: 3, E: 4, F: -1, Bb: -2, Eb: -3, Ab: -4,
  Am: 0, Em: 1, Bm: 2, 'F#m': 3, 'C#m': 4, Dm: -1, Gm: -2, Cm: -3, Fm: -4,
  Db: -5, Gb: -6, Cb: -7, B: 5, 'F#': 6, 'C#': 7, Bbm: -5, Ebm: -6, Abm: -7, 'G#m': 5, 'D#m': 6, 'A#m': 7 };
const KEY_NAMES = { C: 'Do mayor', G: 'Sol mayor', D: 'Re mayor', A: 'La mayor', E: 'Mi mayor', F: 'Fa mayor', Bb: 'Si♭ mayor',
  Eb: 'Mi♭ mayor', Ab: 'La♭ mayor', Am: 'La menor', Em: 'Mi menor', Bm: 'Si menor', 'F#m': 'Fa♯ menor', 'C#m': 'Do♯ menor',
  Dm: 'Re menor', Gm: 'Sol menor', Cm: 'Do menor', Fm: 'Fa menor', Db: 'Re♭ mayor', Gb: 'Sol♭ mayor', Cb: 'Do♭ mayor',
  B: 'Si mayor', 'F#': 'Fa♯ mayor', 'C#': 'Do♯ mayor', Bbm: 'Si♭ menor', Ebm: 'Mi♭ menor', Abm: 'La♭ menor',
  'G#m': 'Sol♯ menor', 'D#m': 'Re♯ menor', 'A#m': 'La♯ menor' };
export const keyName = (key) => KEY_NAMES[key] ?? key;
const SHARPS = 'FCGDAEB', FLATS = 'BEADGCF';
export function keyAlter(fifths, step) {
  if (fifths > 0) return SHARPS.indexOf(step) < fifths ? 1 : 0;
  if (fifths < 0) return FLATS.indexOf(step) < -fifths ? -1 : 0;
  return 0;
}

export function parsePitch(text) {
  const m = /^([A-G])(#|b|x)?(-?\d)$/.exec(text);
  if (!m) throw new Error(`Altura no válida: ${text}`);
  const step = STEPS.indexOf(m[1]), alter = { '#': 1, b: -1, x: 2 }[m[2]] ?? 0, octave = Number(m[3]);
  const midi = 12 * (octave + 1) + STEP_PC[step] + alter;
  if (midi < 21 || midi > 108) throw new Error(`Fuera del teclado: ${text}`);
  return { step: m[1], alter, octave, midi, d: 7 * octave + step };
}

// Duration: m l d w h q e s t u v a b c (maxima through 1024th), then 2/3 for tuplets and . for a dot.
// Optional suffixes, in this order: ~ tie · /3 fingering (a chord lists one finger per note, low to high: /135; x marks a
// note without written fingering: /1x5) · ^ fermata · !, !up, !down arpeggio · @g/@m/@p ornament · %articulation ·
// :lh/:rh hand that plays it (format 2) · :up/:down staff it is drawn on (format 2).
// Inside a chord a single note may carry its own tie, parentheses (optional note) and hand: [C4~ (E4) G4:lh]q.
// In format 3, ((E4)) prints parentheses around a required/editorial note; (E4) remains optional.
const PITCH_TEXT = '[A-G](?:#|b|x)?-?\\d';
const TOKEN = new RegExp(`^(?:\\[([^\\]]+)\\]|(\\(\\(${PITCH_TEXT}\\)\\)|\\(${PITCH_TEXT}\\)|${PITCH_TEXT})|(r))([mldwhqestuvabc])([23]?)(\\.?)(~?)(?:\\/([1-5x]+))?(\\^?)(!(?:up|down)?)?(?:@([gmp])(${PITCH_TEXT}))?(?:%(staccato|tenuto|accent|space))?(?::(lh|rh))?(?::(up|down))?$`);
const CHORD_PART = new RegExp(`^(?:\\(\\((${PITCH_TEXT})\\)\\)|\\((${PITCH_TEXT})\\)|(${PITCH_TEXT}))(~)?(?::(lh|rh))?$`);
const HAND_OF = { lh: 'left', rh: 'right' };
const ARTICULATION = { staccato: [0xe4a2, 'Staccato'], tenuto: [0xe4a4, 'Tenuto'], accent: [0xe4a0, 'Acento'] };
export const DYNAMICS = { ppp: .38, pp: .49, p: .62, mp: .8, mf: 1, f: 1.17, ff: 1.31, fff: 1.39 };
export function dynamicAt(c, hand, beat) {
  const ramp = c.wedgePlayback?.[hand]?.find((m) => beat >= m.from && beat < m.to);
  if (ramp) return ramp.initial + (ramp.final - ramp.initial) * (beat - ramp.from) / (ramp.to - ramp.from);
  let level = c.initialDynamics?.[hand] ?? 1;
  for (const mark of c.dynamics ?? []) {
    if (mark.beat > beat + EPS) break;
    if (!mark.hand || mark.hand === hand) level = DYNAMICS[mark.kind];
  }
  return level;
}
const ORNAMENTS = { m: [0xe56d, 'Mordente inferior'], p: [0xe56c, 'Mordente superior'], g: [0xe562, 'Apoyatura'] };
/**
 * One written event. `needs`/`needs3` list the format-specific features it uses, so compilePiece refuses them in older
 * files instead of silently changing what an existing format means.
 */
export function parseToken(token) {
  const m = TOKEN.exec(token);
  if (!m) throw new Error(`Símbolo no válido: ${token}`);
  const needs = [], needs3 = [];
  const base = DUR[m[4]], tuplet = Number(m[5]), dotted = !!m[6];
  if (tuplet === 2 && dotted) throw new Error('Todavía no se admiten dosillos con puntillo');
  const dur = base * (tuplet === 2 ? 3 / 2 : tuplet === 3 ? 2 / 3 : 1) * (dotted ? 1.5 : 1), fermata = !!m[9];
  const shape = { base, dotted, ...(tuplet ? { tuplet } : {}) };
  const arpeggio = m[10];
  const ornament = m[11] && { kind: m[11], note: parsePitch(m[12]) };
  const hand = m[14] && HAND_OF[m[14]], drawOn = m[15];
  if (hand) needs.push('mano :lh/:rh');
  if (drawOn) needs.push('pentagrama :up/:down');
  if (ornament && !m[2]) throw new Error('Un adorno necesita una sola nota principal');
  if (arpeggio && !m[1]) throw new Error('Un arpegio necesita un acorde');
  if (m[3]) {
    const spacer = m[13] === 'space';
    if (m[13] && !spacer) throw new Error('Un silencio no lleva articulación');
    if (spacer && fermata) throw new Error('Un espacio gráfico no lleva calderón');
    if (m[7]) throw new Error('Un silencio no se liga');
    if (m[8]) throw new Error('Un silencio no lleva digitación');
    if (hand) throw new Error('Un silencio no lleva mano');
    return { rest: true, dur, ...shape, notes: [], fermata, ...(spacer ? { spacer } : {}), ...(drawOn ? { drawOn } : {}), ...(needs.length ? { needs } : {}) };
  }
  if (m[13] === 'space') throw new Error('Un espacio gráfico no contiene notas');
  const parts = (m[1] ? m[1].trim().split(/\s+/) : [m[2]]).map((p) => {
    const part = CHORD_PART.exec(p);
    if (!part || (!m[1] && (part[4] || part[5]))) throw new Error(`Símbolo no válido: ${token}`);
    const optional = part[2] !== undefined, parenthetical = part[1] !== undefined;
    if (optional) needs.push('nota opcional ( )');
    if (parenthetical) needs3.push('Paréntesis editoriales (( ))');
    if (part[5]) needs.push('mano :lh/:rh');
    return { ...parsePitch(part[1] ?? part[2] ?? part[3]), own: !!part[4],
      ...(optional ? { optional: true } : {}), ...(parenthetical ? { parenthetical: true } : {}),
      ...(part[5] ? { hand: HAND_OF[part[5]] } : {}) };
  });
  const notes = parts.sort((a, b) => a.d - b.d);
  if (arpeggio && notes.length < 2) throw new Error('Un arpegio necesita al menos dos notas');
  if (new Set(notes.map((n) => n.midi)).size !== notes.length) throw new Error(`Nota repetida en un acorde: ${token}`);
  if (m[8] && m[8].length !== notes.length) throw new Error(`La digitación de ${token} necesita un dedo (o x) por nota, de grave a agudo`);
  if (m[8]?.includes('x')) {
    if (!/[1-5]/.test(m[8])) throw new Error(`La digitación de ${token} no indica ningún dedo: omítela`);
    needs.push('digitación parcial x');
  }
  if (ornament && ornament.note.midi === notes[0].midi) throw new Error('El adorno y la nota principal necesitan alturas distintas');
  return { rest: false, dur, ...shape, fermata, ...(arpeggio ? { arpeggio: arpeggio.slice(1) || 'plain' } : {}), ...(ornament ? { ornament } : {}),
    ...(m[13] ? { articulation: m[13] } : {}), ...(hand ? { hand } : {}), ...(drawOn ? { drawOn } : {}), ...(needs.length ? { needs: [...new Set(needs)] } : {}),
    ...(needs3.length ? { needs3: [...new Set(needs3)] } : {}),
    notes: notes.map(({ own, ...n }, i) => ({ ...n, tieOut: !!m[7] || own, tieIn: false,
      ...(m[8] && m[8][i] !== 'x' ? { finger: Number(m[8][i]) } : {}) })) };
}
/** Staff directives written between notes: clef changes and octave lines (they change the drawing, never the pitch). */
const DIRECTIVES = { '{treble}': { clef: 'treble' }, '{bass}': { clef: 'bass' }, '{8va}': { ott: 1 }, '{8vb}': { ott: -1 }, '{loco}': { ott: 0 } };

// ───────────────────────────── chord symbols ─────────────────────────────
const CHORD = /^(?:([A-G])(#|b)?((?:6\/9|[^/\s])*))?(?:\/([A-G])(#|b)?)?$/;
// Chord-quality grammar, read left to right: one triad colour, one main extension, then suspensions, alterations,
// additions and omissions, optionally in parentheses («Gsus4(add9)», «C7(b9,#11)», «Am(maj7)», «Bø7», «Eb13sus4»).
const QUALITY_PARTS = [
  ['triad', /^(?:min|m|-)(?!aj)/], ['triad', /^(?:dim|°)/], ['triad', /^ø/], ['triad', /^(?:aug|\+)/],
  ['ext', /^(?:maj|Maj|M|Δ)(?:7|9|11|13)?/], ['ext', /^(?:6\/9|69|6|7|9|11|13|5)/],
  ['more', /^sus[24]?/], ['more', /^add[#b]?(?:2|4|6|9|11|13)/], ['more', /^[#b](?:5|9|11|13)/], ['more', /^(?:no|omit)[35]/], ['more', /^alt/],
];
function validQuality(q) {
  let rest = q, depth = 0, triad = 0, ext = 0;
  while (rest) {
    if (rest[0] === '(') { if (depth) return false; depth++; rest = rest.slice(1); continue; }
    if (rest[0] === ')') { if (!depth) return false; depth--; rest = rest.slice(1); continue; }
    if (rest[0] === ',' && depth) { rest = rest.slice(1); continue; }
    const hit = QUALITY_PARTS.find(([, re]) => re.test(rest));
    if (!hit) return false;
    if (hit[0] === 'triad' && (++triad > 1 || ext)) return false;
    if (hit[0] === 'ext' && ++ext > 1 && !/^(?:maj|Maj|M|Δ)/.test(rest)) return false;
    rest = rest.slice(hit[1].exec(rest)[0].length);
  }
  return depth === 0;
}
/** «C», «Am7», «F#m7b5», «Gsus4(add9)», «C7(b9)», «C/G», «/B» (same harmony over a new bass). */
export function parseChordSymbol(text) {
  const m = CHORD.exec(text);
  if (!m || (!m[1] && !m[4]) || (m[1] && !validQuality(m[3]))) throw new Error(`Cifrado no válido: ${text}`);
  return { root: m[1] ? { step: m[1], alter: { '#': 1, b: -1 }[m[2]] ?? 0 } : null, quality: m[1] ? m[3] : '',
    bass: m[4] ? { step: m[4], alter: { '#': 1, b: -1 }[m[5]] ?? 0 } : null };
}
const QUALITY_LABEL = { es: { aug: '+', m7b5: 'm7♭5', mmaj7: 'm(maj7)' }, en: { aug: '+', m7b5: 'm7♭5', mmaj7: 'm(maj7)' } };
const stepName = (p, sys) => spelled(p, sys);
export function chordLabel(ch, sys = 'es') {
  const q = QUALITY_LABEL[sys]?.[ch.quality] ?? ch.quality.replace(/b(?=5|9|11|13)/g, '♭').replace(/#/g, '♯').replace(/^aug/, '+');
  return `${ch.root ? stepName(ch.root, sys) + q : ''}${ch.bass ? `/${stepName(ch.bass, sys)}` : ''}`;
}

/** One segment per bar («C | G7 | C F@3 | …»). Without @beat the symbols share the bar evenly. */
function parseChords(text, bars, barLens, barStarts, shift) {
  const segs = String(text).trim().replace(/\|\s*$/, '').split('|');
  if (segs.length !== bars) throw new Error(`El cifrado tiene ${segs.length} compases y la pieza ${bars}`);
  const out = [];
  segs.forEach((seg, bar) => {
    const toks = seg.trim().split(/\s+/).filter((t) => t && t !== '%');
    const barBeats = barLens[bar], start = bar === 0 ? shift : 0, step = (barBeats - start) / Math.max(1, toks.length);
    toks.forEach((tok, k) => {
      const [sym, at] = tok.split('@');
      let inBar = start + k * step;
      if (at !== undefined) {
        inBar = Number(at) - 1;
        if (!Number.isFinite(inBar) || inBar < start || inBar >= barBeats) throw new Error(`Pulso de cifrado no válido: ${tok}`);
      } else if (Math.abs(inBar * 2 - Math.round(inBar * 2)) > 1e-9) throw new Error(`Indica el pulso de ${tok} con @ (compás ${bar + 1})`);
      out.push({ bar, inBar, beat: barStarts[bar] + inBar, ...parseChordSymbol(sym) });
    });
  });
  return out.sort((a, b) => a.beat - b.beat);
}

/** Bar label as printed: with a pickup (anacrusis) the first full bar is 1 and the pickup is 0. */
export const barNo = (c, bar) => c.barNumbers?.[bar] ?? (c.firstBarNumber ?? 1) + bar;
/** Printed bar number plus the pass when the piece is played with its repeats: «18 (2.ª vez)». */
export function barLabel(c, bar) {
  const pass = c.barPasses?.[bar];
  if (!pass) return String(barNo(c, bar));
  const extra = pass.back ? JUMP_LABELS[pass.back] : pass.nth > 1 ? `${pass.nth}.ª vez` : '';
  return extra ? `${barNo(c, bar)} (${extra})` : String(barNo(c, bar));
}
/** Length in beats of a bar (bars may change metre) and the bar holding a piece beat. */
export const barLen = (c, bar) => c.barLens?.[bar] ?? c.barBeats;
export const barTime = (c, bar) => c.timeBars?.[bar] ?? c.time ?? [barLen(c, bar), 4];
export const barPulse = (c, bar) => {
  const [n, d] = barTime(c, bar);
  return d === 8 && n >= 6 && n % 3 === 0 ? 1.5 : 4 / d;
};
export const tempoUnit = (c) => barPulse(c, 0) !== 1 ? 'negras/min' : 'pulsos/min';
export const EXTRA_METERS = Object.freeze(['2/2', '3/2', '3/8', '6/8', '9/8', '12/8']);
const supportedTime = ([n, d], min) => Number.isInteger(n) && Number.isInteger(d) &&
  (d === 4 ? n >= min && n <= 7 : EXTRA_METERS.includes(`${n}/${d}`));
export function barOfBeat(c, beat) {
  const starts = c.barStarts;
  if (!starts) { const shift = c.pickup ? c.barBeats - c.pickup : 0; return Math.floor((beat + shift) / c.barBeats + 1e-9); }
  let bar = 0;
  while (bar + 1 < starts.length && starts[bar + 1] <= beat + 1e-9) bar++;
  return bar;
}

const EPS = 1e-6;
/**
 * Validate and time a piece. Beats are quarter notes. Performance events merge the attacks of all staves; tied
 * continuations are sustained, not played again, so they never become expected attacks.
 * piece.changes: [{bar, key?, time?}] (bar = index from 0) changes key or metre from that bar on.
 * A stave with layer: 2 is a second voice drawn on the previous stave of the same hand (stems down, own rhythm).
 */
export function compilePiece(piece) {
  const format = piece.format ?? 1;
  if (![1, 2, 3].includes(format)) throw new Error('«format» debe ser 1, 2 o 3');
  const fifths = KEYS[piece.key];
  if (!Object.hasOwn(KEYS, piece.key)) throw new Error(`Tonalidad no admitida: ${piece.key}`);
  const [num, den] = piece.time ?? [4, 4];
  if (!supportedTime([num, den], 2)) throw new Error('Compás no admitido');
  const barBeats = num * 4 / den;
  const pickup = piece.pickup ?? 0;
  if (!(pickup === 0 || (pickup > 0 && pickup < barBeats && Number.isInteger(pickup * 4)))) throw new Error('Anacrusa no válida');
  // With a pickup, bar 0 holds only its last `pickup` beats: positions inside the bar stay musical (a quarter pickup in
  // 3/4 is on beat 3) and the piece's beat 0 is the first written attack.
  const shift = pickup ? barBeats - pickup : 0;
  const texts = piece.staves.map((st) => st.voice.trim().replace(/\|\s*$/, '').split('|'));
  const bars = texts[0]?.length ?? 0;
  if (texts.some((t) => t.length !== bars)) throw new Error('Los pentagramas tienen distinto número de compases');
  // Key and metre per bar.
  const keyBars = Array(bars).fill(piece.key), timeBars = Array(bars).fill([num, den]);
  for (const ch of [...(piece.changes ?? [])].sort((a, b) => a.bar - b.bar)) {
    if (!Number.isInteger(ch.bar) || ch.bar < 1 || ch.bar >= bars) throw new Error(`Cambio en un compás que no existe (${ch.bar})`);
    if (ch.key !== undefined && !Object.hasOwn(KEYS, ch.key)) throw new Error(`Tonalidad no admitida: ${ch.key}`);
    if (ch.time !== undefined && !(Array.isArray(ch.time) && ch.time.length === 2 && supportedTime(ch.time, 1))) {
      throw new Error(`Cambio de compás no admitido: ${ch.time}`);
    }
    for (let b = ch.bar; b < bars; b++) { if (ch.key !== undefined) keyBars[b] = ch.key; if (ch.time) timeBars[b] = ch.time; }
  }
  const barLens = timeBars.map(([n, d]) => n * 4 / d);
  const partialBars = new Set();
  for (const { bar, beats } of piece.partialBars ?? []) {
    if (!Number.isInteger(bar) || bar < 1 || bar >= bars || !Number.isFinite(beats) ||
        beats <= EPS || beats >= barLens[bar] - EPS || partialBars.has(bar)) {
      throw new Error(`Compás parcial no válido: compás ${bar + (pickup ? 0 : 1)}.`);
    }
    partialBars.add(bar);
    barLens[bar] = beats;
  }
  const barStarts = [];
  for (let b = 0, s = 0 - shift; b < bars; b++) { barStarts.push(s); s += barLens[b]; }
  const label = (bar) => bar + (pickup ? 0 : 1);
  const repeats = normalizeRepeats(piece.repeats, bars, label, format);
  const { markers, jumps } = normalizeNavigation(piece, bars, label, repeats);
  let drawn = -1;
  const staves = piece.staves.map((st, si) => {
    const layer = st.layer === 2 ? 2 : 1;
    let clef = st.clef;
    if (layer === 2) {
      const parent = piece.staves.slice(0, si).reverse().find((p) => p.layer !== 2);
      if (!parent || (parent.hand ?? null) !== (st.hand ?? null)) throw new Error('La segunda voz debe ir después del pentagrama de su mano');
      clef = parent.clef;
    } else drawn++;
    if (!['treble', 'bass', 'rhythm'].includes(clef)) throw new Error('Clave no válida');
    const events = [], marks = [];
    texts[si].forEach((m, bar) => {
      const beats = barLens[bar];
      let inBar = bar === 0 ? shift : 0;
      for (const tok of m.trim().match(/\[[^\]]*\]\S*|\S+/g) ?? []) {
        if (tok.startsWith('{')) {
          if (!DIRECTIVES[tok]) throw new Error(`Indicación no válida: ${tok} (compás ${bar + (pickup ? 0 : 1)})`);
          if (clef === 'rhythm') throw new Error('Una línea de ritmo no admite cambios de clave ni de octava');
          marks.push({ pos: barStarts[bar] + inBar, ...DIRECTIVES[tok] });
          continue;
        }
        let e;
        try { e = parseToken(tok); } catch (err) { throw new Error(`${err.message} (compás ${bar + (pickup ? 0 : 1)})`); }
        if (e.needs && format < 2) throw new Error(`${e.needs[0]} requiere "format": 2 (${tok}, compás ${bar + (pickup ? 0 : 1)})`);
        if (e.needs3 && format < 3) throw new Error(`${e.needs3[0]} requiere "format": 3 (${tok}, compás ${bar + (pickup ? 0 : 1)})`);
        if (e.ornament && clef === 'rhythm') throw new Error('Una línea de ritmo no admite adornos de altura');
        const laneHand = st.hand ?? (clef === 'bass' ? 'left' : 'right');
        for (const n of e.notes) n.hand ??= e.hand ?? laneHand;
        if (piece.onlyHand && !e.rest) {
          e.notes = e.notes.filter((n) => n.hand === piece.onlyHand);
          if (!e.notes.length) {
            for (const key of ['arpeggio', 'ornament', 'articulation', 'hand']) delete e[key];
            Object.assign(e, { rest: true, spacer: true, fermata: false });
          } else if (e.arpeggio && e.notes.length < 2) delete e.arpeggio;
        }
        events.push({ ...e, staff: si, bar, inBar, beat: barStarts[bar] + inBar, index: events.length });
        inBar += e.dur;
      }
      if (Math.abs(inBar - beats) > EPS) {
        const label = pickup ? `${bar === 0 ? 'La anacrusa' : `El compás ${bar}`}` : `El compás ${bar + 1}`;
        const got = Math.round((inBar - (bar === 0 ? shift : 0)) * 1000) / 1000;
        throw new Error(`${label} (pentagrama ${si + 1}) dura ${got} pulsos, no ${bar === 0 && pickup ? pickup : beats}`);
      }
    });
    events.forEach((e, i) => {
      for (const n of e.notes) {
        if (!n.tieOut) continue;
        const next = events[i + 1]?.notes.find((x) => x.midi === n.midi);
        if (!next) throw new Error(`Ligadura sin nota de destino en el compás ${e.bar + (pickup ? 0 : 1)}`);
        if (next.hand !== n.hand) throw new Error(`Ligadura entre notas de manos distintas en el compás ${e.bar + (pickup ? 0 : 1)}`);
        if (!!next.optional !== !!n.optional && format < 3) {
          throw new Error(`Una ligadura entre notas opcionales y obligatorias requiere "format": 3 (compás ${e.bar + (pickup ? 0 : 1)})`);
        }
        next.tieIn = true;
      }
    });
    return { clef, hand: st.hand ?? (clef === 'bass' ? 'left' : 'right'), layer, draw: drawn, events, marks,
      ...(st.practiceStaff && { practiceStaff: st.practiceStaff }) };
  });
  for (const st of staves) for (const e of st.events) if (e.drawOn) {
    if (drawn < 1 && piece.pruned) { delete e.drawOn; continue; }
    if (drawn < 1) throw new Error(`«:${e.drawOn}» necesita dos pentagramas (compás ${e.bar + (pickup ? 0 : 1)})`);
    e.drawStaff = e.drawOn === 'up' ? 0 : 1;
    if (e.drawStaff === st.draw) delete e.drawStaff;
  }
  if (piece.onlyHand && !piece.pruned) {
    // Practising one hand keeps only the staves where that hand has something to read.
    const used = new Set(staves.flatMap((st) => st.events.filter((e) => !e.rest).map((e) => e.drawStaff ?? st.draw)));
    const keep = piece.staves.filter((_, si) => used.has(staves[si].draw));
    if (keep.length && keep.length < piece.staves.length) return compilePiece({ ...piece, staves: keep, pruned: true });
  }
  resolveCrossStaffTies(staves, piece.crossStaffTies);
  // Clef and octave line per event, shared by every voice drawn on the same staff.
  // An event moved to the other staff (:up/:down) reads that staff's clef and octave line.
  const drawnMarks = Array.from({ length: drawn + 1 }, (_, d) => staves.filter((st) => st.draw === d).flatMap((st) => st.marks).sort((a, b) => a.pos - b.pos));
  const drawnClef = Array.from({ length: drawn + 1 }, (_, d) => staves.find((st) => st.draw === d)?.clef);
  for (const st of staves) {
    for (const e of st.events) {
      const d = e.drawStaff ?? st.draw;
      let clef = d === st.draw ? st.clef : drawnClef[d], ott = 0;
      for (const mk of drawnMarks[d]) { if (mk.pos > e.beat + EPS) break; if (mk.clef) clef = mk.clef; if (mk.ott !== undefined) ott = mk.ott; }
      e.clef = clef; e.ott = ott;
    }
  }
  for (const st of staves) delete st.marks;
  const holds = holdSpans(staves);
  for (const m of repeats) {
    if (staves.some((st) => st.events.some((e) => e.bar === m.from && e.notes.some((n) => n.tieIn)
        && Math.abs(e.beat - Math.max(0, barStarts[m.from])) < EPS))) {
      throw new Error(`La repetición del compás ${m.from + (pickup ? 0 : 1)} empieza con una ligadura entrante.`);
    }
  }
  const at = ({ bar, inBar }, end, what) => {
    const first = pickup && bar === 0 ? shift : 0;
    if (!Number.isInteger(bar) || bar < 0 || bar >= bars || !Number.isFinite(inBar) ||
        inBar < first - EPS || (end ? inBar > barLens[bar] + EPS : inBar >= barLens[bar] - EPS)) {
      throw new Error(`${what} fuera del compás ${Number.isInteger(bar) ? label(bar) : '?'}.`);
    }
    return { bar, inBar, beat: barStarts[bar] + inBar };
  };
  const needs2 = (what) => { if (format < 2) throw new Error(`${what} requiere "format": 2`); };
  if (piece.jointArpeggios?.length) needs2('«jointArpeggios»');
  for (const [id, m] of (piece.jointArpeggios ?? []).entries()) {
    const point = at(m, false, 'Arpegio conjunto');
    const events = staves.flatMap((st) => st.events.filter((e) => !e.rest && notePosition(e) === notePosition(point)).map((e) => ({ e, st })));
    const drawnStaves = new Set(events.map(({ e, st }) => e.drawStaff ?? st.draw));
    if (drawnStaves.size < 2 && !piece.pruned && !piece.onlyHand) throw new Error(`El arpegio conjunto del compás ${label(m.bar)} necesita notas en los dos pentagramas a la vez.`);
    if (!['up', 'down', 'plain', undefined].includes(m.direction)) throw new Error('Dirección de arpegio no válida: "up", "down" o sin indicar.');
    for (const { e } of events) { e.arpeggio = m.direction ?? 'plain'; e.jointArpeggio = id; }
  }
  if (piece.pedal?.length) needs2('«pedal»');
  const pedal = (piece.pedal ?? []).map((m) => {
    const start = at(m.start, false, 'Inicio de pedal'), end = at(m.end, true, 'Final de pedal');
    if (end.beat <= start.beat + EPS) throw new Error(`El pedal del compás ${label(m.start.bar)} debe levantarse después de bajarse.`);
    return { start, end };
  }).sort((a, b) => a.start.beat - b.start.beat);
  if (pedal.some((m, i) => i && m.start.beat < pedal[i - 1].end.beat - EPS)) throw new Error('Dos indicaciones de pedal se solapan: un cambio de pedal termina una y empieza la siguiente en el mismo punto.');
  let swing;
  if (piece.swing !== undefined) {
    needs2('«swing»');
    const { unit = 'e', ratio = 'triplet' } = piece.swing ?? {};
    const long = ratio === 'triplet' ? 2 / 3 : ratio;
    if (!['e', 's'].includes(unit) || !Number.isFinite(long) || long < 0.5 || long > 0.75) {
      throw new Error('«swing» necesita «unit» "e" o "s" y «ratio» "triplet" o un número entre 0.5 y 0.75');
    }
    swing = { unit, ratio, long, period: 2 * DUR[unit] };
  }
  const optionalNotes = piece.optionalNotes === 'required' ? 'required' : 'free';
  const perf = indexAttacks(staves, holds, optionalNotes);
  const chords = piece.chords ? parseChords(piece.chords, bars, barLens, barStarts, shift) : [];
  const total = bars ? barStarts[bars - 1] + barLens[bars - 1] : 0;
  const tempo = piece.bpm === undefined ? undefined : tempoTrack(piece.bpm, (piece.tempoChanges ?? []).map((m) => {
    const first = pickup && m.bar === 0 ? shift : 0;
    if (!Number.isInteger(m.bar) || m.bar < 0 || m.bar >= bars || !Number.isFinite(m.inBar)
      || m.inBar < first - EPS || m.inBar >= barLens[m.bar] - EPS || !Number.isInteger(m.bpm) || m.bpm < 30 || m.bpm > 260) {
      throw new Error(`Cambio de tempo no válido en el compás ${m.bar + (pickup ? 0 : 1)}`);
    }
    return { ...m, beat: Math.max(0, barStarts[m.bar] + m.inBar) };
  }));
  const dynamics = (piece.dynamics ?? []).map((m) => {
    const first = pickup && m.bar === 0 ? shift : 0;
    if (!Number.isInteger(m.bar) || m.bar < 0 || m.bar >= bars || !Number.isFinite(m.inBar) ||
        m.inBar < first - EPS || m.inBar >= barLens[m.bar] - EPS || !Object.hasOwn(DYNAMICS, m.kind) ||
        (m.hand != null && !['left', 'right'].includes(m.hand))) {
      throw new Error(`Dinámica no válida en el compás ${m.bar + (pickup ? 0 : 1)}`);
    }
    return { ...m, beat: Math.max(0, barStarts[m.bar] + m.inBar) };
  }).sort((a, b) => a.beat - b.beat || Number(!!a.hand) - Number(!!b.hand));
  const slurPoints = piece.slurs?.length && new Map(staves.map((st) => [voiceKey(st), new Set(st.events
    .filter((e) => !e.rest).map(notePosition))]));
  for (const m of piece.slurs ?? []) {
    const points = slurPoints.get(`${m.hand}:${m.voice}`);
    if (!points?.has(notePosition(m.start)) || !points.has(notePosition(m.end)) ||
        m.end.bar < m.start.bar || (m.end.bar === m.start.bar && m.end.inBar <= m.start.inBar + EPS)) {
      throw new Error(`La ligadura de fraseo del compás ${m.start.bar + (pickup ? 0 : 1)} debe enlazar dos notas de la misma voz.`);
    }
  }
  const wedges = (piece.wedges ?? []).map((m) => {
    const point = ({ bar, inBar }, end) => {
      const first = pickup && bar === 0 ? shift : 0;
      if (!Number.isInteger(bar) || bar < 0 || bar >= bars || !Number.isFinite(inBar) ||
          inBar < first - EPS || (end ? inBar > barLens[bar] + EPS : inBar >= barLens[bar] - EPS)) {
        throw new Error('Extremo de regulador fuera del compás.');
      }
      return { bar, inBar, beat: barStarts[bar] + inBar };
    };
    const start = point(m.start, false), end = point(m.end, true);
    if (end.beat <= start.beat + EPS) throw new Error('El regulador debe terminar después de su inicio.');
    return { ...m, start, end };
  });
  const wedgePlayback = Object.fromEntries(['left', 'right'].map((hand) => {
    const applicable = wedges.filter((m) => !m.hand || m.hand === hand);
    const levels = dynamics.filter((m) => !m.hand || m.hand === hand);
    return [hand, applicable.flatMap((m) => {
      const from = m.start.beat, to = m.end.beat;
      if (m.niente || applicable.some((other) => other !== m && other.start.beat < to - EPS && other.end.beat > from + EPS)
          || levels.some((level) => level.beat > from + EPS && level.beat < to - EPS)) return [];
      const at = (beat) => DYNAMICS[levels.findLast((level) => Math.abs(level.beat - beat) < EPS)?.kind];
      const initial = at(from), final = at(to);
      if (m.kind === 'crescendo' ? !(final > initial) : !(final < initial)) return [];
      return [{ from, to, initial, final }];
    })];
  }));
  const ramps = format >= 2 && tempo ? agogicRamps(piece, { bars, barStarts, barLens, shift, pickup, total, tempo, label }) : [];
  if (tempo && ramps.length) tempo.ramps = ramps;
  const swingCells = swing ? swingGrid(staves, swing, barStarts, barLens) : undefined;
  return { ...piece, format, pickup, optionalNotes, fifths, barBeats, bars, totalBeats: total, firstBarNumber: pickup ? 0 : 1, staves, perf, holds, chords,
    barLens, timeBars, barStarts, keyBars, fifthsBars: keyBars.map((k) => KEYS[k]), tempo, dynamics, wedges, wedgePlayback,
    repeats, markers, jumps, pedal, ...(swing ? { swing, swingCells } : {}) };
}

// ───────────────────────────── musical form: repeats, endings and jumps ─────────────────────────────
/**
 * Repeats keep the written fields and gain `endings` (volta brackets): [{from, to, passes}]. The format-1 shape
 * firstEnding/secondEndingEnd is the two-ending case. `to` is the last bar of the whole repeated construct.
 */
function normalizeRepeats(list = [], bars, label, format) {
  let after = 0;
  return list.map((m) => {
    const fail = (why) => { throw new Error(`Repetición del compás ${Number.isInteger(m?.from) ? label(m.from) : '?'}: ${why}`); };
    if (!m || !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < after || m.to < m.from || m.to >= bars) {
      throw new Error('Los tramos de repetición deben estar ordenados y no solaparse.');
    }
    if (!Number.isInteger(m.times) || m.times < 2 || m.times > (format >= 2 ? 8 : 4)) fail(`«times» debe ser un entero entre 2 y ${format >= 2 ? 8 : 4}.`);
    if ((m.open !== undefined || m.endings !== undefined) && format < 2) fail('«open» y «endings» requieren "format": 2.');
    if (m.open !== undefined && typeof m.open !== 'boolean') fail('«open» debe ser true o false.');
    let endings = null;
    if (m.firstEnding != null || m.secondEndingEnd != null) {
      if (m.endings) fail('usa «endings» o firstEnding/secondEndingEnd, no ambos.');
      if (m.times !== 2 || !Number.isInteger(m.firstEnding) || m.firstEnding <= m.from || m.firstEnding > m.to ||
          !Number.isInteger(m.secondEndingEnd) || m.secondEndingEnd <= m.to || m.secondEndingEnd >= bars) {
        throw new Error('Las casillas deben seguir el orden: tramo común, primera vez y segunda vez.');
      }
      endings = [{ from: m.firstEnding, to: m.to, passes: [1] }, { from: m.to + 1, to: m.secondEndingEnd, passes: [2] }];
    } else if (m.endings !== undefined) {
      if (!Array.isArray(m.endings) || m.endings.length < 2) fail('«endings» necesita al menos dos casillas.');
      const seen = new Set();
      endings = m.endings.map((x, i) => {
        if (!x || !Number.isInteger(x.from) || !Number.isInteger(x.to) || x.to < x.from || !Array.isArray(x.passes) || !x.passes.length) {
          fail('cada casilla necesita «from», «to» y «passes» (lista de pasadas).');
        }
        if (i === 0 ? x.from <= m.from : x.from !== m.endings[i - 1].to + 1) fail('las casillas deben ser consecutivas y empezar después del tramo común.');
        for (const p of x.passes) {
          if (!Number.isInteger(p) || p < 1 || p > m.times || seen.has(p)) fail('cada pasada pertenece a una sola casilla, entre 1 y «times».');
          seen.add(p);
        }
        return { from: x.from, to: x.to, passes: [...x.passes].sort((a, b) => a - b) };
      });
      if (seen.size !== m.times) fail('las casillas deben cubrir todas las pasadas.');
      if (!endings.at(-1).passes.includes(m.times)) fail('la última casilla es la de la última pasada.');
      if (endings.at(-1).to !== m.to) fail('«to» debe ser el último compás de la última casilla.');
    }
    after = (m.secondEndingEnd ?? m.to) + 1;
    return { ...m, ...(endings ? { endings } : {}), end: endings ? endings.at(-1).to : m.to };
  });
}

const MARKERS = { segno: 'Segno', coda: 'Coda', toCoda: 'To Coda', fine: 'Fine' };
export const JUMP_LABELS = { dc: 'D.C.', ds: 'D.S.' };
function normalizeNavigation(piece, bars, label, repeats) {
  const markers = piece.markers ?? [], jumps = piece.jumps ?? [];
  if ((markers.length || jumps.length) && (piece.format ?? 1) < 2) throw new Error('«markers» y «jumps» requieren "format": 2');
  for (const m of markers) {
    if (!m || !Object.hasOwn(MARKERS, m.kind) || !Number.isInteger(m.bar) || m.bar < 0 || m.bar >= bars) {
      throw new Error('Cada marca necesita «kind» (segno, coda, toCoda, fine) y un compás existente.');
    }
  }
  const one = (kind) => {
    const found = markers.filter((m) => m.kind === kind);
    if (found.length > 1) throw new Error(`Solo se admite una marca «${kind}».`);
    return found[0];
  };
  for (const kind of Object.keys(MARKERS)) one(kind);
  for (const j of jumps) {
    if (!j || !['dc', 'ds'].includes(j.kind) || !Number.isInteger(j.bar) || j.bar < 0 || j.bar >= bars ||
        !['end', 'fine', 'coda'].includes(j.until ?? 'end') || (j.withRepeats !== undefined && typeof j.withRepeats !== 'boolean')) {
      throw new Error('Cada salto necesita «kind» (dc o ds), «bar» y, opcionalmente, «until» (end, fine o coda) y «withRepeats».');
    }
    if (j.kind === 'ds' && !one('segno')) throw new Error(`El D.S. del compás ${label(j.bar)} necesita una marca «segno».`);
    if (j.kind === 'ds' && one('segno').bar > j.bar) throw new Error('El segno debe ir antes del D.S.');
    if ((j.until ?? 'end') === 'fine' && !one('fine')) throw new Error('«until»: "fine" necesita una marca «fine».');
    if (j.until === 'coda' && (!one('toCoda') || !one('coda'))) throw new Error('«until»: "coda" necesita las marcas «toCoda» y «coda».');
    if (repeats.some((r) => j.bar >= r.from && j.bar < r.end)) throw new Error(`El salto del compás ${label(j.bar)} no puede estar dentro de una repetición.`);
  }
  if (jumps.length > 4) throw new Error('Se admiten hasta 4 saltos.');
  return { markers: markers.map((m) => ({ bar: m.bar, kind: m.kind })), jumps: jumps.map((j) => ({ bar: j.bar, kind: j.kind, until: j.until ?? 'end', ...(j.withRepeats ? { withRepeats: true } : {}) })) };
}

/**
 * The order bars are played in: [{bar, pass, back}] where pass counts the time through the enclosing repeat and back
 * marks bars after a D.C./D.S. By convention a return skips repeats (only the last ending) unless withRepeats.
 */
export function performanceOrder(c) {
  const repeats = c.repeats ?? [], markers = c.markers ?? [], jumps = c.jumps ?? [];
  const order = [], passes = new Map(), taken = new Set();
  const marker = (kind) => markers.find((m) => m.kind === kind);
  let bar = 0, back = null;
  while (bar < c.bars) {
    if (order.length > 4000) throw new Error('El recorrido de repeticiones y saltos no termina.');
    const ri = repeats.findIndex((r) => bar >= r.from && bar <= r.end);
    const r = repeats[ri];
    let pass = 1;
    if (r) {
      if (!passes.has(ri)) passes.set(ri, back && !back.withRepeats ? r.times : 1);
      pass = passes.get(ri);
      const ending = r.endings?.find((x) => bar >= x.from && bar <= x.to);
      if (ending && !ending.passes.includes(pass)) { bar++; continue; }
    }
    order.push({ bar, pass, ...(r?.open ? { open: true } : {}), ...(back ? { back: back.kind } : {}) });
    if (back?.until === 'fine' && marker('fine')?.bar === bar) break;
    if (back?.until === 'coda' && marker('toCoda')?.bar === bar) { bar = marker('coda').bar; continue; }
    if (r && pass < r.times) {
      const ending = r.endings?.find((x) => bar >= x.from && bar <= x.to);
      if (r.endings ? ending?.to === bar : bar === r.to) { passes.set(ri, pass + 1); bar = r.from; continue; }
    }
    const jump = jumps.find((j, k) => j.bar === bar && !taken.has(k));
    if (jump) {
      taken.add(jumps.indexOf(jump));
      back = jump; passes.clear();
      bar = jump.kind === 'dc' ? 0 : marker('segno').bar;
      continue;
    }
    bar++;
  }
  return order;
}
export const hasForm = (c) => !!(c.repeats?.length || c.jumps?.length);

/** Rewrite one token so only the listed pitches keep an outgoing tie (used where a repeat jumps elsewhere). */
function untieToken(token, keep) {
  const chord = /^\[([^\]]+)\](.*)$/.exec(token);
  if (!chord) return keep.size ? token : token.replace(/^((?:\(?[A-G](?:#|b|x)?-?\d\)?)[mldwhqestuvabc][23]?\.?)~/, '$1');
  const all = /^[mldwhqestuvabc][23]?\.?~/.test(chord[2]);
  const parts = chord[1].trim().split(/\s+/).map((p) => {
    const m = CHORD_PART.exec(p);
    const tied = (all || m[4]) && keep.has(parsePitch(m[2]).midi);
    return `${m[1] ?? ''}${m[2]}${m[3] ?? ''}${tied ? '~' : ''}${m[5] ? `:${m[5]}` : ''}`;
  });
  return `[${parts.join(' ')}]${chord[2].replace(/^([mldwhqestuvabc][23]?\.?)~/, '$1')}`;
}

const lastToken = (text) => {
  const tokens = text.trim().match(/\[[^\]]*\]\S*|\S+/g) ?? [];
  for (let i = tokens.length - 1; i >= 0; i--) if (!tokens[i].startsWith('{')) return { tokens, i };
  return { tokens, i: -1 };
};

/**
 * The written piece played straight through: one bar per bar played, ties and per-bar marks carried to each pass.
 * Ties into a bar that is not played next are released; tempo and dynamics after a jump are the ones written at the
 * place jumped to. The result compiles like any piece and keeps the written bar numbers (barNumbers, barPasses).
 */
export function unfoldPiece(piece, compiled = compilePiece(piece)) {
  const order = performanceOrder(compiled);
  const c = compiled, n = order.length;
  const occurrences = new Map();
  order.forEach(({ bar }, k) => { if (!occurrences.has(bar)) occurrences.set(bar, []); occurrences.get(bar).push(k); });
  const contiguous = (k, span) => { for (let i = 1; i <= span; i++) if (order[k + i]?.bar !== order[k].bar + i) return false; return true; };
  // Point marks: once per pass through their bar. Span marks: only where the passage is played without a jump.
  const points = (list, get = (m) => m.bar, set = (m, k) => ({ ...m, bar: k })) => (list ?? []).flatMap((m) =>
    (occurrences.get(get(m)) ?? []).map((k) => set(m, k)));
  const spans = (list, startOf, endOf, set) => (list ?? []).flatMap((m) => (occurrences.get(startOf(m)) ?? [])
    .filter((k) => contiguous(k, endOf(m) - startOf(m))).map((k) => set(m, k, k + endOf(m) - startOf(m))));
  const voices = piece.staves.map((st) => st.voice.trim().replace(/\|\s*$/, '').split('|'));
  const staves = piece.staves.map((st, si) => {
    const bars = order.map(({ bar }) => voices[si][bar]);
    const events = c.staves[si]?.events ?? [];
    const shift = c.pickup ? c.barBeats - c.pickup : 0;
    for (let k = 0; k < n; k++) {
      const next = order[k + 1]?.bar;
      if (next === order[k].bar + 1) continue;
      const last = events.filter((e) => e.bar === order[k].bar).at(-1);
      const tied = last?.notes.filter((x) => x.tieOut && x.crossTieTo === undefined) ?? [];
      if (!tied.length) continue;
      const first = next === undefined ? null : events.find((e) => e.bar === next);
      const keep = new Set(tied.filter((x) => first && Math.abs(first.inBar - (next === 0 ? shift : 0)) < EPS
        && first.notes.some((y) => y.midi === x.midi && y.hand === x.hand)).map((x) => x.midi));
      const { tokens, i } = lastToken(bars[k]);
      if (i < 0) continue;
      tokens[i] = untieToken(tokens[i], keep);
      bars[k] = ` ${tokens.join(' ')} `;
    }
    return { ...st, voice: bars.join('|') };
  });
  const chordBars = piece.chords ? String(piece.chords).trim().replace(/\|\s*$/, '').split('|') : null;
  const changes = [];
  const partialBars = [];
  for (let k = 0; k < n; k++) {
    const b = order[k].bar;
    if (k && (c.keyBars[b] !== c.keyBars[order[k - 1].bar] || barTime(c, b).join('/') !== barTime(c, order[k - 1].bar).join('/'))) {
      changes.push({ bar: k, ...(c.keyBars[b] !== c.keyBars[order[k - 1].bar] ? { key: c.keyBars[b] } : {}),
        ...(barTime(c, b).join('/') !== barTime(c, order[k - 1].bar).join('/') ? { time: barTime(c, b) } : {}) });
    }
    const [num, den] = barTime(c, b), full = num * 4 / den;
    if (k && Math.abs(c.barLens[b] - full) > EPS) partialBars.push({ bar: k, beats: c.barLens[b] });
    if (k && b === 0 && c.pickup) partialBars.push({ bar: k, beats: c.pickup });
  }
  const shift = c.pickup ? c.barBeats - c.pickup : 0;
  // After a jump, restore the tempo and dynamics written at the bar jumped to.
  const tempoChanges = points(piece.tempoChanges);
  const dynamics = points(piece.dynamics);
  for (let k = 1; k < n; k++) {
    if (order[k].bar === order[k - 1].bar + 1) continue;
    const beat = Math.max(0, c.barStarts[order[k].bar]), inBar = order[k].bar === 0 ? shift : 0;
    if (c.tempo && !tempoChanges.some((m) => m.bar === k && Math.abs(m.inBar - inBar) < EPS)) {
      const bpm = tempoAt(c, beat - EPS), playing = tempoAt(c, c.barStarts[order[k - 1].bar] + c.barLens[order[k - 1].bar] - EPS);
      if (bpm !== playing) tempoChanges.push({ bar: k, inBar, bpm });
    }
    for (const hand of c.dynamics?.length ? ['right', 'left'] : []) {
      const kind = (at) => c.dynamics.findLast((m) => m.beat <= at + EPS && (!m.hand || m.hand === hand))?.kind;
      const want = kind(beat - EPS), now = kind(c.barStarts[order[k - 1].bar] + c.barLens[order[k - 1].bar] - EPS);
      if (want && want !== now && !dynamics.some((m) => m.bar === k && Math.abs(m.inBar - inBar) < EPS && (!m.hand || m.hand === hand))) {
        dynamics.push({ bar: k, inBar, kind: want, hand });
      }
    }
  }
  const span2 = (list) => spans(list, (m) => m.start.bar, (m) => m.end.bar,
    (m, a, b) => ({ ...m, start: { ...m.start, bar: a }, end: { ...m.end, bar: b } }));
  const lastBar = order.at(-1)?.bar;
  const unfolded = {
    ...piece, staves, changes, partialBars, tempoChanges, dynamics,
    chords: chordBars ? order.map(({ bar }) => chordBars[bar]).join('|') : piece.chords,
    tempoDirections: points(piece.tempoDirections),
    expression: spans(piece.expression, (m) => m.from, (m) => m.to, (m, a, b) => ({ ...m, from: a, to: b })),
    slurs: span2(piece.slurs), wedges: span2(piece.wedges), pedal: span2(piece.pedal),
    crossStaffTies: span2(piece.crossStaffTies),
    jointArpeggios: points(piece.jointArpeggios),
    repeats: [], markers: [], jumps: [],
    barNumbers: order.map(({ bar }) => c.firstBarNumber + bar),
    barPasses: order.map((o, k) => ({ ...o, nth: occurrences.get(o.bar).indexOf(k) + 1, of: occurrences.get(o.bar).length })), unfolded: true,
  };
  for (const key of ['changes', 'partialBars', 'tempoChanges', 'dynamics', 'tempoDirections', 'expression', 'slurs', 'wedges', 'pedal', 'crossStaffTies', 'jointArpeggios']) {
    if (!unfolded[key]?.length) delete unfolded[key];
  }
  unfolded.freeEndingAllowed = lastBar === c.bars - 1;
  return unfolded;
}

// ───────────────────────────── agogics (format 2) ─────────────────────────────
const RAMP_TARGET = { rit: 0.75, rall: 0.75, accel: 1.25 };
/**
 * rit./rall./accel. as real tempo ramps: [{start, end, f0, f1}] in written beats, where f is the tempo as a fraction of the
 * written tempo. The ramp ends where written (fromBeat/toBeat, 1-based); afterwards the written tempo returns unless
 * hold keeps the reached tempo until the next tempo change, a tempo or the next ramp.
 */
function agogicRamps(piece, { barStarts, barLens, shift, pickup, total, tempo, label }) {
  const list = (piece.expression ?? []).filter((x) => Object.hasOwn(RAMP_TARGET, x.kind));
  const position = (bar, beat, fallback) => {
    if (beat === undefined) return fallback;
    const inBar = beat - 1, first = pickup && bar === 0 ? shift : 0;
    if (!Number.isFinite(inBar) || inBar < first - EPS || inBar > barLens[bar] + EPS) throw new Error(`Pulso de ${'expresión'} fuera del compás ${label(bar)}.`);
    return barStarts[bar] + inBar;
  };
  const ramps = list.map((x) => {
    const start = position(x.from, x.fromBeat, Math.max(0, barStarts[x.from]));
    const end = position(x.to, x.toBeat, barStarts[x.to] + barLens[x.to]);
    const f1 = x.target ?? RAMP_TARGET[x.kind];
    if (!(end > start + EPS)) throw new Error(`El ${x.kind} del compás ${label(x.from)} debe terminar después de empezar.`);
    if (!Number.isFinite(f1) || f1 < 0.3 || f1 > 2 || (x.kind === 'accel' ? f1 <= 1 : f1 >= 1)) {
      throw new Error(`«target» de ${x.kind} (compás ${label(x.from)}): fracción del tempo escrito, ${x.kind === 'accel' ? 'mayor que 1 y como mucho 2' : 'menor que 1 y al menos 0.3'}.`);
    }
    return { start, end, f0: 1, f1, hold: !!x.hold };
  }).sort((a, b) => a.start - b.start);
  const resets = (piece.tempoDirections ?? []).filter((m) => m.kind === 'aTempo')
    .map((m) => position(m.bar, m.beat, Math.max(0, barStarts[m.bar])));
  if (ramps.some((r) => resets.some((s) => s > r.start + EPS && s < r.end - EPS))) {
    throw new Error('«aTempo» dentro de una rampa cuantificada. Termina la rampa en ese pulso o revisa la indicación.');
  }
  const stops = [...tempo.changes.map((m) => m.beat), ...resets];
  const out = [];
  ramps.forEach((r, i) => {
    out.push({ start: r.start, end: r.end, f0: r.f0, f1: r.f1 });
    if (!r.hold) return;
    const until = Math.min(total, ramps[i + 1]?.start ?? Infinity, ...stops.filter((s) => s >= r.end - EPS));
    if (until > r.end + EPS) out.push({ start: r.end, end: until, f0: r.f1, f1: r.f1 });
  });
  if (out.some((r, i) => i && r.start < out[i - 1].end - EPS)) throw new Error('Dos rit./accel. se solapan.');
  return out;
}

// A written tuplet already states its subdivision. Keep the whole affected swing cell straight across all voices.
function swingGrid(staves, swing, starts, lengths) {
  const neutral = new Set(), cells = [];
  const { period } = swing;
  for (const st of staves) for (const e of st.events) {
    if (!e.tuplet) continue;
    const first = Math.floor((e.inBar + EPS) / period);
    for (let k = first; k * period < e.inBar + e.dur - EPS; k++) neutral.add(`${e.bar}:${k}`);
  }
  for (const [bar, origin] of starts.entries()) {
    for (let k = 0; k * period < lengths[bar] - EPS; k++) {
      const start = origin + k * period, end = Math.min(start + period, origin + lengths[bar]);
      if (end <= 0) continue;
      const straight = neutral.has(`${bar}:${k}`);
      cells.push({ start, end, straight });
    }
  }
  return cells;
}

// Clock prefixes are in beats of the opening metronome. Multiplication by 60 / playback BPM happens just once.
// The slope is the product of the local tempo, the swing weight and the reciprocal of the linear tempo factor.
// Integrating this density (instead of adding independent time offsets) keeps all boundaries continuous.
const clockCache = new WeakMap();
const integrateTempo = (x, a, k) => k === 0 ? x / a : Math.log1p(k * x / a) / k;
const invertTempo = (y, a, k) => k === 0 ? y * a : a * Math.expm1(k * y) / k;
function clockIndex(segments, key, value) {
  let lo = 0, hi = segments.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid][key] <= value) lo = mid; else hi = mid;
  }
  return segments[lo];
}

function pieceClock(c) {
  const cached = clockCache.get(c);
  if (cached) return cached;
  const changes = c.tempo?.changes ?? [], ramps = c.tempo?.ramps ?? [], holds = c.holds ?? [];
  const bpm = c.tempo?.bpm ?? 60;
  const cells = c.swingCells ?? (c.swing && c.barStarts ? swingGrid(c.staves ?? [], c.swing, c.barStarts, c.barLens) : []);
  const duration = c.totalBeats ?? Math.max(1, changes.at(-1)?.beat ?? 0, ramps.at(-1)?.end ?? 0, holds.at(-1)?.end ?? 0);
  const cuts = [0, duration, ...(c.barStarts ?? []), ...changes.map((m) => m.beat)];
  for (const r of ramps) cuts.push(r.start, r.end);
  for (const h of holds) cuts.push(h.beat, h.end);
  for (const cell of cells) cuts.push(cell.start, cell.start + c.swing.period / 2, cell.end);
  const points = cuts.filter((x) => x >= 0 && x <= duration).sort((a, b) => a - b)
    .filter((x, i, list) => !i || x > list[i - 1] + 1e-10);
  const segments = [];
  let paced = 0, held = 0, ci = 0, ri = 0, hi = 0, si = 0;
  for (let i = 1; i < points.length; i++) {
    const x = points[i - 1], d = points[i] - x, mid = x + d / 2;
    while (ci < changes.length && changes[ci].beat <= mid) ci++;
    while (ri < ramps.length && ramps[ri].end <= mid) ri++;
    while (hi < holds.length && holds[hi].end <= mid) hi++;
    while (si < cells.length && cells[si].end <= mid) si++;
    const r = ramps[ri]?.start <= mid ? ramps[ri] : null;
    const h = holds[hi]?.beat <= mid ? holds[hi] : null;
    const s = cells[si]?.start <= mid ? cells[si] : null;
    const k = r ? (r.f1 - r.f0) / (r.end - r.start) : 0;
    const a = r ? r.f0 + k * (x - r.start) : 1;
    const swing = s && !s.straight ? 2 * (mid < s.start + c.swing.period / 2 ? c.swing.long : 1 - c.swing.long) : 1;
    const rate = swing * bpm / (ci ? changes[ci - 1].bpm : bpm);
    const stretch = h ? 1 + h.extra / (h.end - h.beat) : 1;
    const delta = rate * integrateTempo(d, a, k);
    if (!(delta > 0) || !(stretch > 0) || !Number.isFinite(delta * stretch)) throw new Error('Duración no válida en el mapa de tempo.');
    segments.push({ x, paced, held, rate, stretch, a, k });
    paced += delta; held += delta * stretch;
  }
  segments.push({ x: duration, paced, held, rate: bpm / (changes.at(-1)?.bpm ?? bpm), stretch: 1, a: 1, k: 0 });
  clockCache.set(c, segments);
  return segments;
}

function clockTime(c, position, holds, invert = false) {
  if (position <= 0 || (!c.tempo?.changes?.length && !c.tempo?.ramps?.length && !c.swing && (!holds || !c.holds?.length))) return position;
  const key = holds ? 'held' : 'paced';
  const s = clockIndex(pieceClock(c), invert ? key : 'x', position);
  const weight = s.rate * (holds ? s.stretch : 1);
  return invert ? s.x + invertTempo((position - s[key]) / weight, s.a, s.k)
    : s[key] + weight * integrateTempo(position - s.x, s.a, s.k);
}

/** Swing in isolation. Real playback uses the joint tempo map below. */
export function swingWarp(c, beat, inverse = false) {
  if (!c.swing || !c.barStarts) return beat;
  return clockTime({ ...c, tempo: undefined, holds: [] }, beat, false, inverse);
}

function resolveCrossStaffTies(staves, ties) {
  if (!ties?.length) return;
  const lanes = new Map(staves.map((st) => [
    (st.hand === 'right' ? 'rh' : 'lh') + (st.layer === 2 ? '2' : ''),
    new Map(st.events.filter((e) => !e.rest).map((e) => [notePosition(e), e])),
  ]));
  for (const [id, { pitch, start, end }] of ties.entries()) {
    const { d, alter } = parsePitch(pitch);
    const a = lanes.get(start.lane)?.get(notePosition(start)), b = lanes.get(end.lane)?.get(notePosition(end));
    const source = a?.notes.find((n) => n.d === d && n.alter === alter);
    const target = b?.notes.find((n) => n.d === d && n.alter === alter);
    if (!source || !target || source.tieOut || target.tieIn || start.lane.slice(0, 2) === end.lane.slice(0, 2) ||
        b.beat <= a.beat || Math.abs(a.beat + a.dur - b.beat) > EPS) {
      throw new Error(`Ligadura entre pentagramas sin extremos contiguos de la misma altura (${pitch}).`);
    }
    source.tieOut = target.tieIn = true;
    source.crossTieTo = target.crossTieFrom = id;
  }
}

function crossTieTargets(staves) {
  const targets = new Map();
  for (const st of staves) for (const event of st.events) for (const note of event.notes) {
    if (note.crossTieFrom !== undefined) targets.set(note.crossTieFrom, { event, note, st });
  }
  return targets;
}

/** Written noteheads in each tie chain. Phrase slurs never enter this structure. */
export function tieChains(compiled) {
  const targets = crossTieTargets(compiled.staves), chains = [];
  for (const [staffIndex, staff] of compiled.staves.entries()) for (const event of staff.events) {
    for (const [noteIndex, source] of event.notes.entries()) {
      if (!source.tieOut || source.tieIn) continue;
      const segments = [], seen = new Set();
      let currentEvent = event, currentStaff = staff, currentNote = source;
      while (currentNote && !seen.has(currentNote)) {
        seen.add(currentNote);
        const index = currentEvent.notes.indexOf(currentNote), owner = compiled.staves.indexOf(currentStaff);
        segments.push({ ref: `${owner}:${currentEvent.index}:${index}`, beat: currentEvent.beat, dur: currentEvent.dur,
          bar: currentEvent.bar, inBar: currentEvent.inBar, midi: currentNote.midi,
          optional: !!currentNote.optional, parenthetical: !!currentNote.parenthetical });
        if (!currentNote.tieOut) break;
        if (currentNote.crossTieTo !== undefined) {
          const target = targets.get(currentNote.crossTieTo);
          if (!target) break;
          ({ event: currentEvent, st: currentStaff, note: currentNote } = target);
        } else {
          currentEvent = currentStaff.events[currentEvent.index + 1];
          currentNote = currentEvent?.notes.find((note) => note.midi === source.midi && note.tieIn);
        }
      }
      if (segments.length > 1) chains.push({
        id: `${staffIndex}:${event.index}:${noteIndex}`, midi: source.midi,
        startBeat: segments[0].beat, endBeat: segments.at(-1).beat + segments.at(-1).dur, segments,
      });
    }
  }
  return chains;
}


/**
 * Project one physical attack per instant and key. Each optional-only group keeps its own position and
 * references even at the edges of the excerpt. A simultaneous compulsory unison always wins.
 */
export function indexAttacks(staves, holds, optionalNotes = 'free') {
  const byBeat = new Map();
  for (const [staff, st] of staves.entries()) for (const e of st.events) {
    delete e.perf;
    const attacks = e.notes.filter((n) => !n.tieIn);
    if (!attacks.length) continue;
    const key = Math.round(e.beat * 1e7);
    const p = byBeat.get(key) ?? { beat: e.beat, bar: e.bar, inBar: e.inBar, notes: [], refs: [], dur: Infinity, hands: [] };
    const ref = [staff,e.index];
    let required = false;
    for (const n of attacks) {
      const compulsory = optionalNotes === 'required' || !n.optional;
      const list = compulsory ? p.notes : (p.optional ??= []);
      if (!list.includes(n.midi)) list.push(n.midi);
      if (compulsory) {
        required = true;
        const hand = n.hand ?? st.hand;
        if (!p.hands.includes(hand)) p.hands.push(hand);
      }
    }
    if (required) {
      p.refs.push(ref);
      p.dur = Math.min(p.dur, e.dur);
      if (e.arpeggio) {
        const joint = e.jointArpeggio !== undefined;
        const id = joint ? `joint-${e.jointArpeggio}` : `staff-${staff}-${e.index}`;
        const rolls = p.rolls ??= [];
        let roll = rolls.find((r) => r.id === id);
        if (!roll) {
          roll = {id, joint, direction:e.arpeggio, notes:[]};
          rolls.push(roll);
        }
        roll.notes = [...new Set([...roll.notes, ...attacks.map((n) => n.midi)])].sort((a,b) => a-b);
        p.rolled = [...new Set([...(p.rolled ?? []), ...roll.notes])];
      }
      if (e.ornament) {
        const ornaments = p.ornaments ??= [];
        const midi = attacks[0].midi;
        if (!ornaments.some((o) => o.midi === midi)) ornaments.push(
          {kind:e.ornament.kind, auxiliary:e.ornament.note.midi, midi, dur:e.dur});
      }
    } else (p.optionalBeforeRefs ??= []).push(ref);
    byBeat.set(key, p);
  }
  const perf = [], pending = [];
  for (const p of [...byBeat.values()].sort((a,b) => a.beat - b.beat)) {
    if (p.optional) p.optional = p.optional.filter((m) => !p.notes.includes(m)).sort((a,b) => a-b);
    if (!p.optional?.length) delete p.optional;
    if (!p.notes.length) {
      pending.push({ beat: p.beat, bar: p.bar, inBar: p.inBar, notes: p.optional, refs: p.optionalBeforeRefs });
      continue;
    }
    p.notes.sort((a,b) => a-b);
    p.i = perf.length;
    const detached = p.optionalBeforeRefs ?? [];
    if (pending.length) {
      p.before = pending.splice(0);
      p.optionalBeforeRefs = [...p.before.flatMap((slot) => slot.refs), ...detached];
    }
    // Compatibility for older notation/tie consumers. The scorer uses only the individual slots.
    const earlier = [...(p.before ?? []).flatMap((slot) => slot.notes), ...(detached.length ? p.optional ?? [] : [])];
    if (earlier.length) p.optionalBefore = [...new Set(earlier)].sort((a,b) => a-b);
    for (const [s,e] of p.refs) staves[s].events[e].perf = p.i;
    const prev = perf.at(-1);
    if (prev && holds.some((h) => h.end > prev.beat + 1e-9 && h.end <= p.beat + 1e-9)) p.afterHold = true;
    perf.push(p);
  }
  if (pending.length && perf.length) perf.at(-1).after = pending;
  return perf;
}

export function markFreeEnding(compiled, pitchClasses, position = null) {
  const last = compiled.perf.at(-1);
  const bar = position?.bar ?? last?.bar, inBar = position?.inBar ?? last?.inBar;
  const ending = compiled.perf.find((e) => e.bar === bar && Math.abs(e.inBar - inBar) < EPS);
  if (!ending || ending.bar !== compiled.bars - 1) return null;
  const requiredPitchClasses = new Set(position?.requiredPitchClasses ?? []);
  if (!requiredPitchClasses.size) {
    for (const st of compiled.staves) for (const e of st.events) {
      if (Math.abs(e.beat - ending.beat) >= EPS) continue;
      for (const n of e.notes) if (!n.tieIn && (!n.optional || compiled.optionalNotes === 'required')) {
        requiredPitchClasses.add(n.midi % 12);
      }
    }
  }
  if (!requiredPitchClasses.size) return null;
  ending.freeEnding = {
    pitchClasses: [...new Set(pitchClasses)].sort((a, b) => a - b),
    requiredPitchClasses: [...requiredPitchClasses].sort((a, b) => a - b),
    needed: ending.hands.length > 1 ? requiredPitchClasses.size : 1,
    bar: ending.bar, inBar: ending.inBar, beat: ending.beat, dur: ending.dur,
  };
  for (const st of compiled.staves) for (const e of st.events) {
    if (Math.abs(e.beat - ending.beat) < EPS && e.notes.length) e.freeEnding = true;
  }
  return ending.freeEnding;
}

/** Fermata spans in beats, merged across staves (a fermata over both hands is one pause). */
function holdSpans(staves) {
  const spans = staves.flatMap((st) => st.events.filter((e) => e.fermata).map((e) => ({ beat: e.beat, end: e.beat + e.dur })))
    .sort((a, b) => a.beat - b.beat);
  const out = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && s.beat < last.end - 1e-9) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  // The model lengthens a held note by three quarters of its value (at most two beats).
  return out.map((s) => ({ ...s, extra: Math.min(2, 0.75 * (s.end - s.beat)) }));
}

/** Tempos are normalized to the opening tempo; changing the practice speed scales the whole map. */
export function tempoTrack(bpm, marks = []) {
  let prev = { beat: 0, paced: 0, bpm };
  const changes = [...marks].sort((a, b) => a.beat - b.beat).map((mark, i) => {
    if (mark.beat <= prev.beat + EPS) throw new Error(i ? 'Hay dos cambios de tempo en la misma posición' : 'Usa «bpm» para el tempo inicial');
    prev = { ...mark, paced: prev.paced + (mark.beat - prev.beat) * bpm / prev.bpm };
    return prev;
  });
  return { bpm, changes };
}

export const tempoAt = (c, beat) => c.tempo?.changes.findLast((m) => m.beat <= beat + EPS)?.bpm ?? c.tempo?.bpm;
/** Written beats and reference beats, either flexible (no holds) or with the model's fixed fermatas. */
export const pacedBeat = (c, beat) => clockTime(c, beat, false);
export const writtenBeat = (c, paced) => clockTime(c, paced, false, true);
export const heldBeat = (c, beat) => clockTime(c, beat, true);
export const writtenHeldBeat = (c, paced) => clockTime(c, paced, true, true);
/** True while a written beat lies inside a fermata (a metronome stays silent there). */
export const inHold = (compiled, beat) => (compiled.holds ?? []).some((h) => beat > h.beat + 1e-9 && beat < h.end - 1e-9);

/** Keep only one hand (practising hands separately) while preserving bars, key and spelling. */
const voiceKey = (st) => `${st.hand ?? (st.clef === 'bass' ? 'left' : 'right')}:${st.layer ?? 1}`;
const notePosition = (e) => `${e.bar}:${Math.round(e.inBar * 1e6)}`;

export function handPiece(piece, hand, staff, { mixed = false } = {}) {
  if (piece.crossStaffTies?.length) throw new Error('Esta pieza se practica con ambas manos: contiene ligaduras entre pentagramas.');
  // When notes say which hand plays them (G4:lh), a hand is not a staff: keep every staff and drop the other hand's notes.
  if (mixed && !staff) return { ...piece, onlyHand: hand, slurs: piece.slurs?.filter((mark) => mark.hand === hand) };
  const staves = piece.staves.filter((st) => staff ? st.practiceStaff === staff : (st.hand ?? (st.clef === 'bass' ? 'left' : 'right')) === hand);
  if (!staves.length) throw new Error(staff ? 'La pieza no tiene ese pentagrama' : 'La pieza no tiene esa mano');
  return { ...piece, staves, pruned: true, slurs: piece.slurs?.filter((mark) => mark.hand === hand) };
}

// The same physical key can be written in several voices. Keep one sound, with
// every written tie head available for the demonstration. Later attacks remain distinct.
const attackKey = (beat, midi) => `${Math.round(beat * 1e7)}:${midi}`;
/** Finite realization of an ornament shared by playback and the structural assessment.
 * All three durations use the same units. Keep the principal clear of the next attack in another voice. */
export function ornamentFigure({kind, midi, auxiliary}, quarter, duration, next = Infinity) {
  const figures = kind === 'g' ? [auxiliary] : [midi, auxiliary];
  const part = Math.min(quarter * (kind === 'g' ? 0.5 : 0.125), duration / (figures.length + 2),
    next * 0.55 / figures.length);
  return {figures, part};
}

function mergeSound(prev, event, rolled) {
  const first = prev.event;
  const start = rolled && !prev.rolled ? event.t : first.t;
  const end = Math.max(first.t + first.dur, event.t + event.dur);
  if (first.tieProgress || event.tieProgress) {
    const tie = first.tieProgress ?? event.tieProgress;
    const segments = [first, event].flatMap((e) => (e.tieProgress?.segments ?? []).map((s, index) => ({
      ...s, chain: s.chain ?? e.tieProgress.chain, index: s.index ?? index,
      start: Math.max(0, e.t + s.start - start), end: e.t + s.end - start,
    })));
    first.tieProgress = { chain:tie.chain, segments };
  }
  if (event.attack !== undefined) first.attack ??= event.attack;
  first.t = start;
  first.dur = end - start;
  first.vel = Math.max(first.vel, event.vel);
  prev.rolled ||= rolled;
}

export function pieceScript(compiled, bpm, { velocity = 0.72, from = 0, to = Infinity,
  rollArpeggios = false, trackScore = false, requiredOnly = false, playedPart = null } = {}) {
  const beat = 60 / bpm, events = [], shared = new Map(), t0 = heldBeat(compiled, from);
  const at = (b) => (heldBeat(compiled, b) - t0) * beat;
  const cutoff = Number.isFinite(to) ? at(to) : Infinity;
  const occupied = new Set(playedPart?.perf.flatMap((p) => p.notes.map((n) => attackKey(p.beat,n))));
  const required = requiredOnly ? new Set(compiled.perf.flatMap((p) => p.notes.map((n) => attackKey(p.beat,n)))) : null;
  const pedals = requiredOnly ? [] : (compiled.pedal ?? []).map((p) => ({ down: at(p.start.beat), up: at(p.end.beat) }));
  // Sorted, non-overlapping spans. Test the actual release in seconds, after articulation and tempo.
  const sustainedEnd = (release) => {
    let lo = 0, hi = pedals.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pedals[mid].down < release - 1e-9) lo = mid + 1;
      else hi = mid;
    }
    const p = pedals[lo-1];
    return Math.min(cutoff, p && p.up > release + 1e-9 ? p.up : release);
  };
  const tieByStart = new Map(tieChains(compiled).map((chain) => [chain.id, chain]));
  // One roll across both staves: each note's place in the whole chord, low to high (or high to low).
  const jointRolls = new Map();
  for (const st of compiled.staves) for (const e of st.events) if (e.jointArpeggio !== undefined) {
    const list = jointRolls.get(e.jointArpeggio) ?? [];
    list.push(...e.notes.filter((n) => !n.tieIn).map((n) => n.midi));
    jointRolls.set(e.jointArpeggio, list);
  }
  for (const [id, list] of jointRolls) {
    const down = compiled.staves.some((st) => st.events.some((e) => e.jointArpeggio === id && e.arpeggio === 'down'));
    jointRolls.set(id, [...new Set(list)].sort((a, b) => down ? b - a : a - b));
  }
  for (const [staffIndex, st] of compiled.staves.entries()) for (const e of st.events) {
    if (e.rest || e.beat < from || e.beat >= to) continue;
    const notes = e.notes.filter((n) => !n.tieIn);
    if (!notes.length) continue;
    const rolled = !requiredOnly && rollArpeggios && e.arpeggio;
    const joint = rolled && e.jointArpeggio !== undefined ? jointRolls.get(e.jointArpeggio) : null;
    const ordered = rolled && e.arpeggio === 'down' ? [...notes].reverse() : notes;
    const count = joint ? joint.length : ordered.length;
    const t = at(e.beat), step = rolled
      ? Math.min(0.025, beat * 0.20 / Math.max(1, count - 1), (at(e.beat + e.dur) - t) * 0.45 / Math.max(1, count - 1)) : 0;
    for (const [i, n] of ordered.entries()) {
      const key = attackKey(e.beat, n.midi);
      if (occupied.has(key) || required && (!required.has(key) || n.optional && compiled.optionalNotes !== 'required')) continue;
      const hand = n.hand ?? st.hand ?? (st.clef === 'bass' ? 'left' : 'right');
      const level = requiredOnly ? velocity : velocity * dynamicAt(compiled, hand, e.beat);
      let delay = (joint ? joint.indexOf(n.midi) : i) * step;
      const chain = tieByStart.get(`${staffIndex}:${e.index}:${e.notes.indexOf(n)}`);
      const tiedDuration = chain?.segments.reduce((sum, segment) => sum + segment.dur, 0) ?? e.dur;
      const length = n.tieOut ? 1 : !requiredOnly && !e.fermata && !e.ornament
        ? (e.articulation === 'staccato' ? 0.55 : e.articulation === 'tenuto' ? 0.99 : 0.92) : 0.92;
      const written = e.beat + tiedDuration;
      const release = t + (at(written) - t) * length;
      const duration = sustainedEnd(release) - t;
      const noteEvent = (midi, start, end, includeTieProgress = true) => ({ t: t + start, notes: [midi], dur: end - start, vel: Math.min(1, level * (!requiredOnly && e.articulation === 'accent' ? 1.17 : 1)),
        ...(trackScore ? { attack: e.perf, ...(includeTieProgress && chain ? { tieProgress: {
          chain: chain.id, segments: chain.segments.map((segment) => ({
            ref: segment.ref, bar: segment.bar, inBar: segment.inBar, midi: segment.midi,
            start: Math.max(0, at(segment.beat) - t - start), end: Math.min(end, at(segment.beat + segment.dur) - t) - start,
          })),
        } } : {}) } : {}) });
      if (trackScore && !requiredOnly && e.ornament) {
        const next = compiled.perf[e.perf + 1];
        const {figures,part} = ornamentFigure({kind:e.ornament.kind, midi:n.midi, auxiliary:e.ornament.note.midi},
          beat, at(e.beat + e.dur) - t, next ? at(next.beat) - t : Infinity);
        for (const midi of figures) {
          events.push(noteEvent(midi, delay, delay + part * 0.9, false));
          delay += part;
        }
      }
      if (duration <= delay) continue;
      const event = noteEvent(n.midi, delay, duration);
      const prev = shared.get(key);
      if (prev) mergeSound(prev, event, rolled);
      else {
        events.push(event);
        shared.set(key, { event, rolled });
      }
    }
  }
  return events.sort((a, b) => a.t - b.t);
}

// ───────────────────────────── engraving ─────────────────────────────
const SP = 16; // staff space
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const glyph = (code, x, y, extra = '') => `<text class="music-glyph" x="${x.toFixed(1)}" y="${y.toFixed(1)}"${/font-size=/.test(extra) ? '' : ' font-size="64"'}${extra}>${String.fromCodePoint(code)}</text>`;
const line = (x1, y1, x2, y2, w = 1.3) => `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="currentColor" stroke-width="${w}"/>`;
const HEAD_W = 18.9;
const ACC = { 1: 0xe262, [-1]: 0xe260, 0: 0xe261, 2: 0xe263, [-2]: 0xe264 };
const accidentalGlyph = (alter, x, y) => ACC[alter] !== undefined ? glyph(ACC[alter], x, y)
  : Array.from({ length: Math.abs(alter) }, (_, i) => glyph(ACC[Math.sign(alter)], x - i * 12, y)).join('');
const BOTTOM_REF = { treble: 30, bass: 18 };
const SHARP_POS = { treble: [38, 35, 39, 36, 33, 37, 34], bass: [24, 21, 25, 22, 19, 23, 20] };
const FLAT_POS = { treble: [34, 37, 33, 36, 32, 35, 31], bass: [20, 23, 19, 22, 18, 21, 17] };
const slotWidth = (dur) => 14 + 30 * Math.sqrt(dur);
const fifthsAt = (c, bar) => c.fifthsBars?.[bar] ?? c.fifths;
const keyChangeAt = (c, b) => b > 0 && fifthsAt(c, b) !== fifthsAt(c, b - 1);
const timeChangeAt = (c, b) => b > 0 && barTime(c, b).join('/') !== barTime(c, b - 1).join('/');
const drawOf = (st, si) => st.draw ?? si;
/** Written value of an event: base duration and dot (triplets keep the value they are written with). */
const shapeOf = (e) => (e.base !== undefined ? { base: e.base, dotted: !!e.dotted }
  : [0.75, 1.5, 3].includes(e.dur) ? { base: e.dur / 1.5, dotted: true } : { base: e.dur, dotted: false });
const beamLevels = (e) => Math.max(1, Math.round(Math.log2(1 / shapeOf(e).base)));

/** Naturals that cancel the old signature (only when going to C or dropping accidentals of the same kind). */
function keySigChange(from, to) {
  const n = (k) => Array.from({ length: k }, (_, i) => i);
  if (to === 0) return n(Math.abs(from)).map((i) => ({ i, from }));
  if (Math.sign(from) === Math.sign(to) && Math.abs(to) < Math.abs(from)) return n(Math.abs(from)).slice(Math.abs(to)).map((i) => ({ i, from }));
  return [];
}

/** One list per drawn staff with the events of every voice written on it, in time order. */
function staffEvents(c) {
  const lists = [];
  c.staves.forEach((st, si) => {
    for (const e of st.events) if (!e.spacer) {
      const d = e.drawStaff ?? drawOf(st, si);
      while (lists.length <= d) lists.push([]);
      lists[d].push({ e, st });
    }
  });
  for (const list of lists) list.sort((a, b) => a.e.beat - b.e.beat || (a.st.layer ?? 1) - (b.st.layer ?? 1));
  return lists;
}

/** Which accidentals are printed: key signature, then accidentals earlier in the same bar on the same staff (any voice). */
function markAccidentals(c, lists) {
  for (const list of lists) {
    let bar = -1;
    const state = new Map();
    for (let i=0; i<list.length;) {
      const first = list[i].e;
      if (first.bar !== bar) { bar = first.bar; state.clear(); }
      // Voices sharing a staff read the same state at an onset. A conflict calls for clarification on the next entry.
      const simultaneous = new Map();
      while (i < list.length && list[i].e.bar === bar && Math.abs(list[i].e.beat - first.beat) < 1e-8) {
        const { e, st } = list[i++];
        for (const n of e.notes) {
          n.show = null;
          if (st.clef === 'rhythm') continue;
          const k = `${n.step}${n.octave}`;
          if (!simultaneous.has(k)) simultaneous.set(k, []);
          simultaneous.get(k).push(n);
        }
      }
      for (const [k,notes] of simultaneous) {
        const current = state.has(k) ? state.get(k) : keyAlter(fifthsAt(c, bar), notes[0].step);
        const conflict = notes.some((n) => n.alter !== notes[0].alter);
        const attacks = notes.filter((n) => !n.tieIn);
        for (const n of attacks) if (conflict || n.alter !== current) n.show = n.alter;
        // A tie from the previous measure does not establish a new accidental. Print a courtesy sign even on a return to the signature.
        if (conflict || (!attacks.length && current !== notes[0].alter)) state.set(k, null);
        else if (attacks.length) state.set(k, attacks[0].alter);
      }
    }
  }
}

const guideNames = (e, sys) => {
  const names = [...e.notes].reverse().map((n) => spelled(n, sys)).join('/');
  return e.ornament?.kind === 'g' ? `${spelled(e.ornament.note, sys)} → ${names}` : names;
};

function layout(c, width, maxBars, lists, two, guideSys) {
  const rhythm = c.staves.every((st) => st.clef === 'rhythm');
  const slotMaps = Array.from({ length: c.bars }, () => new Map());
  const slotOf = (e) => {
    const m = slotMaps[e.bar], key = Math.round(e.inBar * 1000);
    if (!m.has(key)) m.set(key, { inBar: e.inBar, dur: Infinity, acc: 0, clefW: 0, shiftW: 0 });
    return m.get(key);
  };
  for (const st of c.staves) for (const e of st.events) {
    const s = slotOf(e);
    s.dur = Math.min(s.dur, e.dur);
    s.acc = Math.max(s.acc, e.notes.filter((n) => n.show !== null).length);
    if (e.arpeggio) s.arpeggioW = 14;
    if (e.ornament?.kind === 'g') s.graceW = 28;
    if (guideSys && !e.freeEnding && !e.rest) s.labelW = Math.max(s.labelW ?? 0, 8 + [...guideNames(e, guideSys)].length * 10);
  }
  for (const m of c.tempo?.changes ?? []) {
    const s = slotOf(m);
    s.dur = Math.min(s.dur, 1);
    s.tempoW = 60;
  }
  // Clef at the start of each bar and clef changes, per drawn staff.
  const barClef = lists.map(() => []), clefChanges = [];
  lists.forEach((list, d) => {
    let prev = list[0]?.e.clef;
    for (const { e } of list) {
      if (barClef[d][e.bar] === undefined) barClef[d][e.bar] = e.clef;
      if (e.clef !== prev && !clefChanges.some((ch) => ch.d === d && ch.bar === e.bar && Math.abs(ch.inBar - e.inBar) < EPS)) {
        const first = list.find((x) => x.e.bar === e.bar).e.inBar;
        clefChanges.push({ d, bar: e.bar, inBar: e.inBar, clef: e.clef, first, atStart: Math.abs(e.inBar - first) < EPS });
        slotOf(e).clefW = 26;
      }
      prev = e.clef;
    }
  });
  // Two voices a second apart (or in unison) on one staff: the stem-up voice moves to the right.
  lists.forEach((list, d) => {
    if (!two[d].size) return;
    const at = new Map();
    for (const g of list) {
      if (g.e.rest) continue;
      const k = `${g.e.bar}:${Math.round(g.e.inBar * 1000)}`;
      if (!at.has(k)) at.set(k, []);
      at.get(k).push(g);
    }
    const steps = (g) => g.e.notes.map((n) => n.d - 7 * (g.e.ott ?? 0));
    for (const group of at.values()) {
      const v1 = group.filter((g) => g.st.layer !== 2), v2 = group.filter((g) => g.st.layer === 2);
      if (!v1.length || !v2.length) continue;
      if (v1.some((a) => v2.some((b) => steps(a).some((x) => steps(b).some((y) => Math.abs(x - y) <= 1))))) {
        for (const g of v1) g.e.vshift = true;
        slotOf(v1[0].e).shiftW = HEAD_W;
      }
    }
  });
  const keyW = (f) => (rhythm ? 0 : Math.abs(f) * 15 + (f ? 10 : 0));
  const meterExtra = (b) => barTime(c, b)[0] >= 10 ? 16 : 0;
  const header = (b, first) => (rhythm ? 14 : 52) + keyW(fifthsAt(c, b)) + (first || timeChangeAt(c, b) ? 40 + meterExtra(b) : 6);
  const bars = slotMaps.map((m, b) => {
    const list = [...m.values()].sort((x, y) => x.inBar - y.inBar);
    for (const s of list) { s.accW = (s.acc ? 12 + 8 * Math.min(2, s.acc) : 0) + (s.arpeggioW ?? 0) + (s.graceW ?? 0); s.w = Math.max(s.tempoW ?? 0, s.labelW ?? 0, slotWidth(s.dur)) + s.accW + s.clefW + s.shiftW; }
    // Room for a key or metre change written inside a system.
    const naturals = keyChangeAt(c, b) && !rhythm ? keySigChange(fifthsAt(c, b - 1), fifthsAt(c, b)).length : 0;
    let pre = (keyChangeAt(c, b) && !rhythm ? (naturals + Math.abs(fifthsAt(c, b))) * 15 + 14 : 0) + (timeChangeAt(c, b) ? 34 + meterExtra(b) : 0);
    // A clef change on the first beat of such a bar goes before the new key and metre, not after them.
    if (pre && clefChanges.some((ch) => ch.bar === b && ch.atStart)) { pre += 26; if (list[0]) { list[0].w -= list[0].clefW; list[0].clefW = 0; } }
    const direction = c.tempoDirections?.find((m) => m.bar === b);
    const startRepeat = c.repeats?.find((m) => m.from === b && m.explicitStart);
    // With endings, the repeat sign closes every ending except the one of the last pass.
    const endRepeat = c.repeats?.find((m) => m.endings ? m.endings.some((x) => x.to === b && !x.passes.includes(m.times)) : m.to === b);
    return { slots: list, w: Math.max(direction ? 110 : 0, 18 + list.reduce((a, s) => a + s.w, 0))
      + (startRepeat ? 26 : 0) + (endRepeat ? 26 : 0), pre, startRepeat, endRepeat };
  });
  const avail = width - 14, systems = [];
  // Greedy fit first, then rebalance so a lone bar is not left on the last line (8 bars → 4 + 4, not 3 + 3 + 2).
  const fit = (limit) => {
    const out = []; let b = 0;
    while (b < bars.length) {
      const group = [b]; let used = header(b, !out.length) + bars[b].w; b++;
      while (b < bars.length && group.length < limit && used + bars[b].pre + bars[b].w <= avail) { used += bars[b].pre + bars[b].w; group.push(b); b++; }
      out.push(group);
    }
    return out;
  };
  let groups = fit(maxBars);
  const even = Math.ceil(bars.length / groups.length);
  if (even < maxBars) { const balanced = fit(even); if (balanced.length === groups.length) groups = balanced; }
  for (const group of groups) {
    const first = !systems.length, head = header(group[0], first);
    const pres = group.slice(1).reduce((a, i) => a + bars[i].pre, 0);
    const sys = { first, bars: group, header: head, sum: group.reduce((a, i) => a + bars[i].w, 0) };
    const lastSystem = group.at(-1) === bars.length - 1;
    sys.scale = Math.min(lastSystem ? 1.6 : 4, (avail - head - pres) / sys.sum);
    let x = 10 + head;
    group.forEach((i, j) => {
      const bar = bars[i]; bar.x = x; bar.system = systems.length; bar.lead = j ? bar.pre : 0;
      let sx = x + bar.lead + (bar.startRepeat ? 40 : 14) * sys.scale;
      for (const s of bar.slots) { s.clefX = sx + 2; s.x = sx + (s.clefW + s.accW) * sys.scale; sx += s.w * sys.scale; }
      x += bar.lead + bar.w * sys.scale; bar.end = x;
    });
    sys.end = x;
    systems.push(sys);
  }
  return { bars, systems, rhythm, barClef, clefChanges };
}

const keyGlyphs = (fifths, clef, x, t) => {
  const pos = (fifths > 0 ? SHARP_POS : FLAT_POS)[clef];
  let out = '';
  for (let i = 0; i < Math.abs(fifths); i++) out += glyph(fifths > 0 ? 0xe262 : 0xe260, x + i * 15, t + 64 - 8 * (pos[i] - BOTTOM_REF[clef]));
  return out;
};
const timeGlyphs = ([n, d], x, mid) => {
  const digits = (value, left, y) => [...String(value)].map((digit, i) => glyph(0xe080 + Number(digit), left + i * 17, y)).join('');
  return digits(n, x, mid - 16) + digits(d, x + (n >= 10 ? 8.5 : 0), mid + 16);
};

export const EXPRESSION = {
  rit: { label: 'rit.', faster: 0.05, slower: 0.45 },
  rall: { label: 'rall.', faster: 0.05, slower: 0.45 },
  accel: { label: 'accel.', faster: 0.30, slower: 0.05 },
  rubato: { label: 'rubato', faster: 0.23, slower: 0.30 },
};

export const TEMPO_DIRECTIONS = {
  moltoRubato: 'Molto rubato', rubato: 'Rubato', rit: 'rit.', moltoRit: 'molto rit.',
  accel: 'accel.', pocoAdagio: 'poco Adagio', pocoAllegro: 'poco Allegro', aTempo: 'A tempo',
};

export function expressionWindows(c, { includeFermatas = false } = {}) {
  const windows = (c.expression ?? []).map(({ from, to, fromBeat, toBeat, kind }) => ({
    start: pacedBeat(c, Math.max(0, c.barStarts[from] + (fromBeat ?? 1) - 1)),
    end: pacedBeat(c, c.barStarts[to] + (toBeat == null ? c.barLens[to] : toBeat - 1)),
    ...EXPRESSION[kind],
  }));
  if (includeFermatas) for (const h of c.holds ?? []) {
    windows.push({ start: pacedBeat(c, h.beat), end: pacedBeat(c, h.end), faster: 0, slower: h.extra / (h.end - h.beat), fermata: true });
  }
  return windows;
}

/**
 * Engrave a compiled piece. statuses: {perfIndex: 'ok'|'wrong'|'missed'|'timing'|'extra'|'cursor'}.
 * Each attack group carries data-ev so the practice screen can mark it without re-engraving.
 */
export function pieceSVG(compiled, { width = 920, maxBars = 4, labels = false, sys = 'es', statuses = {}, barMarks = {}, trackBars = false, title = '' } = {}) {
  const c = compiled;
  const swingText = c.swing && `Swing ${c.swing.unit === 's' ? '(semicorcheas)' : '(corcheas)'}${c.swing.ratio === 'triplet' ? '' : ` ${Math.round(c.swing.long * 100)} %`}`;
  const openingText = [c.openingTempoText, swingText].filter(Boolean).join(' · ');
  const tempoMarks = c.tempo ? [{ bar: 0, inBar: c.pickup ? c.barBeats - c.pickup : 0, bpm: c.tempo.bpm, text: openingText }, ...c.tempo.changes] : [];
  // Navigation text above the staff: segno/coda/Fine/D.C. and, with repeats played in order, where each pass starts.
  const navMarks = [
    ...(c.markers ?? []).map((m) => ({ bar: m.bar, atEnd: m.kind === 'fine' || m.kind === 'toCoda', cls: `nav-${m.kind}`,
      html: m.kind === 'segno' ? glyph(0xe047, 0, 0) : m.kind === 'coda' ? glyph(0xe048, 0, 0) : m.kind === 'fine' ? 'Fine' : `To Coda ${String.fromCodePoint(0xe048)}`,
      glyphOnly: m.kind === 'segno' || m.kind === 'coda', title: { segno: 'Segno', coda: 'Coda', fine: 'Fine', toCoda: 'Al Coda' }[m.kind] })),
    ...(c.jumps ?? []).map((j) => ({ bar: j.bar, atEnd: true, cls: 'nav-jump',
      html: `${JUMP_LABELS[j.kind]}${j.until === 'fine' ? ' al Fine' : j.until === 'coda' ? ' al Coda' : ''}`,
      title: `${j.kind === 'dc' ? 'Da capo: volver al principio' : 'Dal segno: volver al segno'}${j.until === 'fine' ? ' y terminar en Fine' : j.until === 'coda' ? ' y saltar a la coda' : ''}` })),
    ...(c.barPasses ?? []).flatMap((p, b) => b && p.bar !== c.barPasses[b - 1].bar + 1
      ? [p.bar < c.barPasses[b - 1].bar
        ? { bar: b, cls: 'nav-pass', html: `↻ ${escape(barLabel(c, b))}`, title: `Se vuelve al compás ${barNo(c, b)}` }
        : { bar: b, cls: 'nav-pass', html: `→ ${escape(barLabel(c, b))}`, title: `Se salta al compás ${barNo(c, b)}` }] : []),
  ];
  for (const st of c.staves) for (const e of st.events) { e.vshift = false; e.clef ??= st.clef; e.ott ??= 0; }
  const lists = staffEvents(c);
  const drawn = lists.map((list, d) => c.staves.find((st, si) => drawOf(st, si) === d && st.layer !== 2) ?? c.staves.find((st, si) => drawOf(st, si) === d));
  // Bars where a second voice sounds: there the first voice has stems up and the second stems down.
  const two = lists.map(() => new Set());
  c.staves.forEach((st, si) => { if (st.layer === 2) for (const e of st.events) if (!e.rest) two[drawOf(st, si)].add(e.bar); });
  markAccidentals(c, lists);
  const guide = labels === 'guide';
  const { bars, systems, rhythm, barClef, clefChanges } = layout(c, width, maxBars, lists, two, guide ? sys : null);
  const nDraw = lists.length, grand = nDraw === 2;
  const staffGap = (labels ? 92 : 76) + (c.dynamics?.length ? 16 : 0) + (c.slurs?.length ? 20 : 0) + (c.wedges?.length ? 24 : 0);
  const chordSpace = (c.chords?.length ? 30 : 0) + (tempoMarks.length ? 24 : 0)
    + (c.expression?.length ? 24 : 0) + (c.tempoDirections?.length ? 24 : 0) + (navMarks.length ? 24 : 0);
  const sysH = (rhythm ? 140 : grand ? 64 + staffGap + 64 + 100 : 64 + 108) + chordSpace;
  const top = (rhythm ? 34 : 46) + chordSpace;
  let out = '';
  const slotAt = (bar, inBar) => bars[bar].slots.find((s) => Math.abs(s.inBar - inBar) < 1e-6);
  const xOf = (e) => slotAt(e.bar, e.inBar).x + (e.vshift ? HEAD_W - 1 : 0);
  const staffTop = (sysIndex, d) => sysIndex * sysH + top + (d === 1 ? 64 + staffGap : 0);
  const yOf = (e, n, t) => (e.clef === 'rhythm' ? t + 32 : t + 64 - 8 * (n.d - 7 * e.ott - BOTTOM_REF[e.clef]));
  const targets = c.crossStaffTies?.length ? crossTieTargets(c.staves) : null;
  const crossSources = targets && new Set(c.staves.flatMap((st) => st.events.flatMap((e) =>
    e.notes.filter((n) => n.crossTieTo !== undefined).map((n) => n.crossTieTo))));
  const crossCurve = (x1, y1, x2, y2, side) => {
    const mx = ((x1 + x2) / 2).toFixed(1), y = (y1 + y2) / 2;
    return `<path class="tie tie-cross-staff" d="M${x1.toFixed(1)} ${y1.toFixed(1)}Q${mx} ${(y + side * 12).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}Q${mx} ${(y + side * 8).toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}Z" fill="currentColor"/>`;
  };
  const highest = systems.map(() => Infinity); // per system: the top of what is printed above the upper staff
  let bottomY = systems.length * sysH + (rhythm ? 0 : 8);
  const belowMarks = []; // marks printed under a staff ({k, d, x, y}): dynamics move down instead of colliding with them
  const upperDraw = (d) => (grand ? d === 0 : drawn[d].clef !== 'bass');
  const repeatDots = (x, k) => drawn.map((_, d) => [24, 40].map((offset) =>
    `<circle cx="${x}" cy="${staffTop(k, d) + offset}" r="2.8" fill="currentColor"/>`).join('')).join('');
  /** x of any position in a bar, between the written attacks when nothing starts there. */
  const xAt = (bar, inBar) => {
    const b = bars[bar], slots = b.slots;
    const exact = slots.find((s) => Math.abs(s.inBar - inBar) < 1e-6);
    if (exact) return exact.x;
    const prev = [...slots].reverse().find((s) => s.inBar < inBar), next = slots.find((s) => s.inBar > inBar);
    const [x0, i0] = prev ? [prev.x, prev.inBar] : [b.x + b.lead + 10, bar === 0 && c.pickup ? barLen(c, 0) - c.pickup : 0];
    const [x1, i1] = next ? [next.x, next.inBar] : [b.end - 8, barLen(c, bar)];
    return x0 + ((x1 - x0) * (inBar - i0)) / (i1 - i0 || 1);
  };

  systems.forEach((s, k) => {
    const x0 = 10, x1 = s.end, b0 = s.bars[0];
    drawn.forEach((st, d) => {
      const t = staffTop(k, d);
      if (st.clef === 'rhythm') out += line(x0, t + 32, x1, t + 32);
      else for (let i = 0; i < 5; i++) out += line(x0, t + i * SP, x1, t + i * SP);
      let hx = x0 + 6;
      if (st.clef !== 'rhythm') {
        const clef = barClef[d][b0] ?? st.clef, fifths = fifthsAt(c, b0);
        out += glyph(clef === 'treble' ? 0xe050 : 0xe062, hx + 2, t + (clef === 'treble' ? 48 : 16));
        hx += 46;
        out += keyGlyphs(fifths, clef, hx, t);
        hx += Math.abs(fifths) * 15 + (fifths ? 10 : 0);
      }
      if (s.first || timeChangeAt(c, b0)) out += timeGlyphs(barTime(c, b0), hx + 4, t + 32);
    });
    const yTop = staffTop(k, 0) + (rhythm ? 16 : 0), yBot = staffTop(k, nDraw - 1) + (rhythm ? 48 : 64);
    if (grand) {
      out += line(x0, yTop, x0, yBot, 1.6);
      const h = yBot - yTop;
      out += `<text class="music-glyph" font-size="64" transform="translate(${x0 - 2} ${yBot}) scale(1 ${(h / 64).toFixed(3)})" text-anchor="end">${String.fromCodePoint(0xe000)}</text>`;
    }
    if (!s.first) out += `<text class="bar-number" x="${x0 + 4}" y="${yTop - 14}" font-size="14">${escape(barLabel(c, b0))}</text>`;
    // Invisible system frame: lets a long score scroll to the line being played.
    out += `<rect class="system-mark" data-system="${k}" data-from="${b0}" data-to="${s.bars.at(-1)}" x="0" y="${k * sysH}" width="${width}" height="${sysH}" fill="none" stroke="none"/>`;
    for (const b of s.bars) {
      const last = b === c.bars - 1;
      const mark = barMarks[b];
      if (mark || trackBars) out += `<rect class="bar-mark${mark ? ` bar-${mark}` : ''}" data-score-bar="${b}" x="${bars[b].x.toFixed(1)}" y="${yTop - 22}" width="${(bars[b].end - bars[b].x).toFixed(1)}" height="${yBot - yTop + 44}" rx="6"/>`;
      const { startRepeat, endRepeat, x, lead, end } = bars[b];
      const owner = c.repeats?.find((m) => m.endings?.some((x) => x.from <= b && b <= x.to));
      const ending = owner?.endings.find((x) => x.from <= b && b <= x.to);
      if (ending) {
        const start = b === ending.from, closed = b === ending.to && !ending.passes.includes(owner.times);
        const y = yTop - 27, names = ending.passes.map((p) => `${p}.ª`).join(', ');
        out += `<g class="repeat-ending" data-passes="${ending.passes.join(' ')}"><title>${ending.passes.length === 1 && ending.passes[0] <= 3 ? `${['Primera', 'Segunda', 'Tercera'][ending.passes[0] - 1]} vez` : `Casilla de ${names} vez`}</title>${line(x + 2, y, end - (closed ? 4 : 0), y, 1.3)}${start
          ? line(x + 2, y, x + 2, y + 8, 1.3) + `<text x="${x + 7}" y="${y + 13}" font-size="12">${ending.passes.join(', ')}.</text>` : ''}${closed ? line(end - 4, y, end - 4, y + 8, 1.3) : ''}</g>`;
      }
      if (startRepeat) {
        const at = x + lead + 3;
        out += `<g class="repeat-start"><title>Inicio de repetición</title>${line(at, yTop, at, yBot, 4.5)}${line(at + 5, yTop, at + 5, yBot, 1.3)}${repeatDots(at + 12, k)}</g>`;
      }
      if (endRepeat) {
        out += `<g class="repeat-end"><title>Fin de repetición: ${endRepeat.times} pasadas${endRepeat.open ? ' (repetición abierta: se puede repetir más veces)' : ''}</title>${line(end - 7, yTop, end - 7, yBot, 1.3)}${line(end - 2.5, yTop, end - 2.5, yBot, 4.5)}${repeatDots(end - 14, k)}</g>`;
        if (endRepeat.open) out += `<text class="repeat-open" x="${end - 18}" y="${yTop - 14}" font-size="14" font-style="italic" text-anchor="end">ad lib.</text>`;
        else if (endRepeat.times !== 2 && !endRepeat.endings) out += `<text class="bar-number" x="${end - 18}" y="${yTop - 14}" font-size="14" text-anchor="end">${endRepeat.times}×</text>`;
      }
      else if (last) out += line(bars[b].end - 7, yTop, bars[b].end - 7, yBot, 1.3) + line(bars[b].end - 2.5, yTop, bars[b].end - 2.5, yBot, 4.5);
      else if (keyChangeAt(c, b + 1)) out += line(bars[b].end - 5, yTop, bars[b].end - 5, yBot, 1.3) + line(bars[b].end, yTop, bars[b].end, yBot, 1.3);
      else out += line(bars[b].end, yTop, bars[b].end, yBot, 1.3);
      // Key or metre change inside the system, right after the barline.
      if (b === b0 || !bars[b].lead) continue;
      drawn.forEach((st, d) => {
        const t = staffTop(k, d);
        let hx = bars[b].x + 8;
        const clefNow = clefChanges.find((ch) => ch.d === d && ch.bar === b && ch.atStart);
        if (clefNow) out += glyph(clefNow.clef === 'treble' ? 0xe07a : 0xe07c, hx - 2, t + (clefNow.clef === 'treble' ? 48 : 16));
        if (clefChanges.some((ch) => ch.bar === b && ch.atStart)) hx += 26;
        if (st.clef !== 'rhythm' && keyChangeAt(c, b)) {
          const clef = barClef[d][b] ?? st.clef, from = fifthsAt(c, b - 1), to = fifthsAt(c, b);
          for (const { i } of keySigChange(from, to)) {
            out += glyph(0xe261, hx, t + 64 - 8 * ((from > 0 ? SHARP_POS : FLAT_POS)[clef][i] - BOTTOM_REF[clef])); hx += 15;
          }
          out += keyGlyphs(to, clef, hx, t);
          hx += Math.abs(to) * 15 + 6;
        }
        if (timeChangeAt(c, b)) out += timeGlyphs(barTime(c, b), hx + 2, t + 32);
      });
    }
  });
  // Clef changes inside a system (a change at the very start of a system is already in its header).
  for (const ch of clefChanges) {
    const b = bars[ch.bar], k = b.system;
    if (ch.atStart && (ch.bar === systems[k].bars[0] || b.lead)) continue;
    const t = staffTop(k, ch.d), x = slotAt(ch.bar, ch.inBar).clefX;
    out += glyph(ch.clef === 'treble' ? 0xe07a : 0xe07c, x, t + (ch.clef === 'treble' ? 48 : 16));
  }

  const tipY = new Map(), dirOf = new Map(), joints = new Map();
  const arpeggioPath = (ax, top, bottom, direction, cls) => {
    const waves = Math.ceil((bottom - top) / 8), dy = (bottom - top) / waves;
    const path = Array.from({ length: waves }, (_, i) => `q${i % 2 ? -5 : 5} ${dy / 2} 0 ${dy}`).join('');
    const arrow = direction === 'plain' ? '' : direction === 'up' ? `M${ax - 3} ${top + 3}l3 -4 3 4` : `M${ax - 3} ${bottom - 3}l3 4 3 -4`;
    return `<path class="${cls}" data-direction="${direction}" d="M${ax} ${top}${path}${arrow}" fill="none" stroke="currentColor" stroke-width="1.5"/>`;
  };
  // A rest both voices share (same place and value) is printed once, centred, as engravers do.
  const restKey = (d, e) => `${d}|${e.bar}|${e.inBar}|${e.dur}`;
  const restsOf = (layer) => new Set(c.staves.flatMap((st, si) => (st.layer === 2) === (layer === 2) ? st.events.filter((e) => e.rest && !e.spacer).map((e) => restKey(drawOf(st, si), e)) : []));
  const rests1 = restsOf(1), rests2 = restsOf(2);
  for (const [si, st] of c.staves.entries()) {
    const d = drawOf(st, si), layer2 = st.layer === 2;
    const isTwo = (e) => two[d].has(e.bar);
    const groups = beamGroups(st.events, c);
    const stemDir = new Map(), groupOf = new Map();
    const drawnAt = (e) => e.drawStaff ?? d;
    const crossGroup = (g) => grand && g.length > 1 && new Set(g.map(drawnAt)).size > 1;
    for (const g of groups) {
      const dir = st.clef === 'rhythm' ? -1 : isTwo(g[0]) ? (layer2 ? 1 : -1) : directionFor(g.flatMap((e) => e.notes.map((n) => n.d - 7 * e.ott)), g[0].clef);
      // A beam shared by both staves sits between them: upper notes stem down to it, lower notes stem up.
      for (const e of g) { stemDir.set(e, crossGroup(g) ? (drawnAt(e) === 0 ? 1 : -1) : dir); groupOf.set(e, g); }
    }
    const tipOf = new Map();
    for (const g of groups) {
      if (g.length < 2) continue;
      const k = bars[g[0].bar].system, cross = crossGroup(g), dir = cross ? -1 : stemDir.get(g[0]);
      const pts = g.map((e) => {
        const ys = e.notes.map((n) => yOf(e, n, staffTop(k, drawnAt(e))));
        return { x: xOf(e) + (stemDir.get(e) < 0 ? HEAD_W - 0.6 : 0.6), anchor: dir < 0 ? Math.min(...ys) : Math.max(...ys), e };
      });
      const deepest = Math.max(...g.map(beamLevels));
      const dx = pts.at(-1).x - pts[0].x || 1;
      const slope = cross ? 0 : Math.max(-0.18, Math.min(0.18, (pts.at(-1).anchor - pts[0].anchor) / dx)) * 0.6;
      const len = 3.3 * SP + Math.max(0, deepest - 2) * 12;
      const y0 = cross ? staffTop(k, 0) + 64 + staffGap / 2 - 4 - (deepest - 1) * 6
        : dir < 0 ? Math.min(...pts.map((p) => p.anchor - len - slope * (p.x - pts[0].x)))
          : Math.max(...pts.map((p) => p.anchor + len - slope * (p.x - pts[0].x)));
      const yAt = (x) => y0 + slope * (x - pts[0].x);
      for (const p of pts) tipOf.set(p.e, yAt(p.x));
      const beam = (xa, xb, offset) => {
        const ya = yAt(xa) - dir * offset, yb = yAt(xb) - dir * offset, th = -dir * 7.5;
        return `<path d="M${xa.toFixed(1)} ${ya.toFixed(1)}L${xb.toFixed(1)} ${yb.toFixed(1)}L${xb.toFixed(1)} ${(yb + th).toFixed(1)}L${xa.toFixed(1)} ${(ya + th).toFixed(1)}Z" fill="currentColor"/>`;
      };
      out += `<g class="beam${cross ? ' beam-cross-staff' : ''}">${beam(pts[0].x - (dir < 0 ? 0.7 : 0), pts.at(-1).x + (dir > 0 ? 0.7 : 0), 0)}`;
      for (let lvl = 2; lvl <= deepest; lvl++) {
        const off = (lvl - 1) * 12, has = (i) => pts[i] && beamLevels(pts[i].e) >= lvl;
        for (let i = 0; i < pts.length; i++) {
          if (!has(i)) continue;
          if (has(i + 1)) out += beam(pts[i].x, pts[i + 1].x, off);
          else if (!has(i - 1)) out += beam(i ? pts[i].x - 13 : pts[i].x, i ? pts[i].x : pts[i].x + 13, off);
        }
      }
      out += '</g>';
    }
    for (const e of st.events) {
      if (e.spacer) continue;
      const d = drawnAt(e);
      const k = bars[e.bar].system, t = staffTop(k, d), x = xOf(e), { base, dotted } = shapeOf(e);
      const above = layer2 ? false : isTwo(e) ? true : upperDraw(d);
      if (e.rest) {
        if (layer2 && !isTwo(e)) continue; // an idle second voice is not printed
        const shared = isTwo(e) && (layer2 ? rests1 : rests2).has(restKey(d, e));
        if (shared && layer2) continue;
        const dy = isTwo(e) && !shared ? (layer2 ? 16 : -16) : 0;
        out += restGlyph(e, x, t + dy, st.clef);
        if (e.fermata) out += above ? glyph(0xe4c0, x, Math.min(t - 8, t + dy - 8)) : glyph(0xe4c1, x, Math.max(t + 64 + 10, t + dy + 64 + 10));
        continue;
      }
      const cls = ['score-event', ...(e.perf !== undefined && statuses[e.perf] ? [`ev-${statuses[e.perf]}`] : [])].join(' ');
      out += `<g class="${cls}"${e.perf !== undefined ? ` data-ev="${e.perf}"` : ''} data-bar="${e.bar + 1}" data-notes="${e.notes.map((n) => n.midi).join(' ')}">`;
      if (e.freeEnding) {
        const middle = t + 32, sx = above ? x + HEAD_W : x;
        out += `<g class="free-ending">${glyph(0xe104, x, middle)}${line(sx, middle, sx, middle + (above ? -3 : 3) * SP, 1.6)}</g>`;
        if (e.fermata) out += glyph(above ? 0xe4c0 : 0xe4c1, x - 3, above ? t - 12 : t + 76);
        if (d === 0 && above) highest[k] = Math.min(highest[k], t - 28);
        out += '</g>';
        continue;
      }
      const dir = stemDir.get(e) ?? -1, ys = e.notes.map((n) => yOf(e, n, t));
      bottomY = Math.max(bottomY, Math.max(...ys) + 14);
      dirOf.set(e, dir);
      if (e.clef !== 'rhythm') {
        for (const [i] of e.notes.entries()) {
          const y = ys[i];
          for (let ly = t + 64 + SP; ly <= y + 0.1; ly += SP) out += line(x - 6, ly, x + HEAD_W + 6, ly, 1.6);
          for (let ly = t - SP; ly >= y - 0.1; ly -= SP) out += line(x - 6, ly, x + HEAD_W + 6, ly, 1.6);
        }
      }
      // Seconds inside a chord sit on the other side of the stem.
      const shift = e.notes.map(() => 0);
      for (let i = 1; i < e.notes.length; i++) if (e.notes[i].d - e.notes[i - 1].d === 1 && !shift[i - 1]) shift[i] = dir < 0 ? HEAD_W - 1 : -(HEAD_W - 1);
      let column = 0, lastAccD = Infinity;
      for (let i = e.notes.length - 1; i >= 0; i--) {
        const n = e.notes[i];
        if (n.show === null || n.show === undefined) continue;
        column = lastAccD - n.d < 6 ? column + 1 : 0; lastAccD = n.d;
        out += accidentalGlyph(n.show, x - 19 - column * 14, ys[i]);
      }
      const head = base >= 8 ? 0xe0a0 : base >= 4 ? 0xe0a2 : base >= 2 ? 0xe0a3 : 0xe0a4;
      e.notes.forEach((n, i) => {
        const nx = x + shift[i], ny = ys[i], width = base >= 32 ? 2 * HEAD_W : HEAD_W;
        const tied = n.tieIn || n.tieOut;
        if (tied) out += `<g class="score-note tie-note tie-pending" data-note-ref="${si}:${e.index}:${i}">`;
        out += base >= 16
          ? `<rect x="${nx}" y="${ny - 5}" width="${width}" height="10" fill="none" stroke="currentColor" stroke-width="2"/>${line(nx + width, ny - 5, nx + width, ny + 40, 2)}`
          : glyph(head, nx, ny);
        if (n.optional || n.parenthetical) {
          const type = n.optional ? 'optional-note' : 'editorial-parenthetical';
          const title = n.optional ? 'Nota opcional (entre paréntesis)' : 'Paréntesis editorial: la nota sigue siendo obligatoria';
          out += `<g class="${type}"><title>${title}</title>${glyph(0xe0f5, nx - 8, ny)}${glyph(0xe0f6, nx + width + 1, ny)}</g>`;
        }
        if (tied) out += '</g>';
      });
      if (e.ornament?.kind === 'g') {
        const { note } = e.ornament, gx = x - (e.notes[0].show == null ? 24 : 44), gy = yOf(e, note, t);
        out += `<g class="ornament" data-ornament="g"><title>Apoyatura: ${escape(spelled(note, sys))}</title>`;
        for (let ly = t + 64 + SP; ly <= gy + 0.1; ly += SP) out += line(gx - 3, ly, gx + 15, ly, 1.4);
        for (let ly = t - SP; ly >= gy - 0.1; ly -= SP) out += line(gx - 3, ly, gx + 15, ly, 1.4);
        const alter = keyAlter(fifthsAt(c, e.bar), note.step);
        if (note.alter !== alter) out += `<g transform="translate(${gx - 10} ${gy}) scale(.62)">${accidentalGlyph(note.alter, 0, 0)}</g>`;
        out += `<g transform="translate(${gx} ${gy}) scale(.62)">${glyph(ORNAMENTS.g[0], 0, 0)}</g>`;
        out += `<path d="M${gx + 6} ${gy + 8}Q${x - 5} ${Math.max(gy, ys[0]) + 20} ${x + 6} ${ys[0] + 9}" fill="none" stroke="currentColor" stroke-width="1.4"/></g>`;
      }
      if (e.arpeggio) {
        const ax = x - (e.notes.some((n) => n.show != null) ? 32 + column * 14 : 9);
        const top = Math.min(...ys) - 5, bottom = Math.max(...ys) + 5;
        if (e.jointArpeggio !== undefined) {
          // One wavy line through both staves, drawn once every part of the chord is placed.
          const j = joints.get(e.jointArpeggio);
          joints.set(e.jointArpeggio, j ? { ...j, ax: Math.min(j.ax, ax), top: Math.min(j.top, top), bottom: Math.max(j.bottom, bottom) }
            : { ax, top, bottom, direction: e.arpeggio });
        } else out += arpeggioPath(ax, top, bottom, e.arpeggio, 'arpeggio');
      }
      if (dotted) {
        for (const y of ys) out += `<circle cx="${(x + HEAD_W + 7 + Math.max(0, ...shift)).toFixed(1)}" cy="${(Math.round((y - t) / 8) % 2 === 0 ? y - 8 : y).toFixed(1)}" r="2.8" fill="currentColor"/>`;
      }
      let stemTip = null;
      if (base < 4) {
        const sx = x + (dir < 0 ? HEAD_W - 0.6 : 0.6);
        const from = dir < 0 ? Math.max(...ys) : Math.min(...ys);
        const far = dir < 0 ? Math.min(...ys) : Math.max(...ys);
        const reach = (3.4 + (base <= 0.125 + EPS ? 0.8 : 0)) * SP;
        const tip = tipOf.get(e) ?? (dir < 0 ? far - reach : far + reach);
        stemTip = tip;
        out += line(sx, from, sx, tip, 1.6);
        if (!tipOf.has(e) && base < 1) {
          const flag = 0xe240 + 2 * (beamLevels(e) - 1);
          out += glyph(flag + (dir < 0 ? 0 : 1), sx - 0.8, tip);
        }
      }
      tipY.set(e, stemTip ?? (dir < 0 ? Math.min(...ys) : Math.max(...ys)));
      if (stemTip !== null) bottomY = Math.max(bottomY, stemTip + 12);
      // A note written on this staff but played by the other hand: «m.i.» / «m.d.», as in piano editions.
      const sounding = e.notes.filter((n) => !n.tieIn);
      if (sounding.length && sounding.every((n) => n.hand && n.hand !== st.hand)) {
        const hy = above ? Math.min(t - 6, Math.min(...ys) - 14, stemTip !== null && dir < 0 ? stemTip - 8 : Infinity) - (e.notes.some((n) => n.finger) ? 16 : 0) - (e.fermata ? 22 : 0) : Math.max(t + 64 + 18, Math.max(...ys) + 26, stemTip !== null && dir > 0 ? stemTip + 18 : -Infinity) + (e.notes.some((n) => n.finger) ? 16 : 0);
        out += `<text class="hand-label" x="${(x + HEAD_W / 2).toFixed(1)}" y="${hy.toFixed(1)}" text-anchor="middle" font-size="12" font-style="italic"><title>${sounding[0].hand === 'left' ? 'Mano izquierda' : 'Mano derecha'}</title>${sounding[0].hand === 'left' ? 'm.i.' : 'm.d.'}</text>`;
        if (above && d === 0) highest[k] = Math.min(highest[k], hy - 12);
        else if (!above) { bottomY = Math.max(bottomY, hy + 6); belowMarks.push({ k, d, x, y: hy }); }
      }
      if (e.articulation) {
        const [code, name] = ARTICULATION[e.articulation];
        const under = dir < 0, y = under ? Math.max(t + 64, ...ys) + 12 : Math.min(t, ...ys) - 12;
        out += `<g class="articulation" data-articulation="${e.articulation}"><title>${name}</title>${glyph(code + Number(under), x + 7, y)}</g>`;
        if (under) { bottomY = Math.max(bottomY, y + 12); belowMarks.push({ k, d, x, y }); }
        else if (d === 0) highest[k] = Math.min(highest[k], y - 12);
      }
      if (e.ornament && e.ornament.kind !== 'g') {
        const [code, name] = ORNAMENTS[e.ornament.kind];
        const y = Math.min(t - 8, Math.min(...ys) - 15, stemTip !== null && dir < 0 ? stemTip - 10 : Infinity);
        out += `<g class="ornament" data-ornament="${e.ornament.kind}"><title>${name}</title>${glyph(code, x - 5, y)}</g>`;
        if (d === 0) highest[k] = Math.min(highest[k], y - 13);
      }
      // Fingering and fermata go outside the staff: above the upper staff, below the lower one, clear of the stem.
      if (e.clef !== 'rhythm' && (e.fermata || e.notes.some((n) => n.finger))) {
        const cx = x + HEAD_W / 2;
        const fingers = e.notes.filter((n) => n.finger && !n.tieIn).map((n) => n.finger);
        if (above) {
          let y = Math.min(t - 6, Math.min(...ys) - 12, stemTip !== null && dir < 0 ? stemTip - 6 : Infinity);
          for (const f of [...fingers].reverse()) { out += `<text class="fingering" x="${cx.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-size="15">${f}</text>`; y -= 14; }
          if (e.fermata) { out += glyph(0xe4c0, x - 3, y - (fingers.length ? 2 : 0)); y -= 22; }
          if (d === 0) highest[k] = Math.min(highest[k], y);
        } else {
          let y = Math.max(t + 64 + 18, Math.max(...ys) + 24, stemTip !== null && dir > 0 ? stemTip + 16 : -Infinity);
          for (const f of fingers) { out += `<text class="fingering" x="${cx.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-size="15">${f}</text>`; y += 14; }
          if (e.fermata) out += glyph(0xe4c1, x - 3, y - 6);
          bottomY = Math.max(bottomY, y + 18);
          belowMarks.push({ k, d, x, y: e.fermata ? y + 30 : y - 2 });
        }
      } else if (d === 0 && upperDraw(0)) {
        highest[k] = Math.min(highest[k], Math.min(...ys) - 10, stemTip !== null && dir < 0 ? stemTip - 4 : Infinity);
      }
      for (const [i, n] of e.notes.entries()) {
        if (n.crossTieFrom !== undefined && !crossSources?.has(n.crossTieFrom)) {
          const side = d === 0 ? -1 : 1, y = ys[i] + side * 9;
          out += crossCurve(x - 26, y, x - 2, y, side);
        }
        if (n.crossTieTo !== undefined) {
          const target = targets?.get(n.crossTieTo);
          const side = d === 0 ? 1 : -1, fx = x + HEAD_W + 3, fy = ys[i] + side * 9;
          if (!target) {
            out += crossCurve(fx, fy, Math.min(fx + 24, systems[k].end - 4), fy, side);
            continue;
          }
          const next = target.event, nk = bars[next.bar].system, nx = xOf(next);
          const ny = yOf(next, target.note, staffTop(nk, drawOf(target.st, next.staff))) + side * 9;
          out += nk === k ? crossCurve(fx, fy, nx - 2, ny, side)
            : crossCurve(fx, fy, systems[k].end - 4, fy, side) + crossCurve(nx - 26, ny, nx - 2, ny, side);
          continue;
        }
        if (!n.tieOut) continue;
        const next = st.events[e.index + 1], nb = bars[next.bar];
        const tx = nb.system === k ? xOf(next) - 2 : systems[k].end - 4;
        const side = isTwo(e) ? (layer2 ? 1 : -1) : dir < 0 ? 1 : -1, y = ys[i] + side * 9, fx = x + HEAD_W + 3;
        out += `<path class="tie" d="M${fx.toFixed(1)} ${y.toFixed(1)}Q${((fx + tx) / 2).toFixed(1)} ${(y + side * 12).toFixed(1)} ${tx.toFixed(1)} ${y.toFixed(1)}Q${((fx + tx) / 2).toFixed(1)} ${(y + side * 8).toFixed(1)} ${fx.toFixed(1)} ${y.toFixed(1)}Z" fill="currentColor"/>`;
        if (nb.system !== k) {
          const nt = staffTop(nb.system, drawnAt(next)), ny = yOf(next, n, nt) + side * 9, nx = xOf(next);
          out += `<path class="tie" d="M${(nx - 26).toFixed(1)} ${ny.toFixed(1)}Q${(nx - 13).toFixed(1)} ${(ny + side * 10).toFixed(1)} ${(nx - 2).toFixed(1)} ${ny.toFixed(1)}Q${(nx - 13).toFixed(1)} ${(ny + side * 7).toFixed(1)} ${(nx - 26).toFixed(1)} ${ny.toFixed(1)}Z" fill="currentColor"/>`;
        }
      }
      if (labels && e.clef !== 'rhythm') {
        const ly = t + 64 + (grand && d === 0 ? 40 : 44) + (layer2 ? 15 : 0);
        const name = guide ? guideNames(e, sys) : guideNames({ notes: e.notes.filter((n) => !n.tieIn) }, sys);
        out += `<text class="note-label${guide ? ' guide-label' : ''}" x="${(guide ? x : x + HEAD_W / 2).toFixed(1)}" y="${ly}" text-anchor="${guide ? 'start' : 'middle'}" font-size="14">${escape(name)}</text>`;
      }
      if (labels && e.clef === 'rhythm') out += `<text class="note-label" x="${(x + HEAD_W / 2).toFixed(1)}" y="${t + 74}" text-anchor="middle" font-size="14">${countLabel(e.inBar)}</text>`;
      out += '</g>';
    }
    // Tuplet number on the stem side, bracketed unless one beam already joins the whole group.
    let run = [], sum = 0, minBase = Infinity;
    const reset = () => { run = []; sum = 0; minBase = Infinity; };
    for (const e of st.events) {
      if (!e.tuplet || (run.length && (run[0].bar !== e.bar || run[0].tuplet !== e.tuplet))) reset();
      if (!e.tuplet) continue;
      run.push(e); sum += e.dur; minBase = Math.min(minBase, shapeOf(e).base);
      if (sum < (e.tuplet === 2 ? 3 : 2) * minBase - EPS) continue;
      const k = bars[run[0].bar].system, xs = xOf(run[0]), xe = xOf(run.at(-1)) + HEAD_W, mid = (xs + xe) / 2;
      const sounding = run.filter((r) => !r.rest);
      const dir = sounding.length ? dirOf.get(sounding[0]) ?? -1 : -1;
      const tips = sounding.map((r) => tipY.get(r)).filter((v) => v !== undefined);
      const t = staffTop(k, d);
      const y = dir < 0 ? Math.min(t - 4, ...tips) - 8 : Math.max(t + 68, ...tips) + 18;
      const beamed = sounding.length === run.length && groupOf.get(run[0])?.length > 1 && run.every((r) => groupOf.get(r) === groupOf.get(run[0]));
      out += `<text class="tuplet" x="${mid.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-size="15" font-style="italic">${e.tuplet}</text>`;
      if (!beamed) {
        const by = y - 5, hook = dir < 0 ? 6 : -6;
        out += line(xs, by + hook, xs, by, 1.1) + line(xs, by, mid - 8, by, 1.1) + line(mid + 8, by, xe, by, 1.1) + line(xe, by, xe, by + hook, 1.1);
      }
      if (d === 0 && dir < 0) highest[k] = Math.min(highest[k], y - 14);
      reset();
    }
  }
  for (const j of joints.values()) out += arpeggioPath(j.ax, j.top, j.bottom, j.direction, 'arpeggio arpeggio-joint');
  // Octave lines (8va above, 8vb below), split at system breaks.
  lists.forEach((list, d) => {
    let seg = [];
    const flush = () => {
      if (!seg.length) return;
      const e0 = seg[0], k = bars[e0.bar].system, t = staffTop(k, d), up = e0.ott > 0;
      const xs = Math.min(...seg.map(xOf)) - 4, xe = Math.max(...seg.map(xOf)) + HEAD_W + 4;
      const ys = seg.flatMap((e) => [...e.notes.map((n) => yOf(e, n, t)), tipY.get(e)]).filter((v) => v !== undefined);
      const y = up ? Math.min(t - 14, ...ys.map((v) => v - 12)) : Math.max(t + 64 + 24, ...ys.map((v) => v + 22));
      out += `<g class="ottava"><text x="${xs.toFixed(1)}" y="${y.toFixed(1)}" font-size="15" font-style="italic" font-weight="600">${up ? '8va' : '8vb'}</text>`;
      if (xe - xs > 40) out += `<path d="M${(xs + 30).toFixed(1)} ${(y - 5).toFixed(1)}H${xe.toFixed(1)}V${(y - 5 + (up ? 8 : -8)).toFixed(1)}" fill="none" stroke="currentColor" stroke-width="1.1" stroke-dasharray="5 4"/>`;
      out += '</g>';
      if (up && d === 0) highest[k] = Math.min(highest[k], y - 16);
      if (!up) bottomY = Math.max(bottomY, y + 16);
      seg = [];
    };
    for (const { e, st } of list) {
      if (st.layer === 2 && !two[d].has(e.bar)) continue;
      if (!e.ott) { flush(); continue; }
      if (seg.length && (seg[0].ott !== e.ott || bars[seg[0].bar].system !== bars[e.bar].system)) flush();
      seg.push(e);
    }
    flush();
  });
  for (const mark of c.slurs ?? []) {
    const si = c.staves.findIndex((st) => voiceKey(st) === `${mark.hand}:${mark.voice}`);
    if (si < 0) continue;
    const st = c.staves[si], d = drawOf(st, si);
    const from = bars[mark.start.bar].system, to = bars[mark.end.bar].system;
    const startNote = mark.start.open ? null : st.events.find((e) => notePosition(e) === notePosition(mark.start) && !e.rest);
    const endNote = mark.end.open ? null : st.events.find((e) => notePosition(e) === notePosition(mark.end) && !e.rest);
    const sign = mark.side ? (mark.side === 'above' ? -1 : 1) : (mark.voice === 2 ? 1 : -1);
    const outer = sign < 0 ? Math.min : Math.max;
    for (let k = from; k <= to; k++) {
      const first = systems[k].bars[0], last = systems[k].bars.at(-1), t = staffTop(k, d);
      const a = k === from ? mark.start : { bar: first, inBar: 0, open: true };
      const b = k === to ? mark.end : { bar: last, inBar: barLen(c, last), open: true };
      const e0 = k === from ? startNote : null, e1 = k === to ? endNote : null;
      const x0 = e0 ? xOf(e0) + HEAD_W / 2 : bars[a.bar].x + bars[a.bar].lead + 3;
      const x1 = e1 ? xOf(e1) + HEAD_W / 2 : bars[b.bar].end - 4;
      if (x1 <= x0) continue;
      const edge = (e) => outer(...e.notes.map((n) => yOf(e, n, t)), tipY.get(e) ?? (sign < 0 ? Infinity : -Infinity));
      const notes = st.events.filter((e) => !e.rest && e.bar >= a.bar && e.bar <= b.bar &&
        (e.bar !== a.bar || a.open || e.inBar >= a.inBar - EPS) && (e.bar !== b.bar || b.open || e.inBar <= b.inBar + EPS));
      const defaultY = t + (sign < 0 ? -5 : 69), peak = outer(defaultY, ...notes.map(edge)) + sign * 16;
      const y0 = e0 ? edge(e0) + sign * 8 : peak - sign * 5;
      const y1 = e1 ? edge(e1) + sign * 8 : peak - sign * 5;
      const control = peak + sign * Math.min(22, 8 + (x1 - x0) / 22);
      if (d === 0 && sign < 0) highest[k] = Math.min(highest[k], control - 2);
      if (sign > 0) bottomY = Math.max(bottomY, control + 4);
      const path = [x0, y0, x0 + (x1 - x0) / 4, control, x1 - (x1 - x0) / 4, control, x1, y1].map((v) => v.toFixed(1));
      out += `<path class="phrase-slur" d="M${path.slice(0, 2).join(' ')}C${path.slice(2).join(' ')}" fill="none" stroke="currentColor" stroke-width="1.8"><title>Ligadura de fraseo</title></path>`;
    }
  }
  let topY = highest[0] - 2; // the first system has no gap above it: grow the view upwards when something sticks out
  const chordEnd = new Map(); // per system: where the previous symbol ends, so long symbols never overprint
  for (const ch of c.chords ?? []) {
    if (!bars[ch.bar]) continue;
    const k = bars[ch.bar].system, y = Math.min(staffTop(k, 0) - 22, highest[k] - 8), label = chordLabel(ch, sys);
    if (k === 0) topY = Math.min(topY, y - 16);
    const x = Math.max(xAt(ch.bar, ch.inBar), (chordEnd.get(k) ?? -Infinity) + 8);
    chordEnd.set(k, x + label.length * 9.6);
    out += `<text class="chord-symbol" x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="17" font-weight="600">${escape(label)}</text>`;
  }
  // A tempo direction that opens a rit./accel./rubato passage is printed once, as the passage's label.
  const RAMP_OF = { rit: ['rit', 'rall'], moltoRit: ['rit', 'rall'], accel: ['accel'], rubato: ['rubato'], moltoRubato: ['rubato'] };
  const opener = (x) => (c.tempoDirections ?? []).find((m) => m.bar === x.from && RAMP_OF[m.kind]?.includes(x.kind)
    && Math.abs((m.beat ?? 1) - (x.fromBeat ?? 1)) < EPS);
  for (const m of tempoMarks) {
    const k = bars[m.bar].system, y = Math.min(staffTop(k, 0) - 22, highest[k] - 8) - (c.chords?.length ? 22 : 0);
    if (k === 0) topY = Math.min(topY, y - 16);
    out += `<text class="tempo-mark" x="${xAt(m.bar, m.inBar).toFixed(1)}" y="${y.toFixed(1)}" font-size="16" font-weight="600">♩ = ${m.bpm}${m.text ? ` · ${escape(m.text)}` : ''}</text>`;
  }
  for (const m of c.expression ?? []) {
    const k = bars[m.from].system;
    const y = Math.min(staffTop(k, 0) - 22, highest[k] - 8) - (c.chords?.length ? 22 : 0) - (tempoMarks.length ? 22 : 0);
    if (k === 0) topY = Math.min(topY, y - 16);
    const start = m.fromBeat !== undefined ? xAt(m.from, m.fromBeat - 1) : bars[m.from].slots[0].x;
    const said = opener(m);
    out += `<text class="expression-mark" x="${start.toFixed(1)}" y="${y.toFixed(1)}" font-size="16" font-style="italic">${said ? TEMPO_DIRECTIONS[said.kind] : EXPRESSION[m.kind].label}</text>`;
    for (let system = k; system <= bars[m.to].system; system++) {
      const end = Math.min(m.to, systems[system].bars.at(-1));
      const x1 = system === k ? start + 62 : bars[systems[system].bars[0]].x;
      const x2 = bars[end].end - 4;
      const lineY = y + (system - k) * sysH - 4;
      if (x2 > x1) out += `<path class="expression-span" d="M${x1.toFixed(1)} ${lineY.toFixed(1)}H${x2.toFixed(1)}" fill="none" stroke="currentColor" stroke-width="1.1" stroke-dasharray="5 4"/>`;
    }
  }
  const opened = new Set((c.expression ?? []).map(opener).filter(Boolean));
  for (const m of c.tempoDirections ?? []) {
    if (opened.has(m)) continue;
    const b = bars[m.bar], k = b.system;
    const y = Math.min(staffTop(k, 0) - 22, highest[k] - 8)
      - (c.chords?.length ? 22 : 0) - (tempoMarks.length ? 22 : 0) - (c.expression?.length ? 22 : 0);
    if (k === 0) topY = Math.min(topY, y - 16);
    const x = m.beat > 1 ? xAt(m.bar, m.beat - 1) : b.x + b.lead + 8;
    out += `<text class="tempo-direction" data-direction-bar="${barNo(c, m.bar)}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="16" font-style="italic">${TEMPO_DIRECTIONS[m.kind]}</text>`;
  }
  for (const m of navMarks) {
    const b = bars[m.bar], k = b.system;
    const y = Math.min(staffTop(k, 0) - 22, highest[k] - 8) - (c.chords?.length ? 22 : 0) - (tempoMarks.length ? 22 : 0)
      - (c.expression?.length ? 22 : 0) - (c.tempoDirections?.length ? 22 : 0);
    if (k === 0) topY = Math.min(topY, y - 18);
    const x = m.atEnd ? b.end - 6 : b.x + b.lead + 8;
    out += m.glyphOnly
      ? `<g class="nav-mark ${m.cls}" transform="translate(${x.toFixed(1)} ${(y + 4).toFixed(1)}) scale(.55)"><title>${m.title}</title>${m.html}</g>`
      : `<text class="nav-mark ${m.cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="15" font-style="italic" font-weight="600"${m.atEnd ? ' text-anchor="end"' : ''}><title>${m.title}</title>${m.html}</text>`;
  }
  const pedalStarts = new Set((c.pedal ?? []).map((m) => `${m.start.bar}:${Math.round(m.start.inBar * 1000)}`));
  for (const m of c.pedal ?? []) {
    // Classic marking under the lowest staff: «Ped.» where it goes down, «*» where it comes up (just before a change).
    const from = bars[m.start.bar].system, to = bars[m.end.bar].system;
    for (let k = from; k <= to; k++) {
      const low = Math.max(0, ...belowMarks.filter((u) => u.k === k && u.d === nDraw - 1).map((u) => u.y - staffTop(k, nDraw - 1) - 64));
      const y = staffTop(k, nDraw - 1) + 64 + Math.max(labels ? 60 : 44, low + 26) + (c.dynamics?.length ? 8 : 0);
      if (k === from && !m.start.open) out += `<g class="pedal-down"><title>Pedal abajo</title>${glyph(0xe650, xAt(m.start.bar, m.start.inBar) - 2, y, ' font-size="40"')}</g>`;
      if (k === to && !m.end.open) {
        const change = pedalStarts.has(`${m.end.bar}:${Math.round(m.end.inBar * 1000)}`);
        const endX = m.end.inBar >= barLen(c, m.end.bar) - EPS ? bars[m.end.bar].end - 16 : xAt(m.end.bar, m.end.inBar) - (change ? 18 : 6);
        out += `<g class="pedal-up"><title>Pedal arriba</title>${glyph(0xe655, endX, y, ' font-size="40"')}</g>`;
      }
      bottomY = Math.max(bottomY, y + 12);
    }
  }
  for (const mark of c.dynamics ?? []) {
    const d = mark.hand ? drawn.findIndex((st) => (st.hand ?? (st.clef === 'bass' ? 'left' : 'right')) === mark.hand) : 0;
    if (d < 0) continue;
    const k = bars[mark.bar].system, x = xAt(mark.bar, mark.inBar);
    const clash = belowMarks.filter((u) => u.k === k && u.d === d && u.x > x - 30 && u.x < x + 12 * mark.kind.length);
    const y = Math.max(staffTop(k, d) + (labels ? 107 : 94), ...clash.map((u) => u.y + 28));
    out += `<text class="dynamic-mark" data-dynamic="${mark.kind}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="20" font-weight="700" font-style="italic">${mark.kind}</text>`;
  }
  for (const mark of c.wedges ?? []) {
    const d = mark.hand ? drawn.findIndex((st) => (st.hand ?? (st.clef === 'bass' ? 'left' : 'right')) === mark.hand) : 0;
    if (d < 0) continue;
    const from = bars[mark.start.bar].system, to = bars[mark.end.bar].system;
    const growing = mark.kind === 'crescendo';
    const gap = (beat) => 7 * (growing ? beat - mark.start.beat : mark.end.beat - beat) / (mark.end.beat - mark.start.beat);
    for (let k = from; k <= to; k++) {
      const first = systems[k].bars[0], last = systems[k].bars.at(-1);
      const begins = k === from && !mark.start.open, ends = k === to && !mark.end.open;
      const a = begins ? xAt(mark.start.bar, mark.start.inBar) : bars[first].x + 3;
      const b = ends ? xAt(mark.end.bar, mark.end.inBar) : bars[last].end - 4;
      if (b <= a) continue;
      const g0 = Math.max(0, gap(begins ? mark.start.beat : Math.max(0, c.barStarts[first])));
      const g1 = Math.max(0, gap(ends ? mark.end.beat : c.barStarts[last] + barLen(c, last)));
      const y = staffTop(k, d) + (labels ? 115 : 94) + (c.dynamics?.length ? 22 : 0) + (c.slurs?.length ? 12 : 0);
      const path = (sign) => `M${a.toFixed(1)} ${(y + sign * g0).toFixed(1)}L${b.toFixed(1)} ${(y + sign * g1).toFixed(1)}`;
      const circle = mark.niente && (growing ? begins : ends)
        ? `<circle cx="${(growing ? a - 3 : b + 3).toFixed(1)}" cy="${y}" r="3"/>` : '';
      bottomY = Math.max(bottomY, y + 12);
      out += `<g class="dynamic-wedge" data-wedge="${mark.kind}" fill="none" stroke="currentColor" stroke-width="1.5"><title>${growing ? 'Crescendo' : 'Diminuendo'}</title><path d="${path(1)}${path(-1)}"/>${circle}</g>`;
    }
  }
  const lift = topY < 0 ? Math.ceil(-topY) : 0;
  const height = Math.ceil(bottomY) + lift;
  const directions = (c.tempoDirections ?? []).map((m) => `${TEMPO_DIRECTIONS[m.kind]}, compás ${barNo(c, m.bar)}`);
  const regulators = (c.wedges ?? []).filter((m) => !m.hand || drawn.some((st) => (st.hand ?? (st.clef === 'bass' ? 'left' : 'right')) === m.hand))
    .map((m) => `${m.kind}, compases ${barNo(c, m.start.bar)} a ${barNo(c, m.end.bar)}`);
  const description = [describePiece(c, title), ...directions, ...(c.dynamics ?? []).map((m) => `${m.kind}, compás ${barNo(c, m.bar)}`),
    ...regulators, ...(c.partialBars ?? []).map((m) => `Compás parcial ${barNo(c, m.bar)}`),
    ...(c.repeats ?? []).map((m) => `Repetición del compás ${barNo(c, m.from)} al ${barNo(c, m.to)}: ${m.times} pasadas`),
    ...(c.perf.at(-1)?.freeEnding ? ['Compás final: acorde de disposición libre'] : [])].join('. ');
  return `<svg class="score piece" role="img" aria-label="${escape(description)}" viewBox="0 ${-lift} ${width} ${height}"><title>${escape(description)}</title>${out}</svg>`;
}

export function countLabel(inBar) {
  const beat = Math.floor(inBar + 1e-9), frac = Math.round((inBar - beat) * 4);
  return frac === 0 ? String(beat + 1) : frac === 2 ? 'y' : frac === 1 ? 'e' : 'a';
}

export function describePiece(c, title = '') {
  const hands = c.staves.filter((st) => st.layer !== 2).map((st) => st.clef === 'rhythm' ? 'ritmo en una línea' : `${st.clef === 'treble' ? 'clave de sol' : 'clave de fa'}`).join(' y ');
  const rhythm = c.staves.every((st) => st.clef === 'rhythm');
  const keys = new Set(c.keyBars ?? [c.key]), metres = new Set((c.timeBars ?? [barTime(c, 0)]).map((time) => time.join('/')));
  return `${title ? `${title}. ` : ''}${rhythm ? '' : `${keyName(c.key)}${keys.size > 1 ? ' (con cambios de tonalidad)' : ''}, `}compás ${barTime(c, 0).join('/')}${metres.size > 1 ? ' (con cambios de compás)' : ''}, ${c.bars} ${c.bars > 1 ? 'compases' : 'compás'}, ${hands}${c.staves.some((st) => st.layer === 2) ? ' (a dos voces)' : ''}, ${c.perf.length} ataques.`;
}

function directionFor(steps, clef) {
  const mid = clef === 'treble' ? 34 : 22;
  const hi = Math.max(...steps), lo = Math.min(...steps);
  return hi - mid > mid - lo ? 1 : -1; // 1 = stem down
}

function beamGroups(events, c) {
  const groups = [];
  let g = [];
  const flush = () => { if (g.length) groups.push(g); g = []; };
  for (const e of events) {
    const beamable = !e.rest && shapeOf(e).base < 1 - EPS;
    const pulse = barPulse(c, e.bar), beat = Math.floor((e.inBar + EPS) / pulse);
    if (!beamable) { flush(); groups.push([e]); continue; }
    if (g.length && (g[0].bar !== e.bar || Math.floor((g[0].inBar + EPS) / pulse) !== beat)) flush();
    g.push(e);
    if (e.inBar + e.dur >= (beat + 1) * pulse - EPS || e.inBar + e.dur >= barLen(c, e.bar) - EPS) flush();
  }
  flush();
  return groups.flatMap((grp) => grp.length > 1 ? [grp] : grp.map((e) => [e]));
}

function restGlyph(e, x, t, clef) {
  const mid = t + 32, { base, dotted } = shapeOf(e);
  const [code, y] = base >= 32 ? [0xe4e0, mid] : base >= 16 ? [0xe4e1, mid] : base >= 8 ? [0xe4e2, mid]
    : base >= 4 ? [0xe4e3, mid - 16] : base >= 2 ? [0xe4e4, mid] : base >= 1 ? [0xe4e5, mid]
      : [0xe4e5 + beamLevels(e), mid];
  const fullBar = e.inBar === 0 && base >= 4;
  return `<g class="score-rest" data-bar="${e.bar + 1}">${glyph(code, x + (fullBar ? 4 : 2), y)}${dotted ? `<circle cx="${x + 24}" cy="${mid - 8}" r="2.8" fill="currentColor"/>` : ''}</g>`;
}

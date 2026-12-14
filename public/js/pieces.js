// Original reading material: short phrases built from a harmonic plan, so every piece has a direction and a cadence.
// Seeded, so a piece can be replayed exactly (delayed checks) and an unseen "sibling" of equal difficulty can be made.
import { rhythmOpportunities } from './rhythm-evidence.js';
import { compilePiece, KEYS, keyAlter, parsePitch } from './score.js';

const LETTERS = 'CDEFGAB';
const CODE = { 4: 'w', 3: 'h.', 2: 'h', 1.5: 'q.', 1: 'q', 0.75: 'e.', 0.5: 'e', 0.25: 's' };
const ACC = { 1: '#', [-1]: 'b', 2: 'x', [-2]: 'bb', 0: '' };
const mod7 = (d) => ((d % 7) + 7) % 7;

export function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * Generator revisions. A seed only names a piece for one revision of its generator: whenever the output for a seed
 * changes, bump the revision, or a "same piece another day" retention check would silently show different material.
 * Revision 1 is the unsuffixed `s<seed>` variant of phase 8; reading 2 = treble range centred on the staff (phase 9).
 * Rhythm 2 verifies the target on the compiled result, including a re-entry after a written rest.
 * test/pieces.test.mjs fingerprints the output so an unbumped change fails.
 */
export const PIECE_GEN = { reading: 2, rhythm: 2 };
export const pieceVariant = (kind, seed) => PIECE_GEN[kind] === 1 ? `s${seed}` : `s${seed}g${PIECE_GEN[kind]}`;
/** The seed of a stored variant if it was made by the current generator revision, otherwise null. */
export function variantSeed(kind, variant) {
  const m = /^s(\d+)(?:g(\d+))?$/.exec(variant ?? '');
  return m && Number(m[2] ?? 1) === PIECE_GEN[kind] ? Number(m[1]) : null;
}
const choose = (rand, xs) => xs[Math.floor(rand() * xs.length)];
function weighted(rand, entries) {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of entries) { r -= w; if (r < 0) return v; }
  return entries.at(-1)[0];
}

/** Spell scale degree d (0 = tonic in tonicOctave) in a key; raise = harmonic-minor leading tone. */
export function speller(key, tonicOctave) {
  const minor = key.endsWith('m'), fifths = KEYS[key], t = LETTERS.indexOf(key[0]);
  return (deg, { raise = false, chroma = 0 } = {}) => {
    const idx = t + deg, letter = LETTERS[mod7(idx)], octave = tonicOctave + Math.floor(idx / 7);
    const alter = keyAlter(fifths, letter) + chroma + (minor && raise && mod7(deg) === 6 ? 1 : 0);
    return `${letter}${ACC[alter]}${octave}`;
  };
}
const SEMI = [0, 2, 4, 5, 7, 9, 11];
const semis = (key, deg) => { // semitones above the tonic, for neighbour-note decisions
  const t = LETTERS.indexOf(key[0]), idx = t + deg;
  return 12 * Math.floor(idx / 7) + SEMI[mod7(idx)] - SEMI[t] + (keyAlter(KEYS[key], LETTERS[mod7(idx)]) - keyAlter(KEYS[key], key[0]));
};

// Rhythm templates per bar (quarter = 1). 'r' marks a rest. Final templates end on a long note.
const T = {
  4: {
    basic: ['q q q q', 'h q q', 'q q h', 'h h', 'q q q q'],
    eighths: ['e e q q q', 'q q e e q', 'q e e h'],
    dotted: ['q. e q q', 'q q q. e', 'h. q', 'q. e h'],
    rests: ['q q q rq', 'q rq q q', 'h q rq'],
    busy: ['e e e e q q', 'q e e e e q', 'q. e e e q'],
    final: ['q q h', 'h h', 'w', 'q q h', 'h. rq'],
  },
  3: {
    basic: ['q q q', 'h q', 'q h', 'q q q'],
    eighths: ['e e q q', 'q e e q'],
    dotted: ['q. e q', 'h.'],
    rests: ['q q rq', 'h rq'],
    busy: ['e e e e q', 'q. e e e'],
    final: ['h.', 'q h', 'h.'],
  },
};
function template(rand, beats, kinds, final) {
  const pool = final ? T[beats].final : kinds.flatMap((k) => T[beats][k]);
  return choose(rand, pool).split(' ').map((s) => ({ rest: s.startsWith('r'), dur: { w: 4, h: 2, q: 1, e: 0.5, s: 0.25 }[s.replace('r', '')[0]] * (s.endsWith('.') ? 1.5 : 1) }));
}

const PLANS = { 4: [[0, 3, 4, 0], [0, 4, 4, 0], [0, 0, 4, 0], [0, 5, 4, 0], [0, 1, 4, 0], [0, 3, 0, 0]],
  8: [[0, 3, 4, 4, 0, 3, 4, 0], [0, 0, 3, 4, 0, 5, 4, 0], [0, 4, 0, 4, 0, 3, 4, 0]] };
const chordTones = (root) => [root, root + 2, root + 4].map(mod7);

/** Reading levels from 4 upward. Keys are listed per level; the generator never writes a key it does not know. */
export const LEVEL_SPECS = {
  4: { bars: 4, keys: ['C', 'G', 'F'], kinds: ['basic', 'eighths'], range: [0, 4], times: [4, 4, 3], hands: 1 },
  5: { bars: 4, keys: ['C', 'G', 'F', 'D', 'Bb', 'Am', 'Em', 'Dm'], kinds: ['basic', 'eighths', 'dotted', 'rests'], range: [-3, 7], times: [4, 3], hands: 1, chromatic: 0.12, ties: 0.2 },
  6: { bars: 4, keys: ['C', 'G', 'F', 'D', 'Am', 'Dm'], kinds: ['basic', 'eighths', 'dotted'], range: [-1, 7], times: [4, 3], hands: 2, lh: 'long' },
  7: { bars: 8, keys: ['C', 'G', 'F', 'D', 'Bb', 'A', 'Eb', 'Am', 'Em', 'Dm', 'Gm'], kinds: ['basic', 'eighths', 'dotted', 'busy'], range: [-3, 8], times: [4, 3], hands: 2, lh: 'moving', chromatic: 0.08 },
};

function tonicOctave(key, clef) {
  const late = 'GAB'.includes(key[0]);
  return clef === 'treble' ? 4 : late ? 2 : 3;
}

/**
 * Treble melodies span up to eleven scale degrees. Anchored on the tonic, a C-major tune reached G3 (three ledger lines
 * and the left hand's register) and a B♭ tune C6. Slide the same span, in whole degrees, so it sits on the staff:
 * fewest ledger lines at either end, then the smallest shift; never above E4 in two-hand pieces so the hands do not
 * cross. A tonic stays inside the range so the phrase can start and close on it.
 */
export function centredRange(key, [lo, hi], { hands = 1 } = {}) {
  const t = LETTERS.indexOf(key[0]); // diatonic position of the tonic in octave 4 (C4 = 0, E4 bottom line = 2, F5 top = 10; D4 and G5 hang outside without a ledger line)
  let best = null;
  for (let s = -4; s <= 4; s++) {
    const a = t + lo + s, b = t + hi + s;
    if (![-7, 0, 7].some((x) => x >= lo + s && x <= hi + s)) continue;
    const below = Math.max(0, Math.floor((2 - a) / 2)), above = Math.max(0, Math.floor((b - 10) / 2));
    const cost = Math.max(below, above) * 10 + below + above + (hands > 1 && a < 2 ? 5 : 0) + Math.abs(s) * 0.1;
    if (!best || cost < best.cost) best = { cost, range: [lo + s, hi + s] };
  }
  return best.range;
}

function melody(rand, { key, beats, plan, range, kinds, chromatic = 0, ties = 0, spell }) {
  const [lo, hi] = range, minor = key.endsWith('m');
  const bars = [];
  let prev = null, prevPrev = null, force = null, tie = false;
  const allowed = (d, root) => !(minor && mod7(d) === 6 && root !== 4); // natural 7th of minor only as V's leading tone
  plan.forEach((root, b) => {
    const final = b === plan.length - 1;
    const slots = template(rand, beats, kinds, final);
    const tokens = [];
    let at = 0;
    slots.forEach((slot, k) => {
      const code = CODE[slot.dur];
      const strong = at === 0 || (beats === 4 && at === 2);
      const lastNote = final && slots.slice(k + 1).every((s) => s.rest);
      at += slot.dur;
      if (slot.rest) { tokens.push(`r${code}`); tie = false; return; }
      let d;
      const tones = chordTones(root);
      if (tie && prev !== null && tones.includes(mod7(prev))) d = prev;
      else if (force !== null) { d = force; force = null; }
      else if (prev === null) d = choose(rand, [0, 2, 4, 7, -3].filter((x) => x >= lo && x <= hi).slice(0, 3));
      else if (lastNote) d = [0, 7, -7].filter((x) => x >= lo && x <= hi).sort((a, b) => Math.abs(a - prev) - Math.abs(b - prev))[0];
      else {
        const cands = [];
        for (let x = Math.max(lo, prev - 5); x <= Math.min(hi, prev + 5); x++) {
          if (!allowed(x, root)) continue;
          const dist = Math.abs(x - prev), chord = tones.includes(mod7(x));
          if (strong && !chord) continue;
          if (x === prev && prevPrev === prev) continue;
          // After a leap, return by step in the opposite direction.
          if (prevPrev !== null && Math.abs(prev - prevPrev) >= 3 && !(dist === 1 && Math.sign(x - prev) === -Math.sign(prev - prevPrev))) continue;
          const w = dist === 0 ? 0.5 : dist === 1 ? 4 : dist === 2 ? (chord ? 2 : 0.8) : dist <= 4 ? (chord ? 1 : 0.2) : 0.15;
          // Gentle pull back to the middle of the range so phrases do not drift into ledger lines.
          const mid = (lo + hi) / 2, away = Math.abs(x - mid) - Math.abs(prev - mid);
          cands.push([x, w * (away > 0 && Math.abs(prev - mid) > (hi - lo) / 4 ? 0.35 : 1)]);
        }
        d = cands.length ? weighted(rand, cands) : Math.max(lo, Math.min(hi, prev + (prev > (lo + hi) / 2 ? -1 : 1)));
      }
      let chroma = 0;
      // Chromatic lower neighbour (X, raised X-1, X) on a weak beat, only where the step below is a whole tone and the
      // raised note is an ordinary spelling (no E♯/B♯). Never in the final bar, which must settle on the tonic.
      const below = LETTERS[mod7(LETTERS.indexOf(key[0]) + prev - 1)];
      if (!final && !strong && prev !== null && rand() < chromatic && k < slots.length - 1 && !slots[k + 1].rest
        && semis(key, prev) - semis(key, prev - 1) === 2 && prev - 1 >= lo && !(minor && mod7(prev - 1) >= 5)
        && !('EB'.includes(below) && keyAlter(KEYS[key], below) >= 0)) {
        d = prev - 1; chroma = 1; force = prev;
      }
      const raise = minor && mod7(d) === 6;
      const isTieTarget = tie && d === prev;
      const token = `${spell(d, { raise, chroma })}${code}`;
      tie = b < plan.length - 2 && k === slots.length - 1 && rand() < ties && !raise && chroma === 0;
      tokens.push(token + (tie ? '~' : ''));
      if (!isTieTarget) { prevPrev = prev; prev = d; }
    });
    bars.push(tokens.join(' '));
  });
  return bars.join(' | ');
}

function leftHand(rand, { key, beats, plan, style, spell }) {
  const minor = key.endsWith('m');
  let last = 0;
  return plan.map((root, b) => {
    // Keep the left hand around one position: the octave of each root nearest the previous one, inside [-4, 3],
    // avoiding roots below F2 (two ledger lines) when the other octave is available.
    const opts = [root, root - 7].filter((x) => x >= -4 && x <= 3);
    const low = (x) => parsePitch(spell(x)).midi < 41;
    const r = (opts.some((x) => !low(x)) ? opts.filter((x) => !low(x)) : opts).sort((a, c) => Math.abs(a - last) - Math.abs(c - last))[0] ?? root - 7;
    const final = b === plan.length - 1;
    last = r;
    const p = (d) => spell(d, { raise: minor && mod7(d) === 6 });
    const long = beats === 4 ? 'w' : 'h.';
    if (style === 'long' || final) {
      const shape = final || rand() < 0.5 ? 'dyad' : 'split';
      if (shape === 'dyad') return `[${p(r)} ${p(r + 4)}]${long}`;
      return beats === 4 ? `${p(r)}h ${p(r + 4)}h` : `${p(r)}h ${p(r + 4)}q`;
    }
    const top = (pat) => parsePitch(p(r + Math.max(...pat))).midi, bottom = (pat) => parsePitch(p(r + Math.min(...pat))).midi;
    const pool = (beats === 4 ? [[0, 4, 7, 4], [0, 2, 4, 2], [0, 4, 2, 4], [0, -3, 0, 2]] : [[0, 4, 7], [0, 2, 4], [0, 4, 2], [0, -3, 0]])
      .filter((pat) => top(pat) <= 62 && bottom(pat) >= 38);
    const pattern = choose(rand, pool.length ? pool : [beats === 4 ? [0, 0, 0, 0] : [0, 0, 0]]);
    return pattern.map((x) => `${p(r + x)}q`).join(' ');
  }).join(' | ');
}

/** A new reading piece for a level (4–7). item 100 = treble, 101 = bass, 102 = both hands. */
export function readingPiece(level, item, seed) {
  const spec = LEVEL_SPECS[level];
  if (!spec) throw new Error(`Nivel de lectura sin piezas: ${level}`);
  for (let attempt = 0; attempt < 20; attempt++) {
    const rand = seeded(seed * 31 + attempt * 7919 + level * 104729 + item);
    const key = choose(rand, spec.keys), beats = choose(rand, spec.times);
    const plan = choose(rand, PLANS[spec.bars]);
    const staves = [];
    // Level 4 stays in the five-finger position on the tonic (middle C in C major is the point of that level).
    const treble = spec.range[1] - spec.range[0] >= 7 ? centredRange(key, spec.range, { hands: spec.hands }) : spec.range;
    if (spec.hands === 1) {
      const clef = item === 101 ? 'bass' : 'treble';
      staves.push({ clef, hand: clef === 'bass' ? 'left' : 'right',
        voice: melody(rand, { ...spec, ...(clef === 'treble' ? { range: treble } : {}), key, beats, plan, spell: speller(key, tonicOctave(key, clef)) }) });
    } else {
      staves.push({ clef: 'treble', hand: 'right', voice: melody(rand, { ...spec, range: treble, key, beats, plan, spell: speller(key, 4) }) });
      staves.push({ clef: 'bass', hand: 'left', voice: leftHand(rand, { key, beats, plan, style: spec.lh, spell: speller(key, tonicOctave(key, 'bass')) }) });
    }
    const piece = { key, time: [beats, 4], staves, seed };
    try {
      const compiled = compilePiece(piece);
      if (playable(compiled)) return { piece, compiled };
    } catch { /* try another seed variant */ }
  }
  throw new Error('No se pudo generar una pieza válida');
}

/** Hand-size and register checks a teacher would apply before giving a fragment to sight-read. */
export function playable(c) { return !playabilityIssue(c); }
export function playabilityIssue(c) {
  for (const st of c.staves) {
    const attacks = st.events.filter((e) => !e.rest);
    for (const e of attacks) {
      const span = Math.max(...e.notes.map((n) => n.midi)) - Math.min(...e.notes.map((n) => n.midi));
      if (span > 12) return `span ${st.clef}`;
      const lo = st.clef === 'treble' ? 55 : 36, hi = st.clef === 'treble' ? 84 : 64;
      if (e.notes.some((n) => n.midi < lo || n.midi > hi)) return `range ${st.clef} ${e.notes.map((n) => n.midi)}`;
    }
    // A left-hand shift back to the bass of the next chord after an arpeggio is ordinary; up to a tenth.
    const maxLeap = st.clef === 'bass' && st.hand === 'left' && c.staves.length > 1 ? 16 : 12;
    for (let i = 1; i < attacks.length; i++) if (Math.abs(attacks[i].notes[0].midi - attacks[i - 1].notes[0].midi) > maxLeap) return `leap ${st.clef}`;
  }
  return '';
}

// ───────── rhythm phrases ─────────
// One-beat and two-beat cells. Ties cross the beat ("e e~ e e") so the reader still sees every beat.
const CELLS = {
  6: [['q', 1], ['e e', 1], ['h', 2], ['rq', 1], ['q q', 2]],
  7: [['re e', 1], ['e re', 1], ['q', 1], ['e e', 1]],
  8: [['e q e', 2], ['e e~ e e', 2], ['q. e', 2], ['q', 1], ['e e', 1],
    ['e e~ q', 2], ['e q.', 2], ['e q q e', 3]],
  9: [['s s s s', 1], ['e s s', 1], ['s s e', 1], ['q', 1], ['e e', 1]],
  10: [['q', 1], ['e e', 1], ['h', 2], ['rq', 1], ['re e', 1], ['e q e', 2], ['q. e', 2], ['s s e', 1], ['e s s', 1]],
};
export const RHYTHM_BARS = { 6: 2, 7: 2, 8: 2, 9: 2, 10: 4 };

const RHYTHM_FALLBACK = {
  6:'C4q rq C4q C4q | C4q C4q C4h',
  7:'C4e re C4q C4q C4q | C4q C4q C4h',
  8:'C4e C4e~ C4e C4e C4q C4q | C4q C4q C4h',
  9:'C4s C4s C4s C4s C4q C4q C4q | C4q C4q C4h',
  10:'C4q rq C4q C4q | C4e C4e~ C4e C4e C4q C4q | C4s C4s C4e C4q C4q C4q | C4q C4q C4h',
};
const REQUIRED = {6:'restQuarter',7:'restEighth',8:'syncopation',9:'sixteenths'};
function checkedPhrase(item,seed,voice,beats) {
  const piece = {key:'C',time:[beats,4],staves:[{clef:'rhythm',hand:'any',voice}],seed};
  const compiled = compilePiece(piece);
  if (compiled.perf.length < 4) return null;
  const features = new Set(rhythmOpportunities(compiled).map(op=>op.kind));
  if (beats===4 && REQUIRED[item] && !features.has(REQUIRED[item])) return null;
  return {piece,compiled,features:[...features]};
}
export function rhythmReserve(item,seed) {
  if (!RHYTHM_FALLBACK[item]) throw new Error('Patrón rítmico desconocido');
  const result = checkedPhrase(item,seed,RHYTHM_FALLBACK[item],4);
  if (!result) throw new Error('El ejemplo de reserva no cumple el objetivo rítmico.');
  return result;
}

export function rhythmPiece(item, seed, beats = 4) {
  if (!Number.isInteger(beats) || beats<2 || beats>12) throw new Error('Compás rítmico no válido');
  const cells = CELLS[item];
  if (!cells) throw new Error('Patrón rítmico desconocido');
  for (let attempt = 0; attempt < 32; attempt++) {
    const rand = seeded(seed * 17 + attempt * 101 + item * 7);
    const bars = [];
    let featured = 0;
    for (let b = 0; b < RHYTHM_BARS[item]; b++) {
      const final = b === RHYTHM_BARS[item] - 1;
      let left = beats, tokens = [];
      while (left > 0) {
        if (final && left <= 2 && left >= 1) {
          const close = item === 8 && left === 2 ? choose(rand,['C4h','C4q C4q','C4e C4e C4q']) : left === 2 ? 'C4h' : 'C4q';
          tokens.push(close); left = 0; break;
        }
        const options = cells.filter(([c, d]) => d <= left && !(c.startsWith('r') && (b === 0 && tokens.length === 0 || /r\w+\.?$/.test(tokens.at(-1) ?? ''))));
        const [cell, d] = choose(rand, options);
        if (!['q', 'e e', 'h', 'q q'].includes(cell)) featured++;
        tokens.push(cell.split(' ').map((c) => c.startsWith('r') ? c : `C4${c}`).join(' '));
        left -= d;
      }
      bars.push(tokens.join(' '));
    }
    const voice = bars.join(' | ').replace(/~ \| (C4)/g, '~ | $1');
    if (!featured) continue;
    const phrase = checkedPhrase(item,seed,voice,beats);
    if (phrase) return phrase;
  }
  if (beats===4) return rhythmReserve(item,seed);
  throw new Error('No se pudo generar el ritmo');
}

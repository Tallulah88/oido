// Musical checks of generated reading and rhythm material, on many seeds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readingPiece, rhythmPiece, LEVEL_SPECS, playable, speller, PIECE_GEN } from '../public/js/pieces.js';
import { KEYS, keyAlter } from '../public/js/score.js';

const LETTERS = 'CDEFGAB';
const tonicPc = (key) => (({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 })[key[0]] + (key[1] === 'b' ? -1 : 0) + 12) % 12;
const SEEDS = Array.from({ length: 150 }, (_, i) => i + 1);

test('speller follows the key and raises the minor leading tone', () => {
  assert.equal(speller('G', 4)(6), 'F#5');
  assert.equal(speller('F', 4)(3), 'Bb4');
  assert.equal(speller('Am', 4)(6), 'G5');
  assert.equal(speller('Am', 4)(-1, { raise: true }), 'G#4');
  assert.equal(speller('Dm', 3)(-1, { raise: true }), 'C#3');
});

for (const level of [4, 5, 6, 7]) {
  test(`reading level ${level}: valid, playable, cadential, within its key set`, () => {
    const spec = LEVEL_SPECS[level];
    const items = spec.hands === 1 ? [100, 101] : [102];
    for (const item of items) for (const seed of SEEDS) {
      const { piece, compiled } = readingPiece(level, item, seed);
      assert.ok(spec.keys.includes(piece.key), piece.key);
      assert.equal(compiled.bars, spec.bars);
      assert.ok(playable(compiled));
      assert.equal(compiled.staves.length, spec.hands);
      // The melody ends on the tonic; a two-hand piece ends with the tonic in the bass.
      const melody = compiled.staves[0].events.filter((e) => !e.rest);
      assert.equal(melody.at(-1).notes[0].midi % 12, tonicPc(piece.key), `${piece.key} ${piece.staves[0].voice}`);
      if (spec.hands === 2) assert.equal(compiled.staves[1].events.at(-1).notes[0].midi % 12, tonicPc(piece.key));
      // Accidentals outside the key: none at level 4; leading tones and chromatic neighbours later, but not many.
      const foreign = compiled.staves.flatMap((st) => st.events.flatMap((e) => e.notes)).filter((n) => n.alter !== keyAlter(KEYS[piece.key], n.step));
      if (level === 4) assert.equal(foreign.length, 0, piece.staves[0].voice);
      else assert.ok(foreign.length <= 6 * (spec.bars / 4), `${foreign.length} ${piece.key}`);
      // The first bar starts with a note (not a rest) so the reader has a clear entry.
      assert.equal(compiled.staves[0].events[0].rest, false);
    }
  });
}

test('pieces are reproducible from their seed and vary across seeds', () => {
  const a = readingPiece(5, 100, 42).piece, b = readingPiece(5, 100, 42).piece;
  assert.deepEqual(a, b);
  const voices = new Set(SEEDS.slice(0, 40).map((s) => readingPiece(5, 100, s).piece.staves[0].voice));
  assert.ok(voices.size >= 38, `only ${voices.size} different pieces`);
});

test('level 4 stays in C, G or F with only quarter, half and eighth values', () => {
  for (const seed of SEEDS) {
    const { piece } = readingPiece(4, 100, seed);
    assert.ok(['C', 'G', 'F'].includes(piece.key));
    assert.doesNotMatch(piece.staves[0].voice, /~|\ds\b/);
  }
});

const FEATURE = { 6:/\brq\b/, 7: /\bre\b/, 8: /~|q\.|C4e C4q C4[eq]/, 9: /C4s/, 10: /./ };
for (const item of [6, 7, 8, 9, 10]) {
  test(`rhythm phrase ${item} has its feature, starts with a note and has no adjacent rests`, () => {
    for (const seed of SEEDS) {
      const { piece, compiled } = rhythmPiece(item, seed);
      const v = piece.staves[0].voice;
      if (FEATURE[item]) assert.match(v, FEATURE[item], v);
      assert.equal(compiled.staves[0].events[0].rest, false);
      assert.doesNotMatch(v, /\br\w\.? r/, v);
      assert.ok(compiled.perf.length >= 4);
    }
  });
}

test('treble melodies sit on the staff in every key: none at level 5–6 needs a ledger line, level 7 at most one', () => {
  // Treble staff: E4 (64) to F5 (77); D4 (62) and G5 (79) hang outside without a ledger line; one ledger: B3/C4, A5/B5.
  for (const [level, item, lo, hi] of [[5, 100, 62, 80], [6, 102, 62, 80], [7, 102, 59, 83]]) {
    for (let seed = 1; seed <= 200; seed++) {
      const { piece, compiled } = readingPiece(level, item, seed);
      const notes = compiled.staves[0].events.filter((e) => !e.rest).flatMap((e) => e.notes.map((n) => n.midi));
      assert.ok(Math.min(...notes) >= lo && Math.max(...notes) <= hi, `L${level} ${piece.key} seed ${seed}: ${Math.min(...notes)}–${Math.max(...notes)}`);
    }
  }
});

// A seed names a piece only within one generator revision (delayed checks replay seeds). If this fails because the
// generator changed on purpose, bump PIECE_GEN for that kind and record the new revision and fingerprint here.
test('generator output for stored seeds only changes together with its revision', () => {
  const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0; return h.toString(16); };
  // The whole written source (key, metre, clef, hand, spelling, durations, ties), not only onsets and pitches: a piece
  // that sounds the same but is written differently is not the same reading.
  const sig = (p) => JSON.stringify(p);
  const reading = [], rhythm = [];
  for (const [l, its] of [[4, [100, 101]], [5, [100, 101]], [6, [102]], [7, [102]]]) for (const it of its) for (let s = 1; s <= 25; s++) reading.push(sig(readingPiece(l, it, s).piece));
  for (const it of [6, 7, 8, 9, 10]) for (let s = 1; s <= 25; s++) rhythm.push(sig(rhythmPiece(it, s).piece));
  assert.deepEqual({ reading: [PIECE_GEN.reading, fnv(reading.join('|'))], rhythm: [PIECE_GEN.rhythm, fnv(rhythm.join('|'))] },
    { reading: [2, '6b1526cd'], rhythm: [2, 'c8d9ca6c'] });
});
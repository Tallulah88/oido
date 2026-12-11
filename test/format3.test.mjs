import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePiece, pieceScript, pieceSVG, tieChains } from '../public/js/score.js';
import { scorePerformance, StudyFollower } from '../public/js/performance.js';
import { songMaterial, songPlayback, validateSong } from '../public/js/songs.js';
import { auditSong } from '../public/js/song-audit.js';

const settings = (overrides = {}) => ({
  songHand: 'both', songMode: 'tempo', songOptional: 'free', songRepeats: 'written',
  songTranspose: 0, songTransposeKey: '', songSection: 'all', ...overrides,
});

test('format 1 and 2 keep their meaning; mixed tie obligation and editorial parentheses require format 3', () => {
  const base = { title: 'Cadena', key: 'C', time: [2, 4], bpm: 60, rh: '(C4)q~ C4q', lh: 'C3h' };
  assert.throws(() => validateSong({ ...base, format: 2 }), /ligadura.*requiere "format": 3/);
  assert.throws(() => validateSong({ ...base, format: 2, rh: '((C4))h' }), /Paréntesis editoriales.*requiere "format": 3/);
  assert.throws(() => validateSong({ ...base, format: 4 }), /entero de 1 a 3/);

  const editorial = validateSong({ ...base, format: 3, rh: '[C4 (E4) ((G4))]h' });
  const compiled = songMaterial(editorial, settings()).compiled;
  assert.deepEqual(compiled.perf[0].notes, [48, 60, 67]);
  assert.deepEqual(compiled.perf[0].optional, [64]);
  assert.equal(compiled.staves[0].events[0].notes[2].parenthetical, true);
  assert.equal(compiled.staves[0].events[0].notes[2].optional, undefined);
  assert.match(pieceSVG(compiled), /editorial-parenthetical/);
  assert.match(pieceSVG(compiled), /Paréntesis editorial: la nota sigue siendo obligatoria/);
});

test('partially tied chords may change optionality note by note without creating attacks at continuation heads', () => {
  const song = validateSong({
    format: 3, title: 'Acorde con ligaduras mixtas', key: 'C', time: [2, 4], bpm: 60,
    rh: '[C4~ (E4)~]h | [(C4) E4]h',
    lh: 'C3h | C3h',
  });
  const compiled = songMaterial(song, settings()).compiled;
  const chains = tieChains(compiled).sort((a, b) => a.midi - b.midi);
  assert.deepEqual(chains.map((chain) => [chain.midi, chain.segments.map((head) => !!head.optional)]),
    [[60, [false, true]], [64, [true, false]]]);
  assert.deepEqual(compiled.perf[0].notes, [48, 60]);
  assert.deepEqual(compiled.perf[0].optional, [64]);
  assert.ok(!compiled.perf[1].notes.includes(60) && !compiled.perf[1].notes.includes(64));
  const audio = pieceScript(compiled, 60);
  for (const midi of [60, 64]) {
    const tied = audio.filter((event) => event.notes[0] === midi);
    assert.equal(tied.length, 1, `C${midi} is emitted only once`);
    assert.equal(tied[0].dur, 4);
  }
  const follower = new StudyFollower(compiled.perf, { holdChord: true });
  assert.equal(follower.press(48).type, 'partial');
  assert.equal(follower.press(60).type, 'advance');
});

test('Noche de paz-style chains may mix optional, required and editorial heads without adding continuation attacks', () => {
  const emptyBars = Array(23);
  const raw = {
    format: 3, title: 'Noche de paz · ligaduras 24–25', key: 'C', time: [3, 4], bpm: 72,
    rh: [...Array(23).fill('G4h.'), '(C5)h.~', 'C5q~ ((C5))h'].join(' | '),
    rh2: [...emptyBars].map(() => 'rh.').concat('D4h.~', '(D4)q~ D4h').join(' | '),
    lh: Array(25).fill('C3h.').join(' | '),
    pedal: [{ start: { bar: 24, beat: 1 }, end: { bar: 25, beat: 3 } }],
  };
  const before = JSON.stringify(raw), song = validateSong(raw);
  assert.equal(song.bars, 25);
  assert.equal(JSON.stringify(raw), before, 'validation does not mutate the source JSON');

  const compiled = songMaterial(song, settings()).compiled;
  const chains = tieChains(compiled);
  const c5 = chains.find((chain) => chain.midi === 72);
  const d4 = chains.find((chain) => chain.midi === 62);
  assert.deepEqual(c5.segments.map(({ optional, parenthetical }) => [!!optional, !!parenthetical]),
    [[true, false], [false, false], [false, true]]);
  assert.deepEqual(d4.segments.map(({ optional }) => !!optional), [false, true, false]);
  const sourceAttack = compiled.perf.find((event) => event.bar === 23);
  assert.ok(sourceAttack.optionalBefore.includes(72));
  assert.ok(sourceAttack.optionalBeforeRefs.some(([staff, event]) =>
    compiled.staves[staff].events[event].notes.some((note) => note.midi === 72 && note.tieOut)),
  'an optional-only tied onset retains its written-head reference');
  assert.ok(sourceAttack.notes.includes(62));
  const continuation = compiled.perf.find((event) => event.bar === 24);
  assert.ok(!continuation.notes.includes(72) && !continuation.notes.includes(62));

  const audio = pieceScript(compiled, song.bpm);
  const tied = audio.filter((event) => event.notes[0] === 72);
  assert.equal(tied.length, 1, 'a three-head chain creates only its initial attack');
  assert.ok(Math.abs(tied[0].dur - 5) < 1e-9, 'the model holds all six written beats at 72 bpm');
  const performed = compiled.perf.flatMap((event) => event.notes.map((midi) => ({ midi, t: 500 + event.beat * 60000 / song.bpm })));
  const result = scorePerformance(compiled.perf, performed, { bpm: song.bpm, barBeats: 3, barStarts: compiled.barStarts });
  assert.equal(result.pitchScore, 1, 'omitting the optional initial attack is accepted');

  const required = songMaterial(song, settings({ songOptional: 'required' })).compiled;
  assert.ok(required.perf.find((event) => event.bar === 23).notes.includes(72));
  assert.ok(!required.perf.find((event) => event.bar === 24).notes.includes(72), 'required optional notes still attack only once');
  assert.ok(compiled.pedal.length, 'the pedal span remains available with a mixed tie chain');

  const transposed = songMaterial(song, settings({ songTranspose: 2, songTransposeKey: 'D' })).compiled;
  assert.ok(tieChains(transposed).some((chain) => chain.midi === 74 && chain.segments.length === 3));
  assert.equal(pieceScript(transposed, song.bpm).filter((event) => event.notes[0] === 74).length, 1);
});

test('format-3 repeat expansion preserves mixed tie chains without retriggering their continuations', () => {
  const song = validateSong({
    format: 3, title: 'Repetición de una cadena opcional', key: 'C', time: [2, 4], bpm: 60,
    rh: 'G4h | (C4)h~ | C4h | D4h',
    lh: 'C3h | C3h | C3h | G2h',
    repeats: [{ from: 2, to: 3, times: 2, explicitStart: true }],
  });
  assert.equal(songPlayback(song, {}).unfold, true);
  const compiled = songMaterial(song, settings({ songRepeats: 'expand' })).compiled;
  assert.deepEqual(compiled.barNumbers, [1, 2, 3, 2, 3, 4]);
  const c4 = pieceScript(compiled, 60).filter((event) => event.notes[0] === 60);
  assert.deepEqual(c4.map((event) => [event.t, event.dur]), [[2, 4], [6, 4]]);
});

test('format-3 free endings can finish mid-measure on extended chords and keep optional tones optional', () => {
  const raw = {
    format: 3, title: 'Cierre libre compuesto', key: 'C', time: [4, 4], bpm: 60,
    rh: 'C4q D4q [C5 E5 G5 B5 D6]q rq',
    lh: 'C3q C3q [C3 E3 G3]q rq',
    freeEnding: true,
  };
  const extended = validateSong(raw);
  const compiled = songMaterial(extended, settings()).compiled, ending = compiled.perf.at(-1);
  assert.equal(ending.bar, 0);
  assert.equal(ending.inBar, 2, 'the final chord need not be moved to a separate measure');
  assert.deepEqual(ending.freeEnding.pitchClasses, [0, 2, 4, 7, 11]);
  assert.deepEqual(ending.freeEnding.requiredPitchClasses, [0, 2, 4, 7, 11]);
  assert.equal(ending.freeEnding.needed, 5);
  assert.equal([...pieceSVG(compiled).matchAll(/class="free-ending"/g)].length, 2);
  const audited = auditSong(raw);
  assert.equal(audited.ok, true);
  assert.equal(audited.compiled.perf.at(-1).freeEnding.needed, 5);
  assert.equal([...pieceSVG(audited.compiled).matchAll(/class="free-ending"/g)].length, 2,
    'the import preview engraves the same free-ending markers');

  const follower = new StudyFollower([ending]);
  for (const midi of [59, 62, 67, 72, 76]) follower.press(midi);
  assert.equal(follower.done, true, 'inversion and octave do not change the required chord classes');
  const good = scorePerformance([ending], [59, 62, 67, 72, 76].map((midi, i) => ({ midi, t: i * 18 })),
    { bpm: 60, barBeats: 4, shortExcerpt: true, barStarts: [0, 4] });
  assert.equal(good.events[0].status, 'ok');

  const optional = validateSong({
    format: 3, title: 'Cierre libre con novena opcional', key: 'C', time: [4, 4], bpm: 60,
    rh: 'C4q D4q [C5 E5 G5 (B5)]q rq',
    lh: 'C3q C3q [C3 E3 G3]q rq',
    freeEnding: true,
  });
  const free = songMaterial(optional, settings()).compiled.perf.at(-1).freeEnding;
  assert.deepEqual(free.pitchClasses, [0, 4, 7, 11]);
  assert.deepEqual(free.requiredPitchClasses, [0, 4, 7]);
  assert.equal(free.needed, 3);
  const required = songMaterial(optional, settings({ songOptional: 'required' })).compiled.perf.at(-1).freeEnding;
  assert.deepEqual(required.requiredPitchClasses, [0, 4, 7, 11]);
  assert.equal(required.needed, 4);

  assert.throws(() => validateSong({
    format: 2, title: 'Cierre v2', key: 'C', time: [4, 4], bpm: 60,
    rh: 'C4q D4q [C5 E5 G5 B5 D6]q rq', lh: 'C3q C3q [C3 E3 G3]q rq', freeEnding: true,
  }), /único acorde mayor o menor que ocupe el compás final/);
});

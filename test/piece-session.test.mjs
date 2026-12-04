// Hand-written scores and performances, independent of the generator: what a teacher would expect to be told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePiece } from '../public/js/score.js';
import { scorePerformance } from '../public/js/performance.js';
import { pieceFeedback, statusMap, barExtract, pieceQuestionScript, countIn } from '../public/js/piece-session.js';
import { pieceSeed } from '../public/js/musical.js';
import { recordAnswer, emptyExerciseState, masteryStatus, setLevel, recommendLevel, markMastered } from '../public/js/progress.js';
import { PIECE_RULE } from '../public/js/piece-session.js';

// G major, 4/4: G A B G | A F# G (half) — F# is written without an accidental (key signature).
const melody = compilePiece({ key: 'G', time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: 'G4q A4q B4q G4q | A4q F#4q G4h' }] });
const bpm = 60, beat = 1000;
const play = (pairs) => pairs.map(([b, midi]) => ({ t: 500 + b * beat, midi }));

test('one wrong note is located once, with written names, and the rest of the bar stays correct', () => {
  const r = scorePerformance(melody.perf, play([[0, 67], [1, 69], [2, 72], [3, 67], [4, 69], [5, 66], [6, 67]]), { bpm, barBeats: 4 });
  const fb = pieceFeedback(r, { compiled: melody, bpm, wildcard: false });
  assert.equal(fb.problems.length, 1);
  assert.match(fb.problems[0].text, /^compás 1, pulso 3: tocaste Do5; está escrito Si4$/);
  assert.deepEqual(Object.values(statusMap(r)).filter((s) => s !== 'ok'), ['wrong']);
  assert.equal(fb.focusBar, 0);
  assert.match(fb.action, /compás 1/);
  assert.deepEqual(fb.scores.map((s) => s.id), ['pitch', 'rhythm', 'continuity']);
});

test('a missing note and an extra key are reported as such, not as a chain of wrong notes', () => {
  // Skips A4 (beat 1) and adds a stray C5 between beats 4 and 5.
  const r = scorePerformance(melody.perf, play([[0, 67], [2, 71], [3, 67], [3.5, 72], [4, 69], [5, 66], [6, 67]]), { bpm, barBeats: 4 });
  const fb = pieceFeedback(r, { compiled: melody, bpm, wildcard: false });
  assert.deepEqual(fb.problems.map((p) => p.kind), ['missed', 'extra']);
  assert.match(fb.problems[0].text, /compás 1, pulso 2: falta La4/);
  assert.match(fb.problems[1].text, /tecla de más \(Do5\)/);
  assert.equal(r.events.filter((e) => e.status === 'ok').length, 6);
});

test('the key signature F# is named as written (Fa♯4) when it is missed', () => {
  const r = scorePerformance(melody.perf, play([[0, 67], [1, 69], [2, 71], [3, 67], [4, 69], [6, 67]]), { bpm, barBeats: 4 });
  const fb = pieceFeedback(r, { compiled: melody, bpm, wildcard: false });
  assert.match(fb.problems.find((p) => p.kind === 'missed').text, /compás 2, pulso 2: falta Fa♯4/);
});

test('rhythm phrases ignore pitch, name extra and missing attacks and give a counting action', () => {
  const phrase = compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'rhythm', hand: 'any', voice: 'C4q C4e C4e rq C4q | C4h C4h' }] });
  // Attack on the rest (beat 3) and nothing on beat 6 (second half note).
  const r = scorePerformance(phrase.perf, play([[0, 50], [1, 51], [1.5, 52], [2, 53], [3, 54], [4, 55]]), { bpm, barBeats: 4, wildcard: true });
  const fb = pieceFeedback(r, { compiled: phrase, bpm, wildcard: true });
  assert.equal(r.pitchScore, null);
  assert.deepEqual(fb.scores.map((s) => s.id), ['rhythm', 'continuity']);
  assert.ok(fb.problems.some((p) => p.kind === 'extra' && /compás 1, pulso 3: ataque de más/.test(p.text)));
  assert.ok(fb.problems.some((p) => p.kind === 'missed' && /compás 2, pulso 3: falta un ataque/.test(p.text)));
  assert.match(fb.action, /subdivisión/);
});

test('a stop is reported as continuity and the action is to slow down and keep going', () => {
  const r = scorePerformance(melody.perf, play([[0, 67], [1, 69], [2, 71], [3, 67], [9, 69], [10, 66], [11, 67]]), { bpm, barBeats: 4 });
  const fb = pieceFeedback(r, { compiled: melody, bpm, wildcard: false });
  assert.ok(r.stops >= 1);
  assert.equal(fb.kind, 'slower');
  assert.match(fb.action, /48 pulsos\/min/);
});

test('a bar extract starts at beat 0 and keeps only that bar', () => {
  const b = barExtract(melody, 1);
  assert.equal(b.bars, 1);
  assert.deepEqual(b.perf.map((e) => e.beat), [0, 1, 2]);
  assert.deepEqual(b.perf.map((e) => e.notes[0]), [69, 66, 67]);
  assert.equal(b.staves[0].events[0].bar, 0);
});

test('scripts: study plays nothing, reading at tempo only counts in, the ear model follows the count-in', () => {
  assert.equal(pieceQuestionScript({ compiled: melody, bpm, mode: 'study', visualOnly: true }).events.length, 0);
  const read = pieceQuestionScript({ compiled: melody, bpm, mode: 'tempo', visualOnly: true });
  assert.equal(read.events.length, 4);
  assert.ok(read.responseAt < 4 && read.responseAt > 3); // opens just before the downbeat: an early entry is valid
  const ear = pieceQuestionScript({ compiled: melody, bpm, mode: 'tempo', visualOnly: false, wildcard: true });
  assert.equal(ear.events.length, 4 + melody.perf.length);
  assert.ok(ear.events.slice(4).every((e) => e.t >= 4 && e.notes[0] === 60));
  assert.equal(countIn(3, 60, { subdivide: true }).length, 6);
});

test('a delayed check reuses one unassisted piece seen ≥20 h ago, once per session', () => {
  const state = emptyExerciseState(), now = Date.now(), scope = 'reading|treble|study|level:4';
  recordAnswer(state, { item: 100, ok: true, scope, variant: 's123', now: now - 30 * 3600e3 });
  recordAnswer(state, { item: 100, ok: true, scope, variant: 's555', now: now - 1 * 3600e3 });
  const session = {};
  const ctx = { state, session, scope, now, rand: () => 0.5 };
  assert.deepEqual(pieceSeed(ctx, 100), { seed: 123, delayed: true });
  assert.equal(pieceSeed(ctx, 100).delayed, false);
});

test('piece mastery: 8 recent pieces with ≥75 % passed; skipped levels are never mastered; recommendation follows evidence', () => {
  const s = emptyExerciseState(), scope = 'reading|treble|study|level:4';
  for (let i = 0; i < 7; i++) recordAnswer(s, { item: 100 + (i % 2), ok: i !== 3, scope, variant: `s${i}` });
  assert.equal(masteryStatus(s, [100, 101], scope, PIECE_RULE).mastered, false);
  recordAnswer(s, { item: 101, ok: true, scope, variant: 's9' });
  assert.equal(masteryStatus(s, [100, 101], scope, PIECE_RULE).mastered, true);
  setLevel(s, 6);
  assert.deepEqual(s.masteredLevels, []);
  assert.equal(recommendLevel(s, 8), 0);
  s.placement = { level: 5 };
  assert.equal(recommendLevel(s, 8), 5);
  for (const l of [0, 1, 2, 3, 4, 5]) markMastered(s, l);
  assert.equal(recommendLevel(s, 8), 6);
});

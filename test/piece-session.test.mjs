// Hand-written scores and performances, independent of the generator: what a teacher would expect to be told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePiece, pieceSVG } from '../public/js/score.js';
import { scorePerformance } from '../public/js/performance.js';
import { pieceFeedback, statusMap, barExtract, pieceQuestionScript, countIn, expectedNames, silenceWait, pieceClicks } from '../public/js/piece-session.js';
import { validateEvents } from '../public/js/midi-events.js';
import { pieceSeed, rhythm } from '../public/js/musical.js';
import { pieceVariant, variantSeed } from '../public/js/pieces.js';
import { recordAnswer, emptyExerciseState, masteryStatus, setLevel, recommendLevel, markMastered, placementRecommendation, trialKind, recordExposure } from '../public/js/progress.js';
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
  assert.match(fb.action, /50 pulsos\/min/);
});

test('a repeated attack inside a written tie is identified without grading key release or pedal', () => {
  const c = compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: 'C4h~ C4h | D4w' }] });
  const played = [[0, 60], [2, 60], [4, 62]].map(([beatAt, midi]) => ({ t: 500 + beatAt * 1000, midi }));
  const result = scorePerformance(c.perf, played, { bpm: 60, barBeats: 4, barStarts: c.barStarts });
  const feedback = pieceFeedback(result, { compiled: c, bpm: 60, tieReattacks: [{ bar: 0, inBar: 2, midi: 60 }] });
  const extra = feedback.problems.find((problem) => problem.kind === 'extra');
  assert.match(extra.text, /compás 1, pulso 3: reatacaste Do4; debía seguir ligada/);
  assert.equal(result.extras.length, 1);
  // The evaluator receives note-on times only; neither note-off duration nor CC64 can alter the score.
  const sameAttacks = scorePerformance(c.perf, played.map(({ t, midi }) => ({ t, midi })), {
    bpm: 60, barBeats: 4, barStarts: c.barStarts,
  });
  assert.deepEqual(sameAttacks.events.map((event) => event.status), result.events.map((event) => event.status));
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
  recordAnswer(state, { item: 100, ok: true, scope, variant: pieceVariant('reading', 123), now: now - 30 * 3600e3 });
  recordAnswer(state, { item: 100, ok: true, scope, variant: pieceVariant('reading', 555), now: now - 1 * 3600e3 });
  const session = {};
  const ctx = { state, session, scope, now, rand: () => 0.5 };
  assert.deepEqual(pieceSeed(ctx, 100), { seed: 123, delayed: true });
  assert.equal(pieceSeed(ctx, 100).delayed, false);
});

test('a seed from an older generator revision is never replayed as "the same piece", and its rebuild cannot certify new material', () => {
  const state = emptyExerciseState(), now = Date.now(), scope = 'reading|treble|tempo|level:5';
  // Phase 8 stored unsuffixed seeds; the phase 9 generator builds a different level-5 piece from this one.
  const legacy = 's1';
  recordAnswer(state, { item: 100, ok: true, scope, variant: legacy, now: now - 30 * 3600e3 });
  recordExposure(state, 100, scope, now - 30 * 3600e3);
  const ctx = { state, session: {}, scope, now, rand: () => 0.5 };
  const { seed, delayed } = pieceSeed(ctx, 100);
  assert.equal(delayed, false);
  assert.notEqual(seed, 1);
  assert.equal(trialKind(state, 100, scope, pieceVariant('reading', 1), now), 'practice');
  assert.equal(variantSeed('reading', legacy), null);
  assert.equal(variantSeed('rhythm','s7'),null,'a phase-8 rhythm seed must not replay as a different pattern');
  assert.equal(variantSeed('rhythm','s7g2'),7);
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

// Phase 9 regressions: found by reviewing phase 8. Hand-written scores; each case failed before its fix.
const twoHands = compilePiece({ key: 'C', time: [4, 4], staves: [
  { clef: 'treble', hand: 'right', voice: 'E4q F4q G4h | A4q G4q F4q E4q | D4h C4h' },
  { clef: 'bass', hand: 'left', voice: 'C3h G2h | F2h C3h | G2h C3h' }] });

test('a bar extract after the first keeps its cross-references: written names and engraving marks work', () => {
  const b = barExtract(twoHands, 1);
  assert.deepEqual(b.perf.map((e) => e.beat), [0, 1, 2, 3]);
  for (const p of b.perf) for (const [s, k] of p.refs) assert.equal(b.staves[s].events[k].perf, p.i);
  assert.deepEqual(expectedNames(b, b.perf[0]), ['Fa2', 'La4']);
  // Last attack omitted: reported with its written names, not a crash.
  const r = scorePerformance(b.perf, [[0, [41, 69]], [1, [67]], [2, [48, 65]]].flatMap(([bt, ms]) => ms.map((midi) => ({ t: 500 + bt * beat, midi }))), { bpm, barBeats: 4 });
  const fb = pieceFeedback(r, { compiled: b, bpm, wildcard: false });
  // Bars are named as printed in the whole piece (the extract starts at bar 2), so the report never needs renumbering.
  assert.deepEqual(fb.problems.map((p) => p.text), ['compás 2, pulso 4: falta Mi4']);
  const svg = pieceSVG(b, { statuses: statusMap(r) });
  assert.equal((svg.match(/ev-ok/g) ?? []).length, 5); // three right-hand notes and two left-hand notes marked ok
  assert.match(svg, /ev-missed/);
});

test('a bar extract cuts a tie that leaves it, so the excerpt can be engraved', () => {
  const tied = compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: 'C4q D4q E4h~ | E4q F4q G4h' }] });
  const b = barExtract(tied, 0);
  assert.ok(!b.staves[0].events.at(-1).notes[0].tieOut);
  assert.doesNotThrow(() => pieceSVG(b, {}));
  assert.deepEqual(barExtract(tied, 1).perf.map((e) => e.beat), [1, 2]); // the tied-in E is held, not attacked
});

test('a take is not closed before the final note even if an extra key inflated the count', () => {
  const p = compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: 'C4q D4q E4q F4q | G4q F4q E4q D4q | E4q F4q G4q A4q | G4h C4h' }] });
  const played = [0, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((b, i) => ({ t: b * beat, midi: 60 + i }));
  assert.ok(silenceWait(p.perf, played, bpm) > 2 * beat); // the last C is due two beats after the G
  const done = [...played, { t: 14 * beat, midi: 60 }];
  assert.equal(silenceWait(p.perf, done, bpm), 1.5 * beat);
  assert.ok(silenceWait(p.perf, played.slice(0, 5), bpm) >= 4000); // far from complete: a stop is not the end
});

test('placement that passes nothing recommends the progression, not the first piece level', () => {
  const st = emptyExerciseState();
  assert.equal(placementRecommendation(st, 9, 4, [{ level: 4, ok: false }]).level, 0);
  markMastered(st, 0); markMastered(st, 1);
  assert.equal(placementRecommendation(st, 9, 4, [{ level: 4, ok: false }]).level, 2);
  assert.deepEqual(placementRecommendation(st, 9, 4, [{ level: 4, ok: true }, { level: 5, ok: false }]), { level: 5, passed: [4] });
  assert.equal(placementRecommendation(st, 9, 4, [4, 5, 6, 7, 8].map((level) => ({ level, ok: true }))).level, 8);
});

test('excerpts, clicks and extra keys follow metre changes', () => {
  const c = compilePiece({ key: 'G', time: [3, 4], changes: [{ bar: 1, key: 'D', time: [2, 4] }], staves: [
    { clef: 'treble', hand: 'right', voice: 'G4q A4q B4q | A4q D5q | E5e F#5e G5q' }] });
  const b = barExtract(c, 1, 2);
  assert.equal(b.barBeats, 2);
  assert.equal(b.key, 'D');
  assert.deepEqual(b.barStarts, [0, 2]);
  assert.equal(b.totalBeats, 4);
  assert.deepEqual(b.perf.map((e) => e.beat), [0, 1, 2, 2.5, 3]);
  assert.doesNotThrow(() => pieceSVG(b, {}));
  // One click per beat, accented on every downbeat: 3/4 then two bars of 2/4.
  const clicks = pieceClicks(c, 60);
  assert.deepEqual(clicks.map((k) => Math.round(k.t * 100) / 100), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(clicks.map((k) => k.vel > 0.3), [true, false, false, true, false, true, false]);
  // An extra key in the 2/4 bars is placed in the right bar and beat.
  const played = c.perf.map((e) => ({ t: e.beat * 1000, midi: e.notes[0] }));
  const r = scorePerformance(c.perf, [...played, { t: 6600, midi: 50 }], { bpm: 60, barBeats: 3, barStarts: c.barStarts });
  assert.deepEqual(r.extras.map(({ bar, beat }) => ({ bar, beat })), [{ bar: 2, beat: 2.5 }]);
});

test('a half-beat pickup gets no stray click before the first downbeat', () => {
  const c = compilePiece({ key: 'C', time: [3, 4], pickup: 0.5, staves: [{ clef: 'treble', hand: 'right', voice: 'G4e | C5h. | C5h.' }] });
  const clicks = pieceClicks(c, 60);
  assert.deepEqual(clicks.map((k) => k.t), [0.5, 1.5, 2.5, 3.5, 4.5, 5.5]);
  assert.equal(clicks[0].vel > 0.3, true);
});

test('each phrase lesson shows and sounds its new figure even when a review item comes first', () => {
  const phrases = [
    [0, 2, 2.5, 3, 4, 5, 6],
    [0, 0.5, 1.5, 2, 3, 4, 4.5, 5.5, 6],
    [0, 0.25, 0.5, 0.75, 1, 2, 2.5, 3, 4, 4.5, 4.75, 5, 6],
    [0, 2, 2.5, 3, 4, 4.5, 5.5, 6, 7, 8, 8.25, 8.5, 8.75, 9, 10, 10.5, 11, 12, 13, 14],
  ];
  for (const [i, expected] of phrases.entries()) for (const item of rhythm.levels[i + 4].items) {
    const { compiled: c } = rhythm.pieceIntro(item, i + 4);
    assert.deepEqual(c.perf.map((e) => e.beat), expected);
    assert.equal(c.bars, i === 3 ? 4 : 2);
    const written = c.staves[0].events;
    assert.equal(written.some((e) => e.rest), i === 0 || i === 3);
    assert.equal(written.some((e) => e.notes.some((n) => n.tieIn)), i === 1 || i === 3);
    assert.equal(written.filter((e) => e.dur === 0.25).length, [0, 0, 6, 4][i]);
    const q = { compiled: c, bpm: 80, mode: 'tempo', visualOnly: true, wildcard: true };
    const { events } = pieceQuestionScript(q, { model: true });
    validateEvents(events);
    assert.deepEqual(events.filter((e) => e.notes[0] === 60).map((e) => e.t / 0.75 - 4), expected);
    assert.doesNotMatch(pieceSVG(c), /NaN|undefined|Infinity/);
  }
});

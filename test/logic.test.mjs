import test from 'node:test';
import assert from 'node:assert/strict';
import { resolution, cadence, noteName, pc, rng } from '../public/js/theory.js';
import { emptyExerciseState, recordAnswer, pickItem, masteryStatus, setLevel, streak, todayKey } from '../public/js/progress.js';
import { functional, absolute } from '../public/js/exercises.js';

test('note names (Spanish solfège, middle C = Do4)', () => {
  assert.equal(noteName(60, 'es', true), 'Do4');
  assert.equal(noteName(70, 'es'), 'Si♭');
  assert.equal(noteName(66, 'en'), 'F♯');
});

test('resolution follows the scale to the nearest tonic', () => {
  assert.deepEqual(resolution(67, 60), [67, 65, 64, 62, 60]);  // 5 → 1 down
  assert.deepEqual(resolution(69, 60), [69, 71, 72]);          // 6 → 7 → 8 up
  assert.deepEqual(resolution(60, 60), [60]);                  // tonic
  assert.deepEqual(resolution(63, 60), [63, 62, 60]);          // ♭3 → 2 → 1
  assert.deepEqual(resolution(70, 60), [70, 71, 72]);          // ♭7 → 7 → 8
  assert.deepEqual(resolution(62 + 12, 62), [74]);              // tonic in other octave
  assert.deepEqual(resolution(57 + 11, 57), [68, 69]);          // 7 → 8 in A
});

test('cadence chords contain the right pitch classes', () => {
  const [I, IV, V] = cadence(62);
  assert.deepEqual(new Set(I.map(pc)), new Set([2, 6, 9]));
  assert.deepEqual(new Set(IV.map(pc)), new Set([7, 11, 2]));
  assert.deepEqual(new Set(V.map(pc)), new Set([9, 1, 4]));
});

test('evaluation is octave-independent but reports exact octave', () => {
  const q = { item: 7, target: 67, tonic: 60 };
  assert.deepEqual(functional.evaluate(q, 55), { ok: true, answer: 7, exactOctave: false });
  assert.equal(functional.evaluate(q, 64).ok, false);
  assert.equal(functional.evaluate(q, 64).answer, 4);
  assert.equal(absolute.evaluate({ item: 6, target: 66 }, 78).ok, true);
});

test('picker favours weak items and avoids triple repeats', () => {
  const s = emptyExerciseState();
  for (let i = 0; i < 10; i++) { recordAnswer(s, { item: 0, ok: true, rtMs: 1000 }); recordAnswer(s, { item: 6, ok: false, answer: 0 }); }
  const r = rng(1); const counts = { 0: 0, 6: 0 };
  for (let i = 0; i < 2000; i++) counts[pickItem(s, [0, 6], r)]++;
  assert.ok(counts[6] > counts[0] * 2, JSON.stringify(counts));
  for (let i = 0; i < 200; i++) assert.notEqual(pickItem(s, [0, 6], r, [6, 6]), 6);
  assert.equal(s.confusions['6>0'], 10);
});

test('readiness requires accurate unassisted answers on every item, not an arbitrary motor speed', () => {
  const s = emptyExerciseState();
  const items = [0, 7];
  for (let i = 0; i < 19; i++) recordAnswer(s, { item: items[i % 2], ok: true, rtMs: 1500 });
  assert.equal(masteryStatus(s, items).mastered, false); // not enough answers yet
  recordAnswer(s, { item: 7, ok: true, rtMs: 1500 });
  assert.equal(masteryStatus(s, items).mastered, true);
  // Changing level keeps the evidence; every answer is scoped to its level, so the new level starts its own window.
  setLevel(s, 1);
  assert.equal(s.recent.length, 20);
  assert.equal(s.masteredLevels.length, 0); // choosing a level never marks anything as mastered
  const L1 = 'x|level:1', L2 = 'x|level:2', L3 = 'x|level:3';
  assert.equal(masteryStatus(s, items, L1).mastered, false);
  for (let i = 0; i < 30; i++) recordAnswer(s, { item: items[i % 2], ok: true, rtMs: 6000, scope: L1 });
  assert.equal(masteryStatus(s, items, L1).mastered, true); // Speed is reported, no longer a gate for progression.
  for (let i = 0; i < 30; i++) recordAnswer(s, { item: items[i % 2], ok: true, rtMs: 1000, assisted: true, scope: L2 });
  assert.equal(masteryStatus(s, items, L2).mastered, false); // Replays do not establish independent recognition.
  for (let i = 0; i < 30; i++) recordAnswer(s, { item: items[i % 2], ok: i % 2 === 0 || i % 6 === 1, rtMs: 1000, scope: L3 });
  assert.equal(masteryStatus(s, items, L3).mastered, false); // item 7 only 1/3 correct
  assert.equal(masteryStatus(s, items, L1).mastered, true); // returning to level 1 finds its evidence   intact
  });

test('functional questions keep a fixed key and change it in random mode', () => {
  const settings = { keyMode: 'random', keyChangeEvery: 3, fixedKey: 'C', range: 'narrow' };
  const session = {}; const r = rng(3);
  const tonics = [];
  for (let i = 0; i < 9; i++) {
    const q = functional.newQuestion({ settings, session, rand: r, items: [0, 7], pick: (it) => it[0] });
    assert.ok(q.target >= q.tonic && q.target < q.tonic + 12);
    tonics.push(q.tonic);
  }
  assert.equal(tonics[0], tonics[2]); assert.notEqual(tonics[2], tonics[3]);
  const s2 = {}; const st = { ...settings, keyMode: 'fixed', fixedKey: 'D' };
  for (let i = 0; i < 5; i++) assert.equal(functional.newQuestion({ settings: st, session: s2, rand: r, items: [0], pick: (it) => it[0] }).tonic, 62);
});

test('levels grow one item at a time up to the chromatic set', () => {
  for (const ex of [functional, absolute]) {
    assert.equal(ex.levels[0].items.length, 2);
    assert.equal(ex.levels.at(-1).items.length, 12);
    assert.equal(new Set(ex.levels.at(-1).items).size, 12);
  }
});

test('streak counts consecutive days', () => {
  const d = new Date(2026, 10, 26);
  const y = (k) => { const x = new Date(d); x.setDate(x.getDate() - k); return todayKey(x); };
  assert.equal(streak({ [y(0)]: { n: 3 }, [y(1)]: { n: 1 }, [y(3)]: { n: 1 } }, d), 2);
  assert.equal(streak({ [y(1)]: { n: 1 }, [y(2)]: { n: 1 } }, d), 2);
  assert.equal(streak({}, d), 0);
});

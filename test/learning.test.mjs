import test from 'node:test';
import assert from 'node:assert/strict';
import { rng, pc } from '../public/js/theory.js';
import { EXERCISES, functional, intervals, melodies } from '../public/js/exercises.js';
import { normalizeProgress } from '../public/js/model.js';
import { emptyExerciseState, recordAnswer, recordExposure, trialKind, evidenceSummary, masteryStatus, pickItem, DELAYED_GAP, pieceLearning, performanceSummary } from '../public/js/progress.js';
import { practicePlan, practiceScope, masteryScope, practiceAdvice } from '../public/js/practice.js';

test('delayed evidence requires a known variant and an actual exposure-free gap; help and abandoned questions cannot create retention', () => {
  const s = emptyExerciseState(), now = 1_800_000_000_000, scope = 'intervals|ascending', variant = '60';
  assert.equal(trialKind(s, 7, scope, variant, now), 'practice');
  recordAnswer(s, { item: 7, ok: true, now, scope, variant });
  assert.equal(trialKind(s, 7, scope, variant, now + DELAYED_GAP - 1), 'practice');
  assert.equal(trialKind(s, 7, scope, variant, now + DELAYED_GAP), 'delayed');
  assert.equal(trialKind(s, 7, scope, '61', now + DELAYED_GAP), 'practice');
  assert.equal(trialKind(s, 7, 'intervals|harmonic', variant, now + DELAYED_GAP), 'practice');
  recordExposure(s, 7, scope, now + DELAYED_GAP);
  assert.equal(trialKind(s, 7, scope, variant, now + DELAYED_GAP + 1000), 'practice');
  recordAnswer(s, { item: 7, ok: true, assisted: true, kind: 'delayed', now: now + DELAYED_GAP + 1000, scope, variant });
  assert.equal(evidenceSummary(s).delayed.n, 0);
  assert.equal(s.items[7].independentN, 1);
  const later = now + DELAYED_GAP * 2 + 2000;
  const kind = trialKind(s, 7, scope, variant, later);
  recordExposure(s, 7, scope, later);
  recordAnswer(s, { item: 7, ok: false, kind, now: later + 1000, scope, variant });
  assert.deepEqual(evidenceSummary(s).delayed, { n: 1, ok: 0, days: 1 });
});

test('readiness cannot carry over from ascending to harmonic, a different key, or a different melody length', () => {
  const data = normalizeProgress({});
  const scope = practiceScope('intervals', data.settings);
  const s = data.exercises.intervals;
  for (let i = 0; i < 30; i++) recordAnswer(s, { item: [7, 12][i % 2], ok: true, scope });
  assert.equal(masteryStatus(s, [7, 12], scope).mastered, true);
  assert.equal(masteryStatus(s, [7, 12], practiceScope('intervals', { ...data.settings, intervalMode: 'harmonic' })).mastered, false);
  assert.notEqual(practiceScope('functional', data.settings), practiceScope('functional', { ...data.settings, fixedKey: 'D' }));
  assert.notEqual(practiceScope('melodies', data.settings, 0), practiceScope('melodies', data.settings, 1));
});

test('simple adversarial student profiles do not promote guessing, assisted success or a hidden weak item', () => {
  const items = [0, 1, 2, 3], results = {};
  for (const profile of ['accurate', 'guessing', 'assisted', 'weak-item']) {
    const random = rng(825), s = emptyExerciseState(), last = [];
    let promoted = false;
    for (let i = 0; i < 600; i++) {
      const item = pickItem(s, items, random, last, 1_800_000_000_000, 'test');
      const ok = profile === 'accurate' || profile === 'assisted' || (profile === 'weak-item' ? item !== 3 : random() < 0.25);
      recordAnswer(s, { item, ok, assisted: profile === 'assisted', scope: 'test', variant: String(i % 12) });
      last.push(item); if (last.length > 2) last.shift();
      promoted ||= masteryStatus(s, items, 'test').mastered;
    }
    results[profile] = promoted;
    assert.ok(s.trials.length <= 500 && s.recent.length <= 120);
    if (profile === 'assisted') assert.equal(evidenceSummary(s).independent.n, 0);
    if (profile === 'weak-item') assert.match(practiceAdvice(s), /dificultad|habilidad|resultado/);
  }
  assert.deepEqual(results, { accurate: true, guessing: false, assisted: false, 'weak-item': false });
});

test('a thirteen-item accurate student can reach coverage; the adaptive picker remains varied', () => {
  const items = Array.from({ length: 13 }, (_, i) => i), s = emptyExerciseState(), random = rng(42), last = [];
  let ready = false;
  for (let i = 0; i < 800; i++) {
    const item = pickItem(s, items, random, last, 1_800_000_000_000, 'test');
    assert.ok(!(last.length === 2 && last[0] === item && last[1] === item));
    recordAnswer(s, { item, ok: true, scope: 'test' });
    last.push(item); if (last.length > 2) last.shift();
    ready ||= masteryStatus(s, items, 'test').mastered;
  }
  assert.equal(ready, true);
  assert.equal(Object.keys(s.items).length, 13);
});

test('melodic phrases vary across keys and patterns, preserve repeated attacks, and compare complete ordered notes', () => {
  const random = rng(2026), patterns = new Set(), tonics = new Set();
  for (let i = 0; i < 1200; i++) {
    const level = i % 3, items = melodies.levels[level].items;
    const q = melodies.newQuestion({ state: { level }, rand: random, items, pick: () => items[i % items.length] });
    assert.equal(q.targets.length, level + 3);
    assert.equal(q.targets[0], q.anchor);
    assert.ok(q.targets.every((n) => Number.isInteger(n) && n >= 36 && n <= 96));
    const script = melodies.questionScript(q);
    assert.deepEqual(script.events.map((e) => e.notes[0]), q.targets);
    assert.equal(melodies.evaluate(q, q.targets).ok, true);
    assert.equal(melodies.evaluate(q, q.targets.map((n) => n + 12)).ok, false);
    const wrong = [...q.targets]; wrong[1] += 1;
    assert.equal(melodies.evaluate(q, wrong).errorPosition, 1);
    assert.equal(melodies.evaluate(q, q.targets.slice(1)).ok, false);
    if (q.item === 4) assert.ok(q.targets.some((n, j) => j && n === q.targets[j - 1]));
    patterns.add(q.targets.map((n) => n - q.anchor).join(',')); tonics.add(pc(q.anchor));
  }
  assert.ok(patterns.size > 50 && tonics.size === 12);
});

test('practice plans prioritise due known items without introducing unseen material in a review block', () => {
  const d = normalizeProgress({}), now = 1_800_000_000_000;
  assert.deepEqual(practicePlan(d, now).map((b) => b.workshop), ['echo', 'pulse-0', 'read-treble-step']);
  recordAnswer(d.exercises.chords, { item: 0, ok: false, now: now - 86400000, scope: practiceScope('chords', d.settings) });
  const plan = practicePlan(d, now);
  assert.equal(plan[0].id, 'chords'); assert.equal(plan[0].review, true);
  assert.equal(new Set(plan.map((b) => b.id)).size, plan.length);
  assert.ok(plan.every((b) => EXERCISES[b.id]));
  assert.deepEqual(plan.map((b) => b.count), [1, 9, 12]);
  assert.ok(plan.every(b=>b.seconds<=b.capacity));
  const restored = normalizeProgress(d);
  assert.deepEqual(normalizeProgress(restored), restored);
  assert.equal(restored.exercises.chords.trials.length, 1);
});

test('review follows overdue material from an earlier level while respecting the selected context', () => {
  const data = normalizeProgress({}), now = 1_800_000_000_000, day = 86_400_000;
  const state = data.exercises.intervals;
  const earlier = practiceScope('intervals', data.settings, 0);
  recordAnswer(state, { item: EXERCISES.intervals.levels[0].items[0], ok: true, now: now - 3 * day, scope: earlier, level: 0 });
  state.level = 2;
  const current = practiceScope('intervals', data.settings, state.level);
  recordAnswer(state, { item: EXERCISES.intervals.levels[2].items[0], ok: true, now: now - day, scope: current, level: 2 });
  const {id,review,level,scope,count,item}=practicePlan(data, now)[0];
  assert.deepEqual({id,review,level,scope,count,item}, {id:'intervals',review:true,level:0,scope:earlier,count:1,
    item:EXERCISES.intervals.levels[0].items[0]});
  assert.equal(state.level, 2);
  data.settings.intervalMode = 'harmonic';
  assert.equal(practicePlan(data, now)[0].review, false);
  data.settings.intervalMode = 'ascending';
  state.level = 0;
  // Once the first level is up to date, a deliberately lowered level cannot be overridden by a more advanced one.
  recordAnswer(state, { item: EXERCISES.intervals.levels[0].items[0], ok: true, now, scope: earlier, level: 0 });
  assert.equal(practicePlan(data, now)[0].review, false);
});

test('daily practice reaches every active skill even with a pending repair and assisted trials', () => {
  const d = normalizeProgress({}), start = 1_800_000_000_000, day = 86_400_000;
  for (const [id, at] of [['functional', start - 4 * day], ['reading', start - 3 * day]]) {
    recordAnswer(d.exercises[id], { item: EXERCISES[id].levels[0].items[0], ok: false, now: at, scope: practiceScope(id, d.settings) });
  }
  const reached = new Set();
  for (let i = 0; i < 14; i++) {
    const now = start + i * day, plan = practicePlan(d, now);
    assert.equal(plan[0].id,'functional');
    assert.equal(plan[0].repair,true);
    for(const b of plan) reached.add(b.id);
    for (const { id } of plan) recordAnswer(d.exercises[id], {
      item: EXERCISES[id].levels[0].items[0], ok: true, assisted: true, scope: practiceScope(id, d.settings), now,
    });
  }
  assert.deepEqual(reached,new Set(['functional','reading','intervals','chords','melodies','rhythm','progressions']));
  d.settings.intervalMode = 'harmonic';
  assert.ok(practicePlan(d,start+15*day).some(b=>b.id==='intervals'&&b.scope===practiceScope('intervals',d.settings)));
});

test('wide tonal questions distinguish registers and harmonic unison preserves an exact reference', () => {
  const newQuestion = (draw) => functional.newQuestion({ settings: { fixedKey: 'C', range: 'wide', exactOctave: true },
    rand: () => draw, session: {}, pick: () => 7 });
  const low = newQuestion(0), high = newQuestion(0.9);
  assert.equal(high.target - low.target, 24);
  assert.notEqual(high.variant, low.variant);
  assert.equal(functional.evaluate(low, high.target).ok, false);
  assert.match(functional.answerText(low, high.target, 'es'), /grado es correcto.*otra octava/);
  const q = intervals.newQuestion({ settings: { intervalMode: 'harmonic' }, rand: () => 0.5, items: [0, 7], pick: () => 0 });
  assert.deepEqual(intervals.questionScript(q).events[0].notes, [q.anchor]);
  assert.equal(intervals.evaluate(q, q.anchor).ok, true);
  assert.equal(intervals.evaluate(q, q.anchor + 12).ok, false);
  assert.match(q.prompt, /unísono/);
});

test('piece learning separates first day, delayed re-tests of known pieces and new pieces later, per mode and without help', () => {
  const day = 86_400_000, t0 = 1_800_000_000_000;
  const trial = (at, mode, value, extra = {}) => ({ at, level: 5, ok: value >= 0.85, assisted: false,
    score: mode === 'study' ? { mode, firstTry: value } : { mode, pitch: value, rhythm: value, continuity: value }, ...extra });
  const s = { trials: [trial(t0, 'tempo', 0.6), trial(t0 + 1000, 'tempo', 0.8), trial(t0 + 2000, 'study', 0.5),
    trial(t0 + 2 * day, 'tempo', 0.9, { kind:'delayed',trace:{kind:'delayed'}, score: { mode: 'tempo', pitch: 0.9, rhythm: 0.9, continuity: 0.9, delayed: true } }),
    trial(t0 + 2 * day + 1, 'tempo', 0.7, {kind:'transfer',trace:{kind:'transfer'}}), trial(t0 + 3 * day, 'tempo', 1, { assisted: true }),
    trial(t0 + 3 * day, 'tempo', 1, { level: 6 }), { at: t0, level: 5, ok: true, score: { mode: 'placement', firstTry: 1 } }] };
  const r = pieceLearning(s, 5, 'tempo');
  assert.equal(r.initial.n, 2); assert.ok(Math.abs(r.initial.pitch.mean - 0.7) < 1e-9);
  assert.equal(r.delayed.n, 1); assert.equal(r.delayed.rhythm.mean, 0.9);
  assert.equal(r.transfer.n, 1); assert.equal(r.transfer.pass, 0);
  assert.equal(pieceLearning(s, 5, 'study').initial.firstTry.mean, 0.5);
  assert.equal(pieceLearning(s, 4, 'tempo'), null);
  assert.equal(performanceSummary([{score:{mode:'tempo',pitch:1}}]).rhythm.mean, null);
});
test('study reads of pieces have their own scope and cannot master a reading level; only tempo reads count', () => {
  const lvl = EXERCISES.reading.levels.findIndex((l) => l.piece);
  const study = { readingClef: 'both', readingMode: 'study' }, tempo = { readingClef: 'both', readingMode: 'tempo' };
  assert.notEqual(practiceScope('reading', study, lvl), practiceScope('reading', tempo, lvl));
  assert.equal(masteryScope('reading', study, lvl), practiceScope('reading', tempo, lvl));
  assert.equal(practiceScope('reading', study, 0), practiceScope('reading', tempo, 0), 'note levels have no study mode');
  const s = emptyExerciseState(), items = EXERCISES.reading.levels[lvl].items, rule = EXERCISES.reading.masteryRule?.(lvl);
  for (let i = 0; i < 12; i++) recordAnswer(s, { item: items[i % items.length], ok: true, now: 1_800_000_000_000 + i, scope: practiceScope('reading', study, lvl), variant: String(i) });
  assert.equal(masteryStatus(s, items, masteryScope('reading', study, lvl), rule).mastered, false);
});

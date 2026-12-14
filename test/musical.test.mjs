import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProgress } from '../public/js/model.js';
import { reading, rhythmQuestion, rhythm, evaluateRhythm } from '../public/js/musical.js';
import { naturalMidi, naturalIndex, staffY, ledgerLines, scoreSVG } from '../public/js/notation.js';
import { functional, progressions, TONICS, melodies, chords, tonalName } from '../public/js/exercises.js';
import { rng } from '../public/js/theory.js';
import { emptyExerciseState, recordAnswer, recordExposure, trialKind, itemHistory, itemAccuracy, learningContext,
  masteryStatus, CONTEXT_LIMIT, DELAYED_GAP } from '../public/js/progress.js';
import { practiceScope, practicePlan, practiceAdvice } from '../public/js/practice.js';

test('staff coordinates and ledger lines match independently specified landmarks in both clefs', () => {
  for (const [note, clef, y, ledgers] of [[60, 'treble', 128, [128]], [67, 'treble', 96, []],
    [77, 'treble', 48, []], [79, 'treble', 40, []], [81, 'treble', 32, [32]],
    [53, 'bass', 64, []], [43, 'bass', 112, []], [60, 'bass', 32, [32]], [36, 'bass', 144, [128, 144]]]) {
    assert.equal(staffY(note, clef), y);
    assert.deepEqual(ledgerLines(note, clef), ledgers);
  }
  assert.throws(() => naturalIndex(61), /natural/);
  assert.throws(() => staffY(60, 'alto'), /Clave/);
  for (let i = 14; i < 43; i++) assert.equal(naturalIndex(naturalMidi(i)), i);
});

test('reading varies original phrases, requires exact ordered pitch and never plays an assessment answer', () => {
  const random = rng(825), variants = new Set();
  for (const clef of ['treble', 'bass', 'mixed']) for (let level = 0; level < 4; level++) {
    const settings = { readingClef: clef }, items = reading.itemsFor(settings, level);
    for (let i = 0; i < 250; i++) {
      const q = reading.newQuestion({ settings, state: { level }, items, pick: () => items[i % items.length], rand: random });
      assert.ok(clef === 'mixed' || clef === q.clef);
      assert.equal(q.targets.length, level === 3 ? 3 : 1);
      assert.ok(q.targets.every((n) => Number.isInteger(n) && n >= 36 && n <= 84 && [0, 2, 4, 5, 7, 9, 11].includes(n % 12)));
      assert.deepEqual(reading.questionScript(q).events, []);
      assert.equal(reading.evaluate(q, q.targets).ok, true);
      assert.equal(reading.evaluate(q, q.targets.map((n) => n + 12)).ok, false);
      assert.equal(reading.evaluate(q, [...q.targets, q.target]).ok, false);
      if (level === 3) {
        const wrong = [...q.targets]; wrong[1] += 1;
        assert.equal(reading.evaluate(q, wrong).errorPosition, 1);
        variants.add(`${q.clef}:${q.variant}`);
      }
      const svg = scoreSVG(q);
      assert.equal((svg.match(/class="score-event"/g) ?? []).length, q.targets.length);
      assert.ok(!svg.includes('undefined') && !svg.includes('NaN'));
    }
  }
  assert.ok(variants.size > 100);
  assert.equal(melodies.introScript(0, { state: { level: 2 } }).length, 5);
});

test('rhythm templates total four beats and preserve attacks, rests, subdivisions and read-versus-listen separation', () => {
  for (let item = 0; item < 6; item++) for (let variation = 0; variation < 4; variation++) for (const mode of ['ear', 'read']) {
    const q = rhythmQuestion(item, { rhythmBpm: 80, rhythmMode: mode }, () => variation / 4);
    assert.equal(q.cells.reduce((sum, c) => sum + c.dur, 0), 4);
    assert.equal(q.onsets[0], 0);
    assert.deepEqual(q.onsets, q.cells.filter((c) => !c.rest).map((c) => c.at));
    const script = rhythm.questionScript(q);
    assert.equal(script.events.length, 4 + (mode === 'ear' ? q.onsets.length : 0));
    const model = rhythm.correctionScript(q);
    assert.deepEqual(model.events.slice(4).map((e) => e.t / (q.beatMs / 1000) - 4), q.onsets);
    assert.equal(model.endAt, 8 * q.beatMs / 1000);
    assert.equal(model.responseAt, model.endAt);
    if (mode === 'read') {
      assert.ok(script.responseAt >= script.events.at(-1).t + script.events.at(-1).dur);
      assert.ok(script.responseAt < script.targetAt - 0.03);
    } else assert.equal(script.responseAt, script.endAt);
    assert.equal((scoreSVG(q).match(/class="score-event"/g) ?? []).length, q.cells.length);
  }
});

test('rhythm scoring removes constant offset, separates tempo from spacing, and rejects extra, missing or invalid attacks', () => {
  const random = rng(2026);
  for (let i = 0; i < 1800; i++) {
    const q = rhythmQuestion(i % 6, { rhythmBpm: [40, 80, 160][i % 3], rhythmMode: 'ear' }, random);
    const offset = 1e6 * random(), times = q.onsets.map((b) => offset + b * q.beatMs);
    assert.equal(evaluateRhythm(q, times).ok, true);
    const jitter = times.map((t) => t + (random() - 0.5) * 16);
    assert.equal(evaluateRhythm(q, jitter).ok, true);
    assert.equal(evaluateRhythm(q, times.slice(1)).timing.issue, 'count');
    assert.equal(evaluateRhythm(q, [...times, times.at(-1) + q.beatMs / 2]).ok, false);
    assert.equal(evaluateRhythm(q, times.map((t) => offset + (t - offset) * 1.2)).timing.issue, 'tempo');
    for (const ratio of [0.88, 1.12]) assert.equal(evaluateRhythm(q, q.onsets.map((b) => offset + b * q.beatMs / ratio)).ok, true);
  }
  const q = rhythmQuestion(0, { rhythmBpm: 80, rhythmMode: 'ear' });
  assert.equal(evaluateRhythm(q, [0, 450, 1500, 2250]).timing.issue, 'spacing');
  assert.equal(evaluateRhythm(q, [0, 0, 1500, 2250]).timing.issue, 'invalid');
  assert.equal(evaluateRhythm(q, [0, NaN, 1500, 2250]).ok, false);
});

test('context histories, schedules, introductions and evidence cannot contaminate another key, level, clef or rhythm mode', () => {
  const d = normalizeProgress({}), s = d.exercises.functional, now = 1_800_000_000_000;
  const a = practiceScope('functional', d.settings), b = practiceScope('functional', { ...d.settings, fixedKey: 'D' });
  for (let i = 0; i < 20; i++) recordAnswer(s, { item: 0, ok: true, scope: a, variant: '60', now: now + i });
  assert.equal(trialKind(s, 0, b, '62', now + DELAYED_GAP), 'practice');
  for (let i = 0; i < 20; i++) recordAnswer(s, { item: 0, ok: false, scope: b, now: now + i });
  const due = itemHistory(s, 0, b).due;
  recordAnswer(s, { item: 0, ok: true, scope: a, now: now + 86400000 });
  assert.equal(itemHistory(s, 0, b).due, due);
  assert.ok(itemAccuracy(s, 0, a) > 0.9 && itemAccuracy(s, 0, b) < 0.1);
  recordExposure(s, 0, b, now + 86400000 + 1000);
  assert.equal(trialKind(s, 0, a, '60', now + 86400000 + DELAYED_GAP), 'delayed');
  assert.equal(itemHistory(s, 0, practiceScope('functional', d.settings, 1)), undefined);
  learningContext(s, a).introduced.push(0);
  assert.deepEqual(learningContext(s, b).introduced, []);
  assert.notEqual(practiceScope('reading', d.settings), practiceScope('reading', { ...d.settings, readingClef: 'bass' }));
  assert.notEqual(practiceScope('rhythm', d.settings), practiceScope('rhythm', { ...d.settings, rhythmMode: 'read' }));
  d.settings.fixedKey = 'E';
  assert.ok(!practicePlan(d, now + 200000000).some((p) => p.id === 'functional' && p.review));

  const c = d.exercises.chords, ca = practiceScope('chords', d.settings), cb = practiceScope('chords', { ...d.settings, inversions: 'mixed' });
  recordAnswer(c, { item: 0, ok: true, kind: 'delayed', scope: ca });
  for (let i = 0; i < 12; i++) recordAnswer(c, { item: 0, ok: true, scope: cb });
  assert.match(practiceAdvice(c, cb), /mañana/);
});

test('schema three migration keeps totals and explicit contextual trials but never invents unknown context or qualified retention', () => {
  const raw = { version: 3, exercises: { intervals: {
    level: 1, maxLevel: 2, total: 120, correct: 100, introduced: [7, 12],
    items: { 7: { n: 100, ok: 90, independentN: 80, independentOk: 70, exposureAt: 50000 } },
    trials: [{ item: 7, ok: 1, at: 10000, scope: 'intervals|ascending', variant: '60', level: 0, kind: 'transfer' },
      { item: 7, ok: 0, at: 20000, scope: 'intervals|harmonic', variant: '60', level: 1 },
      { item: 12, ok: 1, at: 30000, scope: 'intervals|ascending', variant: '60' }],
    recent: [{ item: 7, ok: 0, scope: 'intervals|harmonic' }],
  } } };
  const d = normalizeProgress(raw), s = d.exercises.intervals;
  assert.equal(d.version, 7);
  assert.equal(s.total, 120); assert.equal(s.correct, 100); assert.equal(s.maxLevel, 2);
  assert.equal(itemHistory(s, 7, 'intervals|ascending|level:0').independentOk, 1);
  assert.equal(itemHistory(s, 7, 'intervals|harmonic|level:1').independentOk, 0);
  assert.equal(s.trials[0].kind, 'practice'); assert.equal(s.trials[0].historicalKind, 'transfer');
  assert.equal(itemHistory(s, 7, 'intervals|ascending|level:0').exposureAt, 50000);
  assert.equal(itemHistory(s, 12, 'intervals|ascending|level:0'), undefined);
  assert.deepEqual(normalizeProgress(d), d);
});

test('bounded contexts preserve global totals and thirty-item reading readiness remains reachable', () => {
  const s = emptyExerciseState(), now = 1_800_000_000_000;
  for (let i = 0; i < CONTEXT_LIMIT + 5; i++) recordAnswer(s, { item: 0, ok: true, scope: `reading|test${i}|level:0`, now: now + i });
  assert.equal(Object.keys(s.contexts).length, CONTEXT_LIMIT);
  assert.equal(s.total, CONTEXT_LIMIT + 5);
  assert.equal(itemHistory(s, 0, 'reading|test0|level:0'), undefined);
  const items = reading.levels[2].items;
  for (let i = 0; i < 150; i++) recordAnswer(s, { item: items[i % items.length], ok: true, scope: 'reading|mixed|level:2' });
  assert.equal(masteryStatus(s, items, 'reading|mixed|level:2').mastered, true);
  assert.equal(s.recent.length, 150);
});

test('seventh qualities and all inversions use four distinct pitch classes, permit octave duplication and enforce actual bass optionally', () => {
  const offsets = [[0, 4, 7, 11], [0, 3, 7, 10], [0, 4, 7, 10], [0, 3, 6, 10]];
  const random = rng(93), inversions = new Set();
  for (let i = 0; i < 1200; i++) {
    const item = 4 + i % 4;
    const q = chords.newQuestion({ settings: { inversions: 'mixed', exactInversion: true },
      items: [item], pick: () => item, rand: random });
    inversions.add(q.inversion);
    assert.equal(q.targets.length, 4);
    assert.deepEqual([...new Set(q.targets.map((n) => ((n - q.root) % 12 + 12) % 12))].sort((a, b) => a - b), offsets[item - 4]);
    assert.equal(chords.evaluate(q, [...q.targets, q.targets[0] + 12]).ok, true);
    assert.equal(chords.evaluate(q, q.targets.slice(0, 3)).ok, false);
    if (q.inversion) assert.equal(chords.evaluate(q, [...q.targets, q.root - 12]).bassOk, false);
  }
  assert.deepEqual([...inversions].sort(), [0, 1, 2, 3]);
});

test('degree labels, contexts and lessons preserve the actual major scale in both languages and registers', () => {
  const scales = {
    C: 'C D E F G A B', 'D♭': 'D♭ E♭ F G♭ A♭ B♭ C', D: 'D E F♯ G A B C♯', 'E♭': 'E♭ F G A♭ B♭ C D',
    E: 'E F♯ G♯ A B C♯ D♯', F: 'F G A B♭ C D E', 'F♯': 'F♯ G♯ A♯ B C♯ D♯ E♯', G: 'G A B C D E F♯',
    'A♭': 'A♭ B♭ C D♭ E♭ F G', A: 'A B C♯ D E F♯ G♯', 'B♭': 'B♭ C D E♭ F G A', B: 'B C♯ D♯ E F♯ G♯ A♯',
  };
  assert.deepEqual(Object.keys(scales), Object.keys(TONICS));
  const names = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
  const semitones = [0, 2, 4, 5, 7, 9, 11];
  for (const [key, scale] of Object.entries(scales)) for (const sys of ['es', 'en']) {
    const letters = scale.split(' ').map((s) => sys === 'es' ? names[s[0]] + s.slice(1) : s);
    for (const [degree, item] of semitones.entries()) for (const shift of [-12, 0, 12]) {
      const tonic = TONICS[key], target = tonic + item + shift;
      const q = { tonic, key, item, target, exact: true };
      const octave = Math.floor(target / 12) - 1;
      assert.equal(functional.describe(q, sys), `${degree + 1} · ${letters[degree]}${octave}`);
      assert.equal(functional.contextText(q, sys), `Tonalidad: ${letters[0]} mayor`);
      assert.ok(functional.introTextFor(item, { fixedKey: key }, sys).includes(`es ${letters[degree]}.`));
      assert.ok(functional.evaluate(q, target).ok);
      assert.ok(!functional.evaluate(q, target + 12).ok);
    }
  }
  assert.equal(tonalName('C#', 61, 72, 'en', true), 'B♯4');
  assert.equal(tonalName('C♯', 49, 60, 'es', true), 'Si♯3');
  assert.equal(tonalName('Cb', 59, 59, 'es', true), 'Do♭4');
  assert.equal(tonalName('Db', 61, 67, 'en'), 'G');
  assert.equal(tonalName('F♯', 66, 72, 'en'), 'B♯');
  assert.equal(chords.pitchName({ root: 60, item: 2 }, 66, 'es'), 'Sol♭4');
  assert.equal(chords.pitchName({ root: 60, item: 3 }, 68, 'en'), 'G♯4');
  assert.match(progressions.describe(progressions.build(66, 19, [0, 19, 0], 'F♯'), 'es'), /Fa♯ Mi♯ Fa♯/);
  assert.match(functional.answerText({ tonic: 60, key: 'C', item: 0 }, 66, 'es'), /6 semitonos/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EXERCISES, progressions, TONICS } from '../public/js/exercises.js';
import { pc, rng } from '../public/js/theory.js';
import { contrastPair, contrastScript } from '../public/js/harmony-workshop.js';
import { itemResults, recordAnswer, masteryStatus } from '../public/js/progress.js';
import { materialKeys } from '../public/js/learning-evidence.js';
import { webcrypto } from 'node:crypto';
import { normalizeProgress } from '../public/js/model.js';
import { practicePlan, practiceScope } from '../public/js/practice.js';

const MAJOR_TRIADS = { 0: [0, 4, 7], 2: [2, 5, 9], 5: [5, 9, 12], 7: [7, 11, 14], 9: [9, 12, 16] };
const MINOR_TRIADS = { 0: [0, 3, 7], 5: [5, 8, 12], 7: [7, 11, 14], 8: [8, 12, 15] };

const question = (level, rand, settings = { keyMode: 'random', keyChangeEvery: 1, fixedKey: 'C' }, session = {}) => {
  const items = progressions.levels[level].items;
  return progressions.newQuestion({ state: { level }, items, settings, session, rand,
    pick: (list) => list[Math.floor(rand() * list.length)] });
};

test('progressions only use the chords of their level, include the featured function and voice smoothly', () => {
  const rand = rng(7);
  for (let level = 0; level < progressions.levels.length; level++) {
    const items = progressions.levels[level].items;
    const offsets = items.map((it) => it % 100);
    const seen = new Set();
    for (let i = 0; i < 300; i++) {
      const q = question(level, rand);
      assert.ok(items.includes(q.item));
      assert.equal(q.minor, !!progressions.levels[level].items.every((it) => it >= 100));
      assert.ok(q.degrees.includes(q.item % 100), `${q.degrees} lacks ${q.item}`);
      assert.ok(q.degrees.every((d) => offsets.includes(d)), `${q.degrees} outside level ${level}`);
      assert.equal(q.degrees[0], 0);
      assert.deepEqual(q.targets, q.chords.map((c) => c.bass));
      assert.equal(progressions.evaluate(q, q.targets.map((n) => n + 12)).ok, true);
      q.chords.forEach((c, j) => {
        const triad = (q.minor ? MINOR_TRIADS : MAJOR_TRIADS)[q.degrees[j] % 12], inv = Math.floor(q.degrees[j] / 12);
        assert.equal(pc(c.bass - q.tonic), pc(triad[inv]), `bass of ${q.degrees[j]}`);
        assert.ok(c.bass >= 36 && c.bass <= 54);
        assert.ok(c.upper.length === 3 && c.upper[0] >= 55 && c.upper[2] <= 79 && c.upper[2] - c.upper[0] <= 12);
        assert.ok(c.upper.some((n) => pc(n - q.tonic) === pc(triad[0])), 'upper voices contain the root');
        if (q.degrees[j] === 19) assert.ok(!c.upper.some((n) => pc(n) === pc(c.bass)), 'V⁶ does not double the leading tone');
        if (j) assert.ok(c.upper.reduce((s, n, k) => s + Math.abs(n - q.chords[j - 1].upper[k]), 0) <= 12, 'smooth voice leading');
      });
      seen.add(q.item);
    }
    assert.deepEqual([...seen].sort((a, b) => a - b), [...items].sort((a, b) => a - b));
  }
});

test('the answer is the bass line in any octave and a bass error does not imply a chord choice', () => {
  const q = progressions.build(TONICS.C, 7, [0, 5, 7, 0]);
  assert.equal(progressions.evaluate(q, [36, 53, 67, 48]).ok, true);
  const wrong = progressions.evaluate(q, [48, 53, 65, 48]);
  assert.deepEqual([wrong.ok, wrong.errorPosition, wrong.answer], [false, 2, 5]);
  assert.match(progressions.answerText(q, [48, 53, 65, 48], 'es'), /Acorde 3: tocaste Fa; el bajo era Sol \(V\)/);
  // An error in a chord that is not the featured function is not a confusion of that function.
  assert.equal(progressions.evaluate(q, [48, 55, 67, 48]).answer, 7);
  assert.equal(progressions.evaluate(q, [48, 53, 67]).ok, false);
  assert.match(progressions.describe(q, 'es'), /^I–IV–V–I · Do Fa Sol Do · cadencia perfecta/);
  assert.match(progressions.describe(progressions.build(TONICS.C, 9, [0, 5, 7, 9]), 'en'), /cadencia rota \(V–vi\)/);
  const minor = progressions.build(TONICS.A, 107, [0, 5, 7]);
  assert.match(progressions.describe(minor, 'es'), /^i–iv–V · La Re Mi · semicadencia/);
  assert.equal(progressions.evaluate(minor, [45, 50, 52]).ok, true);
  assert.equal(progressions.evaluate(minor, [45, 50, 51]).answer, 106);
  // Raised leading tone in the minor dominant.
  assert.ok(minor.chords[2].upper.some((n) => pc(n) === pc(TONICS.A - 1)));
});

test('inversions: the answer is the real bass, the cadential 6/4 shares the bass of V and resolves 6–5 and 4–3', () => {
  const q = progressions.build(TONICS.C, 24, [0, 14, 24, 7, 0]);
  assert.match(progressions.describe(q, 'es'), /^I–ii⁶–I⁶₄–V–I · Do Fa Sol Sol Do · cadencia perfecta/);
  assert.equal(progressions.evaluate(q, [48, 53, 55, 55, 48]).ok, true);
  // Playing the root of ii⁶ (Re) instead of its bass (Fa) is wrong.
  const root = progressions.evaluate(q, [48, 50, 55, 55, 48]);
  assert.deepEqual([root.ok, root.errorPosition], [false, 1]);
  assert.match(progressions.answerText(q, [48, 50, 55, 55, 48], 'es'), /Acorde 2: tocaste Re; el bajo era Fa \(ii⁶\)/);
  // I⁶₄ → V: the bass stays, the upper voices Do→Si and Mi→Re move by step and Sol is held.
  const [six4, five] = [q.chords[2], q.chords[3]];
  assert.equal(six4.bass, five.bass);
  assert.deepEqual(six4.upper.map((n, k) => five.upper[k] - n).sort(), [-1, -2, 0].sort());
  const v6 = progressions.build(TONICS.C, 19, [0, 19, 0]);
  assert.match(progressions.describe(v6, 'es'), /^I–V⁶–I · Do Si Do · cadencia imperfecta/);
  assert.equal(progressions.evaluate(v6, [48, 47, 48]).ok, true);
  assert.equal(progressions.evaluate(v6, [48, 43, 48]).answer, 7, 'V in root position instead of V⁶ is a named confusion');
  assert.equal(progressions.itemLabel(12), 'I⁶');
  assert.match(progressions.levelDetail(5), /no es la fundamental/);
  assert.doesNotMatch(progressions.levelDetail(0), /no es la fundamental/);
});

test('a change of mode or key plays the cadence again, and every item has a lesson', () => {
  const session = {}, settings = { keyMode: 'fixed', fixedKey: 'D', keyChangeEvery: 4 };
  const ask = (item) => progressions.newQuestion({ state: { level: item >= 100 ? 4 : 3 }, items: [item], settings, session, rand: rng(1), pick: (l) => l[0] });
  assert.equal(ask(0).keyChanged, true);
  assert.equal(ask(7).keyChanged, false);
  assert.equal(ask(105).keyChanged, true);
  assert.equal(ask(105).tonic, TONICS.D);
  for (const item of progressions.allItems) {
    const lesson = progressions.lessonQuestion(item, settings);
    assert.equal(progressions.evaluate(lesson, lesson.targets).ok, true);
    assert.ok(lesson.degrees.includes(item % 100));
    assert.ok(progressions.lessonText(lesson, 'es').length > 80);
    assert.ok(progressions.itemLabel(item));
    const script = progressions.correctionScript(lesson);
    assert.ok(script.endAt >= Math.max(...script.events.map((e) => e.t)));
  }
  const q = progressions.build(TONICS.C, 0, [0, 7, 0]);
  const withContext = progressions.questionScript(q, { withContext: true });
  assert.equal(withContext.events.length, 4 + 2 * 3);
  assert.ok(withContext.endAt > withContext.events.at(-1).t);
});

test('old progress gains the new exercise and the daily plan can schedule it', () => {
  const old = normalizeProgress({});
  delete old.exercises.progressions;
  const d = normalizeProgress(old);
  assert.equal(d.exercises.progressions.level, 0);
  assert.ok(EXERCISES.progressions);
  assert.notEqual(practiceScope('progressions', { ...d.settings, contextMode: 'always' }), practiceScope('progressions', { ...d.settings, contextMode: 'change' }));
  const start = 1_800_000_000_000, seen = new Set();
  for (let i = 0; i < 7; i++) {
    const now = start + i * 86_400_000;
    for (const block of practicePlan(d, now)) {
      seen.add(block.id);
      d.exercises[block.id].trials.push({ item: EXERCISES[block.id].levels[0].items[0], ok: 1, at: now, scope: block.scope ?? practiceScope(block.id, d.settings, 0) });
    }
  }
  assert.ok(seen.has('progressions'));
});

test('all 396 harmonizations obey the rules between each pair of voices and resolve their actual cadence', () => {
  const bank = new Map();
  for (const [level, { items }] of progressions.levels.entries()) for (const item of items) {
    for (const d of progressions.templatesFor(item, level)) bank.set([item >= 100, ...d].join(','), [item, d]);
  }
  assert.equal(bank.size, 33);
  let paths = 0, links = 0, arrivals = 0;
  for (const [item, degrees] of bank.values()) for (let tonic = 54; tonic < 66; tonic++) {
    const q = progressions.build(tonic, item, degrees);
    const absolute = q.chords.map((c) => [c.bass, ...c.upper]);
    paths++;
    for (const [i, y] of absolute.entries()) {
      assert.ok(y[1] - y[0] >= 3 && y[1] - y[0] <= 24 && y[2] > y[1] && y[3] > y[2]);
      if (!i) continue;
      links++;
      const x = absolute[i - 1], from = degrees[i - 1], to = degrees[i];
      const delta = y.map((n, k) => n - x[k]);
      assert.ok(delta.every((d) => Math.abs(d) <= 7));
      assert.ok(delta.slice(1).reduce((s,n) => s + Math.abs(n), 0) <= 12);
      if (from === 0 && to === 19) assert.equal(delta[0], -1);
      if ((from === 19 || from === 7) && to === 0) {
        const leading = x.findIndex((n) => pc(n - tonic) === 11);
        assert.equal(delta[leading], 1);
      }
      if (from === 24 && to === 7) {
        assert.equal(delta[0], 0);
        assert.deepEqual(delta.slice(1).sort(), [-2,-1,0].sort());
      }
      for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) {
        const prev = pc(x[b] - x[a]);
        if (delta[a] * delta[b] > 0 && [0,7].includes(prev)) assert.notEqual(pc(y[b] - y[a]), prev);
      }
    }
    const perfect = degrees.at(-2) === 7 && degrees.at(-1) === 0;
    assert.equal(progressions.describe(q,'es').includes('cadencia perfecta'), perfect);
    if (perfect) {
      arrivals++;
      assert.equal(pc(absolute.at(-1)[3] - tonic), 0);
      assert.match(progressions.describe({ ...q, phraseEnd:false },'es'), /enlace/);
      q.chords.at(-1).upper[2] += q.minor ? 3 : 4;
      assert.match(progressions.describe(q,'es'), /imperfecta/);
      assert.equal(pc(progressions.build(tonic,item,degrees).chords.at(-1).upper[2] - tonic), 0);
    }
  }
  assert.deepEqual([paths,links,arrivals],[396,1284,204]);
  assert.deepEqual(progressions.build(TONICS.G,19,[0,19,0]).targets,[43,42,43]);
});

test('one trial per phrase, separate bass outcomes by position, no chord diagnosis or spurious response times', async () => {
  const data = normalizeProgress({}), state = data.exercises.progressions;
  const q = progressions.build(60,5,[0,5,7,0]);
  const scope = practiceScope('progressions',data.settings,1);
  const r = progressions.evaluate(q,[60,65,67,62]);
  assert.deepEqual(r.bass,[[0,1],[5,1],[7,1],[0,0]]);
  recordAnswer(state, { ...r, item:q.item, rtMs:400, scope, level:1, variant:q.variant });
  const saved = normalizeProgress(JSON.parse(JSON.stringify(data))).exercises.progressions;
  assert.deepEqual(saved.trials[0].bass, r.bass);
  assert.deepEqual(saved.recent[0].bass, r.bass);
  assert.deepEqual([saved.total,saved.correct],[1,0]);
  assert.deepEqual(saved.confusions,{});
  assert.deepEqual([saved.items[5].n,saved.items[5].ok,saved.items[0].n,saved.items[0].ok],[1,1,1,0]);
  assert.deepEqual(saved.items[5].rt,[]);
  assert.equal(saved.contexts[scope].items[5].repairDue,0);
  assert.ok(saved.contexts[scope].items[0].repairDue > 0);
  assert.equal(masteryStatus(saved,[0,5,7],scope).mastered,false);
  const keys = (q) => materialKeys('progressions',q,scope,false,webcrypto);
  assert.deepEqual(await keys(q),await keys({...q,item:7}));
  for (let i=0;i<20;i++) recordAnswer(saved, { ...progressions.evaluate(q,q.targets), item:q.item, scope });
  assert.equal(masteryStatus(saved,[0,5,7],scope).mastered,true);
});

test('insertions and omissions preserve certain bass results and abstain on indistinguishable positions', () => {
  const q = progressions.build(60,5,[0,5,24,7,0]);
  const other = progressions.build(60,14,[0,14,24,7,0]);
  assert.ok(progressions.evaluate(q,other.targets).ok && progressions.evaluate(other,q.targets).ok);
  const omission = progressions.evaluate(q,[48,41,43,48]);
  assert.deepEqual(omission.bass,[[0,1],[5,1],[24,null],[7,null],[0,1]]);
  assert.equal(omission.ok,false);
  assert.equal(omission.errorPosition,-1);
  assert.deepEqual(itemResults(omission),[[0,1],[5,1]]);
  const inserted = progressions.evaluate(q,[60,62,65,67,67,60]);
  assert.equal(inserted.ok,false);
  assert.ok(inserted.bass.every(([,r]) => r === 1));
  assert.equal(inserted.errorPosition,-1);
  const cleanOmission = progressions.evaluate(q,[60,67,67,60]);
  assert.deepEqual(cleanOmission.bass,[[0,1],[5,0],[24,1],[7,1],[0,1]]);
  assert.match(progressions.answerText(q,[60,67,67,60],'es'),/Falta el bajo del acorde 2/);
});

test('contrast workshop isolates a single voice in both orders, all keys and two registers', () => {
  const cases = new Set();
  for (let i=0;i<24;i++) for (const reverse of [true,false]) {
    const pair = contrastPair(i,reverse), [q,r] = pair.examples;
    cases.add([q.key,pair.voice,q.item].join(':'));
    if (!i) assert.deepEqual(q.targets,[48,41,43,43,48]);
    assert.deepEqual(q.targets,r.targets);
    assert.ok(progressions.evaluate(q,r.targets).ok && progressions.evaluate(r,q.targets).ok);
    assert.equal(pair.matchesPitch(pair.targets[0]),false);
    assert.equal(pair.matchesPitch(pair.targets[1]+12),true);
    assert.equal(pair.matchesChord(q.item),false);
    assert.equal(pair.matchesChord(r.item),true);
    const a=contrastScript(pair,0), b=contrastScript(pair,1);
    const changed = [];
    a.forEach((event,j) => event.notes.forEach((n,k) => {
      if (n !== b[j].notes[k]) changed.push([j,k]);
    }));
    assert.deepEqual(changed,[[1,pair.voice + 1]]);
    assert.equal(b[1].notes[pair.voice+1]-a[1].notes[pair.voice+1],reverse ? -2 : 2);
    a[1].notes[pair.voice + 1] = b[1].notes[pair.voice + 1];
    assert.deepEqual(a,b);
    assert.deepEqual(contrastScript(pair,0,'voice')[0].notes,[pair.targets[0]]);
    assert.deepEqual(contrastScript(pair,1,'short')[0].notes,b[1].notes);
  }
  assert.equal(cases.size,48);
});

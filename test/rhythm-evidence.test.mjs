import test from 'node:test';
import assert from 'node:assert/strict';
import { rhythmPiece, pieceVariant } from '../public/js/pieces.js';
import { scorePerformance } from '../public/js/performance.js';
import { rhythm } from '../public/js/musical.js';
import { normalizeProgress } from '../public/js/model.js';
import { masteryStatus, recordAnswer } from '../public/js/progress.js';
import { PHRASE_RULE } from '../public/js/piece-session.js';
import { rhythmEvidence, rhythmGoals, rhythmOpportunities, rhythmReadiness } from '../public/js/rhythm-evidence.js';

const scope = 'rhythm|read|80|level:5';
const status = (state) => masteryStatus(state, [6,7,8], scope, PHRASE_RULE);
function play(c, extra = [], bpm = 80, omit = []) {
  const taps = c.perf.map((p) => p.beat).filter((b) => !omit.includes(b)).concat(extra).sort((a,b) => a-b)
    .map((b) => ({ t: b*60000/bpm, midi: 60 }));
  const r = scorePerformance(c.perf, taps, { wildcard:true, bpm });
  return { r, ...rhythmEvidence(c, r) };
}
function lesson(reattack, seeds = [1,2,3,4]) {
  const progress = normalizeProgress({});
  const state = progress.exercises.rhythm;
  state.level = 5;
  for (const seed of seeds) {
    for (const item of [6,7,8]) {
      const c = rhythmPiece(item, seed).compiled;
      const tied = c.staves[0].events.filter((e) => e.notes.some((n) => n.tieIn));
      const { r, summary } = play(c, reattack ? tied.map((e) => e.beat) : []);
      recordAnswer(state, { item, ok:r.pass, scope, variant:pieceVariant('rhythm',seed),
        score: { mode:'tempo', bpm:80, pass:r.pass, evidence:1, features:summary } });
    }
  }
  return normalizeProgress(JSON.parse(JSON.stringify(progress))).exercises.rhythm;
}

test('the 11/12 approval counterexample preserves performance but never teaches reattacking a tie', () => {
  const state = lesson(true,[6,15,3,4]);
  assert.equal(state.correct, 11);
  const all = lesson(true);
  assert.equal(all.correct,12);
  assert.equal(status(all).mastered,false);
  const tie = state.trials.map((t) => t.score.features.tie).filter(Boolean);
  assert.equal(tie.length, 3);
  assert.equal(tie.reduce((n,t) => n+t.wrong, 0), 4);
  const ms = status(state);
  assert.equal(ms.mastered, false);
  assert.equal(ms.features.find((g) => g.kind === 'tie').successes, 0);
  assert.ok(ms.progress < 1);
  const good = lesson(false);
  assert.equal(status(good).mastered, true);
  good.trials.forEach((t) => { delete t.score.features; });
  assert.equal(status(good).mastered, false);
  assert.equal(status(good).answered, 12);
});

test('first spurious onset at a rest, tied continuation or between sixteenths never earns credit', () => {
  for (const [item,feature,total] of [[6,'restQuarter',1000],[7,'restEighth',1000],[8,'tie',631],[9,'sixteenths',1000]]) {
    let count = 0, global = 0;
    for (let seed=1; seed<=1000; seed++) {
      const c = rhythmPiece(item, seed).compiled;
      const ops = rhythmOpportunities(c).filter((op) => op.kind === feature);
      if (!ops.length) continue;
      count++;
      const bpm = [40,80,120,160][seed%4];
      assert.equal(play(c,[],bpm).summary[feature].ok, ops.length);
      const bad = play(c,[ops[0].beat + (item === 9 ? 0.125 : 0)],bpm);
      assert.equal(bad.summary[feature].wrong, 1, `${item}/${seed}`);
      if (bad.r.pass) global++;
    }
    assert.equal(count, total);
    if (item === 8) assert.equal(global,631);
  }
});

test('a rest needs a re-entry, ambiguity gives no credit and a tied syncopation suggests just one repair', () => {
  const c = rhythmPiece(8,3).compiled;
  const { beat } = rhythmOpportunities(c).find((o) => o.kind === 'tie');
  const next = c.perf.find((p) => p.beat > beat);
  const wrong = play(c,[beat]);
  assert.equal(wrong.first.kind,'tie');
  assert.match(wrong.action,/sin volver a atacar/);
  assert.equal(play(c,[beat,beat+0.03]).summary.tie.unknown,1);
  assert.equal(play(c,[],80,[next.beat]).summary.tie.unknown,1);
  const rest = rhythmPiece(7,1).compiled;
  const op = rhythmOpportunities(rest)[0];
  assert.equal(play(rest,[],80,[op.end]).summary.restEighth.wrong,1);
  const cut = rest.perf.filter((p) => p.beat >= op.end).map((p) => p.beat);
  const uncertain = play(rest,[],80,cut).summary.restEighth;
  assert.equal(uncertain.ok, 0);
  assert.equal(uncertain.wrong, 0);
});

test('only independent, evaluable opportunities count, with three successes and two patterns', () => {
  const trial = (pattern, ok=1, wrong=0, unknown=0) => ({ score:{ mode:'tempo', features:{ pattern, tie:{ok,wrong,unknown} } } });
  const a = trial('1'), b = trial('2'), x = trial('3',0,1), u = trial('4',1,0,1);
  const ready = (...ts) => rhythmReadiness(ts,['tie'])[0].ready;
  assert.deepEqual(rhythmGoals([6,7]),['restQuarter','restEighth']);
  assert.ok(!ready(a,a,a,a));
  assert.ok(!ready(a,b,u,{ ...a, assisted:true }));
  assert.ok(ready(a,a,b,x,u));
  assert.ok(!ready(a,a,b,x,x));
});

test('a fresh draw can target an unobserved skill while the seed of a scheduled check stays intact', () => {
  const state = lesson(true);
  const draws = [6,3].map((n) => (n-0.5)/2**31);
  const ctx = { state, scope, session:{}, settings:{rhythmBpm:80}, items:[6,7,8], pick:()=>8, rand:()=>draws.shift() };
  const q = rhythm.newQuestion(ctx);
  assert.equal(q.seed,3);
  assert.ok(rhythmOpportunities(q.compiled).some((o) => o.kind === 'tie'));
  const delayed = rhythm.newQuestion({...ctx, now:Date.now()+86400000});
  assert.equal(delayed.delayed,true);
  assert.equal(delayed.seed,1);
});

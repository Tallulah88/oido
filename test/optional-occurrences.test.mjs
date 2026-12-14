import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pieceSVG } from '../public/js/score.js';
import { StudyFollower, scorePerformance } from '../public/js/performance.js';
import { barExtract, expectedNames, songTiming } from '../public/js/piece-session.js';
import { validateSong, songMaterial } from '../public/js/songs.js';

const material = (rh, settings = {}, music = {}) => songMaterial(validateSong({
  format:3, title:'Ensayo', key:'C', time:[4,4], bpm:60, level:1, rh, ...music,
}),settings);
const perform = (compiled, pairs, guided = false) => scorePerformance(compiled.perf,
  pairs.map(([beat,midi]) => ({ t:173 + 1000*beat, midi })), { bpm:60, shortExcerpt:true, ...songTiming(compiled,guided) });
function study(c, pairs) {
  const follower = new StudyFollower(c.perf,{ holdChord:true });
  for (const [,midi] of pairs) follower.press(midi);
  assert.ok(follower.done);
  assert.equal(follower.firstTry,1);
}
function perfect(c, pairs) {
  study(c,pairs);
  for (const guided of [false,true]) {
    const result = perform(c,pairs,guided);
    assert.deepEqual(result.extras,[]);
    assert.equal(result.pitchScore,1);
    assert.equal(result.missed,0);
    assert.ok(result.pass, JSON.stringify(result.events));
  }
}

test('repeated optional pitches neither mask an obligation nor grant an unlimited number of attempts', () => {
  const c = material('(C4)q C4q D4q E4q').compiled;
  const minimal = [[1,60],[2,62],[3,64]];
  perfect(c,minimal);
  perfect(c,[[0,60],...minimal]);
  assert.ok(perform(c,[[0,60],[2,62],[3,64]]).pitchScore < 1);
  assert.equal(perform(c,[[0,60],[0.2,60],...minimal]).extras.length,1);
  assert.equal(perform(c,[[0,61],...minimal]).extras.length,1);
  const follower = new StudyFollower(c.perf);
  assert.equal(follower.press(60).type, 'advance');
  assert.equal(follower.press(60).type, 'partial');
  assert.equal(follower.got.size,0);
  assert.equal(follower.press(60).type, 'wrong');
  const many = material('(C4)q (C4)q C4q D4q').compiled;
  assert.deepEqual(many.perf[0].before.map((s) => s.beat), [0,1]);
  perfect(many,[[0,60],[1,60],[2,60],[3,62]]);
  perfect(many,[[2,60],[3,62]]);
  const tied = material('(C4)q~ C4q C4q D4q').compiled;
  perfect(tied,[[0,60],[2,60],[3,62]]);
  perfect(tied,[[2,60],[3,62]]);
});

test('a trailing optional attack has its own time and cannot excuse a late extra or be demanded in study', () => {
  for (const [rh,last] of [['C4q D4q E4q (G4)q',67],['C4q D4q E4q (E4)q',64]]) {
    const c = material(rh).compiled;
    const minimal = [[0,60],[1,62],[2,64]];
    assert.equal(c.perf.at(-1).after[0].beat,3);
    perfect(c,minimal);
    perfect(c,[...minimal,[3,last]]);
    assert.equal(perform(c,[...minimal,[4,last]]).extras.length,1);
    assert.equal(perform(c,[...minimal,[3,last],[3.3,last]]).extras.length,1);
    const forced = material(rh,{ songOptional:'required' }).compiled;
    assert.equal(forced.perf.length,4);
    assert.ok(perform(forced,minimal).pitchScore < 1);
  }
});

test('one projection drives chord labels, simultaneous unisons and optional hand selection', () => {
  const c = material('[(C4) E4]q F4q D4q C4q').compiled;
  assert.deepEqual(expectedNames(c,c.perf[0]),['Mi4']);
  assert.match(pieceSVG(c),/optional-note/);
  const rest = [[1,65],[2,62],[3,60]];
  for (const chord of [[[0,64]],[[0,60],[0,64]],[[0,64],[0,60]]]) perfect(c,[...chord,...rest]);
  const f = new StudyFollower(c.perf,{holdChord:true});
  f.press(60);
  assert.equal(f.got.size,0);
  assert.equal(f.i,0);
  assert.ok(perform(c,[[0,60],...rest]).pitchScore < 1);
  const twin = material('C4q D4q E4q F4q', {}, { rh2:'(C4)q rh.' }).compiled;
  assert.equal(twin.perf[0].optional, undefined);
  perfect(twin,[[0,60],[1,62],[2,64],[3,65]]);
  const hands = { lh:'(C3)w' };
  const free = material('C4w',{songHand:'both'},hands);
  perfect(free.compiled,[[0,60]]);
  perfect(free.compiled,[[0,48],[0,60]]);
  const both = material('C4w',{songHand:'both',songOptional:'required'},hands);
  assert.deepEqual(both.hands,['right','left']);
  assert.equal(both.hand,'both');
  assert.deepEqual(both.compiled.perf[0].notes,[48,60]);
  assert.ok(perform(both.compiled,[[0,60]]).pitchScore < 1);
});

test('an optional occurrence is rebuilt at its performed position in repeats, excerpts and transport', () => {
  const m = material('(C4)q C4q D4q E4q',{ songTranspose:2 },{repeats:[{from:1,to:1,times:2,explicitStart:true}]});
  const c = m.compiled;
  assert.deepEqual(c.perf.flatMap((e) => (e.before ?? []).map((s) => [s.beat,s.notes[0]])),[[0,62],[4,62]]);
  const cut = barExtract(c,1,1);
  perfect(cut,[[0,62],[1,62],[2,64],[3,66]]);
  perfect(cut,[[1,62],[2,64],[3,66]]);
});

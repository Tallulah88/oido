import test from 'node:test';
import assert from 'node:assert/strict';
import {pieceScript} from '../public/js/score.js';
import {songMaterial,validateSong} from '../public/js/songs.js';
import {chordWindow,scorePerformance,StudyFollower} from '../public/js/performance.js';
import {pieceFeedback,songTiming} from '../public/js/piece-session.js';

function score(rh, fields = {}) {
  const song = validateSong({format:3, key:'C', time:[4,4], title:'Gesto', level:1, bpm:60, rh,...fields});
  return songMaterial(song,{}).compiled;
}
const assess = (c, played, bpm=60) => scorePerformance(c.perf,played,
  {bpm,shortExcerpt:true,pace:songTiming(c,true).pace,guided:true});
const hits = arr => arr.map(([t,midi]) => ({t,midi}));
const model = (c,bpm,requiredOnly=false) => pieceScript(c,bpm,{trackScore:true,rollArpeggios:true,requiredOnly})
  .flatMap(e => e.notes.map(midi => ({t:1000*e.t,midi})));

test('a roll is anchored on the first strike, and pitch is distinct from direction or spread', () => {
  for (const mark of ['','!','!up','!down']) for (const space of [0,5,100,110]) for (const reverse of [true,false]) {
    const c = score(`[C4 E4 G4]q${mark} D4q E4q F4q`);
    const order = reverse ? [67,64,60] : [60,64,67];
    const played = hits([...order.map((n,k) => [k*space,n]), [1000,62],[2000,64],[3000,65]]);
    const r = assess(c,played);
    assert.equal(r.pitchScore,1);
    assert.equal(r.extras.length,0);
    assert.equal(r.pass,true);
    const g = r.events[0].gestures[0], detail = pieceFeedback(r,{compiled:c,bpm:60}).featureDetails.join(' ');
    assert.equal(g.spread,2*space);
    if (!mark) {
      assert.equal(g.extended,space>=100);
      assert.equal(/extendido/.test(detail),space>=100);
    } else {
      assert.equal(r.events[0].attackTime,0);
      assert.equal(g.direction,space<12 ? 'uncertain' : reverse ? 'down':'up');
      assert.equal(/sentido diferente/.test(detail),space>=12 && mark === (reverse ? '!up':'!down'));
    }
    const foreign = assess(c,played.concat({t:100,midi:66}));
    assert.ok(foreign.pitchScore<1);
  }
  assert.equal(chordWindow(1000),450);
  assert.equal(chordWindow(500),375);
  assert.equal(chordWindow(500,100),70);
});

test('one joint roll keeps register, physical unisons and direction across two staves', () => {
  const c = score('[C4 E4 G4]q D4q E4q F4q',{lh:'[C3 G3 C4]q rh.',jointArpeggios:[{bar:1,beat:1,direction:'down'}]});
  const r = assess(c,hits([[0,67],[70,64],[140,60],[210,55],[280,48],[1000,62],[2000,64],[3000,65]]));
  assert.equal(r.pitchScore,1);
  const [g] = r.events[0].gestures;
  assert.equal(g.joint,true);
  assert.equal(g.direction,'down');
  assert.equal(g.spread,280);
});

test('a spread never consumes the only next obligation, a repeated key or a distant key', () => {
  const c = score('[C4 E4 G4]q! G4q E4q F4q');
  for (const when of [220,800,1000]) {
    const r=assess(c,hits([[0,60],[110,64],[when,67],[2000,64],[3000,65]]));
    assert.deepEqual(r.events[1].played,[67]);
    assert.ok(r.pitchScore<1);
  }
  const extended = hits([[0,60],[110,64],[220,67],[1000,67],[2000,64],[3000,65]]);
  assert.equal(assess(c,extended).pitchScore,1);
  assert.ok(assess(c,extended.concat({t:240,midi:67})).pitchScore<1);
});

test('only the finite ornament at its written occurrence is allowed, including slow and fast two-hand models', () => {
  for (const kind of ['g','m','p']) for (const bpm of [60,120,240]) {
    const c = score(`C4q@${kind}B3 D4q E4q F4q`,{lh:'C3w'});
    const played = model(c,bpm);
    for (const detailed of [true,false]) {
      const r=assess(c,detailed ? played : model(c,bpm,true),bpm);
      assert.equal(r.extras.length,0);
      assert.equal(r.pitchScore,1);
      assert.equal(r.rhythmScore,1);
      assert.equal(!!r.events[0].ornament,detailed);
      assert.equal(r.events[0].attackTime,0);
    }
    for (const extra of [{t:47000/bpm,midi:59},{t:125000/bpm,midi:59},{t:27000/bpm,midi:66}]) {
      assert.ok(assess(c,played.concat(extra),bpm).pitchScore<1);
    }
  }
  const c = score('C4q@gB3 D4q E4q F4q');
  const late = hits([[0,59],[780,60],[1000,62],[2000,64],[3000,65]]);
  assert.ok(assess(c,late).pitchScore<1);
  const shifted = hits([[0,60],[1000,62],[2000,59],[2333,64],[3000,65]]);
  assert.ok(assess(c,shifted).pitchScore<1);
});

test('study follows the principal and only one optional departure and return', () => {
  for (const kind of ['g','m','p']) {
    const c = score(`C4q@${kind}B3 D4q E4q F4q`);
    const f = new StudyFollower(c.perf,{holdChord:true});
    for (const note of model(c,60)) {
      assert.notEqual(f.press(note.midi).type,'wrong');
      f.release(note.midi);
    }
    assert.equal(f.firstTry,1);
    const wrong = new StudyFollower(c.perf,{holdChord:true});
    assert.equal(wrong.press(63).type,'wrong');
  }
});

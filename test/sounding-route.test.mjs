import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pieceScript, heldBeat, barLabel } from '../public/js/score.js';
import { songMaterial, validateSong, songRoute, songVariant } from '../public/js/songs.js';
import { normalizeProgress } from '../public/js/model.js';
import { barExtract, expectedNames, pieceQuestionScript, songTiming, tieProgressEvents } from '../public/js/piece-session.js';
import { StudyFollower, scorePerformance } from '../public/js/performance.js';
import { schedule, validateEvents } from '../public/js/midi-events.js';

const make = (music, settings = {}) => songMaterial(validateSong({
  format:3, title:'Ensayo', key:'C', time:[4,4], bpm:60, level:1, rh:'C4q D4q E4q G4q', ...music,
}),settings);
const near = (x,y) => assert.ok(Math.abs(x-y)<1e-8,`${x} ≠ ${y}`);
const script = (m, options={}) => pieceQuestionScript({ compiled:m.compiled, bpm:m.bpm, mode:'tempo', song:true,
  visualOnly:true, accomp:m.accomp },{model:true,...options});

test('one key from two voices or hands, no accompaniment echo, independent velocities and later retriggers', () => {
  const {compiled:c}=make({rh2:'C4h rh'});
  const events=pieceScript(c,60);
  assert.equal(events.length,4);
  assert.equal(c.perf[0].refs.length,2);
  assert.deepEqual(expectedNames(c,c.perf[0]),['Do4']);
  near(events[0].dur,1.84);
  assert.equal(schedule(events)[0].bytes.length,3);
  const twoHands={rh:'C4q D4q C4q G4q',lh:'C4h%accent C3h'};
  const m=make(twoHands,{songHand:'right',songMode:'tempo',songAccomp:true});
  const all=pieceScript(m.model,60);
  near(all[0].vel,0.72*1.17);
  assert.deepEqual(all.filter((e)=>e.notes[0]===60).map((e)=>e.t),[0,2]);
  const along=pieceQuestionScript({compiled:m.compiled,mode:'tempo',bpm:60,visualOnly:true,accomp:m.accomp});
  assert.deepEqual(along.events.slice(4).map((e)=>[e.t,e.notes[0]]),[[6,48]]);
  const overlap=pieceScript(make({rh:'C4h C4h',rh2:'C4w'}).compiled,60);
  assert.deepEqual(overlap.map(e=>e.t),[0,2]);
  const messages=schedule(overlap);
  assert.deepEqual(messages.map(x=>[x.ms,x.bytes[0]>>4]),[[0,9],[2000,9],[3840,8]]);
});

test('articulation precedes a strictly causal damper, through tempo change, transpose, ties and nested cuts', () => {
  const pedal=(down,up,bar=1)=>[{start:{bar,beat:down},end:{bar,beat:up}}];
  const rh='C4q%staccato D4q E4q F4q';
  for (const [down,up,expected] of [[1.75,4,0.55],[1,1.9,0.9],[1.55,3,0.55],[1,1.4,0.55]]) {
    const m=make({rh,pedal:pedal(down,up)},{songTranspose:2});
    const note=pieceScript(m.compiled,60)[0];
    assert.deepEqual(note.notes,[62]); near(note.dur,expected);
  }
  const timed=make({rh:`G4w | ${rh} | C4w`,tempoChanges:[{bar:2,beat:1.5,bpm:120}],pedal:pedal(1.25,1.9,2)});
  const cut=barExtract(barExtract(timed.compiled,1,2),0);
  near(pieceScript(cut,60)[0].dur,heldBeat(cut,0.9));
  const tied=make({rh:'C4q~%staccato C4q E4q F4q',rh2:'C4h~ C4h'});
  const notes=pieceScript(tied.compiled,60,{trackScore:true});
  near(notes[0].dur,4);
  assert.equal(tieProgressEvents(notes).filter(e=>e.state==='sounding').length,4);
  assert.equal(new Set(notes[0].tieProgress.segments.map((x)=>x.chain)).size,2);
  const entry=barExtract(make({rh:'C4w~ | C4w~ | C4w'}).compiled,1,2,{restartTies:true});
  assert.ok(entry.restartedTies);
  assert.equal(pieceScript(entry,60).length,1);
});

test('a reduced model states exactly the required attacks and it passes both modes without ornaments or extras', () => {
  for (const songOptional of ['free','required']) {
    const m=make({rh:'C4q@mD4 (D4)q [E4 G4]q!up C4q',lh:'C3w'}, {songHand:'right',songOptional});
    const only=script(m,{requiredOnly:true}), performed=only.demonstration.notes;
    validateEvents(only.events);
    assert.deepEqual(performed.map((e)=>[e.t-4,e.notes[0]]),
      m.compiled.perf.flatMap((p)=>p.notes.map((key)=>[p.beat,key])));
    assert.deepEqual(only.events.slice(4).map(e=>e.notes[0]),performed.map(e=>e.notes[0]));
    assert.ok(script(m).events.length>only.events.length);
    const follower=new StudyFollower(m.compiled.perf,{holdChord:true});
    const played=performed.map((event)=>({t:(event.t-4)*1000,midi:event.notes[0]}));
    for (const {midi} of played) follower.press(midi);
    assert.ok(follower.done); assert.equal(follower.firstTry,1);
    const score=scorePerformance(m.compiled.perf,played,{bpm:60,shortExcerpt:true,...songTiming(m.compiled,false)});
    assert.ok(score.pass); assert.equal(score.missed,0); assert.deepEqual(score.extras,[]);
  }
});

test('the written and expanded models follow the chosen route and the second visit survives a nested cut', () => {
  const music={rh:'C4q D4q E4q F4q | G4q A4q B4q C5q | C4w',repeats:[{from:1,to:2,times:2,explicitStart:true}],
    sections:[{name:'Tema',from:1,to:2},{name:'Fin',from:3,to:3}]};
  const once=make(music,{songRepeats:'written'}), twice=make(music,{songRepeats:'expand'});
  for (const [m,count] of [[once,9],[twice,17]]) {
    assert.equal(m.compiled.perf.length,count);
    assert.equal(script(m).demonstration.notes.length,count);
    assert.equal(script(m,{requiredOnly:true}).demonstration.notes.length,count);
    assert.equal(script(m,{followForm:true}).demonstration.notes.length,17);
  }
  assert.deepEqual(twice.sections.map((s)=>s.id),['all','0','0v2','0a','1']);
  const selected=normalizeProgress({settings:{songSection:'0v2'}}).settings;
  const visit=make(music,selected);
  assert.equal(visit.section.id,'0v2');
  const section=barExtract(visit.compiled,1);
  assert.equal(barLabel(section,0),'2 (2.ª vez)');
  const route=songRoute(visit,section);
  assert.ok(Object.isFrozen(route.bars[0]));
  assert.deepEqual(route.bars,[{position:3,source:1,printed:2,visit:2,total:2,back:null}]);
  assert.notEqual(songVariant(visit),songVariant(make(music,{songSection:'0'})));
  assert.equal(make(music,{songSection:'0a'}).compiled.perf.length,16);
  assert.ok(make(music,{...selected,songRepeats:'written'}).selectionUnavailable);
});

test('automatic section 100 survives restore without silently selecting the entire song', () => {
  const music={rh:Array(809).fill('C4w').join(' | ')};
  const s=normalizeProgress({settings:{songSection:'100'}}).settings;
  const chosen=make(music,s);
  assert.equal(chosen.section.id,'100');
  assert.equal(chosen.section.to,808);
  assert.ok(chosen.compiled.bars<11);
  assert.ok(make(music,{songSection:'101'}).selectionUnavailable);
});

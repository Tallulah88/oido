import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProgress,normalizeProgressBackup } from '../public/js/model.js';
import { normalizePassages,observePassage,passageExercise,passageTake,passageSuggestion,linkOutcome } from '../public/js/passages.js';
import { progressText } from '../public/js/progress-format.js';
import { scorePerformance } from '../public/js/performance.js';
import { songMaterial,validateSong } from '../public/js/songs.js';
import { webcrypto } from 'node:crypto';
import { materialKeys } from '../public/js/learning-evidence.js';
import { practiceScope } from '../public/js/practice.js';

const start = Date.UTC(2026,1,1,14);
function trace(id, day, extra = {}) {
  return {id:`attempt-${id}`,session:`session-${day}`,at:start+day*86400000+id*60000,day:`2026-02-0${day+1}`,
    material:'a'.repeat(32),contract:'b'.repeat(32),gap:null,help:0,...extra};
}
const take = {mode:'tempo',scored:true};
const q = (trace) => ({song:true,trace});
function result(wrong=[],count=16) {
  return {tolerance:0.2,extras:[], events:Array.from({length:count},(_,i) => ({
    i,bar:Math.floor(i/4),inBar:i%4,attackTime:i*500,status:wrong.includes(i)?'wrong':'ok',expected:[60+i%7]
  }))};
}
const info = (d) => passageSuggestion(d.passages.at(-1).takes);

test('one problem per arrival, multi-day evidence, whole contextual returns and recovery', () => {
  const d=normalizeProgress({});
  let suggestion;
  for (let i=0;i<4;i++) suggestion = observePassage(d,q(trace(i,Math.floor(i/2))),take,result(i===1 ? []:[4]));
  assert.equal(suggestion.recurring,true);
  assert.deepEqual([suggestion.index,suggestion.count,suggestion.opportunities,suggestion.sessions],[4,3,4,2]);
  assert.deepEqual(normalizeProgressBackup(JSON.parse(progressText(d))).passages,d.passages);
  const c={perf:result().events.map(e=>({...e,notes:e.expected}))};
  const action = passageExercise(c,suggestion);
  assert.equal(action.from,0); assert.equal(action.to,1); assert.equal(action.arrival.i,4);
  assert.equal(action.rhythm,false);
  assert.ok(passageExercise(c,{...suggestion,code:'time'}).rhythm);
  const copy=structuredClone(d.passages);
  for(const [a,b] of [[{assisted:true},{}],[{recorded:true},{}],[{},{scored:false}],[{},{mode:'study'}],
      [{},{interrupted:true}],[{},{timing:{advisory:true}}],[{},{inputLost:'disconnect'}]]) {
    assert.equal(observePassage(d,{...q(trace(4,1)),...a},{...take,...b},result()),null);
  }
  assert.deepEqual(d.passages,copy);
  observePassage(d,q(trace(5,1)),take,result());
  observePassage(d,q(trace(6,1)),take,result());
  assert.equal(info(d).index,4); // immediate repetition alone cannot retire the recommendation
  observePassage(d,q(trace(7,2,{kind:'delayed',gap:86400000})),take,result());
  assert.equal(info(d),null);
  assert.equal(d.passages[0].takes.length,7);
});

test('one date, isolated incidents, a different contract and an unplayed tail are not evidence of recurring difficulty', () => {
  const d={};
  for(let i=0;i<8;i++) observePassage(d,q(trace(i,0,{session:`s${i}`})),take,result(i===0 ? [4,10]:[4]));
  assert.equal(info(d),null);
  observePassage(d,q(trace(9,1,{contract:'c'.repeat(32)})),take,result([4]));
  observePassage(d,q(trace(10,2,{material:'d'.repeat(32)})),take,result([4]));
  assert.equal(d.passages.length,3);
  assert.equal(info(d),null);
  const r=result([4,5,6]);
  for (const e of r.events.slice(10)) {e.status='missed';delete e.attackTime;}
  const stored=passageTake(r,trace(0,0));
  assert.equal(stored.to,9);
  assert.deepEqual(stored.issues,[[4,'pitch'],[5,'?'],[6,'?'],[7,'?'],[8,'?']]);
  assert.equal(passageTake(result([],1),trace(0,0)),null);
  const repeated=result();
  repeated.events[4].status='missed';delete repeated.events[4].attackTime;
  repeated.events[4].expected=repeated.events[5].expected;
  assert.equal(passageTake(repeated,trace(0,0)).issues[0][1],'?');
});

test('a scored error is only a local invitation on day one, with stable identity per ordered visit', async () => {
  const song=validateSong({format:3,level:1,bpm:120,title:'Visitas',key:'C',time:[4,4],
    rh:'C4q D4q E4q F4q | G4q A4q B4q C5q',repeats:[{from:1,to:2,times:2,explicitStart:true}],
    sections:[{from:1,to:2,name:'Parte'}]});
  const m=songMaterial(song,{songMode:'tempo',songRepeats:'expand'}), c=m.compiled;
  const r=scorePerformance(c.perf,c.perf.map((e,i)=>({t:e.beat*500,midi:e.notes[0]+(i===12 ? 2:0)})),{bpm:120,shortExcerpt:true});
  const d={}, t=trace(1,0);
  assert.deepEqual(observePassage(d,q(t),take,r),{index:12,code:'pitch',recurring:false});
  assert.equal(observePassage(d,q(t),take,r),null);
  assert.equal(passageExercise(c,{index:12,code:'pitch'}).arrival.bar,3);
  const keys=async section=>materialKeys('songs',{song:true,material:songMaterial(song,{songSection:section,songRepeats:'expand'})},'scope',false,webcrypto);
  assert.notEqual((await keys('0')).material,(await keys('0v2')).material);
  const base=normalizeProgress({}).settings;
  assert.notEqual(practiceScope('songs',{...base,songMode:'tempo'}),practiceScope('songs',{...base,songMode:'tempo',songClick:false}));
});

test('bounded ASCII storage keeps no raw performance and never turns a damaged exception into a clean link', () => {
  const d={};
  const dense=result([],1200);
  for(const e of dense.events) if(e.i%2) e.status='wrong';
  const compact = passageTake(dense,trace(0,0));
  assert.equal(compact.incomplete,true);
  for (let k=0;k<8;k++) for (let i=0;i<11;i++) {
    observePassage(d,q(trace(100*k+i,0,{material:String(k).repeat(32)})),take,result([2,10]));
  }
  assert.equal(d.passages.length,6);
  assert.ok(d.passages.every(c=>c.takes.length===8));
  const saved = JSON.stringify(d.passages);
  assert.ok(Buffer.byteLength(saved) < 96*1024);
  assert.doesNotMatch(saved,/attackTime|midi|played|expected/);
  d.passages[0].takes[0].issues.push([0,'pitch']);
  assert.equal(normalizePassages(d.passages)[0].takes[0].incomplete,true);
});

test('a later report targets today’s arrival while the plan retains a past difficulty for delayed retrieval', () => {
  const d={};
  for (let i=0;i<3;i++) observePassage(d,q(trace(i,i)),take,result([4]));
  assert.equal(info(d).index,4);
  assert.equal(observePassage(d,q(trace(3,2)),take,result()),null);
  assert.equal(info(d).index,4);
  const local=observePassage(d,q(trace(4,2)),take,result([8]));
  assert.equal(local.index,8);
  assert.equal(local.recurring,false);
  const both=observePassage(d,q(trace(5,2)),take,result([4,8]));
  assert.equal(both.index,4);
  assert.equal(both.recurring,true);
});

test('an unrepaired error takes priority over a recently clean link, even when it happened less often',()=>{
  const d={};
  for(let i=0;i<4;i++) observePassage(d,q(trace(i,i)),take,result(i===3?[9]:i===2?[4,9]:[4]));
  assert.equal(info(d).index,9);
  observePassage(d,q(trace(4,3)),take,result());
  assert.equal(info(d).cleanAt,trace(4,3).at);
});

test('a later unassisted check reports only the target arrival and abstains for weak evidence',()=>{
  const target=trace(6,2,{gap:86400000}), key=target.material+':'+target.contract;
  const a={...q(target),linkSpaced:true,linkCheck:{key,index:4}};
  const outcome=(events,patch={})=>{
    const d={}, current={...a,...patch};
    observePassage(d,current,take,events);
    return linkOutcome(d,current);
  };
  assert.equal(outcome(result([10])),'clear'); // an unrelated mistake is not charged to the arrival
  assert.equal(outcome(result([4])),'error');
  assert.equal(outcome(result([3])),'unknown'); // unreliable after a pitch error
  assert.equal(outcome(result([],3)),'unknown');
  assert.equal(outcome(result(),{assisted:true}),'help');
  assert.equal(outcome(result(),{trace:{...target,help:1}}),'help');
  assert.equal(outcome(result(),{linkSpaced:false}),'unknown');
  assert.equal(outcome(result(),{linkCheck:{key:'other',index:4}}),null);
  const other={passages:[{key,takes:[{id:'yesterday',from:1,to:6,issues:[],delayed:true}]}]};
  assert.equal(linkOutcome(other,a),'unknown');
});

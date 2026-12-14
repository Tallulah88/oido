import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProgress,normalizeProgressBackup } from '../public/js/model.js';
import { comparablePath, placementBasis, estimatedSeconds, planBudget, practicePlan, practiceScope, selectedRepertoire, remainingPlan,
  activeSeconds, activity, GOALS } from '../public/js/practice.js';
import { recordAnswer,recordExposure } from '../public/js/progress.js';
import { EXERCISES } from '../public/js/exercises.js';
import { songVariant, songMaterial, currentSong } from '../public/js/songs.js';
import { motiveProduction } from '../public/js/ear-production.js';
import { taskFor } from '../public/js/workshop-catalog.js';
import { localDay, prepareCheck, RETRIEVAL_GAP } from '../public/js/learning-evidence.js';

const now=1_800_000_000_000, day=86400000;
function attempt(data,id,days,extra={}) {
  const state=data.exercises[id];
  const scope=practiceScope(id,data.settings,state.level);
  const item=EXERCISES[id].levels[state.level].items[0];
  recordAnswer(state,{scope,item,now:now-day*days,ok:true,...extra});
  return {scope,item};
}
test('first encounter is an invitation, with or without a piano, and always fits',()=>{
  const data=normalizeProgress({}), original=structuredClone(data);
  assert.deepEqual(motiveProduction('echo',data.settings,()=>.9,true).targets,[64,62,60]);
  assert.deepEqual(planBudget(5),[60,120,120]);
  assert.deepEqual(planBudget(12),[120,240,360]);
  assert.deepEqual(planBudget(25),[240,480,780]);
  const song=selectedRepertoire(data);
  for (const goal of Object.keys(GOALS)) for(let min=5;min<=25;min++) for (const piano of [true,false]) {
    const plan=practicePlan(data,now,goal,min,{song,piano});
    assert.ok(plan.length>0&&plan.length<=3);
    assert.ok(plan.every(b=>!b.review && !/recupera|debilidad|fallaste/i.test(b.reason)));
    assert.equal(plan.length,new Set(plan.map(b=>b.id)).size);
    assert.ok(plan.every(b=>b.count>0 && b.seconds<=b.capacity && (!b.workshop || taskFor(b.workshop,b.id))));
    assert.ok(plan.reduce((n,b)=>n+b.seconds,0)<=min*60);
    if ((!piano&&goal==='balanced')||goal==='listen') assert.deepEqual(plan.map(b=>b.workshop),['echo','silence','produce-1']);
    if (!piano && goal==='rhythm') assert.deepEqual(plan.map(b=>b.workshop),['echo','pulse-0','produce-1']);
    if (!piano && goal==='reading') assert.deepEqual(plan.map(b=>b.workshop),['echo','read-treble-step','silence']);
    if (!piano && goal==='ear') assert.deepEqual(plan.map(b=>b.workshop),['echo','produce-1','silence']);
    if (!piano && goal==='repertoire' && song && song.seconds<=planBudget(min)[2]) {
      assert.equal(plan.at(-1).id,'songs');
      assert.match(plan.at(-1).reason,/pantalla/);
    }
    if (piano && goal==='balanced') assert.deepEqual(plan.map(b=>b.workshop),['echo','pulse-0','read-treble-step']);
  }
  assert.deepEqual(data,original);
  assert.notEqual(practicePlan(data,now,'balanced',5,{swap:[1]})[0].workshop,'echo');
});

test('one trial or six guided errors do not establish a recurring difficulty',()=>{
  const data=normalizeProgress({});
  attempt(data,'functional',0);
  assert.equal(practicePlan(data,now).some(b=>b.issue),false);
  for (let i=0;i<6;i++) attempt(data,'functional',0,{ok:false,assisted:true,trace:{id:'help'+i,help:1,session:'s'+i}});
  assert.equal(practicePlan(data,now).some(b=>b.issue),false);
  const {item}=attempt(data,'functional',0,{ok:false,trace:{id:'a',session:'s1'}});
  for (let i=0;i<5;i++) attempt(data,'functional',0,{ok:i>=2,trace:{id:'x'+i,session:'s2'}});
  const focus=practicePlan(data,now)[1];
  assert.equal(focus.id,'functional');assert.equal(focus.focus,item);
  assert.match(focus.reason,/3 de 6/);
  data.settings.fixedKey='Db';
  assert.equal(practicePlan(data,now).some(b=>b.issue),false);
});

test('one delayed opportunity only, priority by relative delay and protected from recent exposure',()=>{
  const data=normalizeProgress({});
  const {item,scope}=attempt(data,'intervals',30);
  const other=attempt(data,'functional',6);
  const old=data.exercises.intervals.contexts[scope].items[item];
  old.interval=14; old.due=old.reviewDue=now-16*day;
  const plan=practicePlan(data,now);
  assert.equal(plan.filter(b=>b.review).length,1);
  assert.deepEqual([plan[0].id,plan[0].count],['functional',1]);
  recordExposure(data.exercises.functional,other.item,other.scope,now);
  assert.equal(practicePlan(data,now)[0].id,'intervals');
  data.exercises.reading.level=4;
  Object.assign(data.settings,{readingMode:'tempo',readingBpm:40});
  attempt(data,'reading',31);
  assert.equal(practicePlan(data,now,'reading')[0].id,'reading');
  data.settings.readingBpm=120;
  assert.ok(!practicePlan(data,now,'reading').some(b=>b.id==='reading'&&b.review));
});

test('per-scope median excludes legacy durations, paused time and outliers, and refits at boundaries',()=>{
  const data=normalizeProgress({});
  const {scope}=attempt(data,'reading',0);
  const timer={since:800,elapsed:0};
  activity(timer,false,30800);activity(timer,false,46800);
  activity(timer,true,130800);activity(timer,true,138800);
  assert.equal(activeSeconds(timer,150800),50);
  for (const sec of [10,100,20,600,90,120,130]) data.sessions.push({ex:'reading',scope,
    activeSec:sec,sec:sec+400,n:2,date:new Date(now).toISOString()});
  data.sessions.push({ex:'reading',scope,n:2,sec:900,date:new Date(now).toISOString()});
  assert.equal(estimatedSeconds(normalizeProgressBackup(data),'reading',scope,25),60);
  assert.equal(estimatedSeconds(data,'reading',scope+'other',25),25);
  const blocks=practicePlan(data,now,'reading',12);
  assert.equal(blocks[1].count,4);
  const plan={blocks,index:0,total:720,spent:0};
  assert.deepEqual(remainingPlan(plan,800),[]);
  assert.equal(remainingPlan(plan,650)[0].count,1);
  assert.equal(blocks[1].count,4);
});

test('a passage in the same version, hand and tempo can motivate the plan, never the wrong arrangement',()=>{
  const data=normalizeProgress({});
  data.settings.songMode='tempo';
  const m=songMaterial(currentSong(data.settings),data.settings);
  const trace={material:'a'.repeat(32),contract:'b'.repeat(32),id:'old',session:'old'};
  attempt(data,'songs',3,{trace,item:m.song.id,variant:songVariant(m),score:{evidence:1}});
  data.passages=[{key:trace.material+':'+trace.contract,takes:Array.from({length:4},(_,i)=>({
    id:'t'+i,session:'s'+i,day:'2026-04-0'+(i+1),at:now-(5-i)*day,from:1,to:10,issues:i===2?[]:[[3,'pitch']]
  }))}];
  const song=selectedRepertoire(data);
  const plan=practicePlan(data,now,'balanced',5,{song});
  assert.equal(plan[1].link.index,3);
  assert.match(plan[1].reason,/3 de 4/);
  assert.equal(plan[1].seconds,120);
  data.settings.songTempo=80;
  assert.equal(selectedRepertoire(data).link,undefined);
  const long={...selectedRepertoire(data),seconds:4000};
  assert.equal(practicePlan(data,now,'repertoire',5,{song:long}).some(b=>b.id==='songs'),false);
  data.settings.song=999998;
  assert.equal(selectedRepertoire(data),null);
});

test('a stated goal still gets a suitable screen task on subsequent sessions',()=>{
  const data=normalizeProgress({});
  attempt(data,'functional',0);
  data.settings.readingClef='bass';
  for (const [goal,task] of [['reading','read-bass-step'],['rhythm','pulse-0'],['ear','produce-1']]) {
    const blocks=practicePlan(data,now,goal,5,{piano:false});
    assert.ok(blocks.some(b=>b.workshop===task));
    assert.ok(blocks.every(b=>!b.link));
  }
});

test('recommendation follows the actual task and does not inherit historical levels from a different context',()=>{
  const data=normalizeProgress({}), s=data.settings;
  const es=data.exercises.functional;
  es.masteredLevels=[0,1,2];
  es.prepared=[practiceScope('functional',s,0)];
  assert.deepEqual(comparablePath(es,'functional',s).masteredLevels,[0]);
  assert.deepEqual(comparablePath(es,'functional',{...s,exactOctave:!s.exactOctave}).masteredLevels,[]);
  const reading=data.exercises.reading;
  reading.placement={level:5,basis:placementBasis('reading',s),at:now,passed:[4]};
  const restored=normalizeProgressBackup(data).exercises.reading;
  assert.equal(comparablePath(restored,'reading',{...s,readingBpm:116}).placement.level,5);
  assert.equal(comparablePath(restored,'reading',{...s,readingClef:s.readingClef==='treble'?'bass':'treble'}).placement,null);
  assert.notEqual(placementBasis('rhythm',{...s,rhythmBpm:40}),placementBasis('rhythm',{...s,rhythmBpm:80}));
  assert.equal(practiceScope('apply',s),practiceScope('apply',{...s,range:'wide',wash:!s.wash,exactOctave:!s.exactOctave}));
});

test('after a clean arrival, wait for a later day and test the whole passage without priming the link',()=>{
  const data=normalizeProgress({});
  data.settings.songMode='tempo';
  const m=songMaterial(currentSong(data.settings),data.settings);
  const at=new Date(2026,1,6,14).getTime(), due=at+RETRIEVAL_GAP;
  const trace={rule:1,id:'clean',kind:'practice',session:'old',at,day:localDay(at),help:0,
    material:'a'.repeat(32),contract:'b'.repeat(32),family:'c'.repeat(32)};
  const state=data.exercises.songs;
  const scope=practiceScope('songs',data.settings,state.level);
  recordAnswer(state,{now:at,scope,item:m.song.id,variant:songVariant(m),ok:true,score:{evidence:1,mode:'tempo'},trace});
  const key=trace.material+':'+trace.contract;
  const takes=[3,2,1,0].map((days,i)=>({id:'i'+i,session:'s'+i,at:at-days*day,day:localDay(at-days*day),
    from:1,to:8,issues:days?[[3,'pitch']]:[]}));
  data.passages=[{key,takes}];
  const recent={family:trace.family,at,day:trace.day,session:'old',n:4};
  data.ledger.exposures[trace.material]=recent;
  data.ledger.families=[trace.family];
  const atPlan=(time,goal='balanced',piano=true,change={})=>{
    const song={...selectedRepertoire(data,time),...change};
    return practicePlan(data,time,goal,12,{song,piano}).find(b=>b.id==='songs');
  };
  assert.equal(atPlan(at+60000),undefined);
  assert.equal(atPlan(due-1),undefined);
  const voluntary=atPlan(due-1,'repertoire');
  assert.ok(voluntary && !voluntary.link && !voluntary.recall);
  for(const goal of ['balanced','repertoire']){
    const b=atPlan(due,goal);
    assert.deepEqual(b.recall,{key,index:3});
    assert.equal(b.seconds,selectedRepertoire(data).seconds);
    assert.equal(b.link,undefined);
    assert.doesNotMatch(b.title+' '+b.reason,/compás|notas|pulso|3 de 4|altura/i);
    assert.equal(atPlan(due,goal,false)?.recall,undefined);
    assert.equal(atPlan(due,goal,true,{seconds:4000}),undefined);
  }
  assert.equal(atPlan(due,'ear'),undefined);
  const check=(time,session='later')=>prepareCheck({ledger:data.ledger,state,keys:trace,scope,item:m.song.id,session,id:'next',now:time});
  assert.equal(check(due,'old').linkSpaced,false);
  assert.equal(check(due).linkSpaced,true);
  // Preview of a different cut of this arrangement is still a reminder.
  data.ledger.exposures['d'.repeat(32)]={...recent,session:'preview',at:due-1,day:localDay(due-1)};
  assert.equal(atPlan(due),undefined);
  assert.equal(check(due).linkSpaced,false);
  data.ledger.exposures['d'.repeat(32)].family='e'.repeat(32);
  assert.equal(atPlan(due).recall.index,3);
  assert.equal(check(due).linkSpaced,true);
  assert.equal(check(due).kind,'delayed');
  const wrongFamily='f'.repeat(32);
  data.ledger.exposures[trace.material]={...recent,family:wrongFamily};
  assert.equal(atPlan(due),undefined);
  assert.equal(check(due).linkSpaced,false);
  data.ledger.exposures[trace.material]=recent;
  state.contexts[scope].items[m.song.id].lessonAt=due-1000;
  assert.equal(atPlan(due),undefined);
  state.contexts[scope].items[m.song.id].lessonAt=0;
  data.settings.songTempo=80;
  assert.equal(atPlan(due),undefined);
  data.settings.songTempo=100;
  const midnight=new Date(2026,1,8,0,10).getTime();
  data.ledger.exposures[trace.material]={...recent,at:midnight,day:localDay(midnight)};
  assert.equal(atPlan(midnight+RETRIEVAL_GAP),undefined);
  assert.equal(check(midnight+RETRIEVAL_GAP).linkSpaced,false);
  delete data.ledger.exposures[trace.material];
  assert.equal(atPlan(due),undefined);
  assert.equal(check(due).linkSpaced,false);
});

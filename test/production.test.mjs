import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { compilePiece } from '../public/js/score.js';
import { makeWorkshop } from '../public/js/workshop-task.js';
import { degreeProduction, motiveProduction, productionResult, PRODUCTION } from '../public/js/ear-production.js';
import { taskFor, openWorkshop, recordWorkshop, workshopHelp, workshopStats, workshopSummary } from '../public/js/workshop-catalog.js';
import { materialKeys, closeCheck } from '../public/js/learning-evidence.js';
import { normalizeProgress,normalizeProgressBackup } from '../public/js/model.js';
import { TONICS } from '../public/js/exercises.js';

const line=(q,delta=0)=>q.targets.map((midi,i)=>({midi:midi+delta,t:q.beats?q.beats[i]*60000/q.bpm:i*800}));
const base=Date.UTC(2026,1,1,11);
const fixed=(task,key,r)=>degreeProduction(task,{fixedKey:key},()=>r);
test('a degree is produced after the harmony, not isolated by the previous sound',()=>{
  const E=fixed('produce-2','E',.8), Fs=fixed('produce-4','F♯',.999);
  assert.match(E.solution,/Sol♯/);
  assert.match(Fs.solution,/Mi♯/);
  for(const key of Object.keys(TONICS)) for(const task of Object.keys(PRODUCTION)){
    for(const n of [.01,.23,.47,.68,.99]){
      const q=fixed(task,key,n);
      assert.equal(productionResult(q,line(q,-12)).ok,true);
      assert.equal(productionResult(q,line(q,1)).ok,false);
      assert.equal(q.events.some(e=>e.notes.length===1 && q.targets.includes(e.notes[0])),false);
    }
  }
  for(const [key,r,degree] of [['C',.21,5],['G',0,1],['F',.46,2]]){
    const q=fixed('produce-4',key,r);
    assert.deepEqual(q.degrees,[degree]);
    assert.ok(productionResult(q,[{midi:67,t:10}]).ok);
  }
  assert.equal(fixed('remember','D',.5).events.length,4);
  assert.equal(fixed('distractor','D',.5).events.length,6);
});
test('parallel and relative pairs keep degree, function and mode distinct',()=>{
  const natural=fixed('minor','C',0),raised=fixed('minor','C',.8);
  assert.deepEqual(natural.targets,[67,69]);
  assert.deepEqual(raised.targets,[68,69]);
  assert.match(natural.solution,/Sol → La/); assert.match(raised.solution,/Sol♯ → La/);
  assert.equal(natural.events.at(-1).notes[1],55);
  assert.equal(raised.events.at(-1).notes[1],56);
  assert.equal(productionResult(natural,line(raised)).ok,false);
  assert.equal(productionResult(natural,[{midi:67},{midi:57}]).facets.relations,0);
  assert.equal(fixed('relative','D',0).key,'A');
  assert.equal(fixed('relative','D',.7).key,'C');
  assert.deepEqual(fixed('parallel','D',0).targets,[60]);
  assert.deepEqual(fixed('parallel','D',.6).targets,[61]);
});
test('transposing a motif separates contour, intervals, register and rhythm',()=>{
  const task=motiveProduction('moveRhythm',{},Math.random,true);
  assert.deepEqual(task.events.filter(e=>e.notes.length===1).map(e=>e.notes[0]),[64,62,60]);
  assert.deepEqual(task.targets,[69,67,65]);
  assert.ok(productionResult(task,line(task)).ok);
  const displaced=productionResult(task,line(task,-12));
  assert.equal(displaced.ok,false);
  assert.deepEqual(displaced.facets,{pitch:1,contour:1,relations:1,register:0,rhythm:1});
  const altered=line(task); altered[1].midi++;
  assert.equal(productionResult(task,altered).facets.contour,1);
  assert.equal(productionResult(task,altered).facets.relations,0);
  const late=line(task); late[1].t+=340;
  assert.equal(productionResult(task,late).facets.rhythm,0);
  const echo=motiveProduction('echo',{},()=>0);
  assert.equal(Object.hasOwn(productionResult(echo,line(echo)).facets,'rhythm'),false);
});
test('task exposure, cancellation and repeated work survive a restart and never alter the main level',async()=>{
  let data=normalizeProgress({});
  const task='read-bass-rest';
  const ask=(session,r,now)=>makeWorkshop(task,data,data.settings,session,{rand:()=>r,now,provider:webcrypto});
  const q=await ask('a',.4,base); openWorkshop(data,q);
  assert.equal(q.seen,false);
  closeCheck(data.ledger,q.trace,'interrupted');
  data=normalizeProgressBackup(JSON.parse(JSON.stringify(data)));
  const retry=await ask('b',.4,base+86400000);
  assert.ok(retry.seen); assert.equal(retry.trace.kind,'prepared');
  openWorkshop(data,retry);
  workshopHelp(data,retry,'model');
  assert.ok(recordWorkshop(data,retry,{ok:true,facets:{pitch:.9,unknown:1}},'screen',retry.trace.at+10000));
  assert.equal(recordWorkshop(data,retry,{ok:true},'midi'),false);
  assert.equal(workshopStats(data,task).help,1);
  assert.equal(data.workshops.rows[0].seconds,10);
  assert.deepEqual(data.workshops.rows[0].facets,{pitch:.9});
  assert.equal(data.exercises.reading.total,0);
  const later=await ask('c',.73,base+2*86400000);
  assert.equal(later.trace.kind,'initial');
  openWorkshop(data,later);
  assert.ok(recordWorkshop(data,later,{ok:true},'midi'));
  const further=await ask('d',.94,base+3*86400000);
  assert.equal(further.trace.kind,'transfer');
  const reload=normalizeProgressBackup(JSON.parse(JSON.stringify(data)));
  assert.deepEqual(reload.workshops,data.workshops);
  assert.equal(taskFor('constructor'),null);
});
test('rhythms with identical tap sequences keep different writing but share a transfer family',async()=>{
  const shape=voice=>({piece:true,wildcard:true,compiled:compilePiece({key:'C',time:[4,4],staves:[{clef:'rhythm',voice}]})});
  const a=await materialKeys('rhythm',shape('C4h C4h'),'read',false,webcrypto);
  const b=await materialKeys('rhythm',shape('C4q rq C4h'),'read',false,webcrypto);
  assert.notEqual(a.material,b.material);
  assert.equal(a.family,b.family);
});

test('only independent piano readings support a new sight reading, including after reload',async()=>{
  let data=normalizeProgress({});
  const task='read-bass-rest';
  const ask=(day,n)=>makeWorkshop(task,data,data.settings,'s'+day,{rand:()=>n,now:base+day*86400000,provider:webcrypto});
  const read=async(day,n,source,help=false)=>{
    const q=await ask(day,n);
    openWorkshop(data,q);
    if(help) workshopHelp(data,q,'model');
    assert.ok(recordWorkshop(data,q,{ok:day!==3},source,q.trace.at+1000));
    data=normalizeProgressBackup(JSON.parse(JSON.stringify(data)));
    return q;
  };
  await read(0,.4,'screen',true);
  assert.doesNotMatch(workshopSummary(data,task),/0\/0/);
  await read(1,.73,'screen');
  assert.equal(workshopStats(data,task).independent,0);
  assert.equal((await read(2,.94,'midi')).trace.kind,'initial');
  const q=await read(3,.51,'midi');
  assert.equal(q.trace.kind,'transfer');
  const s=workshopStats(data,task);
  assert.equal(s.help,1); assert.equal(s.rehearsal,1); assert.equal(s.independent,2);
  assert.deepEqual(s.transfer,{n:1,ok:0});
  assert.match(workshopSummary(data,task),/0\/1 con un patrón nuevo/);
  assert.match(workshopSummary(data,task),/1\/2 sin ayuda al piano/);
  assert.equal(q.result([]).ok,null);
});

test('the motif bank protects first encounters across migrated profiles and abandoned tasks',async()=>{
  let data=normalizeProgress({version:6,exercises:{reading:{total:22}}});
  data.ledger.complete=false;
  const ask=async(day,n)=>{
    const draws=[0,n];
    const q=await makeWorkshop('echo',data,data.settings,'s'+day,{rand:()=>draws.shift()??0,now:base+day*86400000,provider:webcrypto});
    openWorkshop(data,q);
    return q;
  };
  const initial=await ask(0,.05);
  assert.equal(initial.trace.kind,'initial');
  recordWorkshop(data,initial,{ok:true},'screen');
  const abandoned=await ask(1,.74);
  assert.equal(abandoned.trace.kind,'transfer');
  closeCheck(data.ledger,abandoned.trace,'interrupted');
  data=normalizeProgressBackup(JSON.parse(JSON.stringify(data)));
  assert.equal(data.ledger.complete,false);
  assert.equal((await ask(2,.74)).trace.kind,'practice');
  const nov=await ask(3,.55);
  assert.equal(nov.trace.kind,'transfer');
  recordWorkshop(data,nov,{ok:false},'midi');
  const delayed=await ask(4,.05);
  assert.equal(delayed.trace.kind,'delayed');
  recordWorkshop(data,delayed,{ok:true},'screen');
  const s=workshopStats(data,'echo');
  assert.deepEqual(s.delayed,{n:1,ok:1}); assert.deepEqual(s.transfer,{n:1,ok:0});
  assert.deepEqual(s.sources,{midi:{n:1,ok:0},screen:{n:2,ok:2}});
  data.workshops.motifs=['bad digest'];
  data=normalizeProgressBackup(JSON.parse(JSON.stringify(data)));
  assert.equal(data.workshops.motifsClosed,true);
  assert.notEqual((await ask(5,.99)).trace.kind,'transfer');
});

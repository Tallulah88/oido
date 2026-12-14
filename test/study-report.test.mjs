import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { studyReport, formatStudy } from '../tools/study-report.mjs';

const history={opportunities:4,incidents:3,sessions:2,days:2};
const observation={first:true,otherSession:true,daysSince:1,gapHours:21,unexposed:true,independent:true,
  complete:true,technical:false,ok:true};
function couple(i,win,assigned='a') {
  const item=(code,ok)=>({link:code+i,history,baseline:false,immediate:true,activeSec:60,priorIndependent:false,
    next:{...observation,ok},transfer:{...observation,novel:true,ok:false}});
  return {id:'p'+i,assigned,frozen:true,oneDraw:true,comparable:true,first:i%2?'a':'b',
    a:item('a',win!=='b'),b:item('b',win!=='a')};
}
function example() {
  const first={complete:true,independent:true,technical:false,observed:['l1','l2','l3'],incidents:['l1','l3']};
  const fixed={id:'check1',frozen:true,app:'l1',self:'l2',control:'l3',first,history};
  const pairs=['a','a','a','b','b','both','a','b','a'].map((win,i)=>couple(i,win));
  delete pairs[6].b.next;
  pairs[7].a.next.independent=false;
  pairs[8].a.next.technical=true;
  return {format:'oido-study-1',pairs,predictions:[fixed,{...fixed,id:'check2',app:'l2'},
    {...fixed,id:'check3',history:{...history,days:1}},{...fixed,id:'check4',app:'l4'}]};
}
test('forecast opportunities, no evidence, false positives and abstention have different denominators',()=>{
  const input=example();
  const report=studyReport(input);
  assert.deepEqual(report.accuracy.app,{hit:1,miss:1,attempts:2,abstain:1,missing:1,outside:5,observed:3});
  assert.equal(report.accuracy.self.miss,4);
  assert.equal(report.accuracy.control.hit,4);
  assert.throws(()=>studyReport({...input,predictions:[input.predictions[0],input.predictions[0]]}),/repetido/);
  const empty=formatStudy(studyReport({format:'oido-study-1',predictions:[],pairs:[]}));
  assert.match(empty,/sin datos/);
  assert.doesNotMatch(empty,/%|NaN|Infinity/);
});
test('six valid matched pairs and three exclusions, equal conditions, sides swapped, no inferred retention',()=>{
  const input=example(), original=structuredClone(input);
  const r=studyReport(input);
  assert.deepEqual(input,original);
  assert.deepEqual(r.results.primary,{n:6,guided:3,free:2,tie:1});
  assert.deepEqual(r.results.transfer,{n:6,guided:0,free:0,tie:6});
  assert.equal(r.results.week.n,0);
  assert.ok(r.pairs[0].values.every(side=>side.retention===null));
  assert.deepEqual(r.pairs.slice(6).map(x=>x.reasons[0]),['b · ausencia','a · ayuda','a · toma técnica o incompleta']);
  for (const p of input.pairs) p.assigned='b';
  assert.deepEqual(studyReport(input).results.primary,{n:6,guided:2,free:3,tie:1});
  input.pairs[0].b.next.gapHours=19.99;
  input.pairs[1].b.activeSec=67;
  input.pairs[2].b.next.daysSince=3;
  input.pairs[3].a.link=input.pairs[0].a.link;
  input.pairs[4].a.next.unexposed=false;
  assert.equal(studyReport(input).results.primary.n,1);
});
test('voluntary comparison reads only the supplied file, leaves a progress sentinel and input bytes intact',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'oido-study-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cli=fileURLToPath(new URL('../tools/learning-report.mjs',import.meta.url));
  const file=path.join(dir,'private.json');
  fs.mkdirSync(path.join(dir,'data'));
  const progress=path.join(dir,'data','progress.json');
  fs.writeFileSync(progress,'sentinel');
  const bytes=JSON.stringify(example());
  fs.writeFileSync(file,bytes);
  const result=spawnSync(process.execPath,[cli,'--study',file],{cwd:dir,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/6\/9 parejas válidas/);
  assert.equal(fs.readFileSync(file,'utf8'),bytes);
  assert.equal(fs.readFileSync(progress,'utf8'),'sentinel');
  assert.deepEqual(fs.readdirSync(path.join(dir,'data')),['progress.json']);
});

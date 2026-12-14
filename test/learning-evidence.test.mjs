import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { materialKeys, prepareCheck, expose, closeCheck, HELP, recoverySummary, normalizeLedger } from '../public/js/learning-evidence.js';
import { normalizeProgress, normalizeProgressBackup } from '../public/js/model.js';
import { recordAnswer, recordExposure, itemHistory, masteryStatus, pieceLearning, performanceLabel } from '../public/js/progress.js';
import { practiceScope, masteryScope } from '../public/js/practice.js';
import { pieceSeed } from '../public/js/musical.js';
import { pieceVariant, readingPiece } from '../public/js/pieces.js';
import { compilePiece } from '../public/js/score.js';
import { PIECE_RULE } from '../public/js/piece-session.js';
import { ProgressFiles } from '../lib/storage.mjs';

const day = 86400000, base = new Date(2026,0,8,12).getTime();
const minute = 60000;
const keysFor = (id,q,scope) => materialKeys(id,q,scope,false,webcrypto);
const initial = () => normalizeProgress({});
function issue(data,ex,scope,item,keys,now,id,state='ok',extra={}) {
  const { ledger } = data, s = data.exercises[ex], session = extra.session ?? id;
  const trace = prepareCheck({ledger,state:s,keys,item,scope,session,id,now,reviewDue:itemHistory(s,item,scope)?.reviewDue,...extra});
  expose(ledger,trace,item,scope,now);
  recordExposure(s,item,scope,now);
  if (state !== 'open') closeCheck(ledger,trace,state);
  if (state === 'help') trace.help |= HELP.solution;
  if (['ok','error'].includes(state)) {
    recordAnswer(s,{item,scope,variant:extra.variant,kind:trace.kind,trace,ok:state==='ok',now,score:extra.score});
  }
  return trace;
}

test('Re4 practice diary separates accepted opportunities, coverage, errors, repairs and delayed success over 13 days', async () => {
  let d = initial();
  const id = 'absolute', item = 2, scope = practiceScope(id,d.settings,0);
  const keys = await keysFor(id,{item,target:62},scope);
  const play = (when,token,state) => {
    const trace = issue(d,id,scope,item,keys,base+when,token,state);
    d = normalizeProgressBackup(JSON.parse(JSON.stringify(d)));
    return trace;
  };
  assert.equal(play(0,'first','ok').kind,'initial');
  const failure = play(day,'fail','error');
  assert.equal(failure.kind,'delayed');
  closeCheck(d.ledger,failure,'help');
  const history = () => itemHistory(d.exercises[id],item,scope);
  assert.equal(history().repairDue,base+day+5*minute);
  assert.equal(play(day+6*minute,'repair','ok').kind,'practice');
  assert.equal(history().repairDue,0);
  assert.equal(history().due,base+2*day+6*minute);
  const early = play(2*day-54*minute,'help','help');
  assert.equal(early.kind,'delayed');
  assert.equal(early.reviewDue,false);
  const summary = () => recoverySummary(d.ledger,d.exercises[id].trials,scope,item);
  for (const [i,interval] of [[3,3],[6,7],[13,14]]) {
    assert.equal(summary().consistent,false);
    const good = play(i*day-54*minute,'ok'+i,'ok');
    assert.equal(good.kind,'delayed');
    assert.equal(history().interval,interval);
  }
  assert.deepEqual(summary(),{opportunities:5,responses:4,correct:3,recent:3,passed:3,consistent:true});
  assert.equal(d.exercises[id].trials.filter((r) => r.kind==='transfer').length,0);
  assert.deepEqual(normalizeProgress(d),d);
});

test('eligibility is established before answering, needs 20 hours, a new date and session and survives abandonment', async () => {
  const d = initial(), id = 'reading', s = d.exercises[id];
  s.level = 4;
  const scope = practiceScope(id,d.settings,4), item=100, variant=pieceVariant(id,123);
  const compiled = readingPiece(4,item,123).compiled;
  const keys = await keysFor(id,{piece:true,compiled,mode:'tempo',bpm:60},scope);
  const t = issue(d,id,scope,item,keys,base,'a','ok',{variant});
  recordAnswer(s,{item,ok:false,scope,variant,trace:t,now:base});
  assert.equal(s.total,1);
  const candidate = (now,session='b') => prepareCheck({ledger:d.ledger,state:s,item,scope,keys,session,id:'before',now}).kind;
  assert.equal(candidate(base+1200*minute-1),'practice');
  assert.equal(candidate(base+1200*minute),'delayed');
  assert.equal(candidate(base+day,'a'),'practice');
  const draw = (session) => pieceSeed({state:s,scope,ledger:d.ledger,session:{id:session},now:base+day+1000,rand:()=>0.5},item);
  assert.equal(draw('b').seed,123);
  issue(d,id,scope,item,keys,base+day,'b','open',{variant});
  assert.equal(draw('c').delayed,false);
  assert.equal(candidate(base+day+1000,'c'),'practice');
  const sameDay = initial();
  const midnight = new Date(2026,0,8,0,30).getTime();
  issue(sameDay,id,scope,item,keys,midnight,'a','ok');
  assert.equal(issue(sameDay,id,scope,item,keys,midnight+1200*minute,'b','ok').kind,'practice');
});

test('same writing, transposed family and an independent new pattern are distinct observations',async () => {
  const d = initial(), id='reading', scope='reading|treble|tempo|60|level:4';
  d.exercises.reading.level=4;
  const piece = (voice,seed) => ({piece:true,compiled:compilePiece({key:'C',time:[4,4],staves:[{clef:'treble',voice}]}),mode:'tempo',bpm:60,seed});
  const a = await keysFor(id,piece('C4q D4q E4q F4q',12),scope);
  const b = await keysFor(id,piece('D4q E4q F#4q G4q',30),scope);
  const c = await keysFor(id,piece('D4h E4q D4q',80),scope);
  assert.deepEqual(await keysFor(id,piece('C4q D4q E4q F4q',21),scope),a);
  assert.equal(b.family,a.family);
  assert.notEqual(b.material,a.material);
  assert.notEqual(a.family,c.family);
  const play = (keys,at) => issue(d,id,scope,100,keys,base+day*at,'s'+at,'ok',
    {canVary:true,variant:String(at),score:{mode:'tempo',pitch:1,continuity:1,rhythm:0.9}});
  play(a,0);
  assert.equal(play(a,1).kind,'delayed');
  assert.equal(play(b,2).kind,'practice');
  assert.equal(play(c,3).kind,'transfer');
  const stats = pieceLearning(d.exercises.reading,4,'tempo',scope);
  assert.equal(stats.delayed.n,1);
  assert.equal(stats.transfer.n,1);
  const dir = mkdtempSync(path.join(tmpdir(),'oido-report-'));
  try {
    const file = path.join(dir,'sample.json');
    writeFileSync(file,JSON.stringify(d));
    const text = execFileSync(process.execPath,['tools/learning-report.mjs',file],{encoding:'utf8'});
    assert.ok(text.includes(performanceLabel(stats.transfer)));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('only comparable reading conditions certify readiness and hand settings never fragment the double staff', () => {
  const d = initial(), s = d.exercises.reading;
  const a = {...d.settings,readingMode:'tempo',readingBpm:40,readingClef:'treble'};
  const scope = (patch,level=4) => masteryScope('reading',{...a,...patch},level);
  for (let i=0;i<8;i++) recordAnswer(s,{item:100,scope:scope({}),ok:true,score:{bpm:40,mode:'tempo'}});
  assert.ok(masteryStatus(s,[100],scope({}),PIECE_RULE).mastered);
  assert.ok(!masteryStatus(s,[100],scope({readingBpm:120}),PIECE_RULE).mastered);
  assert.notEqual(scope({readingClef:'bass'}),scope({}));
  assert.equal(scope({readingClef:'bass'},6),scope({},6));
  assert.equal(scope({readingBpm:120},2),scope({},2));
});

test('migrating v6 preserves original bytes and placement, refuses v8, never promotes historical exposure into evidence', (t) => {
  const directory=mkdtempSync(path.join(tmpdir(),'oido-migrate-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const d=initial();
  delete d.ledger;
  d.version=6;
  d.exercises.reading.placement={at:base,level:5,passed:[4]};
  d.exercises.reading.trials=[{item:100,level:4,at:base,ok:1,kind:'transfer',score:{mode:'tempo',tempo:1.077}}];
  const text=JSON.stringify(d);
  writeFileSync(path.join(directory,'progress.json'),text);
  const store = new ProgressFiles(directory);
  const result = store.data;
  assert.equal(result.version,7);
  assert.equal(result.ledger.complete,false);
  assert.deepEqual(result.exercises.reading.placement.passed,[4]);
  assert.equal(result.exercises.reading.trials[0].historicalKind,'transfer');
  assert.equal(result.exercises.reading.trials[0].score.tempo,1.077);
  assert.equal(pieceLearning(result.exercises.reading,4,'tempo'),null);
  assert.deepEqual(normalizeProgress(result),result);
  assert.ok(readdirSync(store.backups).some((n) => readFileSync(path.join(store.backups,n),'utf8')===text));
  assert.throws(()=>normalizeProgressBackup({...d,version:8}),{code:'UNSUPPORTED_VERSION'});
  assert.equal(normalizeLedger({rule:1,complete:true,exposures:{'bad':{}},families:[]}).complete,false);
});

test('an old recent-only list cannot certify a level on migration or a second load',()=>{
  const data=normalizeProgress({});
  data.version=6;
  const st=data.exercises.intervals, scope='intervals|ascending|level:0';
  st.recent=Array.from({length:20},()=>({item:7,ok:1,scope,assisted:false}));
  st.total=st.correct=20;
  const first=normalizeProgressBackup(data);
  for (const d of [first,normalizeProgressBackup(JSON.parse(JSON.stringify(first)))]) {
    const s=d.exercises.intervals;
    assert.equal(s.total,20);
    assert.equal(s.recent.length,20);
    assert.equal(masteryStatus(s,[7],scope).mastered,false);
    assert.ok(s.recent.every(r=>r.legacy));
  }
});

test('long variants and scopes round-trip, help and damaged observations remain ineligible',async()=>{
  const data=normalizeProgress({}), s=data.exercises.intervals;
  const scope='intervals|'+'x'.repeat(175)+'|level:0',variant='y'.repeat(225);
  const keys=await keysFor('intervals',{item:7,variant},scope);
  issue(data,'intervals',scope,7,keys,base,'normal','ok',{variant});
  s.items[7].variants=['legacy-value'];
  s.trials[0].trace.help=HELP.model;
  s.trials.push({...s.trials[0],trace:{id:'broken'}});
  const restored=normalizeProgressBackup(JSON.parse(JSON.stringify(data))).exercises.intervals;
  assert.equal(restored.trials[0].scope,scope);
  assert.equal(restored.trials[0].variant,variant);
  assert.equal(restored.trials[0].assisted,true);
  assert.equal(restored.trials[1].legacy,true);
  assert.equal(masteryStatus(restored,[7],scope).answered,0);
  assert.deepEqual(restored.contexts[scope].items[7].variants,[]);
  assert.deepEqual(restored.items[7].variants,['legacy-value']);
});

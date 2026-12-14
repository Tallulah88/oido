import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { progressText, unpackProgress } from '../public/js/progress-format.js';
import { normalizeProgress, normalizeProgressBackup, PROGRESS_LIMIT } from '../public/js/model.js';
import { ProgressFiles } from '../lib/storage.mjs';
import { reviewLargeFile } from '../public/js/progress-review.js';
import { EXERCISES } from '../public/js/exercises.js';

function fullHistory() {
  const d=normalizeProgress({});
  let counter=0;
  for (const [id,ex] of Object.entries(EXERCISES)) {
    const s = d.exercises[id];
    s.total=500; s.correct=250;
    s.trials=Array.from({length:500},(_,i) => {
      const item=ex.allItems[i%ex.allItems.length];
      const at = 1800000000000 + counter++;
      const key = String(counter).padStart(32,'0');
      const trace = {rule:1,id:key,session:'session-'+i,day:'2027-01-15',at,material:key,family:key,contract:key,
        kind:'practice',n:1,help:0,reviewDue:false,gap:null};
      return { item,at,level:0,scope:id+'|level:0',variant:'Melodía 🎹 '+i,ok:i%2,rt:null,source:'screen',assisted:false,
        trace,score:{pitch:i%2,rhythm:0.99,continuity:null,mode:'tempo',tempo:1.034,bpm:112.5,pass:!!(i%2),evidence:1,
          attacks:13,measurement:1,requestedBpm:112.5,playedBpm:116.3,tempoRatio:1.034,
          features:{pattern:'0.3.4.5.6',tie:{ok:1,unknown:0,wrong:0},syncopation:{ok:2,unknown:0,wrong:0}}} };
    });
  }
  return normalizeProgress(d);
}

test('5000 records fit in v7 without removing a single result, field, null or Unicode character', (t) => {
  const dir=mkdtempSync(path.join(tmpdir(),'oido-packed-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const full=fullHistory();
  const packed=progressText(full), json=JSON.parse(packed);
  assert.ok(Buffer.byteLength(JSON.stringify(full))>PROGRESS_LIMIT);
  assert.ok(Buffer.byteLength(packed)<PROGRESS_LIMIT);
  assert.equal(json.encoding,'rows-1');
  assert.deepEqual(unpackProgress(json),full);
  assert.deepEqual(normalizeProgressBackup(json),full);
  const files=new ProgressFiles(dir);
  const revision=files.save(json,files.revision);
  const bytes=readFileSync(files.file);
  assert.ok(bytes.length<PROGRESS_LIMIT);
  assert.equal(JSON.parse(bytes).encoding,'rows-1');
  const reload = new ProgressFiles(dir);
  assert.deepEqual(reload.data,full);
  assert.equal(reload.revision,revision);
  assert.deepEqual(readdirSync(reload.backups),[]);
  reload.restore(json,revision);
  assert.ok(readdirSync(reload.backups).some((n) => readFileSync(path.join(reload.backups,n)).equals(bytes)));
  assert.deepEqual(new ProgressFiles(dir).data,full);
});

test('unsupported encodings and incomplete packed rows cannot become empty or partially restored histories', () => {
  const original=normalizeProgress({});
  assert.equal(progressText(original),JSON.stringify(original));
  const d = {...original,encoding:'rows-1'};
  for (const row of [[0],[1,1],[3,0],[3,0,1,'extra'],[-1],[3,0,9],[3+(1<<13),0,1,[3,1]]]) {
    d.exercises.absolute.trials=[row];
    assert.throws(()=>normalizeProgressBackup(d),{code:'INVALID_ENCODING'});
  }
  assert.throws(()=>normalizeProgressBackup({...original,encoding:'unknown'}),{code:'INVALID_ENCODING'});
});

test('optional reduction preserves the source and all active data, showing discarded legacy entries',()=>{
  const d=normalizeProgress({});
  const variants=Array.from({length:128},(_,i)=>'á'.repeat(222)+i);
  const items=Object.fromEntries(Array.from({length:90},(_,i)=>[81000+i,{n:1,ok:1,variants}]));
  Object.assign(d.exercises.songs,{items,total:90,correct:90});
  const full=normalizeProgressBackup(d), original=JSON.stringify(full);
  assert.ok(Buffer.byteLength(progressText(full))>PROGRESS_LIMIT);
  const result=reviewLargeFile(full);
  assert.equal(result.variants,90*128);
  assert.equal(result.contexts.length,0);
  assert.equal(JSON.stringify(full),original);
  const reduced=normalizeProgressBackup(JSON.parse(result.text));
  assert.ok(result.bytes<PROGRESS_LIMIT && result.disk<PROGRESS_LIMIT);
  const expected=JSON.parse(original);
  for (const v of Object.values(expected.exercises.songs.items)) v.variants=[];
  assert.deepEqual(reduced,expected);
  assert.throws(()=>reviewLargeFile({...full,version:95}),{code:'UNSUPPORTED_VERSION'});
});

test('if old contexts must be set aside, protect current, prepared, recently used, retained and repair scopes',()=>{
  const now=1800000000000, day=86400000;
  const d=normalizeProgress({}), s=d.exercises.songs;
  const items=Object.fromEntries(Array.from({length:340},(_,i)=>[81000+i,{
    n:3,ok:2,reviewDue:now-day,hist:[1,0,1],lastDay:'2026-01-03',
    exposureScope:'songs|'+('x'.repeat(145)), exposureAt:now-500*day,
  }]));
  const scope=i=>'songs|'+i+'|level:'+(i===0?0:1);
  for (let i=0;i<32;i++) s.contexts[scope(i)]={items:{...items},introduced:[81000],lastAt:now-(500-i)*day};
  s.prepared=[scope(1)];
  s.recent=[{item:81000,ok:1,scope:scope(2)}];
  s.contexts[scope(3)].items[81000]={...items[81000],repairDue:now-day};
  s.contexts[scope(4)].lastAt=now-day;
  const full=normalizeProgressBackup(d);
  assert.ok(Buffer.byteLength(progressText(full))>PROGRESS_LIMIT);
  const result=reviewLargeFile(full,now);
  assert.ok(result?.contexts.length);
  assert.equal(result.contexts[0].scope,scope(5));
  assert.equal(result.reviews,result.contexts.length*340);
  const reduced=normalizeProgressBackup(JSON.parse(result.text));
  for (let i=0;i<5;i++) assert.deepEqual(reduced.exercises.songs.contexts[scope(i)],full.exercises.songs.contexts[scope(i)]);
  assert.deepEqual(reduced.ledger,full.ledger);
  assert.ok(result.bytes<PROGRESS_LIMIT-64 && result.disk<PROGRESS_LIMIT-64);
  assert.equal(reviewLargeFile(full,now-480*day),null);
  assert.equal(Object.keys(full.exercises.songs.contexts).length,32);
});

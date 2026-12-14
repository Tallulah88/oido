import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scorePerformance, CAPTURE_LIMIT } from '../public/js/performance.js';
import { assessmentSnapshot, assess, assessAsync } from '../public/js/assessment.js';
import { songTiming } from '../public/js/piece-session.js';
import { songMaterial, validateSong } from '../public/js/songs.js';

function take(n, error = false) {
  const perf = Array.from({ length:n }, (_, i) => ({ beat:i, bar:i>>2, inBar:i%4, notes:[60+i%5] }));
  const played = perf.map((e, i) => ({ t:550+i*500, midi:error && i === n/2 ? 72 : e.notes[0] }));
  return { compiled:{ perf, totalBeats:n, barBeats:4 }, played, bpm:120 };
}

test('the plain-data assessment has the same result as the reference for correct, extra, wrong and missed notes', () => {
  const compiled = songMaterial(validateSong({ format:3, title:'Tiempo', bpm:72,
    rh:'C4q (D4)q E4q^ D4q | C4q G4q F4q E4q', swing:{ unit:'e' }, tempoChanges:[{bar:2,bpm:89}],
    expression:[{kind:'rit',from:2,to:2,target:0.65}] }),{}).compiled;
  for (const guided of [false,true]) {
    const timing = songTiming(compiled,guided);
    const notes = compiled.perf.map((e) => ({ t:400 + timing.pace.toPaced(e.beat)*60000/72, midi:e.notes[0] }));
    for (const played of [notes, notes.slice(1), notes.map((g,i) => i===2 ? {...g,midi:36}:g), [...notes,{t:600,midi:55}]]) {
      const t = { compiled,played,bpm:72,song:true,timing };
      const snapshot = structuredClone(assessmentSnapshot(t));
      const reference = scorePerformance(compiled.perf,played,{ bpm:72,barBeats:4, shortExcerpt:true,barStarts:compiled.barStarts,
        pickup:compiled.pickup, pace:timing.pace, guided, expression:timing.expression,boundedHolds:true });
      assert.deepEqual(assess(snapshot),reference);
    }
  }
});

test('the exact linear path remains available after 3,000 onsets, but an oversized search is never graded', () => {
  const long = take(3200);
  assert.equal(assess(assessmentSnapshot(long)).pitchScore,1);
  long.played[1600].midi = 77;
  assert.throws(() => assess(assessmentSnapshot(long)), { code:'ALIGNMENT_LIMIT' });
  assert.throws(() => assess(assessmentSnapshot(take(CAPTURE_LIMIT+1))),/pulsaciones/);
});

test('no worker permits only linear or small jobs, abort is definitive and expiry terminates the worker', async (t) => {
  const original = globalThis.Worker;
  t.after(() => { if (!original) delete globalThis.Worker; else globalThis.Worker = original; });
  globalThis.Worker = undefined;
  assert.equal((await assessAsync(assessmentSnapshot(take(3200)))).pitchScore,1);
  assert.ok((await assessAsync(assessmentSnapshot(take(64,true)))).pitchScore < 1);
  await assert.rejects(assessAsync(assessmentSnapshot(take(128,true))),/segundo plano/);
  let exits = 0;
  globalThis.Worker = class {
    postMessage({ token }) { this.onmessage({ data:{ token:token + 1, result:{ pass:true } } }); }
    terminate() { exits++; }
  };
  const cancel = new AbortController();
  const work = assessAsync(assessmentSnapshot(take(64)),{ signal:cancel.signal, token:45 });
  cancel.abort();
  await assert.rejects(work,{name:'AbortError'});
  await assert.rejects(assessAsync(assessmentSnapshot(take(64)),{ token:46, timeout:5 }),/tardó demasiado/);
  assert.equal(exits,2);
});

test('piano results require a complete piano source. Rhythm taps and untimed stops keep their own contract',async()=>{
  const {observationLimit}=await import('../public/js/assessment.js');
  const take={mode:'tempo',scored:true,startedPlaying:true};
  assert.match(observationLimit(take,'unknown'),/atribuir/);
  assert.match(observationLimit(take,'screen'),/pantalla/);
  assert.match(observationLimit({...take,startedPlaying:false},'midi'),/Sin ataques/);
  assert.match(observationLimit({...take,interrupted:true},'midi'),/pausa/);
  assert.equal(observationLimit({...take,interrupted:true,mode:'study'},'midi'),'');
  assert.equal(observationLimit({...take,wildcard:true},'screen'),'');
  assert.equal(observationLimit({...take,scored:false},'screen'),'');
  assert.equal(observationLimit(take,'midi'),'');
});

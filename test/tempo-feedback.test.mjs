import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRhythm } from '../public/js/musical.js';
import { scorePerformance } from '../public/js/performance.js';
import { pieceFeedback, beatLabel, tempoText, lowerTempo } from '../public/js/piece-session.js';
import { assess, assessmentSnapshot } from '../public/js/assessment.js';
import { validateSong, songMaterial, songHistory, songVariant } from '../public/js/songs.js';
import { normalizeProgress } from '../public/js/model.js';

const make = (rh = 'C4q D4q E4q F4q', body = {}) => songMaterial(validateSong({
  title:'Tempo', format:3, key:'C', time:[4,4], bpm:100, rh, ...body
}),{}).compiled;
const play = (c, scale=1, shift=0) => c.perf.map((p) => ({ midi:p.notes[0], t:shift+p.beat*60000/c.bpm*scale }));

test('tempo in both tasks is the ratio of rates, not periods. Both endpoints are inclusive', () => {
  const c = make(), q = { item:0, beatMs:600, onsets:[0,1,2,3] };
  for (const [scale,ok] of [[0.89,false],[1.13,true],[1/0.88,true],[1/1.12,true],[1/0.8799,false],[1/1.1201,false]]) {
    const taps = play(c,scale,950);
    const brief = evaluateRhythm(q,taps.map((p) => p.t));
    const phrase = scorePerformance(c.perf,taps,{ bpm:c.bpm, wildcard:true });
    assert.equal(brief.ok,ok);
    assert.equal(phrase.tempoOk,ok);
    assert.equal(phrase.pass,ok);
    assert.ok(Math.abs(brief.timing.tempoRatio-phrase.tempoRatio)<1e-8);
  }
  assert.equal(evaluateRhythm(q,[1]).timing.tempoRatio,null);
});

test('constant software offset is a reported estimate only when guided. It never changes relative scoring', () => {
  const compiled = make(), timing = {guided:true};
  const take = {compiled, timing, song:true, bpm:100, entryTime:5000, entryClock:{basis:'host',at:5000}, played:play(compiled,1,5800)};
  const r = assess(structuredClone(assessmentSnapshot(take)));
  assert.equal(r.pass,true);
  assert.equal(r.rhythmScore,1);
  assert.deepEqual(r.events.map((e) => e.phaseMs), [800,800,800,800]);
  assert.match(pieceFeedback(r,take).tempo,/\+800 ms.*no puntúa/);
  for (const patch of [{timing:{}},{entryClock:null},{interrupted:true},{entryClock:{basis:'estimated',at:5000}}]) {
    const missing = assess(assessmentSnapshot({...take,...patch}));
    assert.ok(missing.events.every((e) => !('phaseMs' in e)));
  }
});

test('in 6/8 one displaced eighth with a prompt recovery is one actionable observation', () => {
  const c = make('C4e D4e E4e F4e G4e A4e',{time:[6,8],bpm:60});
  assert.match(tempoText(c,60),/6\/8 en 2 grupos de tres · 40 negras con puntillo/);
  const taps = play(c);
  taps[1].t += 290;
  const r = scorePerformance(c.perf,taps,{ bpm:c.bpm, shortExcerpt:true });
  const fb = pieceFeedback(r, {compiled:c,bpm:c.bpm});
  assert.equal(fb.problems.length,1);
  assert.match(fb.problems[0].text,/2.ª corchea.*intervalo largo.*recuperaste/);
  assert.match(fb.action,/grupos de tres/);
  assert.equal(beatLabel(0.125),'pulso 1 + 1/8');
  assert.equal(beatLabel(0.25),'pulso 1 (2.ª semicorchea)');
  assert.equal(beatLabel(1),'pulso 2');
});

test('use the local signature and only offer an achievable, strictly lower tempo', () => {
  const c = make('D4q E4q F#4q G4q | F4q Bb4q F4q C4q',{key:'G',changes:[{bar:2,key:'F'}]});
  const taps = play(c); taps[5].midi++;
  assert.match(pieceFeedback(scorePerformance(c.perf,taps,{ bpm:c.bpm }),{compiled:c,bpm:c.bpm}).action,/Fa mayor/);
  assert.equal(lowerTempo(40),null);
  assert.equal(lowerTempo(60),50);
  const slow = make(undefined,{bpm:30});
  const stops = play(slow); stops.slice(2).forEach((p) => p.t+=2400);
  const r = scorePerformance(slow.perf,stops,{bpm:30, shortExcerpt:true});
  assert.ok(r.stops);
  const q = { compiled:slow, bpm:30, song:true };
  assert.doesNotMatch(pieceFeedback(r,q).action,/Repite a/);
  assert.match(pieceFeedback(r,{...q,slowerBpm:27}).action,/Repite a 27/);
});

test('a fractional requested tempo remains exact when saving the best comparable performance', () => {
  const song = validateSong({title:'Estudio',bpm:90,rh:'C4q D4q E4q F4q'});
  song.id = 7001;
  const m = songMaterial(song,{songMode:'tempo',songTempo:125});
  const old = normalizeProgress({});
  old.exercises.songs.trials = [{item:song.id,variant:songVariant(m),ok:1,assisted:false,at:1,
    score:{mode:'tempo',pass:true,evidence:1,bpm:m.bpm,click:true,accomp:false}}];
  assert.equal(songHistory(normalizeProgress(old).exercises.songs.trials,m).best,112.5);
});

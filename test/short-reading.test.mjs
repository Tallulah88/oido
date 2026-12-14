import test from 'node:test';
import assert from 'node:assert/strict';
import { BRIDGE_GOALS, BRIDGE_PARTS, gapPair, pulseModel, pulseResult, readingResult, shortReading } from '../public/js/short-reading.js';
import { rhythmPiece, rhythmReserve } from '../public/js/pieces.js';
import { rhythmOpportunities } from '../public/js/rhythm-evidence.js';

const hits=(c,unit=750)=>c.perf.flatMap(e=>e.notes.map(midi=>({midi,t:e.beat*unit})));
test('15,000 short first readings stay within one hand position and meet exactly one announced difficulty',()=>{
  for (const goal of Object.keys(BRIDGE_GOALS)) for (const part of Object.keys(BRIDGE_PARTS)) {
    const voices=new Set();
    for(let seed=1;seed<=1000;seed++){
      const d=shortReading(seed,part,goal),c=d.compiled;
      voices.add(d.voice);
      const events=c.staves[0].events, line=events.flatMap(e=>e.notes);
      assert.equal(c.bars,2);
      assert.deepEqual(c.time,[4,4]);
      assert.equal(c.staves[0].clef,part==='bass'?'bass':'treble');
      assert.ok(Math.max(...line.map(n=>n.midi))-Math.min(...line.map(n=>n.midi))<=7);
      assert.equal(events.filter(e=>e.rest).length,Number(goal==='rest'));
      assert.equal(events.filter(e=>e.dur===2).length,Number(goal==='half'));
      assert.equal(c.perf.length,['rest','half'].includes(goal)?7:8);
      const jumps=line.slice(1).map((n,i)=>Math.abs(n.d-line[i].d));
      assert.equal(jumps.filter(v=>v===0).length,Number(goal==='repeat'));
      assert.equal(jumps.filter(v=>v===2).length,Number(goal==='third'));
      assert.ok(jumps.every(n=>n<=2));
      if(goal==='rest'||goal==='half') assert.equal(c.perf[d.index].beat-c.perf[d.index-1].beat,2);
      if(part==='grand') {
        assert.equal(c.staves[1].events.filter(e=>e.notes[0].tieIn).length,1);
        assert.equal(c.perf.filter(e=>e.notes.includes(48)).length,1);
      }
      if(seed<=5) assert.equal(readingResult(d,hits(c),80).ok,true);
    }
    assert.ok(voices.size>=75,goal+'/'+part+' '+voices.size);
  }
});
test('a wrong landing or an inserted note in the gap is singled out, even with clear surroundings',()=>{
  for (const goal of ['repeat','rest','third','half']) {
    const d=shortReading(11,'treble',goal), line=hits(d.compiled);
    line[d.index].midi++;
    const bad=readingResult(d,line,80);
    assert.equal(bad.ok,false); assert.equal(bad.facets.link,0);
    if(goal==='rest') {
      const extra=hits(d.compiled); extra.splice(d.index,0,{midi:60,t:d.group*750});
      assert.equal(readingResult(d,extra,80).ok,false);
    }
  }
});
test('four audible beats, then four internal beats: separate first phase, steadiness and re-entry',()=>{
  for(const gap of [0,1,2]) {
    const model=pulseModel(gap,80);
    assert.deepEqual(model.events.map(e=>e.t),[0,.75,1.5,2.25]);
    const taps=model.beats.map(beat=>({midi:64,t:3290+beat*750}));
    assert.equal(pulseResult(model,taps,3000).ok,true,'constant offset has no penalty');
    assert.match(pulseResult(model,taps,null).text,/sin referencia/);
    if(gap===2) assert.equal(pulseResult(model,taps,3000).facets.steady,undefined);
    taps.at(-1).t+=290;
    const shifted=pulseResult(model,taps,3000);
    assert.equal(shifted.ok,false);
    if(gap) assert.equal(shifted.facets.return,0);
    assert.equal(pulseResult(model,[],3000).ok,null);
    assert.equal(pulseResult(model,[...taps,{midi:62,t:9999}],3000).ok,null);
  }
});
test('same attacks do not imply the same sounding duration or rest',()=>{
  for(const gapFirst of [true,false]){
    const {scores,events,correct}=gapPair(gapFirst,80);
    assert.deepEqual(hits(scores[0]),hits(scores[1]));
    assert.equal(correct,gapFirst?0:1);
    assert.equal(scores[correct].staves[0].events.filter(e=>e.rest).length,1);
    assert.equal(events[correct*2].dur*2,events[(1-correct)*2].dur);
  }
});
test('rhythm labels describe a compiled opportunity, whether or not a syncopation uses a tie',()=>{
  const counts=new Set(); let tied=0;
  for(let seed=1;seed<=1000;seed++){
    const c=rhythmPiece(8,seed).compiled, ops=rhythmOpportunities(c);
    assert.ok(ops.some(o=>o.kind==='syncopation'));
    const ties=ops.filter(o=>o.kind==='tie');
    if(ties.length) tied++;
    for(const o of ties) assert.ok(!c.perf.some(p=>p.beat===o.beat));
    counts.add(c.perf.map(e=>e.beat).join(','));
  }
  assert.equal(tied,631);
  assert.equal(counts.size,499);
  for(const [item,feature] of [[6,'restQuarter'],[7,'restEighth'],[8,'tie'],[9,'sixteenths'],[10,'restQuarter']]){
    assert.ok(rhythmReserve(item,1).features.includes(feature));
  }
});

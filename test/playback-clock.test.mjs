import test from 'node:test';
import assert from 'node:assert/strict';
import { HostClock, webAnchor, predictedFrame, entryReference,effectiveStart } from '../public/js/playback-clock.js';

function probe(clock,i,delay=1,stream='a',patch={},skew=0) {
  // 50000 ms host/browser origin difference. Hold this request for 4 ms on the host.
  const at=800+100*i, host=at+50000+skew;
  return clock.observe(stream,at-delay,at+4+delay,{rate:48000,acceptedAtAudioFrame:4800*i,
    clock:{receivedMs:host,sentMs:host+4,blockMs:host+2,leadMs:6,paused:false,...patch}});
}
test('three bounded exchanges, jitter and frame interpolation, never subtract a round trip',()=>{
  const clock=new HostClock();
  assert.equal(probe(clock,0,9),null);
  assert.equal(probe(clock,1,1),null);
  const x=probe(clock,2,6);
  assert.equal(x.at,1008);
  assert.equal(x.uncertaintyMs,1);
  assert.equal(x.roundTripMs,16);
  assert.equal(predictedFrame(x,48000+9600,'a'),2008);
  assert.equal(predictedFrame(x,9600,'b'),null);
  const playback={reference:x,latency:.002,sampleRate:48000,startFrame:9600,segmentOffset:.5,
    engine:{state:'ready',info:{configurationId:'a'}}};
  assert.equal(effectiveStart(playback,1200).at,1010);
  playback.presentation=effectiveStart(playback,1200);
  assert.equal(entryReference(playback,1.5).at,2010);
  playback.paused=true;
  assert.equal(entryReference(playback,1.5),null);
  assert.equal(effectiveStart(playback,1400),null);
});

test('stream changes, suspension, bad driver lead, clock skew and implausible frame pace abstain',()=>{
  for (const invalid of [
    c=>probe(c,3,1,'b'),c=>probe(c,3,1,'a',{paused:true}),
    c=>probe(c,3,1,'a',{leadMs:null}),c=>probe(c,3,1,'a',{},60),c=>probe(c,3,1,'a',{leadMs:80}),
    c=>probe(c,400,1),c=>probe(c,3,200),
  ]) {
    const clock=new HostClock();
    probe(clock,0);probe(clock,1);assert.ok(probe(clock,2));
    assert.equal(invalid(clock),null);
  }
  const c=new HostClock();
  probe(c,1,20);probe(c,2,24);assert.equal(probe(c,3,15),null);
});

test('output timestamp refers to presentation, has to be stable and becomes invalid after suspension',()=>{
  let t={contextTime:5,performanceTime:1000};
  const ctx={state:'running',getOutputTimestamp:()=>t,baseLatency:.03,outputLatency:.1};
  const playback={startAt:5.2,engine:{ctx,irDelay:.003},segmentOffset:0};
  assert.equal(webAnchor(playback,1010),null);
  assert.equal(webAnchor(playback,1020),null);
  t={contextTime:5.02,performanceTime:1020};
  assert.ok(Math.abs(webAnchor(playback,1030).at-1203)<1e-6);
  ctx.state='suspended';
  assert.equal(webAnchor(playback,1080),null);
  ctx.state='running';
  assert.equal(webAnchor(playback,1090),null);
  t={contextTime:5.05,performanceTime:1170};
  assert.equal(webAnchor(playback,1180),null);
  assert.equal(webAnchor(playback,1500),null);
  ctx.getOutputTimestamp=()=>{throw new Error('device changed');};
  assert.equal(webAnchor(playback,1520),null);
});

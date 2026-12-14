// Maps the first frame of an already accepted block to the browser's monotonic clock.
// It never initiates a request. RTT bounds a clock estimate, not the acoustic latency.
const valid=n=>Number.isFinite(n)&&n>=0;
const STALE=30000;

export class HostClock {
  constructor() { this.reset(); }
  reset() { this.stream=null;this.samples=[];this.previous=null; }
  observe(stream,before,after,reply) {
    const c=reply?.clock,frame=reply?.acceptedAtAudioFrame,rate=reply?.rate;
    if (!stream || !c || c.paused!==false || !Number.isSafeInteger(frame) || frame<0 || !(rate>0) ||
        ![before,after,c.receivedMs,c.sentMs,c.blockMs,rate].every(valid) ||
        c.sentMs<c.receivedMs || c.blockMs>c.sentMs || after<before) {
      this.reset(); return null;
    }
    const low=before-c.receivedMs,high=after-c.sentMs;
    const uncertainty=(high-low)/2;
    if (this.stream!==stream || after-(this.samples.at(-1)?.at??0)>STALE) this.reset();
    this.stream=stream;
    if (uncertainty < -.15 || uncertainty>60) return null;
    const sample={offset:(low+high)/2,uncertainty:Math.max(.1,uncertainty),at:after};
    this.samples=this.samples.filter(s=>after>=s.at && after-s.at<=STALE);
    if (this.samples.some(s=>Math.abs(s.offset-sample.offset)>s.uncertainty+sample.uncertainty+2)) {
      this.samples=[];this.previous=null;
    }
    this.samples.push(sample);
    this.samples=this.samples.slice(-12);
    if (!valid(c.leadMs) || !c.leadMs || c.leadMs>=1000) { this.previous=null; return null; }
    const hostAt=c.blockMs+c.leadMs;
    const old=this.previous;
    this.previous={frame,rate,hostAt};
    if (old) {
      const expected=(frame-old.frame)*1000/rate;
      const error=hostAt-old.hostAt-expected;
      if (rate!==old.rate || frame<old.frame || Math.abs(error)>Math.max(12,expected*.002)) {
        this.samples=[sample]; return null;
      }
    }
    if (this.samples.length<3) return null;
    const best=this.samples.reduce((a,b)=>a.uncertainty<b.uncertainty?a:b);
    if (best.uncertainty>10) return null;
    return {basis:'host',at:hostAt+best.offset,frame,rate,stream,uncertaintyMs:best.uncertainty,
      roundTripMs:after-before,observations:this.samples.length};
  }
}

export function predictedFrame(clock,frame,stream) {
  if (clock?.basis!=='host' || stream!==clock.stream || !Number.isSafeInteger(frame) || frame<0) return null;
  return clock.at+(frame-clock.frame)*1000/clock.rate;
}

// getOutputTimestamp already refers to the output, not the render head. Do not subtract baseLatency again.
// Require two different, fresh timestamps; their consistency is not a measurement of physical latency.
export function webAnchor(playback,now) {
  const {ctx,irDelay=0}=playback.engine;
  if (ctx?.state!=='running' || typeof ctx.getOutputTimestamp!=='function' || !valid(playback.startAt)) {
    playback.stamp=null;return null;
  }
  let t;
  try { t=ctx.getOutputTimestamp(); } catch { playback.stamp=null;return null; }
  const elapsed=now-t?.performanceTime;
  if (!valid(t?.contextTime) || !t.contextTime || !valid(t.performanceTime) || elapsed< -5 || elapsed>250) {
    playback.stamp=null;return null;
  }
  const at=t.performanceTime+(playback.startAt-t.contextTime+irDelay)*1000;
  const last=playback.stamp;
  const stable=last && t.contextTime>=last.t && Math.abs(last.at-at)<=8 &&
    (t.contextTime>last.t || last.stable);
  playback.stamp={t:t.contextTime,at,stable:!!stable};
  return stable ? {basis:'web',at} : null;
}

export function effectiveStart(playback,now) {
  const {engine,reference}=playback;
  if (playback.paused || playback.cancelled) return null;
  if (engine?.ctx && valid(playback.startAt)) return webAnchor(playback,now);
  const at=predictedFrame(reference,playback.startFrame,engine?.info?.configurationId);
  if (!valid(at) || reference.rate!==playback.sampleRate || engine.state!=='ready') return null;
  return {...reference,at:at+playback.latency*1000};
}

export function entryReference(playback,entryAt) {
  const p=playback?.presentation;
  if (playback?.paused || playback?.cancelled || !p || !valid(entryAt) || !valid(p.at)) return null;
  return {basis:p.basis,at:p.at+1000*(entryAt-playback.segmentOffset),
    ...(p.basis==='host'&&{uncertaintyMs:p.uncertaintyMs,roundTripMs:p.roundTripMs})};
}

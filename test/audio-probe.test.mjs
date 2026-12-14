import test from 'node:test';
import assert from 'node:assert/strict';
import { probeOutput } from '../lib/output-probe.mjs';

const route = {api:'wasapi',device:'Line',exclusive:false,rate:48000,block:0};
function simulation({change = () => {}, previous, restored = true, current = () => true,
                     request = route, devices = [{api:request.api,name:request.device,defaultRate:48000}]} = {}) {
  const calls = [], time = [];
  let generation = 0, configured;
  const controller = new AbortController();
  const host = {
    devices, configKey:JSON.stringify(previous), info:previous && {active:true},
    async refreshDevices() {},
    async configure(config) {
      calls.push(config);
      if (config.label === 'old' && !restored) throw new Error('test restore');
      generation++;
      configured = config;
      return this.snapshot(0);
    },
    snapshot(wallSeconds) {
      return {state:'ready',configurationId:'id'+generation,info:{
        effective:{...configured,reportedOutputLatencyMs:configured.exclusive || configured.rate === 44100 ? 3 : 12,correction:!!configured.irPath},
        active:true,configured:true,wallSeconds,renderedAudioSeconds:wallSeconds,callbacks:wallSeconds*100,muted:true,
        callbackClockRatio:1,callbackClockPacingOk:true,reportedOutputUnderflows:0,processingExceededBlockBudget:0,
        ceilingClippedSamples:0,
      }};
    },
    async status() {
      const reading = this.snapshot(time.length%2 ? 5.6 : 6.6);
      change(reading,time.length);
      return reading;
    },
    async deactivate() { configured = null; },
  };
  return {calls,time,host,controller, run:options => probeOutput({host,requested:request,
    current,signal:controller.signal,wait:async ms=>time.push(ms),configure:p=>p,...options})};
}

test('even a faster exclusive driver is never opened when testing shared audio and vice versa', async () => {
  for (const exclusive of [false,true]) {
    const sim = simulation({request:{...route,exclusive}});
    const report = await sim.run();
    assert.deepEqual(sim.calls,[{...route,exclusive}]);
    assert.deepEqual(sim.time,[5600,1000]);
    assert.equal(report.best.exclusive,exclusive);
    assert.equal(report.best.reportedLatencyMs,exclusive ? 3 : 12);
  }
});

test('missing information, changes of generation, drift, callback failure and deadline overruns never validate a route', async () => {
  for (const mutate of [
    r => { r.info = null; r.state = 'unavailable'; },
    r => { r.state = 'starting'; }, r => { r.configurationId = 'other'; },
    r => { r.info.effective.device = 'another'; }, r => { r.info.effective.rate = 44100; },
    r => { r.info.effective.exclusive = true; }, r => { r.info.callbackClockPacingOk = null; },
    r => { r.info.callbackClockRatio = 1.04; }, r => { r.info.renderedAudioSeconds = 5.6; },
    r => { r.info.callbackError = 'error'; }, r => { r.info.reportedOutputUnderflows++; },
    r => { r.info.processingExceededBlockBudget++; }, r => { r.info.muted = false; },
  ]) {
    const sim = simulation({change:(r,n) => {if(n===2) mutate(r);}});
    const report = await sim.run();
    assert.equal(report.best,null,String(mutate));
    assert.equal(report.results[0].opened,true);
    assert.equal(report.results[0].ok,false);
  }
});

test('ASIO tests only the named device and prefers a correction at its own rate before reported latency', async () => {
  const request = {...route,api:'asio',block:64};
  const sim = simulation({request});
  const result = await sim.run({correctionRate:48000});
  assert.equal(result.best.rate,48000);
  assert.deepEqual(sim.calls.map(x=>x.rate),[48000,44100]);
  assert.ok(sim.calls.every(x=>x.device==='Line' && x.api==='asio' && !x.exclusive));
  assert.equal((await simulation({request}).run()).best.rate,44100);
});

test('preflight leaves a valid route running, a cancelled probe restores only its own previous route', async () => {
  const previous = {...route,label:'old'};
  for (const n of [0,2]) {
    const devices = Array.from({length:n},()=>({api:'wasapi',name:'Line'}));
    const sim = simulation({previous,devices});
    const result = await sim.run();
    assert.equal(result.matches,n);
    assert.equal(result.stale,true);
    assert.deepEqual(sim.calls,[]);
  }
  for (const lost of [false,true]) {
    const sim = simulation({previous});
    const result = await sim.run({current:()=>!lost || !sim.time.length,
      wait:async (ms)=>{sim.time.push(ms);sim.controller.abort();}});
    assert.equal(result.cancelled,true);
    assert.equal(result.best,null);
    assert.deepEqual(sim.calls, lost ? [route] : [route,previous]);
    assert.equal(result.restored,lost ? null : true);
  }
  const failed = await simulation({previous,restored:false}).run();
  assert.equal(failed.best,null);
  assert.equal(failed.restored,false);
  assert.match(failed.error,/recuperar/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { filterMusicalMidi, remainingEvents } from '../public/js/midi-events.js';
import { candidates, browserOutput, matchPort, normalizeProfile, normalizeProfiles, MAX_PROFILES, GAIN_DB, DEFAULT_GAIN_DB, formatDb, dbToGain, gainToDb, preferredRate } from '../public/js/audio-profile.js';
import { migrateAudio, normalizeProgress, LEGACY_CAP_DB } from '../public/js/model.js';
import { SampleEngine, LiveEngine, overloadCurve, OVERLOAD_KNEE, OVERLOAD_RANGE } from '../public/js/audio.js';

test('a piano stream with vendor controllers is filtered, not rejected (CC88/CC19 used to kill the live engine)', () => {
  const stream = [0xb0, 88, 12, 0x90, 60, 72, 0xb0, 19, 0, 0xb0, 64, 127, 0xc0, 3, 0xb0, 7, 100, 0x80, 60, 0];
  const { bytes, dropped } = filterMusicalMidi(stream);
  assert.deepEqual(bytes, [0xb0, 88, 12, 0x90, 60, 72, 0xb0, 64, 127, 0x80, 60, 0]);
  assert.deepEqual(dropped, { cc19: 1, program: 1, cc7: 1 });
  assert.throws(() => filterMusicalMidi([0x90, 60]), /incompleto/); // structure still fails closed
  assert.throws(() => filterMusicalMidi([0xf0, 1, 0xf7]), /no admitido/);
});

test('resuming a scheduled passage removes completed attacks and retains only active note duration', () => {
  const events = [
    { t: 0, notes: [60], dur: 1, vel: 0.7 },
    { t: 0.3, notes: [64, 67], dur: 0.4, vel: 0.6 },
    { t: 1, notes: [72], dur: 0.5, vel: 0.5 },
  ];
  const resumed = remainingEvents(events, 0.5);
  assert.deepEqual(resumed.map(({ t, notes, vel }) => [t, notes, vel]), [
    [0, [60], 0.7], [0, [64, 67], 0.6], [0.5, [72], 0.5],
  ]);
  assert.ok(Math.abs(resumed[0].dur - 0.5) < 1e-12);
  assert.ok(Math.abs(resumed[1].dur - 0.2) < 1e-12);
  assert.ok(Math.abs(resumed[2].dur - 0.5) < 1e-12);
  assert.deepEqual(remainingEvents(events, 1), [{ t: 0, notes: [72], dur: 0.5, vel: 0.5 }]);
  assert.deepEqual(remainingEvents(events, 2), []);
  assert.throws(() => remainingEvents(events, -1), /posición de pausa/);
});

test('the live ASIO/WASAPI engine exposes sample-frame pause and resume boundaries', async () => {
  const engine = new LiveEngine(), calls = [];
  const replies = [
    { acceptedAtAudioFrame: 480, sequence: 3, rate: 48000 },
    { acceptedAtAudioFrame: 1200, sequence: 3, rate: 48000 },
    { acceptedAtAudioFrame: 1200, sequence: 3, rate: 48000 },
  ];
  engine.request = async (url, body) => { calls.push([url, body]); return replies.shift(); };
  const scheduled = await engine.play([{ t: 0, notes: [60], dur: 0.1 }]);
  const paused = await engine.pausePlayback();
  const resumed = await engine.resumePlayback();
  assert.deepEqual([scheduled.startFrame, scheduled.sampleRate], [480, 48000]);
  assert.deepEqual([paused.acceptedAtAudioFrame, resumed.acceptedAtAudioFrame], [1200, 1200]);
  assert.deepEqual(calls.map(([url]) => url), ['/api/live/play', '/api/live/pause', '/api/live/resume']);
});

test('phase 6 outputs become named profiles with their devices, corrections, monitoring and gains in dB', () => {
  const v4 = { output: 'pc', monitor: true, monitorPiano: false, strictLatency: true, volume: 0.8, audio: {
    pc: { engine: 'live', api: 'asio', device: 'DAC X', block: 64, rate: 44100, gain: 1 },
    piano: { engine: 'live', api: 'wasapi', device: 'Line (Pianoco)', exclusive: true, block: 0, correction: 'ir/room.wav', gain: 0.2 } } };
  const s = normalizeProgress({ version: 4, settings: v4 }).settings;
  assert.equal(s.profile, 'pc');
  const [pc, piano] = s.profiles;
  assert.deepEqual([pc.id, pc.name, pc.api, pc.device, pc.block, pc.gainDb, pc.monitor, pc.correction], ['pc', 'Auriculares', 'asio', 'DAC X', 64, DEFAULT_GAIN_DB, true, '']);
  // the old full-scale default clipped plausible ff chords; a level the user lowered is kept as it was
  assert.equal(DEFAULT_GAIN_DB, -3);
  assert.equal(migrateAudio({ output: 'pc', audio: { pc: { gain: 0.5 } } }).profiles[0].gainDb, -6);
  assert.equal(normalizeProfile({}).gainDb, DEFAULT_GAIN_DB);
  assert.equal(normalizeProgress({ version: 5, settings: { sessionLength: 20 } }).settings.pauseOnFocusLoss, true);
  assert.equal(normalizeProgress({ settings: { pauseOnFocusLoss: false } }).settings.pauseOnFocusLoss, false);
  assert.equal(normalizeProgress({ settings: { pauseOnFocusLoss: 'false' } }).settings.pauseOnFocusLoss, true);
  // the old 0.2 cap (with a 0.25 sample ceiling that clipped ff) becomes -9 dB with a full-scale safety net only
  assert.deepEqual([piano.id, piano.exclusive, piano.correction, piano.gainDb, piano.monitor], ['piano', true, 'ir/room.wav', LEGACY_CAP_DB, false]);
  for (const gone of ['audio', 'output', 'monitor', 'monitorPiano', 'volume']) assert.equal(gone in s, false, gone);
  assert.equal(normalizeProgress({ version: 4, settings: v4 }).version, 7);
  // a lower piano gain keeps its level; an untouched piano output is not invented
  assert.equal(migrateAudio({ output: 'piano', audio: { piano: { gain: 0.1 } } }).profiles[1].gainDb, -20);
  assert.equal(migrateAudio({ output: 'pc', audio: { pc: {}, piano: {} } }).profiles.length, 1);
  // the instrument's own sound over MIDI becomes a 'midi' profile and stays active
  const internal = migrateAudio({ output: 'piano-internal' });
  assert.equal(internal.profile, 'midi'); assert.equal(internal.profiles.find((p) => p.id === 'midi').engine, 'midi');
  // older single-engine files still keep the speaker correction away from the headphones
  const older = migrateAudio({ output: 'piano', engine: 'auto', correction: 'ir/room.wav', speakerGain: 0.15 });
  assert.deepEqual(older.profiles.map((p) => p.correction), ['', 'ir/room.wav']);
  // fresh installs get one generic profile
  assert.deepEqual(normalizeProgress({}).settings.profiles, [normalizeProfile({})]);
});

test('stored profiles are repaired individually and the list stays valid', () => {
  const { profiles, profile } = normalizeProfiles([
    { id: 'a', name: '  DAC  ', engine: 'live', api: 'asio', device: 'DAC X', block: 32, gainDb: 99 },
    { id: 'a', name: '', engine: 'nope', api: 'wasapi', device: 'Line', exclusive: true, block: 64, gainDb: -3.3, correction: '../x.wav' },
    'junk', ...Array(10).fill({ name: 'x' }),
  ], 'missing');
  assert.equal(profiles.length, MAX_PROFILES);
  assert.equal(new Set(profiles.map((p) => p.id)).size, profiles.length);
  assert.equal(profile, 'a');
  assert.deepEqual([profiles[0].name, profiles[0].gainDb, profiles[0].block], ['DAC', GAIN_DB.max, 32]);
  assert.deepEqual([profiles[1].engine, profiles[1].block, profiles[1].gainDb, profiles[1].correction], ['live', 0, -3.5, '']);
  assert.ok(profiles[1].name);
  assert.equal(normalizeProfiles([]).profiles.length, 1);
  assert.equal(normalizeProfile({ api: 'asio', device: '' }).api, '');
  assert.equal(normalizeProfile({ name: 'x'.repeat(80) }).name.length, 40);
  assert.equal(formatDb(-9), '−9,0 dB'); assert.equal(Math.round(gainToDb(dbToGain(-9)) * 10) / 10, -9);
});

test('driver candidates never infer an audio output from a brand or from MIDI hints', () => {
  const devices = [
    { api: 'asio', name: 'ASIO4ALL v2' }, { api: 'asio', name: 'Acme Studio ASIO' }, { api: 'asio', name: 'Pianoco USB ASIO' },
    { api: 'wasapi', name: 'Speakers (Acme Studio DAC)', isDefault: true }, { api: 'wasapi', name: 'Line (Pianoco P-1)' },
  ];
  const list = (opts) => candidates(devices, opts).map((c) => `${c.api}${c.exclusive ? '-ex' : ''}:${c.device}`);
  assert.deepEqual(list({}), ['wasapi:Speakers (Acme Studio DAC)']);
  const route = {api:'wasapi',device:'Line (Pianoco P-1)'};
  assert.deepEqual(list({device:route.device}), []);
  assert.deepEqual(list({...route,hints:['Pianoco P-1']}), ['wasapi:Line (Pianoco P-1)']);
  assert.deepEqual(list({...route,exclusive:true}), ['wasapi-ex:Line (Pianoco P-1)']);
  assert.deepEqual(list({exclusive:true}), ['wasapi:Speakers (Acme Studio DAC)']);
  // MIDI hints alone never move the default output's search to the instrument's driver
  assert.deepEqual(list({ hints: ['Pianoco P-1'] }), ['wasapi:Speakers (Acme Studio DAC)']);
});

test('browser routing requires one exact WASAPI endpoint, including model numbers and output names', () => {
  const outputs = ['Speakers (Acme Studio 2)', 'Headphones (Acme Studio 2)', 'Speakers (Acme Studio 3)']
    .map((label, i) => ({ label, deviceId: String(i) }));
  const resolve = (device, api = 'wasapi', list = outputs) => browserOutput(list, { api, device });
  assert.equal(resolve(outputs[1].label), outputs[1]);
  assert.equal(resolve('Speakers (Acme Studio 4)'), null);
  assert.equal(resolve('Acme Studio ASIO', 'asio'), null);
  assert.equal(resolve('Speakers (Acme Studio 2)', 'wasapi', [outputs[0], outputs[0]]), null);
  assert.equal(resolve(''), null);
});

test('samples reroute muted, discard voices/IR tails and set the exact new gain before unmuting', async (t) => {
  const previous = { AudioContext: globalThis.AudioContext, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, previous));
  const node = () => ({
    gain: { value: 1, setTargetAtTime(v) { this.value = v; }, cancelScheduledValues() {},
      setValueAtTime(v) { this.value = v; } },
    connect() { return this; }, disconnect() { this.disconnected = true; }, stop() {},
  });
  let sample, sinkCalls = [], fail = false, routingErrors = [];
  globalThis.AudioContext = class extends EventTarget {
    currentTime = 0; sinkId = ''; destination = node();
    createGain = node; createWaveShaper = node; createConvolver = node;
    sampleRate = 48000;
    createBuffer(channels,length,rate) {
      assert.equal(channels,1); assert.equal(length,65); assert.equal(rate,48000);
      return {copyToChannel(values,i) {assert.equal(i,0); assert.ok(values[32] > 0.4);}};
    }
    createDelay() { return {...node(), delayTime:{value:0}}; }
    async decodeAudioData() { throw new Error('FIR coefficients cannot be decoded as samples'); }
    async setSinkId(id) {
      sinkCalls.push(id);
      assert.equal(sample.pre.gain.value, 0);
      assert.equal(sample.correction, '');
      if (fail) throw new Error('device unplugged');
      this.sinkId = id;
      this.dispatchEvent(new Event('sinkchange'));
    }
  };
  const wav = Buffer.from('524946462600000057415645666d7420100000000100010044ac0000885801000200100064617461020000000040','hex');
  globalThis.fetch = async () => ({ok:true,arrayBuffer:async () => wav.buffer.slice(wav.byteOffset,wav.byteOffset+wav.length)});
  sample = new SampleEngine(undefined, (e) => routingErrors.push(e.message));
  await sample.setCorrection('old.wav');
  assert.equal(sample.conv.normalize,false);
  assert.equal(sample.outputLatency,32/48000);
  assert.equal(sample.dryDelay.delayTime.value,32/48000);
  const oldConv = sample.conv, oldVoice = { src: node(), g: node() }, released = { src: node(), g: node() };
  sample.voices.add(oldVoice); sample.tails.add(released);
  sample.gainDb = 12;
  await sample.configureOutput({ deviceId: 'new-output', correction: 'new.wav', gainDb: -18 });
  assert.ok(oldConv.disconnected && oldVoice.src.disconnected && released.src.disconnected);
  assert.equal(sample.correction, 'new.wav');
  assert.equal(sample.gainDb, -18);
  assert.equal(sample.master.gain.value, 0.6 * dbToGain(-18));
  assert.equal(sample.pre.gain.value, 1 / OVERLOAD_RANGE);
  assert.deepEqual(routingErrors, []);
  sample.ctx.sinkId = '';
  sample.ctx.dispatchEvent(new Event('sinkchange'));
  assert.equal(sample.pre.gain.value, 0);
  assert.equal(routingErrors.length, 1);
  fail = true;
  await assert.rejects(sample.configureOutput({ deviceId: 'missing', correction: 'new.wav', gainDb: -3 }), /unplugged/);
  assert.equal(sample.pre.gain.value, 0);
  assert.equal(sample.correction, '');
  assert.deepEqual(sinkCalls, ['new-output', 'missing']); // never retry using the system default
});

test('a queued live gain captures its configuration identity before the request queue advances', async () => {
  const engine = new LiveEngine();
  engine.info = { configurationId: 'old-stream' };
  let sent;
  engine.request = async (_, body) => { sent = body; return { applied: false }; };
  const request = engine.setGain(-3);
  engine.info = { configurationId: 'new-stream' };
  await request;
  assert.deepEqual(sent, { gainDb: -3, configurationId: 'old-stream' });
});

test('a late status response cannot restore an old configuration identity after configure or close', async (t) => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  let release;
  globalThis.fetch = (url) => url.endsWith('/status') ? new Promise((resolve) => { release = resolve; })
    : Promise.resolve(new Response(JSON.stringify({ state: 'ready', configurationId: 'new-stream' })));
  const engine = new LiveEngine();
  engine.info = { state: 'ready', configurationId: 'old-stream' };
  let pending = engine.refresh();
  await engine.configure({ profile: {} });
  release(new Response(JSON.stringify({ state: 'ready', configurationId: 'old-stream' })));
  await pending;
  assert.equal(engine.info.configurationId, 'new-stream');
  pending = engine.refresh();
  await engine.deactivate();
  release(new Response(JSON.stringify({ state: 'ready', configurationId: 'new-stream' })));
  await pending;
  assert.equal(engine.info.configurationId, null);
  assert.equal(engine.state, 'off');
});

test('detection keeps an explicit driver/device and refuses missing or ambiguous outputs', () => {
  const devices = [
    { api: 'asio', name: 'Acme Studio ASIO' },
    { api: 'wasapi', name: 'Speakers (Acme Studio 2)', isDefault: true },
    { api: 'wasapi', name: 'Speakers (Acme Studio 3)' },
  ];
  const asio = { api: 'asio', device: 'Acme Studio ASIO', block: 64, exclusive: false };
  assert.deepEqual(candidates(devices, { ...asio, rate: 48000 }), [{ ...asio, rate: 48000 }, { ...asio, rate: 44100 }]);
  assert.deepEqual(candidates([...devices, devices[0]], asio), []);
  assert.deepEqual(candidates(devices, { api: 'wasapi', device: 'Speakers (Acme Studio 3)' }).map((p) => p.device),
    ['Speakers (Acme Studio 3)']);
  assert.deepEqual(candidates(devices, { api: 'wasapi', device: 'Speakers (Acme Studio 4)' }), []);
  assert.deepEqual(candidates([...devices, devices[1]], { api: 'wasapi', device: devices[1].name }), []);
});

test('switching from a 48 kHz DAC takes the unique new ASIO device rate', () => {
  const device = { api: 'asio', name: 'Test piano ASIO', defaultRate: 44100 };
  const profile = { api: 'asio', device: device.name, rate: 48000 };
  assert.equal(preferredRate([device], profile), 44100);
  assert.equal(preferredRate([{ ...device, api: 'wasapi' }], profile), 48000);
  assert.equal(preferredRate([device, { ...device, defaultRate: 48000 }], profile), 48000);
  assert.equal(preferredRate([{ ...device, defaultRate: 96000 }], profile), 48000);
});

test('the samples overload curve is transparent below -3 dBFS and never exceeds full scale', () => {
  const curve = overloadCurve();
  const at = (x) => curve[Math.round((x + OVERLOAD_RANGE) / (2 * OVERLOAD_RANGE) * (curve.length - 1))];
  for (const x of [0, 0.1, -0.5, 0.69]) assert.ok(Math.abs(at(x) - x) < 0.01, `${x}`);
  assert.ok(curve.every((y) => Math.abs(y) <= 1));
  assert.ok(at(1) > OVERLOAD_KNEE && at(1) < 1 && at(OVERLOAD_RANGE) > 0.99);
  for (let i = 1; i < curve.length; i++) assert.ok(curve[i] >= curve[i - 1]); // monotonic: no folding distortion
});

test('browser MIDI names map to the native port only when unambiguous', () => {
  assert.equal(matchPort('Pianoco-1', ['Pianoco-1 0', 'Loop 1']), 'Pianoco-1 0');
  assert.equal(matchPort('Pianoco', ['Pianoco-1 0']), null);
  assert.equal(matchPort('Piano 2', ['Piano 1','Piano 2']),'Piano 2');
  assert.equal(matchPort(' Piano  1 ', ['PIANO 1 0']), 'PIANO 1 0');
  assert.equal(matchPort('Piano 2', ['Piano 2 0','Piano 2 1']), null);
  assert.equal(matchPort('Piano', ['Piano 52']), null);
  assert.equal(matchPort('Piano', ['Piano', 'Piano']), null);
  assert.equal(matchPort('Pianoco', ['Pianoco A 0', 'Pianoco B 1']), null);
  assert.equal(matchPort('Pianoco', []), null);
});

test('playing-latency verdicts keep only valid, bounded entries (the last 10)', () => {
  const entry = (i, extra = {}) => ({ at: `2026-01-${String(i + 1).padStart(2, '0')}`, verdict: 'slight', route: 'X', output: 'pc', midiToDacMs: 6.04, ...extra });
  const raw = [...Array(12)].map((_, i) => entry(i)).concat([entry(20, { verdict: 'great' }), 'bad', entry(21, { midiToDacMs: 'n/a' })]);
  const checks = normalizeProgress({ settings: { latencyChecks: raw } }).settings.latencyChecks;
  assert.equal(checks.length, 10);
  assert.ok(checks.every((c) => ['immediate', 'slight', 'annoying'].includes(c.verdict)));
  assert.equal(checks.at(-1).midiToDacMs, null);
  assert.equal(checks[0].midiToDacMs, 6);
  assert.deepEqual(normalizeProgress({ settings: { latencyChecks: 'x' } }).settings.latencyChecks, []);
});

test('a suspended sample clock can switch A/B without opening an output or waiting for the clock', () => {
  const part = () => ({gain:{value:0.5,cancelScheduledValues(t){assert.equal(t,3);}}});
  const engine = Object.assign(Object.create(SampleEngine.prototype), {
    conv:{}, ctx:{state:'suspended', currentTime:3}, wet:part(), dry:part(),
  });
  for (const bypass of [true,false,true]) {
    assert.equal(engine.setBypass(bypass).applied, true);
    assert.deepEqual([engine.wet.gain.value,engine.dry.gain.value], bypass ? [0,1] : [1,0]);
  }
});

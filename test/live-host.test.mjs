import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveHost, liveEvents } from '../lib/live-host.mjs';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const worker = `
import readline from 'node:readline';
const emit = (value) => console.log(JSON.stringify(value));
const status = { configured: false, active: false, midiMessages: 0 };
setTimeout(() => emit({ event: 'ready', noNativeMidiInput: true, midiInputsOpen: 0, outputStreams: 0, devices: [], midiPorts: [],
  instrument: { preset: 'Shigeru Kawai SK-EX Warm', factoryParametersCompared: 215,
    maximumNormalizedFactoryDifference: 0 } }), Number(process.argv[1] ?? 0));
const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  const { id, op, ...fields } = JSON.parse(line);
  if (op === 'close') {
    if (status.config?.badClose) { emit({id, ok:false, code:'close_failed', detail:'failed test close'}); return; }
    status.configured = status.active = false;
    emit({id, ok:true, result:{closed:true,active:false,configured:false}}); return;
  }
  if (op === 'stall') {
    status.configured = status.active = false;
    emit({id, ok:false, code:'callback_timeout', detail:'no callback', facts:{closed:true}}); return;
  }
  if (op === 'configure' && fields.fail) {
    emit({id, ok:false, code:'device_missing', detail:'missing', facts:{previousPreserved: fields.fail === 'early'}}); return;
  }
  if (op === 'configure') {
    status.configured = status.active = true; status.config = fields;
    status.effective = { correction: Boolean(fields.ir) }; status.correctionBypassed = false;
  }
  if (op === 'bypass') { status.correctionBypassed = fields.bypass; status.bypassRequests = (status.bypassRequests ?? 0) + 1; }
  if (op === 'midi') {
    status.midiMessages += fields.messages.length;
    status.first ??= fields.messages[0]; status.last = fields.messages.at(-1);
  }
  if (op === 'malformed') { console.log('{broken json}'); return; }
  if (op === 'null') { emit(null); return; }
  emit({ id, ok: true, result: status });
  if (op === 'quit') { emit({ event: 'guard', preferencesUnchanged: true }); input.close(); process.exit(0); }
});
input.on('close', () => process.exit(0));
`;
const fake = (delay = 0) => {
  const host = new LiveHost(root, false, () => spawn(process.execPath,
    ['--input-type=module', '-e', worker, String(delay)], { stdio: ['pipe', 'pipe', 'ignore'] }));
  host.python = process.execPath;
  return host;
};

test('live scheduler keeps every overlapping release and bounds the final positive note', () => {
  const events = liveEvents([{ t: 0, dur: 1, notes: [60] }, { t: 0.5, dur: 1, notes: [60] },
    { t: 7199.9999, dur: 0.0001, notes: [61] }]);
  assert.deepEqual(events.filter((e) => e.bytes[1] === 60).map((e) => e.atMs), [0, 500, 1000, 1500]);
  assert.deepEqual(events.slice(-2).map((e) => e.atMs), [7199999, 7200000]);
  assert.throws(() => liveEvents([{ t: 0, dur: -1, notes: [60] }]), /inválid/);
});

test('JSONL host batches complete MIDI without loss and closes its owned process gracefully', async () => {
  const host = fake();
  try {
    await host.configure({ route: 'speakers', gain: 0 });
    const messages = Array.from({ length: 1365 }, (_, i) => [i % 2 ? 0x80 : 0x90, i % 128, i % 2 ? 0 : 90]).flat();
    await host.midi(messages);
    const status = await host.status();
    assert.equal(status.info.midiMessages, 1365);
    assert.deepEqual(status.info.first, messages.slice(0, 3));
    assert.deepEqual(status.info.last, messages.slice(-3));
    assert.equal(host.pending.size, 0);
    await host.close();
    assert.equal(host.proc, null); assert.equal(host.preferencesUnchanged, true);
  } finally { await host.close(); }
});

test('closing during startup rejects preparation and cannot resurrect a stream', async () => {
  const host = fake(250);
  const prepared = host.start();
  const rejected = assert.rejects(prepared, /cancelad|cerró/);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await host.close(); await rejected;
  assert.equal(host.proc, null); assert.equal(host.pending.size, 0);
});

test('stale or unscoped gain updates cannot affect a new profile, even when it reuses the same stream', async () => {
  const host = fake();
  try {
    const config = { label: 'Profile A', device: 'Exact output', gain: 0.5 };
    const first = await host.configure(config);
    assert.equal((await host.setGain(0.8)).applied, false);
    assert.equal((await host.setGain(0.25, first.configurationId)).applied, true);
    const cached = await host.configure({ ...config, gain: 0.25 });
    assert.notEqual(cached.configurationId, first.configurationId);
    assert.equal((await host.setGain(1, first.configurationId)).applied, false);
    const second = await host.configure({ ...config, label: 'Profile B', gain: 0.1 });
    assert.equal((await host.setGain(1, cached.configurationId)).applied, false);
    assert.equal((await host.setGain(0.2, second.configurationId)).applied, true);
    assert.equal(JSON.parse(host.configKey).gain, 0.2);
    await host.deactivate();
    assert.equal((await host.setGain(1, second.configurationId)).applied, false);
  } finally { await host.close(); }
});

test('A/B bypass only acts on the current corrected stream and a reapplied profile always sounds corrected again', async () => {
  const host = fake();
  try {
    const plain = await host.configure({ label: 'Plain', gain: 0.5 });
    assert.equal((await host.setBypass(true, plain.configurationId)).applied, false); // nothing to bypass
    const config = { label: 'Room', gain: 0.5, ir: 'room.wav' };
    const first = await host.configure(config);
    assert.equal((await host.setBypass(true)).applied, false);
    assert.equal((await host.setBypass(true, plain.configurationId)).applied, false);
    assert.equal((await host.setBypass(true, first.configurationId)).applied, true);
    assert.equal((await host.status()).info.correctionBypassed, true);
    const again = await host.configure(config); // same stream reused
    assert.equal(again.info.correctionBypassed, false);
    assert.equal((await host.setBypass(false, first.configurationId)).applied, false);
    await host.deactivate();
    assert.equal((await host.setBypass(true, again.configurationId)).applied, false);
  } finally { await host.close(); }
});

test('malformed JSON and valid JSON with the wrong shape fail closed instead of crashing Node', async () => {
  for (const op of ['malformed', 'null']) {
    const host = fake();
    try {
      await host.configure({});
      await assert.rejects(host.request(op), /JSONL/);
      await host.close();
      assert.equal(host.proc, null); assert.equal(host.pending.size, 0);
    } finally { await host.close(); }
  }
});

test('a stopped callback invalidates the stream before the next status and stop is idempotent', async () => {
  const host = fake();
  try {
    await host.configure({label:'a'});
    await assert.rejects(host.request('stall'), {code:'callback_timeout'});
    assert.equal(host.snapshot().info, null);
    assert.equal(host.outputState, 'closed');
    assert.equal(host.configurationId, null);
    assert.equal(host.configKey, null);
    const sequence = host.sequence;
    for (const op of ['panic','stop']) assert.deepEqual(await host.request(op), {inactive:true});
    assert.equal(host.sequence, sequence);
    assert.equal((await host.configure({label:'a'})).info.active, true);
  } finally { await host.close(); }
});

test('only a failure before driver changes keeps the old confirmed generation', async () => {
  const host = fake();
  try {
    const {configurationId} = await host.configure({label:'a'});
    await assert.rejects(host.configure({fail:'early'}), {code:'device_missing'});
    assert.equal(host.configurationId, configurationId);
    await assert.rejects(host.configure({fail:'later'}), {code:'device_missing'});
    assert.equal(host.configurationId, null);
    assert.equal(host.info, null);
    assert.equal(host.outputState, 'closed');
    const next = await host.configure({label:'c',badClose:true});
    assert.notEqual(next.configurationId,configurationId);
    await assert.rejects(host.deactivate(), {code:'close_failed'});
    assert.equal(host.outputState,'unconfirmed');
    assert.equal(host.proc,null);
    assert.equal(host.configurationId,null);
    assert.equal((await host.configure({label:'d'})).info.active, true);
    await host.deactivate();
    assert.equal(host.outputState, 'closed');
  } finally { await host.close(); }
});

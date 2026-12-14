import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProgressFiles } from '../lib/storage.mjs';
import { schedule, validateEvents, validateMidi } from '../public/js/midi-events.js';
import { normalizeProgress } from '../public/js/model.js';
import { intervals, chords, functional } from '../public/js/exercises.js';
import { rng, pc } from '../public/js/theory.js';
import { Midi } from '../public/js/midi.js';
import { computerKeyToMidi } from '../public/js/keyboard.js';
import { SampleEngine, PianoteqEngine, MidiOutEngine } from '../public/js/audio.js';
import { ProgressStore } from '../public/js/store.js';
import { emptyExerciseState, recordAnswer, pickItem, masteryStatus } from '../public/js/progress.js';

test('a stale window cannot overwrite progress; damaged JSON recovers without discarding the original', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-storage-'));
  try {
    const files = new ProgressFiles(dir);
    const first = normalizeProgress({});
    files.save(first, '0');
    const revision = files.revision;
    const changed = structuredClone(first); changed.settings.sessionLength = 30;
    files.save(changed, revision);
    assert.throws(() => files.save(first, revision), /otra ventana/);
    assert.equal(JSON.parse(fs.readFileSync(files.file)).settings.sessionLength, 30);
    fs.writeFileSync(files.file, '{broken');
    const recovered = new ProgressFiles(dir);
    assert.equal(recovered.data.settings.sessionLength, 20);
    assert.match(recovered.notice, /recuperó/);
    const damaged = fs.readdirSync(dir).find((s) => s.includes('.damaged-'));
    assert.equal(fs.readFileSync(path.join(dir, damaged), 'utf8'), '{broken');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('external edits with an unchanged embedded counter invalidate stale windows, also after restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-external-'));
  try {
    const files = new ProgressFiles(dir);
    files.save(normalizeProgress({}), '0');
    files.save(normalizeProgress({}), files.revision);
    assert.ok(fs.readdirSync(path.join(dir, 'backups')).some((n) => n.startsWith('progress-')));
    const stale = files.revision;
    const external = JSON.parse(fs.readFileSync(files.file)); external.settings.sessionLength = 21;
    fs.writeFileSync(files.file, JSON.stringify(external));
    assert.throws(() => files.save(normalizeProgress({}), stale), /otra ventana/);
    assert.equal(files.data.settings.sessionLength, 21);
    const restarted = new ProgressFiles(dir);
    assert.equal(restarted.revision, files.revision);
    assert.throws(() => restarted.save(normalizeProgress({}), stale), /otra ventana/);
    fs.writeFileSync(files.file, '{corrupt during use');
    files.refresh();
    assert.match(files.notice, /recuperó/);
    assert.ok(fs.readdirSync(dir).some((n) => n.includes('.damaged-')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('invalid settings and nested fields do not crash the UI or erase valid history', () => {
  const d = normalizeProgress({ settings: { sessionLength: 0, rhythmBpm: 'LOUD', notation: null },
    exercises: { functional: { level: 999, items: null, recent: [null, {}], total: 17, correct: 12 } }, daily: [] });
  assert.equal(d.settings.sessionLength, 5);
  assert.equal(d.settings.rhythmBpm, 80);
  assert.equal(d.settings.notation, 'es');
  assert.equal(d.exercises.functional.total, 17);
  assert.equal(d.exercises.functional.correct, 12);
  assert.equal(d.exercises.functional.level, functional.levels.length - 1);
  assert.deepEqual(normalizeProgress(d), d);
  assert.throws(() => normalizeProgress([]));
});

test('overlapping equal pitches are released only at the last end; adjacent repetitions release before reattack', () => {
  const s = schedule([{ t: 0, notes: [60], dur: 2 }, { t: 1, notes: [60], dur: 3 }]);
  assert.deepEqual(s.map((p) => [p.ms, p.bytes[0]]), [[0, 0x91], [1000, 0x91], [4000, 0x81]]);
  const adjacent = schedule([{ t: 0, notes: [60], dur: 1 }, { t: 1, notes: [60], dur: 1 }]);
  assert.deepEqual(adjacent[1].bytes, [0x81, 60, 0, 0x91, 60, 105]);
  const tiny = schedule([{ t: 0.00049, notes: [60], dur: 0.00001 }]);
  assert.ok(tiny[1].ms > tiny[0].ms);
  assert.equal(tiny[1].bytes[0], 0x81);
});

test('native MIDI schedules overlapping notes with timestamps and safely forgets a disconnected output', () => {
  const sent = [];
  const output = { state: 'connected', send: (bytes, at) => sent.push({ bytes, at }),
    clear: () => { throw new Error('Disconnected output must not be cleared'); } };
  const engine = new MidiOutEngine(output);
  const result = engine.play([{ t: 0, notes: [60], dur: 2 }, { t: 1, notes: [60], dur: 3 }]);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.map((s) => s.bytes[0]), [0x91, 0x91, 0x81]);
  assert.ok(Math.abs(sent[2].at - sent[0].at - 4000) < 1e-6); // Timestamps are floating-point milliseconds.
  assert.equal(result.endsIn, 4.03);
  output.state = 'disconnected'; engine.stopAll();
  assert.equal(engine.on.size, 0);
});

test('native MIDI keeps a virtual note held across script cancellation and releases it on panic', () => {
  const sent = [];
  const output = { state: 'connected', send: (bytes) => sent.push(bytes), clear() {} };
  const engine = new MidiOutEngine(output);
  engine.live([0x9f, 60, 97]);
  engine.play([{ t: 0, notes: [60], dur: 1 }]);
  engine.stopAll(false);
  assert.ok(sent.some(([st, n]) => st === 0x81 && n === 60));
  assert.ok(!sent.some(([st]) => st === 0x8f));
  engine.stopAll();
  assert.equal(sent.filter(([st, n]) => st === 0x8f && n === 60).length, 1);
  assert.equal(engine.screen.size, 0);
});

test('seeded playback stress ends every pitch, keeps simultaneous chords grouped and rejects malformed messages', () => {
  const random = rng(825);
  for (let run = 0; run < 300; run++) {
    const events = Array.from({ length: 30 }, () => ({ t: Math.floor(random() * 20) / 10,
      dur: 0.1 + Math.floor(random() * 20) / 10, notes: [60 + Math.floor(random() * 5)] }));
    const plan = schedule(events);
    const lastByNote = new Map();
    for (const p of plan) for (let i = 0; i < p.bytes.length; i += 3) lastByNote.set(p.bytes[i + 1], { ms: p.ms, off: p.bytes[i] === 0x81 });
    for (const [note, last] of lastByNote) {
      assert.ok(last.off);
      const expected = Math.max(...events.filter((e) => e.notes.includes(note)).map((e) => Math.round((e.t + e.dur) * 1000)));
      assert.equal(last.ms, expected);
    }
  }
  assert.equal(schedule([{ t: 0, notes: [60, 64, 67], dur: 1 }])[0].bytes.length, 9);
  for (const bytes of [[144, 60], [240, 1, 2], [144, 128, 20], [144, -1, 20], [144, 60, NaN]]) assert.throws(() => validateMidi(bytes));
  for (const events of [[{ t: -1, dur: 1, notes: [60] }], [{ t: 0, dur: Infinity, notes: [60] }], [{ t: 0, dur: 1, notes: [128] }]]) assert.throws(() => validateEvents(events));
});

test('interval and chord generation is musically correct across roots, modes, inversions and seeds', () => {
  const random = rng(42);
  const shapes = [[0, 4, 7], [0, 3, 7], [0, 3, 6], [0, 4, 8]];
  for (let i = 0; i < 2000; i++) {
    const mode = ['ascending', 'descending', 'harmonic'][i % 3];
    const q = intervals.newQuestion({ settings: { intervalMode: mode }, rand: random, items: [i % 13], pick: (items) => items[0] });
    assert.equal(Math.abs(q.target - q.anchor), q.item);
    assert.ok(intervals.evaluate(q, q.target).ok);
    assert.ok(!intervals.evaluate(q, q.target + 12).ok);
    const c = chords.newQuestion({ settings: { inversions: 'mixed' }, rand: random, items: [i % 4], pick: (items) => items[0] });
    assert.deepEqual(c.targets.map((n) => pc(n - c.root)).sort((a, b) => a - b), shapes[c.item]);
    assert.ok(chords.evaluate(c, c.targets.map((n) => n + 12)).ok);
    assert.ok(!chords.evaluate(c, c.targets.slice(1)).ok);
  }
});

test('random key change terminates even with a constant RNG; empty keyboard keys are not notes', () => {
  const ctx = { settings: { keyMode: 'random', keyChangeEvery: 2, range: 'narrow' }, session: {}, rand: () => 0, items: [0], pick: () => 0 };
  const first = functional.newQuestion(ctx);
  functional.newQuestion(ctx);
  assert.notEqual(functional.newQuestion(ctx).tonic, first.tonic);
  assert.equal(computerKeyToMidi(''), null);
  assert.equal(computerKeyToMidi('Shift'), null);
});

test('MIDI distinguishes channels, suppresses repeated scoring, ignores malformed bytes and releases disconnected notes', () => {
  const midi = new Midi(), events = [];
  for (const type of ['noteon', 'noteoff', 'pedal', 'disconnect']) midi.addEventListener(type, (e) => events.push([type, e.detail]));
  const piano = { id: 'piano', name: 'Clavinova', state: 'connected' };
  const virtual = { id: 'virtual', name: 'Virtual loop', state: 'connected' };
  midi.access = { inputs: new Map([['p', piano], ['v', virtual]]), outputs: new Map() };
  midi._scan();
  assert.deepEqual(midi.inputs, [piano]);
  for (const data of [[144, 60, 70], [144, 60, 80], [145, 60, 70], [176, 64, 127], [177, 64, 127], [144, 60], [240, 1, 2]]) midi._msg({ data, timeStamp: 100 }, piano);
  assert.equal(events.filter(([t]) => t === 'noteon').length, 1);
  assert.equal(events.filter(([t]) => t === 'pedal').length, 1);
  midi._msg({ data: [176, 123, 0], timeStamp: 110 }, piano);
  assert.equal(midi.held.size, 1);
  assert.equal(events.filter(([t]) => t === 'noteoff').length, 0);
  piano.state = 'disconnected'; midi._scan();
  assert.equal(events.filter(([t]) => t === 'noteoff').length, 1);
  assert.equal(events.find(([t]) => t === 'noteoff')[1].voice,events.find(([t]) => t === 'noteon')[1].voice);
  assert.equal(events.filter(([t]) => t === 'disconnect').length, 1);
  assert.equal(midi.held.size, 0);
  assert.equal(midi.pedals.size, 0);
  assert.equal(midi.findOutput(), undefined);
});

class Param { setTargetAtTime() {} cancelScheduledValues() {} }
class AudioNode {
  constructor() { this.gain = new Param(); }
  connect(node) { return node; }
  disconnect() {}
  start() {}
  stop() {}
}
class Context extends EventTarget {
  constructor() { super(); this.currentTime = 0; this.state = 'running'; this.destination = new AudioNode(); }
  createGain() { return new AudioNode(); }
  createDynamicsCompressor() { return Object.assign(new AudioNode(), { threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} }); }
  createBufferSource() { return new AudioNode(); }
  createWaveShaper() { return new AudioNode(); }
  get sampleRate() { return 22050; }
  createBuffer(channels, length, rate) { const data = new Float32Array(length); return { duration: length / rate, getChannelData: () => data }; }
}

test('a checkout without rendered samples plays a bounded synthetic piano; other load failures stay explicit', async () => {
  const oldContext = globalThis.AudioContext, oldFetch = globalThis.fetch;
  globalThis.AudioContext = Context;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 404 });
    const s = new SampleEngine();
    await s.load();
    assert.ok(s.synthetic && s.ready);
    const result = await s.play([{ t: 0, notes: [21, 60, 108], dur: 1, vel: 0.8 }]);
    assert.equal(s.voices.size, 3); assert.ok(result.endsIn > 1);
    for (const n of [21, 60, 108]) {
      const data = s.buffers.get(n).getChannelData();
      const peak = data.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
      assert.ok(data.every(Number.isFinite) && Math.abs(peak - 0.5) < 1e-6, `note ${n}`);
    }
    globalThis.fetch = async () => ({ ok: false, status: 500 });
    const broken = new SampleEngine();
    await assert.rejects(broken.load(), /HTTP 500/);
    assert.ok(!broken.synthetic && !broken.ready);
  } finally { globalThis.AudioContext = oldContext; globalThis.fetch = oldFetch; }
});

test('sample monitoring isolates channels and sostenuto, clears sustain on panic and bounds active polyphony', () => {
  const old = globalThis.AudioContext; globalThis.AudioContext = Context;
  try {
    const s = new SampleEngine();
    for (let n = 0; n < 128; n++) s.buffers.set(n, { duration: 8 });
    s.live([144, 60, 70]); s.live([145, 60, 70]);
    s.live([176, 66, 127]); s.live([128, 60, 0]); s.live([129, 60, 0]);
    assert.equal(s.held.size, 1);
    s.live([176, 66, 0]); assert.equal(s.held.size, 0);
    s.live([176, 64, 127]); s.live([144, 60, 70]); s.live([128, 60, 0]);
    assert.equal(s.held.size, 1);
    s.stopAll(); assert.equal(s.held.size, 0); assert.equal(s.sustained.size, 0);
    s.live([144, 60, 70]); s.live([128, 60, 0]); assert.equal(s.held.size, 0);
    for (let n = 0; n < 128; n++) s.live([144, n, 70]);
    assert.ok(s.voices.size <= 96);
    s.stopAll(); assert.equal(s.voices.size, 0);
  } finally { globalThis.AudioContext = old; }
});

test('Pianoteq commands arrive in order and HTTP failures are not success-shaped', async () => {
  const old = globalThis.fetch; const requests = [], errors = [];
  globalThis.fetch = async (url) => { await new Promise((r) => setTimeout(r, 3)); requests.push(url); return new Response('{"ok":true}'); };
  try {
    const p = new PianoteqEngine((e) => errors.push(e));
    await Promise.all([p.play([{ t: 0, notes: [60], dur: 1 }]), p.stopAll()]);
    assert.deepEqual(requests, ['/api/pianoteq/play', '/api/pianoteq/stop?all']);
    globalThis.fetch = async () => new Response('{"error":"device lost"}', { status: 503 });
    await assert.rejects(p.play([{ t: 0, notes: [60], dur: 1 }]), /device lost/);
    assert.equal(p.state, 'unavailable'); assert.equal(errors.length, 1);
  } finally { globalThis.fetch = old; }
});

test('script stop does not discard a live note-off queued behind an in-flight Pianoteq request', async () => {
  const oldFetch = globalThis.fetch, received = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async (url, options) => {
    received.push([url, options.body && JSON.parse(options.body)]);
    if (received.length === 1) await gate;
    return new Response('{"ok":true}');
  };
  try {
    const engine = new PianoteqEngine();
    engine.live([144, 60, 80]); engine.live([128, 60, 0]);
    const stopped = engine.stopAll(false);
    release(); await stopped;
    for (let i = 0; i < 20 && engine._busy; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(received.filter(([url]) => url.endsWith('/midi')).map(([, body]) => body.bytes),
      [[144, 60, 80], [128, 60, 0]]);
    assert.equal(engine._busy, false);
  } finally { globalThis.fetch = oldFetch; }
});

test('a delayed MIDI request drains large bursts in valid ordered batches instead of losing note-offs', async () => {
  const oldFetch = globalThis.fetch, received = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/midi')) {
      const bytes = JSON.parse(options.body).bytes;
      validateMidi(bytes); received.push(bytes);
      if (received.length === 1) await gate;
    }
    return new Response('{"ok":true}');
  };
  try {
    const engine = new PianoteqEngine();
    const expected = [];
    for (let i = 0; i < 2000; i++) {
      const message = [i % 2 ? 0x80 : 0x90, 60 + i % 12, i % 2 ? 0 : 70];
      expected.push(...message); engine.live(message);
    }
    release();
    for (let i = 0; i < 100 && engine._busy; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(received.flat(), expected);
    assert.ok(received.length >= 3 && received.every((bytes) => bytes.length <= 4095));
    assert.equal(engine._pending.length, 0);
  } finally { release(); globalThis.fetch = oldFetch; }
});

test('an extreme stalled MIDI flood is bounded and explicitly panics rather than keeping an unbounded queue', async () => {
  const oldFetch = globalThis.fetch, received = [], errors = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async (url) => {
    received.push(url);
    if (received.length === 1) await gate;
    return new Response('{"ok":true}');
  };
  try {
    const engine = new PianoteqEngine((e) => errors.push(e.message));
    for (let i = 0; i < 25000; i++) engine.live([144, i % 128, 70]);
    assert.ok(engine._pending.length <= 4095 * 16);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /saturó/);
    release(); await engine.queue;
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(received.includes('/api/pianoteq/stop?all'));
    assert.equal(engine._pending.length, 0);
    assert.equal(engine._midiBlocked, false);
  } finally { release(); globalThis.fetch = oldFetch; }
});

test('browser saves serialize revisions, preserve pending offline work and refuse a conflict', async () => {
  const oldFetch = globalThis.fetch, oldStorage = globalThis.localStorage;
  let cache = null, revision = 0; const puts = [];
  globalThis.localStorage = { getItem: () => cache, setItem: (_, v) => { cache = v; } };
  globalThis.fetch = async (url, opt) => {
    if (opt?.method !== 'PUT') return Response.json(normalizeProgress({}), { headers: { ETag: '"0"' } });
    puts.push(opt.headers['If-Match']);
    await new Promise((r) => setTimeout(r, 5));
    return new Response(JSON.stringify({ revision: ++revision }));
  };
  try {
    const s = new ProgressStore(); await s.load();
    s.data.settings.sessionLength = 30; const first = s.save(true);
    s.data.settings.sessionLength = 40; s.save(true);
    await first;
    assert.deepEqual(puts, ['"0"', '"1"']);
    assert.equal(JSON.parse(cache).dirty, false);
    globalThis.fetch = async () => { throw new Error('offline'); };
    s.data.settings.sessionLength = 50; await s.save(true);
    assert.equal(JSON.parse(cache).dirty, true);
    globalThis.fetch = async () => Response.json(normalizeProgress({}), { headers: { ETag: '"2"' } });
    const restarted = new ProgressStore(); await restarted.load();
    assert.equal(restarted.data.settings.sessionLength, 50);
    assert.ok(restarted.pending);
    globalThis.fetch = async () => new Response('{}', { status: 409 });
    await restarted.flush();
    assert.ok(restarted.conflict);
    assert.ok(restarted.pending);
    globalThis.fetch = async () => Response.json(normalizeProgress({}), { headers: { ETag: '"2"' } });
    const conflictedReload = new ProgressStore(); await conflictedReload.load();
    assert.ok(conflictedReload.conflict);
    await conflictedReload.flush();
    assert.ok(conflictedReload.pending);
    globalThis.fetch = async () => Response.json(normalizeProgress({ settings: { sessionLength: 70 } }), { headers: { ETag: '"remote-version"' } });
    await assert.rejects(restarted.loadServer(),/Falta verificar/);
    const downloaded=JSON.stringify(restarted.data);
    restarted.data.settings.sessionLength=51;
    await assert.rejects(restarted.loadServer(downloaded),/desde la descarga/);
    assert.ok(restarted.conflict && restarted.pending);
    restarted.data.settings.sessionLength=50;
    await restarted.loadServer(downloaded);
    assert.equal(restarted.data.settings.sessionLength, 70);
    assert.equal(restarted.revision, 'remote-version');
    assert.equal(restarted.conflict, false); assert.equal(restarted.pending, null);
    assert.equal(JSON.parse(cache).dirty, false);
  } finally { globalThis.fetch = oldFetch; globalThis.localStorage = oldStorage; }
});

test('readiness ignores assistance and old-level items; due reviews are not stretched by repeated same-day drills', () => {
  const s = emptyExerciseState();
  const day = new Date(2026, 10, 26, 12).getTime();
  for (let i = 0; i < 30; i++) recordAnswer(s, { item: 0, ok: true, rtMs: 7000, now: day });
  assert.equal(s.items[0].interval, 1);
  recordAnswer(s, { item: 0, ok: true, rtMs: 7000, now: day + 86400000 });
  assert.equal(s.items[0].interval, 3);
  recordAnswer(s, { item: 0, ok: true, rtMs: 1000, assisted: true, now: day + 4 * 86400000 });
  assert.equal(s.items[0].interval, 3);
  assert.ok(masteryStatus(s, [0]).mastered);
  assert.equal(masteryStatus(s, [7]).mastered, false);
  assert.equal(pickItem(s, [0], rng(5), [0, 0]), 0);
  assert.throws(() => pickItem(s, []));
});

test('selection never substitutes a pinned instrument or a similarly named output and ignores late old callbacks', () => {
  const m = new Midi(), attacks=[];
  m.addEventListener('noteon',(e)=>attacks.push(e.detail.note));
  const a={name:'Piano 1',id:'a',state:'connected'}, b={name:'Piano 2',id:'b',state:'connected'};
  const other={name:'Piano 3',id:'out',state:'connected'};
  m.access = { inputs:new Map([[a.id,a],[b.id,b]]), outputs:new Map([['o',other]]) };
  m._scan();
  assert.equal(m.issue,'ambiguous'); assert.deepEqual(m.inputs,[]);
  m.prefer(a.name); assert.equal(m.deviceName,'Piano 1');
  assert.equal(m.findOutput(),undefined);
  m.access.outputs.set('same',{...other,name:a.name,id:'other'});
  m._scan(); assert.equal(m.findOutput().id,'other');
  const stale=a.onmidimessage;
  a.state='disconnected'; m._scan();
  assert.equal(m.issue,'missing'); assert.deepEqual(m.inputs,[]); assert.equal(m.findOutput(),undefined);
  stale({data:[144,60,80],timeStamp:20}); assert.deepEqual(attacks,[]);
  m.prefer(''); assert.equal(m.deviceName,'Piano 2');
  a.state='connected'; m._scan(); assert.equal(m.deviceName,'Piano 2');
  m.prefer(a.name,2);
  for (const data of [[144,60,60],[145,61,60],[129,61,0],[145,61,70]]) a.onmidimessage({data,timeStamp:50});
  assert.deepEqual(attacks,[61,61]);
  m.prefer(a.name,0); assert.equal(m.held.size,0);
});

test('pedal and key transitions aggregate independent layers until the last release', () => {
  const m=new Midi(), piano={name:'Piano 1',id:'a'}, events=[];
  for(const name of ['pedal','noteon','noteoff']) m.addEventListener(name,(e)=>events.push([name,e.detail.down ?? e.detail.note]));
  for(const data of [[144,60,90],[145,60,90],[176,64,127],[177,64,127],[128,60,0],[177,64,0],[176,121,0],
    [129,60,0],[144,60,90],[176,121,0],[176,120,0]]) m._msg({data,timeStamp:50},piano);
  assert.deepEqual(events,[['noteon',60],['pedal',true],['pedal',false],['noteoff',60],['noteon',60],['noteoff',60]]);
});

test('channel modes cannot stop a model, a screen key or another channel, even with both pedals', async () => {
  const old=globalThis.AudioContext; globalThis.AudioContext=Context;
  try {
    for(const cc of [120,121,123]) {
      const s=new SampleEngine();
      for(const n of [60,61,63,70]) s.buffers.set(n,{duration:8});
      await s.play([{t:0,notes:[70],dur:2}]);
      const model=[...s.voices][0];
      s.live([159,60,80],'screen');
      s.live([144,60,80]); s.live([144,61,80]); s.live([145,63,80]);
      s.live([176,64,127]); s.live([176,66,127]); s.live([128,61,0]);
      s.live([176,cc,0]);
      assert.ok(s.voices.has(model)); assert.ok(s.held.has(128+63));
      assert.equal(s.keysDown.has(60),cc===121);
      assert.equal(s.held.has(61),cc===123);
      assert.equal(s.held.has(60),cc!==120);
      s.releaseInput();
      assert.equal(s.held.size,1); assert.ok(s.voices.has(model));
      s.live([143,60,0],'screen');
      assert.deepEqual([...s.voices],[model]);
    }
  } finally { globalThis.AudioContext=old; }
});

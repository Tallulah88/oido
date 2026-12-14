import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ProgressFiles } from '../lib/storage.mjs';
import { ProgressStore } from '../public/js/store.js';
import { normalizeProgress } from '../public/js/model.js';
import { recordAnswer } from '../public/js/progress.js';
import { chords } from '../public/js/exercises.js';
import { Midi } from '../public/js/midi.js';
import { rng } from '../public/js/theory.js';

test('a page closing while PUT is in flight retains a dirty browser copy until acknowledgement', async () => {
  const oldFetch = globalThis.fetch, oldStorage = globalThis.localStorage;
  let cache, release;
  globalThis.localStorage = { getItem: () => cache, setItem: (_, value) => { cache = value; } };
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async (_, options) => {
    if (options?.method !== 'PUT') return Response.json(normalizeProgress({}), { headers: { ETag: '"0"' } });
    await gate;
    return new Response('{"revision":"saved"}');
  };
  try {
    const store = new ProgressStore(); await store.load();
    store.data.settings.sessionLength = 23;
    const saving = store.save(true);
    store.cache();
    assert.equal(JSON.parse(cache).dirty, true);
    assert.equal(JSON.parse(cache).data.settings.sessionLength, 23);
    release(); await saving;
    assert.equal(JSON.parse(cache).dirty, false);
    assert.equal(JSON.parse(cache).revision, 'saved');
  } finally { release(); globalThis.fetch = oldFetch; globalThis.localStorage = oldStorage; }
});

test('a conflicted draft stays blocked after an offline reload even when its cached token matches the server', async () => {
  const oldFetch = globalThis.fetch, oldStorage = globalThis.localStorage;
  let puts = 0;
  const data = normalizeProgress({ settings: { sessionLength: 91 } });
  globalThis.localStorage = { getItem: () => JSON.stringify({ data, revision: 'remote-new', dirty: true, conflict: true }), setItem() {} };
  globalThis.fetch = async () => { throw new Error('offline'); };
  try {
    const store = new ProgressStore(); await store.load();
    assert.equal(store.conflict, true);
    assert.equal(store.data.settings.sessionLength, 91);
    globalThis.fetch = async () => { puts++; return new Response('{"revision":"overwritten"}'); };
    await store.flush();
    assert.equal(puts, 0); assert.ok(store.pending);
  } finally { globalThis.fetch = oldFetch; globalThis.localStorage = oldStorage; }
});

test('a stale window cannot replace another window’s offline draft, even when it closes', async () => {
  const oldFetch = globalThis.fetch, oldStorage = globalThis.localStorage;
  let cache = null;
  globalThis.localStorage = { getItem: () => cache, setItem: (_, value) => { cache = value; } };
  globalThis.fetch = async () => Response.json(normalizeProgress({}), { headers: { ETag: '"server"' } });
  try {
    const first = new ProgressStore(), stale = new ProgressStore();
    await Promise.all([first.load(), stale.load()]);
    globalThis.fetch = async () => { throw new Error('offline'); };
    first.data.settings.sessionLength = 21;
    await first.save(true);
    const firstDraft = cache;
    assert.equal(JSON.parse(firstDraft).dirty, true);
    assert.equal(stale.cache(), false);
    assert.equal(cache, firstDraft);
    stale.data.settings.sessionLength = 88;
    await stale.save(true);
    assert.equal(cache, firstDraft);
    assert.match(stale.status, /Otra ventana.*no tienen copia local.*exporta/);
    assert.equal(stale.data.settings.sessionLength, 88);
    const restored = new ProgressStore(); await restored.load();
    assert.equal(restored.data.settings.sessionLength, 21);
    assert.ok(restored.pending);
  } finally { globalThis.fetch = oldFetch; globalThis.localStorage = oldStorage; }
});

test('an offline quota error does not claim safety and an unrecognized draft survives until explicitly removed', async () => {
  const oldFetch = globalThis.fetch, oldStorage = globalThis.localStorage;
  let cache = null, quota = true;
  globalThis.localStorage = { getItem: () => cache,
    setItem: (_, value) => { if (quota) throw new DOMException('Full', 'QuotaExceededError'); cache = value; } };
  globalThis.fetch = async () => { throw new Error('offline'); };
  try {
    const store = new ProgressStore(); await store.load();
    store.data.settings.sessionLength = 27;
    await store.save(true);
    assert.match(store.status, /No hay una copia local actualizada.*exporta/);
    assert.ok(store.pending);
    quota = false; cache = 'incomplete JSON';
    await store.flush();
    assert.equal(cache, 'incomplete JSON');
    cache = null;
    await store.flush();
    assert.equal(JSON.parse(cache).data.settings.sessionLength, 27);
    assert.match(store.status, /La copia local está pendiente de guardar/);
    globalThis.fetch = async () => new Response('{"revision":"ack"}');
    await store.flush();
    assert.equal(JSON.parse(cache).dirty, false);
    assert.equal(store.status, '');
  } finally { globalThis.fetch = oldFetch; globalThis.localStorage = oldStorage; }
});

test('a future schema is refused without renaming, normalizing away or overwriting its progress', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-future-'));
  try {
    const text = '{"version":8,"newSkill":{"valuable":"untouched"}}';
    fs.writeFileSync(path.join(dir, 'progress.json'), text);
    assert.throws(() => new ProgressFiles(dir), /versión más nueva/);
    assert.equal(fs.readFileSync(path.join(dir, 'progress.json'), 'utf8'), text);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['backups', 'progress.json']);
    assert.throws(() => normalizeProgress(JSON.parse(text)), /versión más nueva/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a failed atomic replacement leaves the acknowledged file and revision intact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-write-fault-'));
  const rename = fs.renameSync;
  try {
    const files = new ProgressFiles(dir);
    files.save(normalizeProgress({}), '0');
    const before = fs.readFileSync(files.file), revision = files.revision;
    fs.renameSync = () => { const e = new Error('Injected sharing violation'); e.code = 'EPERM'; throw e; };
    assert.throws(() => files.save(normalizeProgress({ settings: { sessionLength: 20 } }), revision), /sharing violation/);
    assert.deepEqual(fs.readFileSync(files.file), before);
    assert.equal(files.revision, revision);
    assert.ok(!fs.readdirSync(dir).some((name) => name.endsWith('.tmp')));
  } finally { fs.renameSync = rename; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('thirty thousand MIDI interactions and ten thousand scored trials remain bounded across normalization', () => {
  const midi = new Midi(), piano = { id: 'test', name: 'Clavinova', state: 'connected' };
  const random = rng(732), data = normalizeProgress({});
  midi.access = { inputs: new Map([['p', piano]]), outputs: new Map() }; midi._scan();
  for (let i = 0; i < 10000; i++) {
    const channel = i % 16, note = 36 + Math.floor(random() * 49);
    midi._msg({ data: [0x90 + channel, note, 90], timeStamp: i }, piano);
    midi._msg({ data: [0xb0 + channel, 64, i % 2 ? 127 : 0], timeStamp: i + 1 }, piano);
    midi._msg({ data: [0x80 + channel, note, 0], timeStamp: i + 2 }, piano);
    recordAnswer(data.exercises.intervals, { item: i % 13, ok: random() > 0.2, scope: 'stress',
      variant: String(i % 12), now: 1_800_000_000_000 + i * 1000 });
  }
  assert.equal(midi.held.size, 0); assert.ok(midi.pedals.size <= 16);
  piano.state = 'disconnected'; midi._scan(); assert.equal(midi.pedals.size, 0);
  const state = data.exercises.intervals;
  assert.equal(state.total, 10000); assert.equal(state.trials.length, 500); assert.equal(state.recent.length, 120);
  assert.ok(Object.values(state.items).every((s) => s.hist.length <= 20 && s.independentHist.length <= 20 && s.variants.length <= 128));
  const restored = normalizeProgress(data);
  assert.equal(restored.exercises.intervals.total, 10000);
  assert.deepEqual(normalizeProgress(restored), restored);
  assert.ok(Buffer.byteLength(JSON.stringify(restored)) < 250000);
});

test('seeded malformed metadata repairs idempotently without impossible independent percentages or duplicate introductions', () => {
  const random = rng(936);
  const values = [null, [], {}, 'wrong', -1, 0.1, 1, 999999999, true];
  const choose = () => values[Math.floor(random() * values.length)];
  for (let i = 0; i < 500; i++) {
    const raw = { exercises: { functional: { introduced: Array(100).fill(0),
      items: { 0: { n: choose(), independentN: choose(), independentOk: choose(), hist: [0, 1, choose()] } },
      trials: [{ item: 0, ok: 1, at: 0.1, scope: choose(), variant: choose(), source: choose(), rt: choose() }] } } };
    const repaired = normalizeProgress(raw), s = repaired.exercises.functional.items[0];
    assert.ok(s.independentOk <= s.independentN && s.independentN <= s.n);
    assert.deepEqual(repaired.exercises.functional.introduced, [0]);
    assert.deepEqual(normalizeProgress(repaired), repaired);
  }
});

test('chord inversion checks the actual lowest pitch, not input order or an arbitrary octave', () => {
  const q = chords.newQuestion({ settings: { inversions: 'mixed', exactInversion: true }, rand: () => 0.5, items: [0], pick: () => 0 });
  assert.equal(q.inversion, 1);
  assert.equal(chords.evaluate(q, [...q.targets].reverse()).ok, true);
  assert.equal(chords.evaluate(q, q.targets.map((n) => n + 12)).ok, true);
  assert.equal(chords.evaluate(q, [54, 58, 61]).ok, false);
  assert.equal(chords.evaluate(q, [54, 58, 61]).bassOk, false);
  assert.equal(chords.evaluate({ ...q, exactBass: false }, [48 + 6, 52 + 6, 55 + 6]).ok, true);
});

test('abrupt process exits during repeated synchronous commits leave a complete old or new document', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-abrupt-'));
  const storageUrl = pathToFileURL(path.resolve('lib', 'storage.mjs')).href;
  let child;
  try {
    for (let run = 0; run < 4; run++) {
      const folder = path.join(dir, String(run));
      const program = `import {ProgressFiles} from ${JSON.stringify(storageUrl)};
        const files=new ProgressFiles(${JSON.stringify(folder)});
        for(let n=1;n<=2000;n++){
          files.save({settings:{},sessions:[],daily:{"2026-11-26":{n,ok:n}},exercises:{functional:{total:n,correct:n}}},files.revision);
          if(n===1) console.log('ready');
        }`;
      child = spawn(process.execPath, ['--input-type=module', '-e', program], { stdio: ['ignore', 'pipe', 'pipe'] });
      const exited = new Promise((resolve) => child.once('exit', resolve));
      await new Promise((resolve, reject) => {
        child.stdout.once('data', resolve); child.once('error', reject);
        child.once('exit', (code) => { if (code) reject(new Error(`Writer exited ${code}`)); });
      });
      await new Promise((resolve) => setTimeout(resolve, 3 + run * 4));
      child.kill(); await exited;
      const raw = JSON.parse(fs.readFileSync(path.join(folder, 'progress.json')));
      assert.ok(raw.daily['2026-11-26'].n >= 1);
      assert.equal(raw.exercises.functional.total, raw.daily['2026-11-26'].n);
      const recovered = new ProgressFiles(folder);
      assert.equal(recovered.data.daily['2026-11-26'].n, raw.daily['2026-11-26'].n);
    }
  } finally { if (child?.exitCode === null && child?.signalCode === null) child.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});

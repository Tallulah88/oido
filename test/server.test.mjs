import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get as httpGet } from 'node:http';
import { EXERCISES } from '../public/js/exercises.js';
import { normalizeProgress, DEFAULTS } from '../public/js/model.js';
import { recordAnswer } from '../public/js/progress.js';
import { practiceItems, practiceScope } from '../public/js/practice.js';
import { rng } from '../public/js/theory.js';
import { ProgressFiles } from '../lib/storage.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('restoring progress protects the reviewed revision, original file and local audio settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-restore-'));
  try {
    const files = new ProgressFiles(dir);
    const current = normalizeProgress({ settings: { midiIn: 'Local MIDI', pedalControls: false, profiles: [{ id: 'main', engine: 'samples', gainDb: -17 }] } });
    current.exercises.intervals.total = 7;
    const revision = files.save(current, '0');
    const original = fs.readFileSync(files.file);
    const incoming = normalizeProgress({ settings: { midiIn: 'Otro MIDI', rhythmBpm: 120, profiles: [{ id: 'main', engine: 'midi' }] } });
    incoming.exercises.intervals.total = 48;
    incoming.exercises.intervals.level = 2;
    incoming.version = 5;

    assert.throws(() => files.restore({}, revision), { status: 400 });
    assert.throws(() => files.restore({ ...incoming, version: 8 }, revision), { code: 'UNSUPPORTED_VERSION' });
    assert.throws(() => files.restore(incoming, '0'), { status: 409 });
    assert.deepEqual(fs.readFileSync(files.file), original);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')), []);

    const backups = path.join(dir, 'backups');
    fs.renameSync(backups, path.join(dir, 'backups-locked'));
    assert.throws(() => files.restore(incoming, revision), { code: 'ENOENT' });
    assert.deepEqual(fs.readFileSync(files.file), original, 'a failed backup must prevent replacement');
    fs.renameSync(path.join(dir, 'backups-locked'), backups);

    const result = files.restore(incoming, revision);
    assert.deepEqual(fs.readFileSync(path.join(backups, result.backup)), original);
    assert.throws(() => files.restore(incoming, revision), { status: 409 });
    const reloaded = new ProgressFiles(dir);
    assert.equal(reloaded.revision, result.revision);
    assert.equal(reloaded.data.exercises.intervals.total, 48);
    assert.equal(reloaded.data.exercises.intervals.level, 2);
    assert.equal(reloaded.data.settings.rhythmBpm, 120);
    assert.equal(reloaded.data.settings.midiIn, 'Local MIDI');
    assert.equal(reloaded.data.settings.pedalControls, false);
    assert.deepEqual(reloaded.data.settings.profiles, current.settings.profiles);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('auto-exit gives Edge time to send a heartbeat after a long scheduler gap, then still closes when idle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-clock-'));
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      process.argv = [process.execPath, 'server.mjs', '--port', '0', '--no-pianoteq', '--auto-exit', '--data-dir', ${JSON.stringify(dir)}];
      let now = Date.now(), check, closing = false, bound;
      Date.now = () => now;
      const interval = globalThis.setInterval, log = console.log;
      globalThis.setInterval = (fn, delay) => delay === 10000 ? (check = fn) : interval(fn, delay);
      const started = new Promise((resolve) => { bound = resolve; });
      console.log = (at, text, ...rest) => {
        const match = text?.match(/^Oído at http:\\/\\/localhost:(\\d+)$/);
        if (match) bound('http://127.0.0.1:' + match[1]);
        if (text === 'Shutting down') closing = true;
        log(at, text, ...rest);
      };
      await import('./server.mjs');
      const url = await started;
      const advance = (ms) => { now += ms; check(); };
      advance(600000);
      assert.equal(closing, false);
      assert.equal((await fetch(url + '/api/heartbeat')).status, 200);
      for (let i = 0; i < 9; i++) advance(10000);
      assert.equal(closing, false);
      advance(10000);
      assert.equal(closing, true);
      console.log('', 'Clock regression verified');
    `], { cwd: root, encoding: 'utf8', timeout: 8000 });
    assert.match(output, /Clock regression verified/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function longTermProgress() {
  const data = normalizeProgress({}), rand = rng(825), now = 1_800_000_000_000;
  for (const [id, ex] of Object.entries(EXERCISES)) {
    const state = data.exercises[id], configs = new Map();
    for (let level = 0; level < ex.levels.length; level++) for (let i = 0; i < 80; i++) {
      const settings = { ...DEFAULTS,
        fixedKey: ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'F♯'][i % 8], keyMode: i % 2 ? 'random' : 'fixed',
        keyChangeEvery: 2 + i % 6, contextMode: i % 3 ? 'always' : 'keychange', range: i % 2 ? 'wide' : 'narrow',
        exactOctave: !!(i % 3), intervalMode: ['ascending', 'descending', 'harmonic'][i % 3],
        inversions: i % 2 ? 'root' : 'mixed', exactInversion: !!(i % 3), wash: !!(i % 3),
        readingClef: ['treble', 'bass', 'mixed'][i % 3], rhythmMode: i % 2 ? 'read' : 'ear', rhythmBpm: 40 + i };
      configs.set(practiceScope(id, settings, level), { settings, level });
    }
    for (let turn = 0; turn < 800; turn++) for (const [scope, c] of [...configs].slice(-32)) {
      state.level = c.level;
      const items = practiceItems(ex, c.settings, c.level), item = items[turn % items.length];
      const q = ex.newQuestion({ settings: c.settings, state, items, pick: () => item, rand, session: { n: turn, lastItems: [] } });
      recordAnswer(state, { item: q.item, answer: q.item, ok: true, rtMs: 1600, scope,
        variant: String(q.variant ?? q.tonic ?? q.anchor ?? q.root ?? q.target), now: now + turn * 1000,
        ...(id === 'rhythm' && q.onsets ? { timing: { count: q.onsets.length, expected: q.onsets.length, tempoRatio: 1, maxBeatError: 0.03, issue: 'none' } } : {}) });
    }
  }
  for (let i = 0; i < 6000; i++) data.daily[new Date(now - i * 86400000).toISOString().slice(0, 10)] = { n: 18, ok: 16 };
  data.sessions = Array.from({ length: 500 }, (_, i) => ({ ex: 'functional', date: new Date(now - i * 86400000).toISOString(),
    n: 18, ok: 16, independentN: 18, independentOk: 16, sec: 300, level: 0, endLevel: 0,
    scope: practiceScope('functional', data.settings, 0), mode: 'practice' }));
  return normalizeProgress(data);
}

test('isolated HTTP integration: revisions, validation, corrupt data recovery, IR collision and bounded lifecycle', async () => {
  const large = longTermProgress(), body = JSON.stringify(large);
  assert.ok(Buffer.byteLength(body) > 2e6 && Buffer.byteLength(body) < 4e6);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-server-'));
  let proc, stage = 'startup';
  const start = async () => {
    proc = spawn(process.execPath, [path.join(root, 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    const port = await new Promise((resolve, reject) => {
      let text = '';
      const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 10000);
      proc.stdout.on('data', (s) => {
        text += s;
        const match = text.match(/Oído at http:\/\/localhost:(\d+)/);
        if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
      });
      proc.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${text}`)); });
    });
    return `http://127.0.0.1:${port}`;
  };
  const stop = async (url) => {
    const exited = new Promise((r) => proc.once('exit', r));
    await fetch(url + '/api/shutdown', { method: 'POST' });
    await exited;
  };
  try {
    let url = await start();
    const audioPost = (op, body, key) => fetch(url + '/api/' + op, {method:'POST', body:JSON.stringify(body),
      headers:key ? {'X-Oido-Window':key.windowId,'X-Oido-Generation':key.generation} : {}});
    const owner = await (await audioPost('audio/acquire', {windowId:'a7885d80-6ccc-4e49-935b-000179c9f3f4'})).json();
    const other = {windowId:'6017ef51-e034-4732-845b-216983316533'};
    assert.equal((await audioPost('audio/acquire',other)).status,409);
    assert.equal((await audioPost('audio/renew',owner)).status,200);
    for (const [op,body] of [['live/stop?all'],['live/close'],['live/midi',{bytes:[144,60,12]}],
        ['live/gain',{gainDb:0}], ['live/bypass',{bypass:true}], ['pianoteq/activate',{}],
        ['pianoteq/midi',{bytes:[144,60,1]}], ['pianoteq/stop?all'], ['pianoteq/close'], ['pianoteq/retry'],
        ['pianoteq/play',{events:[{t:0,notes:[60],dur:1}]}], ['pianoteq/preset',{name:'Test',bank:''}]]) {
      assert.equal((await audioPost(op, body)).status,409,op);
    }
    const newKey = await (await audioPost('audio/acquire', owner)).json();
    assert.equal((await audioPost('live/stop', {}, owner)).status,409);
    assert.equal((await audioPost('live/stop', {}, newKey)).status,200);
    assert.equal((await (await audioPost('audio/release',owner)).json()).accepted,false);
    assert.equal((await (await audioPost('audio/release',{...newKey,immediate:true})).json()).lastRelease,'closed');
    const get = await fetch(url + '/api/progress');
    assert.equal(get.headers.get('ETag'), '"0"'); assert.equal(await get.json(), null);
    assert.equal((await (await fetch(url + '/api/heartbeat')).json()).app, 'oido');
    const put = (revision, body = {}) => fetch(url + '/api/progress', { method: 'PUT', body: JSON.stringify(body), headers: { 'If-Match': `"${revision}"` } });
    assert.equal((await fetch(url + '/api/progress', { method: 'PUT', body: '{}' })).status, 428);
    stage = 'initial writes';
    assert.equal((await put(0)).status, 400);
    assert.equal((await put(0, { settings: { sessionLength: 20 } })).status, 400);
    const results = await Promise.all([20, 90].map((sessionLength) => put(0, normalizeProgress({ settings: { sessionLength } }))));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const current = await fetch(url + '/api/progress');
    const revision = current.headers.get('ETag').replaceAll('"', '');
    assert.match(revision, /^[a-f0-9]{64}$/);
    const saved = await current.json(); assert.ok([20, 90].includes(saved.settings.sessionLength));
    assert.equal((await put(revision, normalizeProgress({ settings: { sessionLength: 0 } }))).status, 200);
    assert.equal((await put(revision, [])).status, 400);
    const beforeEdit = (await fetch(url + '/api/progress')).headers.get('ETag').replaceAll('"', '');
    const external = JSON.parse(fs.readFileSync(path.join(dir, 'progress.json')));
    external.settings.sessionLength = 65;
    fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify(external));
    assert.equal((await put(beforeEdit)).status, 409);
    const edited = await fetch(url + '/api/progress');
    assert.equal((await edited.json()).settings.sessionLength, 65);
    const externalRevision = edited.headers.get('ETag');
    stage = 'audio validation';
    const invalid = await fetch(url + '/api/pianoteq/midi', { method: 'POST', body: '{"bytes":[240,1,2]}' });
    assert.equal(invalid.status, 400);
    assert.equal((await fetch(url + '/api/pianoteq/presets')).status, 409, 'no catalogue without a running standalone Pianoteq');
    for (const bad of ['{}', '{"name":""}', '{"name":"x","bank":7}']) assert.equal((await fetch(url + '/api/pianoteq/preset', { method: 'POST', body: bad })).status, 400, bad);
    const wish = await (await fetch(url + '/api/pianoteq/preset', { method: 'POST', body: '{"name":"Erard Close Mic","bank":""}' })).json();
    assert.equal(wish.requested?.name, 'Erard Close Mic'); assert.notEqual(wish.state, 'ready');
    const script = await fetch(url + '/api/pianoteq/play', { method: 'POST', body: '{"events":[{"t":0,"notes":[60],"dur":-1}]}' });
    assert.equal(script.status, 400);
    assert.equal((await (await fetch(url + '/api/live/status')).json()).available, false);
    const profile = { engine: 'live', api: 'wasapi', device: 'Any output', block: 0, exclusive: false, gain: 0 };
    for (const correction of ['user-ir/%ZZ.wav', 'user-ir/%2e%2e%5csecret.wav', '../secret.wav']) {
      const request = { profile: { ...profile, correction } };
      const r = await fetch(url + '/api/live/configure', { method: 'POST', body: JSON.stringify(request) });
      assert.equal(r.status, 400); assert.match((await r.json()).error, /corrección/);
    }
    for (const request of [{ profile: null }, { profile: { ...profile, device: '' } }, { profile: { ...profile, engine: 'samples' } }]) {
      const r = await fetch(url + '/api/live/configure', { method: 'POST', body: JSON.stringify(request) });
      assert.equal(r.status, 400, JSON.stringify(request));
    }
    assert.equal((await fetch(url + '/api/live/play', { method: 'POST', body: '{"events":[{"t":0,"notes":[60],"dur":-1}]}' })).status, 400);
    for (const gainDb of [13, -41, '0', null]) {
      assert.equal((await fetch(url + '/api/live/gain', { method: 'POST', body: JSON.stringify({ gainDb }) })).status, 400, String(gainDb));
    }
    // without an active live stream a valid gain is stored with the profile and applied on the next configure
    assert.deepEqual(await (await fetch(url + '/api/live/gain', { method: 'POST', body: '{"gainDb":-6}' })).json(), { applied: false });
    for (const bypass of [1, 'true', null]) {
      assert.equal((await fetch(url + '/api/live/bypass', { method: 'POST', body: JSON.stringify({ bypass }) })).status, 400, String(bypass));
    }
    assert.deepEqual(await (await fetch(url + '/api/live/bypass', { method: 'POST', body: '{"bypass":true}' })).json(), { applied: false });
    assert.equal((await fetch(url + '/api/live/close', { method: 'POST' })).status, 200);
    assert.equal((await fetch(url + '/api/pianoteq/close', { method: 'POST' })).status, 200);
    assert.equal((await fetch(url + '/api/pianoteq/retry', { method: 'POST' })).status, 200);
    assert.equal((await (await fetch(url + '/api/pianoteq/status')).json()).state, 'off');
    const malformed = await fetch(url + '/api/pianoteq/play', { method: 'POST', body: '{oops' });
    assert.equal(malformed.status, 400);
    const blocked = await fetch(url + '/api/shutdown', { method: 'POST', headers: { Origin: 'https://unrelated.invalid' } });
    assert.equal(blocked.status, 403);
    const wrongHost = await new Promise((resolve, reject) => {
      const req = httpGet(url + '/api/progress', { headers: { Host: 'rebinding.invalid' } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
    });
    assert.equal(wrongHost, 403);
    assert.equal((await fetch(url + '/api/shutdown', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await fetch(url + '/%zz')).status, 400);
    assert.match((await fetch(url + '/')).headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
    stage = 'IR validation';
    // Synthetic impulse: the real public/ir files are private and absent from a fresh clone.
    const ir = Buffer.alloc(44 + 4800 * 2);
    ir.write('RIFF', 0); ir.writeUInt32LE(ir.length - 8, 4); ir.write('WAVEfmt ', 8);
    ir.writeUInt32LE(16, 16); ir.writeUInt16LE(1, 20); ir.writeUInt16LE(1, 22);
    ir.writeUInt32LE(48000, 24); ir.writeUInt32LE(96000, 28); ir.writeUInt16LE(2, 32); ir.writeUInt16LE(16, 34);
    ir.write('data', 36); ir.writeUInt32LE(4800 * 2, 40);
    for (let i = 0; i < 4800; i++) ir.writeInt16LE(Math.round(16000 * Math.exp(-i / 400) * (i % 2 ? -1 : 1)), 44 + 2 * i);
    assert.equal((await fetch(url + '/api/ir?name=test.wav', { method: 'POST', body: ir })).status, 200);
    assert.equal((await fetch(url + '/api/ir?name=test.wav', { method: 'POST', body: ir })).status, 409);
    assert.equal((await fetch(url + '/api/ir?name=broken.wav', { method: 'POST', body: 'RIFF0000WAVE' })).status, 400);
    // Deleting uses the stored file name: "sala.wav.wav" (shown as "sala.wav") must not remove "sala.wav".
    assert.equal((await fetch(url + '/api/ir?name=sala.wav.wav', { method: 'POST', body: ir })).status, 200);
    assert.equal((await fetch(url + '/api/ir?name=sala.wav', { method: 'POST', body: ir })).status, 200);
    const stored = (await (await fetch(url + '/api/ir')).json()).find((i) => i.url === 'user-ir/sala.wav.wav');
    assert.ok(stored);
    const afterDelete = await (await fetch(url + `/api/ir?file=${stored.url.split('/')[1]}`, { method: 'DELETE' })).json();
    assert.deepEqual(afterDelete.filter((i) => i.url.startsWith('user-ir/sala')).map((i) => i.url), ['user-ir/sala.wav']);
    assert.equal((await fetch(url + '/api/ir?file=..%2Fprogress.json', { method: 'DELETE' })).status, 404);
    assert.equal((await fetch(url + '/api/ir?file=sala.wav.wav', { method: 'DELETE' })).status, 404);
    assert.equal((await fetch(url + '/api/unknown')).status, 404);
    assert.equal((await (await fetch(url + '/api/diagnostics')).json()).pianoteq.owned, false);
    stage = 'first shutdown';
    await stop(url);
    stage = 'restart';
    url = await start();
    assert.equal((await fetch(url + '/api/progress')).headers.get('ETag'), externalRevision);
    assert.equal((await put(beforeEdit)).status, 409);
    stage = 'large history';
    const updated = await put(externalRevision.replaceAll('"', ''), large).catch((cause) => { throw new Error('Saving large valid history failed', { cause }); });
    assert.equal(updated.status, 200, 'Bounded contextual history must remain saveable over years of daily practice');
    const largeRevision = (await updated.json()).revision;
    assert.deepEqual(await (await fetch(url + '/api/progress')).json(), large);
    const oversize = await fetch(url + '/api/progress', { method: 'PUT',
      body: body + ' '.repeat(4e6), headers: { 'If-Match': `"${largeRevision}"` } })
      .catch((cause) => { throw new Error('Oversized request did not return a controlled rejection', { cause }); });
    assert.equal(oversize.status, 413);
    assert.match((await oversize.json()).error, /demasiado grande/i);
    const afterOversize = await fetch(url + '/api/progress');
    assert.equal(afterOversize.headers.get('ETag'), `"${largeRevision}"`);
    assert.deepEqual(await afterOversize.json(), large);
    stage = 'large-history shutdown';
    await stop(url);
    fs.writeFileSync(path.join(dir, 'progress.json'), 'truncated');
    stage = 'corrupt recovery';
    url = await start();
    const restored = await fetch(url + '/api/progress');
    assert.match(decodeURIComponent(restored.headers.get('X-Oido-Notice')), /recuperó/);
    assert.ok(await restored.json());
    await stop(url); proc = null;
  } catch (cause) {
    throw new Error(`HTTP integration failed during ${stage}`, { cause });
  } finally {
    if (proc?.exitCode === null) proc.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('private Pianoteq preferences disable native MIDI but preserve licence, preset and driver without touching the source', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-prefs-'));
  try {
    const source = path.join(dir, 'source.prefs'), dest = path.join(dir, 'private.prefs');
    const xml = '<PROPERTIES><VALUE name="licence" val="test-placeholder"/><VALUE name="midi-setup"><midi-setup listen-all="1"><device name="Clavinova-1"/></midi-setup></VALUE><VALUE name="audio-setup"><DEVICESETUP deviceType="ASIO"/></VALUE></PROPERTIES>';
    fs.writeFileSync(source, xml);
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'tools', 'prepare-pianoteq.ps1'), '-Source', source, '-Destination', dest], { windowsHide: true });
    const prepared = fs.readFileSync(dest, 'utf8');
    assert.equal(fs.readFileSync(source, 'utf8'), xml);
    assert.match(prepared, /licence" val="test-placeholder"/);
    assert.match(prepared, /deviceType="ASIO"/);
    assert.match(prepared, /midi-setup listen-all="0"/);
    assert.ok(!prepared.includes('Clavinova-1'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a public clone without rendered samples or room IRs starts cleanly; --assets-dir serves only samples/ and ir/', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-assets-')), assets = path.join(dir, 'assets');
  fs.mkdirSync(path.join(assets, 'ir'), { recursive: true });
  const proc = spawn(process.execPath, [path.join(root, 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', dir, '--assets-dir', assets], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const url = await new Promise((resolve, reject) => {
      let text = '';
      const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 10000);
      proc.stdout.on('data', (s) => { text += s; const m = text.match(/Oído at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(timeout); resolve(`http://127.0.0.1:${m[1]}`); } });
    });
    const manifest = await fetch(url + '/samples/skex-warm/manifest.json');
    assert.equal(manifest.status, 200);
    assert.deepEqual(await manifest.json(), { missing: true });
    assert.equal((await fetch(url + '/samples/skex-warm/60.ogg')).status, 404);
    assert.equal((await fetch(url + '/samples/../server.mjs')).status, 404);
    assert.deepEqual(await (await fetch(url + '/api/ir')).json(), []);
    assert.equal((await fetch(url + '/index.html')).status, 200, 'the app itself still comes from public/');
    assert.notEqual((await (await fetch(url + '/api/pianoteq/status')).json()).state, 'ready');
  } finally {
    proc.kill();
    await new Promise((r) => proc.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /api/songs reads data/songs/*.json, validates each file and reports the broken ones by name', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-songs-')), songsDir = path.join(dir, 'songs');
  fs.mkdirSync(songsDir, { recursive: true });
  const good = { title: 'Noche', key: 'C', time: [3, 4], bpm: 75, rh: 'G4h. | E4h.', lh: 'C3h. | C3h.' };
  fs.writeFileSync(path.join(songsDir, 'b-buena.json'), '\uFEFF' + JSON.stringify(good));
  fs.writeFileSync(path.join(songsDir, 'a-rota.json'), '{ "title": ');
  fs.writeFileSync(path.join(songsDir, 'c-mal-compas.json'), JSON.stringify({ ...good, rh: 'G4q | E4h.' }));
  fs.writeFileSync(path.join(songsDir, 'notas.txt'), 'ignored');
  const proc = spawn(process.execPath, [path.join(root, 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const url = await new Promise((resolve, reject) => {
      let text = '';
      const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 10000);
      proc.stdout.on('data', (s) => { text += s; const m = text.match(/Oído at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(timeout); resolve(`http://127.0.0.1:${m[1]}`); } });
    });
    const lib = await (await fetch(url + '/api/songs')).json();
    assert.deepEqual(lib.songs.map((s) => s.file), ['b-buena.json']);
    assert.equal(lib.songs[0].song.title, 'Noche');
    assert.deepEqual(lib.errors.map((e) => e.file), ['a-rota.json', 'c-mal-compas.json']);
    assert.match(lib.errors[0].error, /no es JSON válido \(línea 1, columna \d+\)/);
  } finally {
    proc.kill();
    await new Promise((r) => proc.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('song library API: batch check, duplicates, reviewed updates, no attachments, undo and the AI kit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-lib-')), songsDir = path.join(dir, 'songs');
  fs.mkdirSync(songsDir, { recursive: true });
  const base = { title: 'Noche de paz', composer: 'Gruber', arranger: 'Ana', key: 'C', time: [3, 4], bpm: 75, rh: 'G4h. | E4h.', lh: 'C3h. | C3h.' };
  fs.writeFileSync(path.join(songsDir, 'noche.json'), JSON.stringify(base));
  fs.writeFileSync(path.join(songsDir, 'otra.json'), JSON.stringify({ ...base, id: 4242, title: 'Otra', rh: 'C5h. | C5h.' }));
  const proc = spawn(process.execPath, [path.join(root, 'server.mjs'), '--port', '0', '--no-pianoteq', '--data-dir', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const url = await new Promise((resolve, reject) => {
      let text = '';
      const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 10000);
      proc.stdout.on('data', (s) => { text += s; const m = text.match(/Oído at http:\/\/localhost:(\d+)/); if (m) { clearTimeout(timeout); resolve(`http://127.0.0.1:${m[1]}`); } });
    });
    const post = async (op, body, raw) => {
      const res = await fetch(`${url}/api/song-library/${op}`, { method: 'POST', body: raw ?? JSON.stringify(body), headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } });
      return { status: res.status, body: await res.json() };
    };
    const files = [
      { name: 'identica.json', text: JSON.stringify({ ...base, notes: 'otra nota' }) },
      { name: 'version.json', text: '```json\n' + JSON.stringify({ ...base, rh: 'G4h. | F4h.' }) + '\n```' },
      { name: 'arreglo.json', text: JSON.stringify({ ...base, arranger: 'Luis', rh: 'E4h. | C4h.' }) },
      { name: 'rota.json', text: '{"title": "x",' },
      { name: 'mala.json', text: JSON.stringify({ ...base, rh: 'G4q | E4h.' }) },
      { name: 'nueva.json', text: JSON.stringify({ format: 2, id: 4242, title: 'Nueva', key: 'C', time: [4, 4], bpm: 90, rh: '(C4)w', lh: 'C3w' }) },
    ];
    const { body: { files: checked } } = await post('check', { files });
    assert.deepEqual(checked.map((f) => [f.name, f.ok, f.proposal?.action ?? null]), [
      ['identica.json', true, 'skip'], ['version.json', true, 'update'], ['arreglo.json', true, 'new'],
      ['rota.json', false, null], ['mala.json', false, null], ['nueva.json', true, 'new']]);
    assert.equal(checked[1].matches[0].relation, 'version');
    assert.equal(checked[1].compatibility.keepsProgress, true);
    assert.ok(checked[1].warnings.some((w) => /```/.test(w.message)));
    assert.equal(checked[2].matches[0].relation, 'arrangement');
    assert.match(checked[3].error.message, /línea 1, columna/);
    assert.equal(checked[4].error.bar, 1);

    assert.equal((await post('upload?kind=pdf&name=original.pdf', null, '%PDF-1.4 prueba')).status, 404);
    assert.equal((await post('attach', { file:'noche.json' })).status, 404);
    const approved = (file, i) => {
      const { action, target, ticket } = file.options.find((item) => item.action === file.proposal.action);
      return { ...files[i], action, target, ticket };
    };
    const version = approved(checked[1], 1), fresh = approved(checked[5], 5);
    for (const extra of [{ assets:{ pdf:'original.pdf' } }, { report:'informe.pdf' }, { token:'staged' }]) {
      assert.equal((await post('install', { items: [{ ...version, ...extra }] })).status, 400);
    }
    assert.equal((await post('install', { items: [{ ...files[1], action: 'update', target:'noche.json' }] })).status, 428);
    const { body: done } = await post('install', { items: [version, fresh, { ...files[4], action:'new', target:'mala.json', ticket:'invalid' }] });
    assert.deepEqual(done.results.map((r) => r.ok), [true, true, false]);
    assert.equal(done.results[0].file, 'noche.json');
    assert.ok(done.results[1].notes.some((n) => /4242/.test(n)), 'a colliding id is dropped, not shared');
    assert.equal(done.undo.count, 2);
    const updated = JSON.parse(fs.readFileSync(path.join(songsDir, 'noche.json'), 'utf8'));
    assert.equal(updated.rh, 'G4h. | F4h.');
    assert.equal(updated.id, undefined, 'the file name, hence the progress id, is unchanged');
    const created = done.results[1].file;
    assert.equal(JSON.parse(fs.readFileSync(path.join(songsDir, created), 'utf8')).id, undefined);

    const lib = await (await fetch(url + '/api/songs')).json();
    const noche = lib.songs.find((s) => s.file === 'noche.json');
    assert.equal('assets' in noche, false);
    assert.equal((await fetch(`${url}/api/song-library/asset?file=noche.json&kind=pdf`)).status, 404);
    assert.equal(fs.existsSync(path.join(dir, 'song-assets')), false);

    const undo = await post('undo', { id: done.undo.id });
    assert.equal(undo.status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(songsDir, 'noche.json'), 'utf8')), base);
    assert.equal(fs.existsSync(path.join(songsDir, created)), false);
    assert.equal(fs.existsSync(path.join(dir, 'song-assets', 'noche')), false);
    assert.equal((await post('undo', { id: done.undo.id })).status, 404);

    // An undo never discards a later manual edit.
    const reviewed = (await post('check', { files: [files[5]] })).body.files[0];
    const again = (await post('install', { items: [approved(reviewed, 5)] })).body;
    assert.notEqual(again.results[0].id, done.results[1].id);
    fs.appendFileSync(path.join(songsDir, again.results[0].file), '\n');
    const kept = await post('undo', { id: again.undo.id });
    assert.match(kept.body.report[0], /ha cambiado/);
    assert.equal(fs.existsSync(path.join(songsDir, again.results[0].file)), true);

    const kit = await fetch(url + '/api/ai-kit');
    assert.equal(kit.status, 200);
    assert.equal(kit.headers.get('content-type'), 'application/zip');
    assert.match(kit.headers.get('content-disposition'), /Oido-kit-transcripcion-IA-\d{4}-\d\d-\d\d-v3-(?:[a-f0-9]+|sin-git)-[a-f0-9]{12}\.zip/);
    const zipped = Buffer.from(await kit.arrayBuffer());
    assert.equal(zipped.readUInt32LE(0), 0x04034b50);
  } finally {
    proc.kill();
    await new Promise((r) => proc.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

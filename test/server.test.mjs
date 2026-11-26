import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get as httpGet } from 'node:http';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('isolated HTTP integration: revisions, validation, corrupt data recovery, IR collision and bounded lifecycle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-server-'));
  let proc;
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
    const get = await fetch(url + '/api/progress');
    assert.equal(get.headers.get('ETag'), '"0"'); assert.equal(await get.json(), null);
    assert.equal((await (await fetch(url + '/api/heartbeat')).json()).app, 'oido');
    const put = (revision, body = {}) => fetch(url + '/api/progress', { method: 'PUT', body: JSON.stringify(body), headers: { 'If-Match': `"${revision}"` } });
    assert.equal((await fetch(url + '/api/progress', { method: 'PUT', body: '{}' })).status, 428);
    const results = await Promise.all([put(0, { settings: { volume: 0.2 } }), put(0, { settings: { volume: 0.9 } })]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const current = await fetch(url + '/api/progress');
    const revision = current.headers.get('ETag').replaceAll('"', '');
    assert.match(revision, /^[a-f0-9]{64}$/);
    const saved = await current.json(); assert.ok([0.2, 0.9].includes(saved.settings.volume));
    assert.equal((await put(revision, { settings: { sessionLength: 0 } })).status, 200);
    assert.equal((await put(revision, [])).status, 400);
    const beforeEdit = (await fetch(url + '/api/progress')).headers.get('ETag').replaceAll('"', '');
    const external = JSON.parse(fs.readFileSync(path.join(dir, 'progress.json')));
    external.settings.volume = 0.65;
    fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify(external));
    assert.equal((await put(beforeEdit)).status, 409);
    const edited = await fetch(url + '/api/progress');
    assert.equal((await edited.json()).settings.volume, 0.65);
    const externalRevision = edited.headers.get('ETag');
    const invalid = await fetch(url + '/api/pianoteq/midi', { method: 'POST', body: '{"bytes":[240,1,2]}' });
    assert.equal(invalid.status, 400);
    const script = await fetch(url + '/api/pianoteq/play', { method: 'POST', body: '{"events":[{"t":0,"notes":[60],"dur":-1}]}' });
    assert.equal(script.status, 400);
    assert.equal((await (await fetch(url + '/api/live/status')).json()).available, false);
    for (const correction of ['user-ir/%ZZ.wav', 'user-ir/%2e%2e%5csecret.wav', '../secret.wav']) {
      const request = { mode: 'auto', device: 'Line (Clavinova)', gain: 0.12, correction };
      assert.equal((await fetch(url + '/api/live/configure', { method: 'POST', body: JSON.stringify(request) })).status, 400);
    }
    assert.equal((await fetch(url + '/api/live/play', { method: 'POST', body: '{"events":[{"t":0,"notes":[60],"dur":-1}]}' })).status, 400);
    assert.equal((await fetch(url + '/api/live/close', { method: 'POST' })).status, 200);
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
    const ir = fs.readFileSync(path.join(root, 'public', 'ir', 'clp825.wav'));
    assert.equal((await fetch(url + '/api/ir?name=test.wav', { method: 'POST', body: ir })).status, 200);
    assert.equal((await fetch(url + '/api/ir?name=test.wav', { method: 'POST', body: ir })).status, 409);
    assert.equal((await fetch(url + '/api/ir?name=broken.wav', { method: 'POST', body: 'RIFF0000WAVE' })).status, 400);
    assert.equal((await fetch(url + '/api/unknown')).status, 404);
    assert.equal((await (await fetch(url + '/api/diagnostics')).json()).pianoteq.owned, false);
    await stop(url);
    url = await start();
    assert.equal((await fetch(url + '/api/progress')).headers.get('ETag'), externalRevision);
    assert.equal((await put(beforeEdit)).status, 409);
    await stop(url);
    fs.writeFileSync(path.join(dir, 'progress.json'), 'truncated');
    url = await start();
    const restored = await fetch(url + '/api/progress');
    assert.match(decodeURIComponent(restored.headers.get('X-Oido-Notice')), /recuperó/);
    assert.ok(await restored.json());
    await stop(url); proc = null;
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

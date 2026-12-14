import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireDataOwner } from '../lib/data-owner.mjs';
import { ProgressFiles } from '../lib/storage.mjs';
import { normalizeProgress, normalizeProgressBackup, PROGRESS_VERSION, PROGRESS_LIMIT } from '../public/js/model.js';
import { ProgressStore } from '../public/js/store.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const history = (total = 0) => normalizeProgress({ exercises: { reading: { total } } });
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-integrity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = new ProgressFiles(dir);
  const daily = (day = 1) => path.join(files.backups, `progress-2025-03-${String(day).padStart(2, '0')}.json`);
  return { dir, files, daily, file: files.file };
}

test('recovery skips empty, malformed and incoherent histories but respects an identifiable zero', (t) => {
  for (const n of [25, 0]) {
    const { dir, file, daily } = temporary(t);
    const original = Buffer.from([255, 0, 123, 32]);
    fs.writeFileSync(file, original);
    fs.writeFileSync(daily(1), JSON.stringify(history(80)));
    fs.writeFileSync(daily(2), JSON.stringify(history(n)));
    fs.writeFileSync(daily(3), '{}');
    fs.writeFileSync(daily(4), JSON.stringify(history(1)).replace('"total":1', '"total":"1"'));
    fs.writeFileSync(daily(5), '{');
    const recovered = new ProgressFiles(dir);
    assert.equal(recovered.data.exercises.reading.total, n);
    assert.match(recovered.notice, /recuperó progress-2025-03-02.*3 copias/);
    const name = fs.readdirSync(dir).find((s) => s.startsWith('progress.json.damaged-'));
    assert.deepEqual(fs.readFileSync(path.join(dir, name)), original);
    assert.equal(new ProgressFiles(dir).revision, recovered.revision);
  }
  const { dir, daily } = temporary(t);
  fs.writeFileSync(daily(), JSON.stringify(history(3)));
  assert.equal(new ProgressFiles(dir).data.exercises.reading.total, 3);
});

test('missing history identity, protected versions and ambiguous backups never become a writable empty history', (t) => {
  const { dir, files, file, daily } = temporary(t);
  const old = history(12); delete old.version;
  assert.equal(normalizeProgressBackup(old).exercises.reading.total, 12);
  for (const unknown of [{}, { sessions: [] }, { ...old, exercises: { off: {} } }, { ...old, exercises: { reading: {} } }]) {
    assert.throws(() => files.save(unknown, '0'), { status: 400 });
    assert.equal(fs.existsSync(file), false);
  }
  fs.writeFileSync(daily(), JSON.stringify(old));
  for (const version of [null, 0, -1, 3.2, String(PROGRESS_VERSION), '7', PROGRESS_VERSION + 1]) {
    const text = JSON.stringify({ ...old, version });
    fs.writeFileSync(file, text);
    const protectedFiles = new ProgressFiles(dir, { allowReadOnly: true });
    assert.equal(protectedFiles.blocked, 'version');
    assert.throws(() => protectedFiles.restore(old, protectedFiles.revision), { status: 409 });
    assert.throws(() => protectedFiles.save(old, protectedFiles.revision), { status: 409 });
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
  fs.writeFileSync(file, '{wrong');
  fs.writeFileSync(daily(2), JSON.stringify({ version: PROGRESS_VERSION + 1 }));
  assert.throws(() => new ProgressFiles(dir), { code: 'UNSUPPORTED_VERSION' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{wrong');
  fs.unlinkSync(daily(2)); fs.unlinkSync(daily());
  const blocked = new ProgressFiles(dir);
  assert.equal(blocked.blocked, 'damaged');
  assert.throws(() => blocked.save(old, blocked.revision), { status: 409 });
  assert.equal(new ProgressFiles(dir).revision, blocked.revision);
  const restored = blocked.restore(old, blocked.revision);
  assert.equal(fs.readFileSync(path.join(files.backups, restored.backup), 'utf8'), '{wrong');
  assert.equal(new ProgressFiles(dir).data.exercises.reading.total, 12);
});

test('original backups are deduplicated by actual bytes, including older names and occupied digests', (t) => {
  const { dir, files, file } = temporary(t);
  const names = () => fs.readdirSync(files.backups);
  function open(raw, n) {
    fs.writeFileSync(file, JSON.stringify(raw));
    for (let i = 0; i < 5; i++) {
      const current = new ProgressFiles(dir);
      assert.equal(names().length, n);
      assert.equal(!!current.notice, n > 0);
      assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(raw));
    }
  }
  const old = history(11);
  open({ _revision: 7, ...Object.fromEntries(Object.entries(old).reverse()) }, 0);
  for (const field of ['pauseOnFocusLoss', 'songRepeats', 'songOptional', 'songTranspose', 'songTransposeKey']) delete old.settings[field];
  open(old, 1);
  const digest = () => createHash('sha256').update(JSON.stringify(old)).digest('hex');
  assert.deepEqual(names(), [`original-${digest()}.json`]);
  old.exercises.reading.total++;
  fs.writeFileSync(path.join(files.backups, 'original-1234.json'), JSON.stringify(old));
  open(old, 2);
  old.exercises.reading.total++;
  const occupied = path.join(files.backups, `original-${digest()}.json`);
  fs.writeFileSync(occupied, 'unrelated');
  open(old, 4);
  assert.equal(fs.readFileSync(occupied, 'utf8'), 'unrelated');
  assert.equal(names().filter((s) => fs.readFileSync(path.join(files.backups, s), 'utf8') === JSON.stringify(old)).length, 1);
});

test('read, rescue and maintenance failures are distinct from a failed commit', (t) => {
  const { dir, files, file, daily } = temporary(t);
  fs.writeFileSync(file, '{damaged');
  fs.writeFileSync(daily(), JSON.stringify(history(5)));
  const fail = () => { throw Object.assign(new Error('locked'), { code: 'EIO' }); };
  for (const operation of ['readFileSync', 'linkSync']) {
    const original = fs[operation];
    try {
      fs[operation] = fail;
      assert.throws(() => new ProgressFiles(dir), { code: 'EIO' });
    } finally { fs[operation] = original; }
    assert.equal(fs.readFileSync(file, 'utf8'), '{damaged');
  }
  const restored = new ProgressFiles(dir);
  for (let i = 2; i <= 31; i++) fs.writeFileSync(daily(i), JSON.stringify(history(i)));
  const other = path.join(files.backups, 'progress-manual.json');
  fs.writeFileSync(other, 'do not rotate');
  const unlink = fs.unlinkSync;
  let revision;
  try {
    fs.unlinkSync = (name) => name === daily(1) ? fail() : unlink(name);
    revision = restored.save(history(20), restored.revision);
  } finally { fs.unlinkSync = unlink; }
  assert.match(restored.maintenance, /rotar/);
  const result = new ProgressFiles(dir);
  assert.equal(result.revision, revision);
  assert.equal(result.data.exercises.reading.total, 20);
  assert.equal(fs.readFileSync(other, 'utf8'), 'do not rotate');
});

test('one Windows owner across aliases, ports and abrupt exits', { skip: process.platform !== 'win32', timeout: 15000 }, async (t) => {
  const { dir } = temporary(t);
  const alias = path.join(temporary(t).dir, 'link');
  fs.symlinkSync(dir, alias, 'junction');
  const argv = (folder) => ['server.mjs', '--no-pianoteq', '--port', '0', '--data-dir', folder];
  const server = spawn(process.execPath, argv(dir), { cwd: root, windowsHide: true });
  try {
    const [line] = await once(server.stdout, 'data');
    assert.match(String(line), /Oído at/);
    await assert.rejects(acquireDataOwner(dir.toUpperCase()), { code: 'DATA_BUSY' });
    const rival = spawnSync(process.execPath, argv(alias), { cwd: root, windowsHide: true, timeout: 4000 });
    assert.equal(rival.status, 1);
    assert.match(String(rival.stderr), /otra instancia/);
    const other = await acquireDataOwner(temporary(t).dir);
    other.close();
  } finally {
    const exit = once(server, 'exit');
    server.kill(); await exit;
  }
  const reopened = await acquireDataOwner(alias);
  await new Promise((resolve) => reopened.close(resolve));
  (await acquireDataOwner(dir)).close();
});

async function client(t, text = null) {
  const previous = [globalThis.fetch, globalThis.localStorage];
  t.after(() => { [globalThis.fetch, globalThis.localStorage] = previous; });
  globalThis.localStorage = { getItem: () => text, setItem: (_, value) => { text = value; } };
  globalThis.fetch = async () => Response.json(history(4), { headers: { ETag: '"v1"' } });
  const store = new ProgressStore();
  await store.load();
  return { store, cache: () => text };
}

test('rejected payload is preserved, never retried unchanged and only a smaller valid edit resumes saving', async (t) => {
  const { store, cache } = await client(t);
  let requests = 0;
  globalThis.fetch = async () => ++requests === 1 ? new Response(null, { status: 413 }) : Response.json({ revision: 'v2' });
  await store.save(true);
  await store.flush(); await store.save(true);
  assert.equal(requests, 1);
  assert.match(store.status, /Exporta/);
  assert.equal(JSON.parse(cache()).dirty, true);
  store.data.other = '🎵'.repeat(PROGRESS_LIMIT / 4);
  await store.save(true);
  assert.equal(requests, 1);
  assert.ok(store.pending.length < PROGRESS_LIMIT && Buffer.byteLength(store.pending) > PROGRESS_LIMIT);
  assert.equal(JSON.parse(cache()).data.other, store.data.other);
  delete store.data.other;
  store.data.settings.sessionLength = 30;
  await store.save(true);
  assert.equal(requests, 2);
  assert.equal(JSON.parse(cache()).dirty, false);
});

test('a lost acknowledgement only clears the matching revision and preserves a newer pending edit', async (t) => {
  for (const drift of [false, true]) {
    const { store } = await client(t);
    const sent = [];
    globalThis.fetch = async (_, options) => {
      if (options.method !== 'PUT') return Response.json(history(drift ? 20 : 6), { headers: { ETag: '"after"' } });
      sent.push([options.headers['If-Match'], JSON.parse(options.body).exercises.reading.total]);
      if (sent.length === 1) throw new Error('timeout after commit');
      return sent.length === 2 ? new Response(null, { status: 409 }) : Response.json({ revision: 'done' });
    };
    store.data.exercises.reading.total = 6; await store.save(true);
    store.data.exercises.reading.total = 7; await store.save(true);
    assert.equal(store.conflict, drift);
    assert.equal(!!store.pending, drift);
    assert.equal(store.data.exercises.reading.total, 7);
    if (!drift) assert.deepEqual(sent, [['"v1"', 6], ['"v1"', 7], ['"after"', 7]]);
  }
});

test('newer and damaged browser drafts survive normal use without becoming an empty history', async (t) => {
  for (const text of ['{', '{}', JSON.stringify({ dirty: true, data: { version: PROGRESS_VERSION + 1 } })]) {
    const { store, cache } = await client(t, text);
    assert.equal(store.data.exercises.reading.total, 4);
    assert.equal(store.invalidCache, text);
    assert.equal(store.cache(), false);
    assert.equal(cache(), text);
  }
});

test('a cancelled or changed file does not acknowledge the draft, even with equal byte length',async()=>{
  const {verifyDraftFile}=await import('../public/js/progress-restore.js');
  const text=JSON.stringify({name:'Mi♯',session:'🎹',n:16});
  assert.equal(await verifyDraftFile(null,text),false);
  assert.equal(await verifyDraftFile(new Blob([text]),text),true);
  assert.equal(await verifyDraftFile(new Blob([text.replace('16','15')]),text),false);
  assert.equal(await verifyDraftFile(new Blob([text+' ']),text),false);
  assert.equal(await verifyDraftFile({size:1,arrayBuffer:()=>assert.fail('wrong size')},text),false);
});

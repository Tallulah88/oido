import { test } from 'node:test';
import assert from 'node:assert/strict';
import io from 'node:fs/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { songLibraryApi } from '../lib/song-library.mjs';
import { registerLibrary, songMaterial, songById, songVariant, songHistory } from '../public/js/songs.js';
import { sha } from '../lib/song-catalog.mjs';

const song = (title, rh = 'C4w', extra = {}) => ({ title, composer: 'Autor', arranger: 'Piano', rh, ...extra });
const source = (raw) => ({ name: 'prueba.json', text: typeof raw === 'string' ? raw : JSON.stringify(raw) });
const approve = (input, view, action = view.proposal.action) => {
  const { target, ticket } = view.options.find((o) => o.action === action);
  return { ...input, target, ticket, action };
};
function fixture(t) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-songs-test-'));
  t.after(() => fs.rmSync(data, { force: true, recursive: true }));
  const songsDir = path.join(data, 'songs');
  fs.mkdirSync(songsDir);
  const target = (file) => path.join(songsDir, file);
  const write = (file, raw) => fs.writeFileSync(target(file), source(raw).text);
  const open = () => songLibraryApi({ data, songsDir });
  const api = open();
  async function review(...raw) {
    const files = raw.map(source), views = await api.check(files);
    return views.map((view, i) => approve(files[i], view));
  }
  return { data, songsDir, open, api, target, write, review };
}

test('library counts UTF-8 bytes before and after preparation, including BOM, fences and id changes', async (t) => {
  const { api, target, write } = fixture(t);
  const text = JSON.stringify(song('Música 🎼'));
  const at = (n) => source(text + ' '.repeat(n - Buffer.byteLength(text)));
  const files = [524287,524288,524289].map(at);
  files.push(source('\uFEFF' + files[1].text), source(song('Prueba','C4w',{ extra: 'á'.repeat(270000) })));
  const checked = await api.check(files);
  assert.deepEqual(checked.map((v) => v.ok), [true, true, false, false, false]);
  const install = await api.install([approve(files[1], checked[1])]);
  assert.ok(install.results[0].ok);
  const list = await api.list();
  assert.equal(list.errors.length, 0);
  assert.equal(list.songs[0].hash, sha(fs.readFileSync(target(install.results[0].file))));
  assert.equal(list.songs[0].hash, install.results[0].hash);
  const large = song('Ampliación', 'C4w', { extra: 'a'.repeat(524190) });
  const fenced = '```json\n' + JSON.stringify(large) + '\n```';
  assert.ok(Buffer.byteLength(fenced) <= 524288);
  assert.ok(Buffer.byteLength(JSON.stringify(large, null, 2)) > 524288);
  const [big] = await api.check([source(fenced)]);
  assert.equal(big.ok, false);
  assert.match(big.error.message, /preparar/);
  write('old.json', song('Ampliación','D4w',{ id: 4011 }));
  const [changed] = await api.check([source(large)]);
  assert.ok(!changed.options.some((o) => o.action === 'update'));
});

test('inventory reserves the last slot for one proposal, lists overflow and fails closed on I/O errors', async (t) => {
  const { api, write, songsDir } = fixture(t);
  for (let i = 0; i < 298; i++) write(`z-${i}.json`, '{');
  write('a.json', song('A'));
  const inputs = [source(song('B')), source(song('C'))];
  const checked = await api.check(inputs);
  assert.deepEqual(checked.map((v) => v.ok), [true, false]);
  assert.ok((await api.install([approve(inputs[0], checked[0])])).results[0].ok);
  assert.equal((await api.check([inputs[1]]))[0].ok, false);
  assert.equal((await api.list()).total, 300);
  write('zzz.json', song('Exceso'));
  const full = await api.list();
  assert.equal(full.excluded, 1);
  assert.equal(full.total, 301);
  const [updated] = await api.check([source(song('A','D4w'))]);
  assert.equal(updated.proposal.action, 'update');
  assert.equal(updated.options.some((o) => o.action === 'new'), false);
  const read = io.readdir;
  try {
    io.readdir = async (dir, ...args) => {
      if (dir === songsDir) throw Object.assign(new Error('locked'), { code:'EACCES' });
      return read(dir, ...args);
    };
    await assert.rejects(api.check(inputs), { code: 'EACCES' });
  } finally { io.readdir = read; }
});

test('a ticket binds input, action, destination and reviewed bytes. Partial results never erase an external edit', async (t) => {
  const { api, write, target, review } = fixture(t);
  write('a.json', song('A'));
  const [change, other] = await review(song('A', 'D4w'), song('B'));
  await assert.rejects(api.install([change, change]), { status: 409 });
  await assert.rejects(api.install([{ ...change, ticket: undefined }]), { status: 428 });
  const altered = await api.install([{ ...change, text: change.text + ' ' }]);
  assert.equal(altered.results[0].status, 409);
  write('a.json', song('A', 'E4w'));
  const partial = await api.install([change, other]);
  assert.deepEqual(partial.results.map((r) => r.ok), [false, true]);
  assert.equal(partial.results[0].status, 409);
  assert.equal(JSON.parse(fs.readFileSync(target('a.json'))).rh, 'E4w');
  const [standalone] = await api.check([source({ title:'A', rh:'F4w' })]);
  assert.equal(standalone.proposal.action, 'new');
  const [added] = await review(song('Nueva'));
  write(added.target, song('Manual'));
  assert.equal((await api.install([added])).results[0].status, 409);
  assert.equal(JSON.parse(fs.readFileSync(target(added.target))).title, 'Manual');
});

test('a protected legacy entry survives listing, import, retries and undo without reading or changing its attachments', async (t) => {
  const { api, open, data, review, target } = fixture(t);
  const folder = path.join(data, 'song-assets', 'old');
  fs.mkdirSync(folder, { recursive: true });
  const original = path.join(folder, 'original.pdf');
  const old = path.join(data, 'song-library-journal.json');
  fs.writeFileSync(original, 'private');
  fs.writeFileSync(old, JSON.stringify([{ id:'legacy', steps:[{ file:'old.json',kind:'create', assets:{folder:'old'} }] }]));
  const before = [original,old].map((p) => sha(fs.readFileSync(p)));
  assert.equal((await api.history())[0].protected, true);
  await assert.rejects(api.undo('legacy'), { status: 409 });
  const plans = await review(song('Primera'), song('Segunda'));
  const batch = await api.install(plans, 'same-request');
  assert.deepEqual(await open().install(plans, 'same-request'), batch);
  await assert.rejects(api.install([plans[0]], 'same-request'), { status: 409 });
  const first = target(batch.results[0].file);
  const bytes = fs.readFileSync(first);
  fs.appendFileSync(first, ' ');
  const undone = await api.undo(batch.undo.id);
  assert.equal(undone.ok, false);
  assert.equal(undone.retry, true);
  assert.ok(fs.existsSync(first));
  assert.ok(!fs.existsSync(target(batch.results[1].file)));
  const entry = (await open().history()).find((o) => o.id === batch.undo.id);
  assert.equal(entry.undone, null);
  assert.deepEqual(entry.files.map((s) => s.state), ['undo-conflict','reverted']);
  fs.writeFileSync(first, bytes);
  assert.equal((await open().undo(batch.undo.id)).ok, true);
  assert.deepEqual([original,old].map((p) => sha(fs.readFileSync(p))), before);
  const next = await api.install(await review(song('Primera', 'E4w')));
  assert.notEqual(next.results[0].id, batch.results[0].id);
  fs.writeFileSync(old, '[');
  await assert.rejects(api.install(plans), { status: 409 });
  assert.match((await api.list()).errors[0].error, /bloqueadas/);
  assert.equal(fs.readFileSync(old,'utf8'), '[');
});

async function failManifest(number, operation) {
  const rename = io.rename;
  let left = number;
  try {
    io.rename = async (from, to) => {
      if (path.basename(to) === 'manifest.json' && --left === 0) throw Object.assign(new Error('disk error'), { code:'EIO' });
      await rename(from, to);
    };
    await assert.rejects(operation(), { code:'EIO' });
  } finally { io.rename = rename; }
}

test('recovery aligns manifest and catalog on both sides of publication, replacement and rollback', async (t) => {
  for (const replace of [false, true]) {
    for (const barrier of [1,2]) {
      const { write, api, open, review, target } = fixture(t);
      if (replace) write('a.json', song('A'));
      const plans = await review(song('A','D4w'));
      const file = target(plans[0].target);
      const state = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)).rh : null;
      const previous = replace ? 'C4w' : null;
      await failManifest(barrier, () => api.install(plans, 'crash'));
      assert.equal(state(), barrier === 1 ? previous : 'D4w');
      const history = await open().history();
      assert.deepEqual(await open().history(), history);
      assert.equal(history.length, barrier === 1 ? 0 : 1);
      const result = await open().install(plans, 'crash');
      assert.equal((await api.history()).length, 1);
      assert.ok(result.results[0].ok);
      assert.equal(state(), 'D4w');
      await failManifest(barrier, () => api.undo(result.undo.id));
      assert.equal(state(), barrier === 1 ? 'D4w' : previous);
      const [undo] = await open().history();
      assert.equal(!!undo.undone, barrier === 2);
      if (!undo.undone) assert.ok((await open().undo(undo.id)).ok);
      assert.equal(state(), previous);
    }
  }
});

test('a different third version on restart and a corrupt backup both survive the recovery path', async (t) => {
  const { write, api, open, review, target, data } = fixture(t);
  write('a.json', song('A'));
  const [change] = await review(song('A','D4w'));
  await failManifest(2, () => api.install([change]));
  write('a.json', song('A','F4w'));
  const [record] = await open().history();
  assert.equal(record.pending, true);
  assert.equal(record.files[0].state,'conflict');
  assert.equal((await open().undo(record.id)).ok, false);
  assert.equal(JSON.parse(fs.readFileSync(target('a.json'))).rh, 'F4w');
  const second = await api.install(await review(song('A','G4w')));
  const backup = path.join(data, 'backups', 'songs', second.undo.id, '0-before.json');
  fs.writeFileSync(backup, '{');
  await assert.rejects(open().undo(second.undo.id), { status: 409 });
  assert.equal(JSON.parse(fs.readFileSync(target('a.json'))).rh, 'G4w');
});

test('one authority keeps compatible ids across restarts without sharing an ambiguous number or touching external files', async (t) => {
  const { open, write, target, data } = fixture(t);
  write('primera.json', song('A','C4w',{id:5000}));
  write('segunda.json', song('B','D4w',{id:5000}));
  write('tercera.json', song('C','E4w',{id:6500}));
  const progress = {exercises:{songs:{trials:[{item:7000}]}}};
  fs.writeFileSync(path.join(data,'progress.json'),JSON.stringify(progress));
  const bytes = fs.readFileSync(target('primera.json'));
  const check = await open().list();
  const ids = check.songs.map((s) => s.id);
  assert.equal(new Set(ids).size,3);
  assert.ok(!ids.includes(5000) && ids.includes(6500));
  const index = fs.readFileSync(path.join(data,'song-index.json'));
  for (const list of [check.songs,[...check.songs].reverse(),(await open().list()).songs]) {
    const registered = registerLibrary(list);
    assert.deepEqual(registered.errors,[]);
    for (const row of list) {
      assert.equal(songById(row.id).file,row.file);
      assert.equal(songById(row.id).uuid,row.uuid);
    }
  }
  registerLibrary([]);
  assert.deepEqual(fs.readFileSync(target('primera.json')),bytes);
  assert.deepEqual(fs.readFileSync(path.join(data,'song-index.json')),index);
  write('cuarta.json',song('D','F4w',{id:7000}));
  assert.ok(!(await open().list()).songs.some((s) => s.id === 7000));
});

test('musical updates open a revision, undo restores it and an unrelated replacement retires the number', async (t) => {
  const {open,api,review,write,target} = fixture(t);
  const a = song('A','C4w | D4w',{id:5200,bpm:90,sections:[{name:'Tema',from:1,to:1}]});
  write('a.json',a);
  const load = async () => {
    const row = (await open().list()).songs[0];
    registerLibrary([row]);
    return songById(row.id);
  };
  const initial = await load();
  const full = (s) => songMaterial(s,{songMode:'tempo',songTempo:100});
  const section = (s) => songMaterial(s,{songMode:'tempo',songSection:'0'});
  const trial = {item:initial.id, variant:songVariant(full(initial)),ok:1,score:{bpm:90,pass:true,evidence:1,click:true,accomp:false,mode:'tempo'}};
  const b = {...a,sections:[{name:'Tema',from:1,to:2}]};
  const update = await api.install(await review(b));
  assert.ok(update.results[0].ok);
  const editorial = await load();
  assert.equal(editorial.uuid,initial.uuid);
  assert.equal(editorial.revision,initial.revision);
  assert.notEqual(songVariant(section(editorial)),songVariant(section(initial)));
  assert.equal(songHistory([trial],full(editorial)).best,90);
  const replaced = await api.install(await review({...b,rh:'C4w | G4w'}));
  const changed = await load();
  assert.equal(changed.uuid,initial.uuid);
  assert.equal(changed.id,initial.id);
  assert.notEqual(changed.revision,initial.revision);
  assert.equal(songHistory([trial],full(changed)).best,null);
  assert.ok((await open().undo(replaced.undo.id)).ok);
  const restored = await load();
  assert.equal(songHistory([trial],full(restored)).best,90);
  write('a.json',{...b,title:'Título distinto'});
  assert.equal((await load()).uuid,initial.uuid);
  write('a.json',{...a,rh:'A4w | B4w'});
  const manual = await load();
  assert.notEqual(manual.id,initial.id);
  assert.notEqual(manual.uuid,initial.uuid);
  fs.unlinkSync(target('a.json'));
  await open().list();
  write('a.json',a);
  assert.notEqual((await load()).id,initial.id);
  registerLibrary([]);
});

test('a complete manifest is sufficient to reconcile publication after an index I/O error and to fail closed on damage', async (t) => {
  const { open, review, api, data, write, target } = fixture(t);
  write('a.json',song('A'));
  const prior = (await api.list()).songs[0];
  const index = path.join(data,'song-index.json');
  const plans = await review(song('A','D4w'));
  await failManifest(2, () => api.install(plans,'index-failure'));
  const rename = io.rename;
  try {
    io.rename = async (from,to) => {
      if (to === index) throw Object.assign(new Error('disk error'),{code:'EIO'});
      await rename(from,to);
    };
    assert.equal((await open().list()).songs[0].unverified,true);
  } finally { io.rename = rename; }
  const reloaded = (await open().list()).songs[0];
  assert.equal(reloaded.uuid,prior.uuid);
  assert.equal(reloaded.id,prior.id);
  assert.notEqual(reloaded.revision,prior.revision);
  const original = fs.readFileSync(target('a.json'));
  fs.writeFileSync(index,'{"version":99}');
  const bad = await open().list();
  assert.ok(bad.songs[0].unverified);
  await assert.rejects(open().check([source(song('B'))]), {status:409});
  assert.equal(fs.readFileSync(index,'utf8'),'{"version":99}');
  assert.deepEqual(fs.readFileSync(target('a.json')),original);
});

test('changing two updates into copies keeps two distinct destinations, even when installing only the second',async t=>{
  for (const subset of [false,true]) {
    const {api,write}=fixture(t);
    write('old.json',song('A'));
    const files=['D4w','E4w'].map(rh=>source(song('A',rh,{id:4123})));
    const views=await api.check(files);
    assert.deepEqual(views.map(v=>v.proposal.action),['update','skip']);
    const copies=files.map((f,i)=>approve(f,views[i],'new'));
    assert.notEqual(copies[0].target,copies[1].target);
    const ids=views.map(v=>v.options.find(o=>o.action==='new').id);
    assert.equal(ids[0],4123);assert.notEqual(ids[0],ids[1]);
    const submitted=subset?copies.slice(-1):copies;
    const {results}=await api.install(submitted);
    assert.ok(results.every(r=>r.ok),JSON.stringify(results));
    const library=await api.list();
    assert.equal(library.songs.length,1+submitted.length);
    assert.equal(library.songs.find(s=>s.file==='old.json').song.rh,'C4w');
    const second=library.songs.find(s=>s.file===copies[1].target);
    assert.equal(second.id,ids[1]);assert.equal(second.song.rh,'E4w');
  }
});

test('a manual rename is separate until explicit confirmation. Linking and undo never edit music or progress',async t=>{
  const {api,open,write,songsDir,target,data}=fixture(t);
  const raw=song('Línea','D4w',{id:6843});
  write('anterior.json',raw);
  const prev=(await api.list()).songs[0];
  const progress=path.join(data,'progress.json');
  const sentinel=JSON.stringify({exercises:{songs:{trials:[{item:prev.id}]}}});
  fs.writeFileSync(progress,sentinel);
  fs.renameSync(target('anterior.json'),target('actual.json'));
  const current=(await api.list()).songs[0];
  assert.notEqual(current.uuid,prev.uuid);
  const [proposal]=await api.links();
  assert.equal(proposal.action,'associate');assert.equal(proposal.from,current.id);assert.equal(proposal.to,prev.id);
  write('copia.json',raw);
  await assert.rejects(api.links(proposal.ticket),{status:409});
  assert.equal((await api.links()).length,0);
  assert.deepEqual(fs.readdirSync(songsDir).sort(),['actual.json','copia.json']);
  // Another fixture has just one eligible destination and a missing source.
  const second=fixture(t);
  second.write('a.json',raw);
  const first=(await second.api.list()).songs[0];
  fs.renameSync(second.target('a.json'),second.target('b.json'));
  const [link]=await second.api.links();
  const bytes=fs.readFileSync(second.target('b.json'));
  assert.ok((await second.api.links(link.ticket)).ok);
  await assert.rejects(second.api.links(link.ticket),{status:409});
  const restored=(await second.open().list()).songs[0];
  assert.deepEqual([restored.id,restored.uuid,restored.file],[first.id,first.uuid,'b.json']);
  const [reverse]=await second.api.links();
  assert.equal(reverse.action,'detach');
  await second.api.links(reverse.ticket);
  assert.equal((await second.open().list()).songs[0].id,link.from);
  assert.deepEqual(fs.readFileSync(second.target('b.json')),bytes);
  assert.equal(fs.readFileSync(progress,'utf8'),sentinel);
  assert.notEqual((await open().list()).songs.find(x=>x.file==='actual.json').uuid,prev.uuid);
});

test('a changed file, history on the new id or an explicit imported copy cannot inherit a detached identity',async t=>{
  for (const step of ['edit','history','copy']) {
    const {api,write,data,target}=fixture(t);
    const raw=song('Otra');
    write('origen.json',raw);await api.list();
    if (step==='copy') {
      const [view]=await api.check([source(raw)]);
      await api.install([approve(source(raw),view,'new')]);
      fs.unlinkSync(target('origen.json'));
      assert.deepEqual(await api.links(),[]);continue;
    }
    fs.renameSync(target('origen.json'),target('actual.json'));
    const [view]=await api.links();
    if (step==='edit') write('actual.json',{...raw,notes:'Revisada'});
    else fs.writeFileSync(path.join(data,'progress.json'),JSON.stringify({exercises:{songs:{trials:[{item:view.from}]}}}));
    await assert.rejects(api.links(view.ticket),{status:409});
  }
});

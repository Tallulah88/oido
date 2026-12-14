import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { buildKitArchive, buildKit, buildSpec, buildValidator, kitExamples, zip, unzip, FIELD_DOCS } from '../lib/ai-kit.mjs';
import { parseSongText, auditSong, SONG_FIELDS } from '../public/js/song-audit.js';
import { songMaterial, validateSong } from '../public/js/songs.js';
import { heldBeat, DUR, KEYS, TEMPO_DIRECTIONS, DYNAMICS } from '../public/js/score.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-kit-'));
const validatorFile = path.join(dir, 'oido-validar.mjs');
fs.writeFileSync(validatorFile, buildValidator({ revision: 'test' }));
const portable = await import(pathToFileURL(validatorFile).href);
const spec = await buildSpec({ revision: 'test', date: '2000-01-01' });
const invalidBlocks = [...spec.matchAll(/```json invalido\n([\s\S]*?)\n```/g)].map((m) => m[1]);

const internal = (text) => {
  const parsed = parseSongText(text);
  if (parsed.error) return { valido: false, error: parsed.error, avisos: [], funciones: [] };
  const r = auditSong(parsed.raw);
  return { valido: r.ok, ...(r.ok ? {} : { error: r.error }), funciones: r.features, avisos: r.warnings };
};
const same = (text) => {
  const a = portable.validar(text), b = internal(text);
  assert.equal(a.valido, b.valido);
  assert.deepEqual(a.error, b.error);
  assert.deepEqual(a.funciones, b.funciones);
  assert.deepEqual(a.avisos, b.avisos);
  return a;
};

test('every kit example passes the internal and the portable validator with the same diagnosis', async () => {
  const examples = await kitExamples();
  assert.ok(examples.length >= 5);
  for (const e of examples) assert.equal(same(e.text).valido, true, e.name);
  // Together they show the versioned features the specification documents.
  const features = new Set(examples.flatMap((e) => e.result.features));
  for (const f of ['Repeticiones con casillas', 'D.C./D.S., Coda o Fine', 'Notas tocadas por la otra mano', 'Notas escritas en el otro pentagrama',
    'Swing', 'Pedal', 'Arpegio entre los dos pentagramas', 'Notas opcionales (entre paréntesis)', 'rit./accel. con curva de tempo', 'Anacrusa', 'Tresillos']) {
    assert.ok(features.has(f), f);
  }
  for (const f of ['Paréntesis editoriales en notas obligatorias', 'Ligaduras entre notas opcionales y obligatorias',
    'Final libre dentro del compás', 'Acorde de cierre extendido']) assert.ok(features.has(f), f);
});

test('the invalid examples of the specification are rejected, identically by both validators', () => {
  assert.ok(invalidBlocks.length >= 8);
  for (const text of invalidBlocks) assert.equal(same(text).valido, false, text);
});

test('portable and internal validators agree on broken files', () => {
  for (const text of ['{"title": "x", "rh": "C4w",}', "{'title': 'x'}", '```json\n{"title": "Bloque", "rh": "C4w", "lh": "C3w"}\n```',
    '{"title": "x", "rh": "C4q", "lh": "C3w"}', '{"title": "x", "rh": "C4w", "extra": 1}', '{"format": 4, "title": "x", "rh": "C4w"}', '[]']) same(text);
  assert.match(portable.validar('{"title": "x",\n "rh": "C4w",}').error.message, /línea 2, columna \d+/);
});

test('the specification is complete and in sync with the code', () => {
  assert.doesNotMatch(spec, /\{\{[A-Z_]+\}\}/);
  assert.deepEqual(Object.keys(FIELD_DOCS).sort(), [...SONG_FIELDS].sort());
  for (const k of SONG_FIELDS) assert.ok(spec.includes(`\`${k}\``), k);
  for (const k of Object.keys(DUR)) assert.ok(spec.includes(`| \`${k}\` |`), k);
  for (const k of [...Object.keys(KEYS), ...Object.keys(TEMPO_DIRECTIONS), ...Object.keys(DYNAMICS)]) assert.ok(spec.includes(`\`${k}\``), k);
});

test('the kit ZIP holds the documented files, reads back intact and carries no private paths', async () => {
  const files = await buildKit({ revision: 'test', date: '2000-01-01' });
  const back = unzip(zip(files));
  assert.deepEqual(back.map((f) => f.name), files.map((f) => f.name));
  for (const name of ['Oido-especificacion-IA.md', 'oido-validar.mjs', 'Prompt-transcripcion.txt', 'VERSION.json']) assert.ok(back.some((f) => f.name === name), name);
  const version = JSON.parse(back.find((f) => f.name === 'VERSION.json').data);
  assert.equal(version.formato, 3);
  assert.deepEqual(version.formatosAceptados, [1, 2, 3]);
  assert.match(version.compatibilidad, /formatos 1 y 2/);
  for (const f of back) {
    const text = f.data.toString('utf8');
    assert.doesNotMatch(text, /[A-Z]:\\Users\\|AppData|\/home\/\w+\//i, f.name);
  }
  assert.match(back.find((f) => f.name === 'Prompt-transcripcion.txt').data.toString(), /segundo cotejo independiente/i);
});

test('the portable validator works from the command line with exit codes 0, 1 and 2', () => {
  const good = path.join(dir, 'buena.json'), bad = path.join(dir, 'mala.json');
  fs.writeFileSync(good, JSON.stringify({ title: 'Buena', key: 'C', time: [4, 4], bpm: 80, rh: 'C4w', lh: 'C3w' }));
  fs.writeFileSync(bad, JSON.stringify({ title: 'Mala', rh: 'C4q', lh: 'C3w' }));
  const run = (...args) => spawnSync(process.execPath, [validatorFile, ...args], { encoding: 'utf8' });
  const ok = run(good, '--listado');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /válido para Oído/);
  assert.match(ok.stdout, /c\.1 \[4\/4/);
  const ko = run(path.join(dir, '*.json'), '--json');
  assert.equal(ko.status, 1);
  const results = JSON.parse(ko.stdout);
  assert.deepEqual(results.map((r) => [path.basename(r.archivo), r.valido]), [['buena.json', true], ['mala.json', false]]);
  assert.equal(run().status, 2);
  assert.equal(run(path.join(dir, 'no-existe.json')).status, 2);
});

test('ZIP is reproducible and self-identifying, and its extracted validator really works in isolation', async () => {
  const options = {revision:'5bb241a',date:'2026-12-12'};
  const kit = await buildKitArchive(options);
  assert.deepEqual((await buildKitArchive(options)).bytes,kit.bytes);
  const files = unzip(kit.bytes), meta = JSON.parse(files.find((f) => f.name==='VERSION.json').data);
  const hash = (data) => createHash('sha256').update(data).digest('hex');
  const actual = files.filter((f) => f.name!=='VERSION.json').map(({name,data}) => [name,hash(data)]).sort();
  assert.deepEqual(meta.sha256,Object.fromEntries(actual));
  assert.equal(meta.contenidoSha256,hash(JSON.stringify(actual)));
  assert.equal(kit.name,`Oido-kit-transcripcion-IA-2026-12-12-v3-5bb241a-${meta.contenidoSha256.slice(0,12)}.zip`);
  assert.notEqual((await buildKitArchive({...options,revision:'test'})).name,kit.name);
  const folder=path.join(dir,'extracted');
  for (const {name,data} of files) {
    const file=path.join(folder,name);
    assert.ok(file.startsWith(folder+path.sep));
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data);
  }
  const run = (...args) => spawnSync(process.execPath,['oido-validar.mjs','--estricto','--json',...args],{cwd:folder,encoding:'utf8'});
  const examples=run('ejemplos/*.json');
  assert.equal(examples.status,0,examples.stdout);
  assert.equal(JSON.parse(examples.stdout).length,files.filter((f)=>f.name.startsWith('ejemplos/')).length);
  fs.writeFileSync(path.join(folder,'typo.json'),JSON.stringify({title:'P',rh:'C4w | C4w',tempoChanges:[{bar:2,beet:2,bpm:120}]}));
  const result=run('typo.json');
  assert.equal(result.status,1);
  assert.equal(JSON.parse(result.stdout)[0].error.field,'tempoChanges[0].beet');
});

test('duplicate keys use decoded names, line, column and local path and never replace the first reading', () => {
  const duplicate = '{"title":"X",\n "rh":"C4w","r\\u0068":"D4w"}';
  const nested = '{"title":"Y","rh":"C4w","pedal":[{"start":{"bar":1,"beat":1,"beat":2}}]}';
  for (const [text,field] of [[duplicate,'rh'],[nested,'pedal[0].start.beat']]) {
    const parsed=parseSongText(text);
    assert.equal(parsed.error.code,'duplicate-field');
    assert.equal(parsed.error.field,field);
    assert.ok(parsed.error.column>1);
    assert.deepEqual(portable.validar(text).error,parsed.error);
    assert.equal(parseSongText('\uFEFF```json\n'+text+'\n```').error.field,field);
  }
  assert.equal(parseSongText(duplicate).error.line,2);
  assert.ok(parseSongText('{"rh":"[a] , \\"rh\\"","a":[{"rh":1},{"rh":2}]}').raw);
});

test('nested fields and musical warnings agree in the app, portable normal and strict modes', () => {
  const base={format:3,title:'Test',rh:'C4w | D4w'};
  const run=(music)=>{
    const text=JSON.stringify({...base,...music});
    const result=auditSong(JSON.parse(text));
    const other=portable.validar(text);
    assert.equal(other.valido,result.ok);
    assert.deepEqual(other.avisos,result.warnings);
    assert.deepEqual(other.resumen,result.summary);
    assert.deepEqual(other.error,result.error);
    return result;
  };
  const typo={...base,tempoChanges:[{bar:2,beet:2,bpm:100}],pedal:[{start:{bar:1,beat:1,voise:1},end:{bar:1,beat:4}}]};
  const warnings=run(typo).warnings;
  assert.equal(warnings[0].suggestion,'beat');
  assert.ok(warnings.some((w)=>w.field==='pedal[0].start.voise'));
  assert.equal(portable.validar(JSON.stringify(typo),{estricto:true}).valido,false);
  assert.equal(run({tempoDirections:[{bar:1,beat:9,kind:'rit'}]}).error.field,'tempoDirections[0].beat');
  const reach=run({rh:'[C3 G5]h [C4 E4 G4]h!'});
  assert.ok(reach.warnings.some((w)=>w.message.includes('31 semitonos')));
  const optional=run({rh:'(C4)w | D4w'});
  assert.ok(optional.warnings.some((w)=>w.message.includes('sin ataque obligatorio')));
  assert.ok(!optional.warnings.some((w)=>/solo silencios/i.test(w.message)));
  assert.ok(optional.summary.defaultTempo);
  assert.equal(run({bpm:30,tempoChanges:[{bar:2,bpm:240}]}).summary.seconds,9);
  assert.equal(run({bpm:30,tempoChanges:[{bar:2,bpm:240}],repeats:[{from:1,to:2,times:2,explicitStart:true}]}).summary.seconds,18);
});

test('compound metre example agrees with the portable validator, performed route and optional attack policy', async()=>{
  const ex=(await kitExamples()).find(e=>e.name.startsWith('07-'));
  const check=portable.validar(ex.text,{estricto:true,listado:true});
  assert.equal(check.valido,true);
  assert.deepEqual(check.avisos,[]);
  assert.equal(check.resumen.seconds,13);
  assert.equal(check.resumen.bars,4);
  assert.equal(check.resumen.playedBars,6);
  const song=validateSong(JSON.parse(ex.text));
  const rendered=settings=>songMaterial(song,settings);
  const seconds=m=>heldBeat(m.compiled,m.compiled.totalBeats)*60/m.bpm;
  const full=rendered({}), required=rendered({songOptional:'required'});
  assert.equal(seconds(full),13);
  assert.equal(seconds(rendered({songRepeats:'written'})),9);
  assert.equal(seconds(rendered({songSection:full.sections.at(-1).id})),5);
  assert.deepEqual(full.compiled.perf[0].notes,[50]);
  assert.deepEqual(required.compiled.perf[0].notes,[50,74]);
  assert.deepEqual(full.compiled.perf[1].notes,[74]);
  assert.equal(full.compiled.perf[1].beat,.5);
  assert.equal(full.compiled.perf.at(-1).after.length,1);
});

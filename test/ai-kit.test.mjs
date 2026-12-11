import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { buildKit, buildSpec, buildValidator, kitExamples, zip, unzip, FIELD_DOCS } from '../lib/ai-kit.mjs';
import { parseSongText, auditSong, SONG_FIELDS } from '../public/js/song-audit.js';
import { DUR, KEYS, TEMPO_DIRECTIONS, DYNAMICS } from '../public/js/score.js';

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

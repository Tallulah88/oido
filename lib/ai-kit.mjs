// Oído — «Exportar kit de transcripción para IA».
// Everything in the kit is generated from the code Oído runs: the portable validator embeds the real modules (score,
// songs, song-audit…), the specification fills its tables from the same constants, and the examples are checked with
// the same validator before they are packed. Tests compare all of them, so the kit cannot drift from the app.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS = path.join(ROOT, 'public', 'js');
const DOCS = path.join(ROOT, 'docs', 'ia');
/** Modules the validator needs, dependencies first. All are DOM-free. */
export const KIT_MODULES = ['score.js', 'theory.js', 'performance.js', 'piece-session.js', 'transpose.js', 'songs.js', 'song-audit.js'];

const load = async (name) => import(pathToFileURL(path.join(JS, name)).href);

/** Documentation of every top-level field (tests check it covers exactly SONG_FIELDS). */
export const FIELD_DOCS = {
  format: ['1 | 2 | 3', 'Versión del formato. Omitido = 1. Usa 2 para las funciones v2 y 3 para las funciones v3.'],
  title: ['texto ≤ 80', '**Obligatorio.** Título tal como aparece en la partitura.'],
  composer: ['texto ≤ 120', 'Compositor.'],
  arranger: ['texto ≤ 120', 'Arreglista o editor del arreglo (distingue versiones de la misma obra).'],
  source: ['texto ≤ 200', 'Procedencia: edición, colección o archivo PDF.'],
  notes: ['texto ≤ 600', 'Observaciones para el estudiante.'],
  level: ['0–3', 'Dificultad orientativa (por defecto 1).'],
  key: ['tonalidad', 'Tonalidad inicial (por defecto `C`).'],
  time: ['[n, d]', 'Compás inicial (por defecto `[4, 4]`).'],
  bpm: ['30–260', 'Tempo escrito en negras por minuto (por defecto 80).'],
  pickup: ['negras', 'Duración de la anacrusa; el compás 0 es la anacrusa.'],
  openingTempoText: ['texto ≤ 48', 'Indicación inicial de carácter o tempo («Andante»).'],
  rh: ['voz', 'Pentagrama superior, voz 1. Hace falta `rh` o `lh`.'],
  lh: ['voz', 'Pentagrama inferior, voz 1.'],
  rh2: ['voz', 'Pentagrama superior, voz 2 (requiere `rh`).'],
  lh2: ['voz', 'Pentagrama inferior, voz 2 (requiere `lh`).'],
  rhClef: ['"treble" | "bass"', 'Clave inicial del pentagrama superior (por defecto sol).'],
  lhClef: ['"treble" | "bass"', 'Clave inicial del pentagrama inferior (por defecto fa).'],
  chords: ['cifrado', 'Cifrado americano, un segmento por compás.'],
  practiceGrouping: ['"staff"', 'Practicar por pentagramas cuando la partitura no indica las manos.'],
  changes: ['lista', 'Cambios de armadura (`key`) o de compás (`time`) en un compás.'],
  tempoChanges: ['lista', 'Cambios de metrónomo `{bar, beat?, bpm}`.'],
  partialBars: ['lista', 'Compases incompletos en mitad de la pieza `{bar, beats}`.'],
  repeats: ['lista', 'Barras de repetición y casillas.'],
  markers: ['lista **(v2)**', 'Segno, Coda, To Coda y Fine.'],
  jumps: ['lista **(v2)**', 'D.C. y D.S. con «al Fine» / «al Coda».'],
  dynamics: ['lista', 'Dinámicas `{bar, beat, kind, hand?}`.'],
  crossStaffTies: ['lista', 'Ligaduras de prolongación entre pentagramas `{pitch, start{bar, beat, lane}, end{…}}`; `lane` = rh, rh2, lh o lh2.'],
  slurs: ['lista', 'Ligaduras de fraseo.'],
  wedges: ['lista', 'Reguladores de crescendo y diminuendo.'],
  pedal: ['lista **(v2)**', 'Pedal de resonancia `{start, end}`.'],
  jointArpeggios: ['lista **(v2)**', 'Arpegio que abarca los dos pentagramas `{bar, beat, direction?}`.'],
  swing: ['objeto **(v2)**', 'Swing `{unit: "e"|"s", ratio: "triplet"|0.5–0.75}`.'],
  freeEnding: ['true', 'Cierre libre. Formatos 1–2: tríada mayor/menor que ocupa el compás final. Formato 3: último acorde del último compás, también dentro del compás y con 2 o más clases de altura.'],
  tempoDirections: ['lista', 'Indicaciones de tempo en texto `{bar, kind, beat? (v2)}`.'],
  expression: ['lista', 'Pasajes rit./rall./accel./rubato `{kind, from, to, fromBeat?, toBeat?, target?, hold? (v2)}`.'],
  sections: ['lista', 'Secciones para practicar por partes `{name, from, to}`.'],
  id: ['entero', 'Identificador interno de la biblioteca. No lo incluyas en transcripciones nuevas.'],
};

const DURATION_NAMES = {
  m: 'máxima (8 redondas)', l: 'longa (4 redondas)', d: 'cuadrada (breve, 2 redondas)', w: 'redonda', h: 'blanca', q: 'negra',
  e: 'corchea', s: 'semicorchea', t: 'fusa', u: 'semifusa', v: 'garrapatea (1/128)', a: '1/256', b: '1/512', c: '1/1024',
};

/** What the format cannot say yet, so a transcriber reports it instead of bending the music. */
export const LIMITATIONS = [
  'Grupos irregulares distintos de tresillo y dosillo (quintillos, seisillos, septillos…): reparte las notas con figuras que sumen lo mismo y documéntalo.',
  'Doble puntillo y dosillo con puntillo: usa figuras ligadas equivalentes.',
  'Doble bemol: escribe la nota enarmónica.',
  'Trinos, grupetos, trémolos y glissandos: no tienen símbolo; escribe la nota principal (o las notas reales si están escritas) y documéntalo.',
  'Más de dos voces por pentagrama: la tercera voz debe integrarse en acordes de una de las dos voces si el ritmo coincide; si no, documéntalo.',
  'Pedal una corda, sostenuto y medio pedal; solo existe el pedal de resonancia.',
  'Indicaciones textuales libres (dolce, cantabile, leggero…) fuera de `openingTempoText`, `tempoDirections` y `notes`.',
  'Cambios de clave de un solo pentagrama a mitad de un acorde, cabezas de nota especiales y notas de adorno de más de una nota.',
  'Repeticiones anidadas o solapadas y más de 4 saltos D.C./D.S.',
  'El cifrado se muestra pero no se evalúa durante la práctica.',
];

const repoRevision = () => {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).trim();
  } catch { return 'sin-git'; }
};

/** The portable validator: the real modules, loaded from data: URLs so the file needs nothing but Node.js. */
export function buildValidator({ revision = repoRevision(), format = 3 } = {}) {
  const sources = Object.fromEntries(KIT_MODULES.map((name) => [name, fs.readFileSync(path.join(JS, name), 'utf8').replace(/\r\n/g, '\n')]));
  for (const [name, code] of Object.entries(sources)) {
    for (const [, dep] of code.matchAll(/from '\.\/([\w-]+\.js)'/g)) {
      if (KIT_MODULES.indexOf(dep) < 0 || KIT_MODULES.indexOf(dep) > KIT_MODULES.indexOf(name)) throw new Error(`Kit: ${name} importa ${dep} fuera de orden`);
    }
  }
  return `#!/usr/bin/env node
// Oído · validador portable del formato de canciones (formato ${format}). Generado a partir de Oído ${revision}: no lo edites.
// Uso: node oido-validar.mjs archivo.json [más archivos o comodines] [--listado] [--json] [--estricto]
// Código de salida: 0 todo válido · 1 algún archivo no válido · 2 error de uso o de lectura. Requiere Node.js 18 o posterior.
// También se puede importar: const { validar } = await import('./oido-validar.mjs'); validar(textoJson, { listado: true }).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REVISION = ${JSON.stringify(revision)};
const ORDER = ${JSON.stringify(KIT_MODULES)};
const SOURCES = ${JSON.stringify(sources, null, 1)};

let audit = null;
async function modules() {
  if (audit) return audit;
  const urls = {};
  for (const name of ORDER) {
    const code = SOURCES[name].replace(/from '\\.\\/([\\w-]+\\.js)'/g, (_, dep) => \`from '\${urls[dep]}'\`);
    urls[name] = 'data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64');
  }
  audit = await import(urls['song-audit.js']);
  return audit;
}
audit = await modules();

/** Valida el texto de un archivo de canción. Devuelve el mismo diagnóstico que muestra Oído al importar. */
export function validar(texto, { listado = false, estricto = false } = {}) {
  const parsed = audit.parseSongText(texto);
  if (parsed.error) return { valido: false, error: parsed.error, avisos: [], funciones: [], resumen: null };
  const r = audit.auditSong(parsed.raw, { listing: listado, strict: estricto });
  return {
    valido: r.ok, ...(r.ok ? {} : { error: r.error }), ...(parsed.notice ? { nota: parsed.notice } : {}),
    resumen: r.summary, funciones: r.features, avisos: r.warnings, ...(r.listing ? { listado: r.listing } : {}),
  };
}

// Windows shells do not expand «ejemplos/*.json»: the validator does it (only «*»).
function matches(pattern, name) {
  const parts = pattern.toLowerCase().split('*'), n = name.toLowerCase();
  if (parts.length === 1) return n === parts[0];
  if (!n.startsWith(parts[0]) || !n.endsWith(parts.at(-1))) return false;
  let pos = parts[0].length;
  for (const part of parts.slice(1, -1)) { const at = n.indexOf(part, pos); if (at < 0) return false; pos = at + part.length; }
  return n.length - parts.at(-1).length >= pos;
}
function expand(arg) {
  if (!arg.includes('*')) return [arg];
  const dir = path.dirname(arg);
  return fs.readdirSync(dir).filter((f) => matches(path.basename(arg), f)).sort().map((f) => path.join(dir, f));
}

const BAR = (e) => [e.bar !== undefined ? \`compás \${e.bar}\` : '', e.field ? \`campo «\${e.field}»\` : '', e.line ? \`línea \${e.line}, columna \${e.column}\` : ''].filter(Boolean).join(' · ');
function informe(nombre, r, listado) {
  const out = [];
  if (!r.valido) {
    out.push(\`✖ \${nombre}: NO VÁLIDO\`, \`  \${r.error.message}\`);
    const where = BAR(r.error);
    if (where) out.push(\`  Ubicación: \${where}\`);
  } else {
    const s = r.resumen;
    out.push(\`✔ \${nombre}: válido para Oído (formato \${s.format})\`,
      \`  «\${s.title}»\${s.composer ? ' · ' + s.composer : ''}\${s.arranger ? ' · arr. ' + s.arranger : ''}\`,
      \`  \${s.key} · \${s.time} · ♩ = \${s.bpm} · \${s.bars} compases\${s.playedBars !== s.bars ? \` (\${s.playedBars} con repeticiones)\` : ''} · \${s.attacks} ataques · ~\${s.minutes} min\`);
    if (r.funciones.length) out.push(\`  Contiene: \${r.funciones.join('; ')}\`);
  }
  if (r.nota) out.push(\`  Nota: \${r.nota}\`);
  for (const a of r.avisos) out.push(\`  \${a.level === 'info' ? 'ℹ' : '⚠'} \${a.bar !== undefined ? \`compás \${a.bar}: \` : ''}\${a.message}\`);
  if (r.valido) out.push('  Recuerda: válido no significa fiel. Coteja el listado con la partitura compás a compás.');
  if (listado && r.listado) out.push('', r.listado);
  return out.join('\\n');
}

const direct = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (direct) {
  const args = process.argv.slice(2), flags = new Set(args.filter((a) => a.startsWith('--')));
  const files = args.filter((a) => !a.startsWith('--'));
  const unknown = [...flags].filter((f) => !['--listado', '--json', '--estricto', '--help'].includes(f));
  if (!files.length || flags.has('--help') || unknown.length) {
    console.error(\`\${unknown.length ? \`Opción desconocida: \${unknown.join(' ')}\\n\` : ''}Uso: node oido-validar.mjs archivo.json [...] [--listado] [--json] [--estricto]\`);
    process.exit(2);
  }
  const results = [];
  let code = 0;
  for (const file of files.flatMap(expand)) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { console.error(\`No se puede leer \${file}: \${e.message}\`); code = 2; continue; }
    const r = validar(text, { listado: flags.has('--listado'), estricto: flags.has('--estricto') });
    if (!r.valido && code === 0) code = 1;
    results.push({ archivo: file, ...r });
    if (!flags.has('--json')) console.log(informe(file, r, flags.has('--listado')) + '\\n');
  }
  if (flags.has('--json')) console.log(JSON.stringify(results, null, 2));
  process.exit(code);
}
`;
}

const fence = (rows) => rows.join('\n');
/** The specification with every table filled from the constants Oído uses. */
export async function buildSpec({ revision = repoRevision(), date = new Date().toISOString().slice(0, 10), examples } = {}) {
  const score = await load('score.js'), songs = await load('songs.js'), audit = await load('song-audit.js');
  const missing = audit.SONG_FIELDS.filter((k) => !FIELD_DOCS[k]);
  if (missing.length) throw new Error(`Kit: faltan en la especificación los campos ${missing.join(', ')}`);
  const fields = fence(['| Campo | Valor | Descripción |', '|---|---|---|',
    ...audit.SONG_FIELDS.map((k) => `| \`${k}\` | ${FIELD_DOCS[k][0]} | ${FIELD_DOCS[k][1]} |`)]);
  const durations = fence(['| Letra | Figura | Duración (negras) |', '|---|---|---|',
    ...Object.entries(score.DUR).map(([k, v]) => {
      if (!DURATION_NAMES[k]) throw new Error(`Kit: falta el nombre de la figura «${k}»`);
      return `| \`${k}\` | ${DURATION_NAMES[k]} | ${v >= 1 ? v : `1/${Math.round(1 / v)}`} |`;
    })]);
  const keys = Object.keys(score.KEYS).map((k) => `\`${k}\` (${score.keyName(k)})`).join(', ');
  const meters = ['`[2, 4]` a `[7, 4]`', ...score.EXTRA_METERS.map((m) => `\`[${m.replace('/', ', ')}]\``)].join(', ');
  const list = examples ?? await kitExamples();
  const exampleList = list.map(({ name, result }) => `- \`ejemplos/${name}\` — «${result.summary.title}» (formato ${result.summary.format}): ${result.features.join('; ')}.`).join('\n');
  const values = {
    FORMATO: songs.SONG_FORMAT, FORMATOS: Array.from({ length: songs.SONG_FORMAT }, (_, i) => i + 1).join(' y '), FECHA: date, REVISION: revision,
    CAMPOS: fields, DURACIONES: durations, TONALIDADES: keys, COMPASES: meters,
    DINAMICAS: Object.keys(score.DYNAMICS).map((k) => `\`${k}\``).join(', '),
    INDICACIONES_TEMPO: Object.entries(score.TEMPO_DIRECTIONS).map(([k, v]) => `\`${k}\` («${v}»)`).join(', '),
    EXPRESION: Object.entries(score.EXPRESSION).map(([k, v]) => `\`${k}\` («${v.label}»)`).join(', '),
    FUNCIONES_V2: `${audit.FORMAT2_FIELDS.map((k) => `\`${k}\``).join(', ')}, casillas múltiples y repeticiones abiertas (\`repeats.endings\`, \`repeats.open\`, hasta 8 pasadas), curvas de tempo (\`expression.fromBeat/toBeat/target/hold\`, \`tempoDirections.beat\`) y, en las notas, \`(nota)\` opcional, digitación parcial con \`x\`, \`:lh\`/\`:rh\` y \`:up\`/\`:down\``,
    FUNCIONES_V3: 'En las notas, \`((nota))\` dibuja paréntesis editoriales sin volver opcional la nota. Las ligaduras pueden enlazar cabezas opcionales y obligatorias: solo el primer ataque de la cadena decide si hay que tocarla; las continuaciones se mantienen sin reatacar. \`freeEnding: true\` también admite un acorde de 2 o más clases de altura en el último ataque del compás final, aunque haya otras figuras antes o silencios después.',
    LIMITACIONES: LIMITATIONS.map((l) => `- ${l}`).join('\n'),
    EJEMPLOS: exampleList,
  };
  const template = fs.readFileSync(path.join(DOCS, 'especificacion.md'), 'utf8').replace(/\r\n/g, '\n');
  return template.replace(/\{\{([A-Z_0-9]+)\}\}/g, (m, key) => {
    if (!(key in values)) throw new Error(`Kit: marcador desconocido ${m}`);
    return String(values[key]);
  });
}

export function buildPrompt({ format = 3 } = {}) {
  return fs.readFileSync(path.join(DOCS, 'prompt.txt'), 'utf8').replace(/\r\n/g, '\n').replace(/\{\{FORMATO\}\}/g, String(format));
}

/** The example songs, each audited with the real validator (an invalid example stops the kit). */
export async function kitExamples() {
  const audit = await load('song-audit.js');
  const dir = path.join(DOCS, 'ejemplos');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((name) => {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    const parsed = audit.parseSongText(text);
    const result = parsed.error ? { ok: false, error: parsed.error } : audit.auditSong(parsed.raw);
    if (!result.ok) throw new Error(`Kit: el ejemplo ${name} no es válido: ${result.error.message}`);
    return { name, text: text.replace(/\r\n/g, '\n'), result };
  });
}

/** All kit files: [{name, data}] with data a Buffer. */
export async function buildKit({ revision = repoRevision(), date = new Date().toISOString().slice(0, 10) } = {}) {
  const songs = await load('songs.js');
  const examples = await kitExamples();
  const version = {
    nombre: 'Kit de transcripción para IA de Oído', formato: songs.SONG_FORMAT,
    formatosAceptados: Array.from({ length: songs.SONG_FORMAT }, (_, i) => i + 1), revisionOido: revision, fecha: date,
    compatibilidad: 'Oído conserva exactamente el comportamiento de los formatos 1 y 2. Las funciones v2 requieren "format": 2 o posterior; las funciones v3 requieren "format": 3. Un archivo de un formato más nuevo que el de la aplicación se rechaza con un mensaje claro.',
    contenido: ['Oido-especificacion-IA.md', 'oido-validar.mjs', 'Prompt-transcripcion.txt', ...examples.map((e) => `ejemplos/${e.name}`), 'VERSION.json'],
  };
  const text = (s) => Buffer.from(s, 'utf8');
  const files = [
    { name: 'Oido-especificacion-IA.md', data: text(await buildSpec({ revision, date, examples })) },
    { name: 'oido-validar.mjs', data: text(buildValidator({ revision, format: songs.SONG_FORMAT })) },
    { name: 'Prompt-transcripcion.txt', data: text(buildPrompt({ format: songs.SONG_FORMAT })) },
    ...examples.map((e) => ({ name: `ejemplos/${e.name}`, data: text(e.text) })),
  ];
  const sha = (data) => createHash('sha256').update(data).digest('hex');
  // Hash exactly what ships, excluding the manifest. Canonical encoding is a
  // UTF-8 compact JSON array of [name, lowercase SHA-256] pairs in name order.
  const entries = files.map(({name,data}) => [name,sha(data)]).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  version.sha256 = Object.fromEntries(entries);
  version.contenidoSha256 = sha(JSON.stringify(entries));
  return [...files, { name:'VERSION.json', data:text(`${JSON.stringify(version,null,2)}\n`) }];
}

// ── A minimal ZIP writer (stored entries, UTF-8 names): no dependency for a handful of text files. ──
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function zip(files, when = new Date('2000-01-01T00:00:00Z')) {
  const time = (when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | (when.getUTCSeconds() >> 1);
  const day = ((when.getUTCFullYear() - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate();
  const locals = [], central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8'), crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(0, 8);
    head.writeUInt16LE(time, 10); head.writeUInt16LE(day, 12); head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
    locals.push(head, nameBuf, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(0, 10); entry.writeUInt16LE(time, 12); entry.writeUInt16LE(day, 14); entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

/** Read back a stored ZIP (used by the tests and by the build script to check what it wrote). */
export function unzip(buf) {
  const out = [];
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18), nameLen = buf.readUInt16LE(i + 26), extra = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8');
    const data = buf.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size);
    if (crc32(data) !== buf.readUInt32LE(i + 14)) throw new Error(`CRC incorrecto en ${name}`);
    out.push({ name, data });
    i += 30 + nameLen + extra + size;
  }
  return out;
}

export function kitFileName(manifest) {
  const { fecha, revisionOido, formato, contenidoSha256 } = manifest;
  const revision = /^[a-zA-Z0-9_-]{1,48}$/.test(revisionOido) ? revisionOido : 'sin-git';
  return `Oido-kit-transcripcion-IA-${fecha}-v${formato}-${revision}-${contenidoSha256.slice(0,12)}.zip`;
}

/** One build determines both the HTTP/CLI filename and the exact archive contents. */
export async function buildKitArchive(options) {
  const files = await buildKit(options);
  const manifest = JSON.parse(files.find((f) => f.name === 'VERSION.json').data);
  return { name:kitFileName(manifest), bytes:zip(files, new Date(`${manifest.fecha}T00:00:00Z`)), files };
}
export async function buildKitZip(options) { return (await buildKitArchive(options)).bytes; }

// Oído — local song library: JSON import (one or many files), safe updates and undo, and the original PDF or AI report
// attached to a song. Nothing is ever overwritten without a backup, and every write can be undone while the file has
// not been changed since.
import fs from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseSongText, auditSong } from '../public/js/song-audit.js';

const MAX_SONG = 512 * 1024, MAX_FILES = 60, MAX_ASSET = 80 * 1024 * 1024;
const ASSET_TYPES = { pdf: ['.pdf'], report: ['.md', '.txt', '.json', '.pdf', '.html'] };
const MIME = { '.pdf': 'application/pdf', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.html': 'text/plain; charset=utf-8' };

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
/** Comparable title: case, accents, punctuation and a trailing «· arranger» do not make a different work. */
export const workKey = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\s*[·(\[].*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
const person = (s) => workKey(s).replace(/\b(arr|arreglo|by|de|por)\b/g, '').trim();
/** Same music: every field except identity and free text. */
function musicHash(raw) {
  const { id, notes, source, level, sections, ...music } = raw;
  const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v;
  return sha(JSON.stringify(sort(music)));
}
const slug = (s) => workKey(s).replace(/ /g, '-').slice(0, 60) || 'cancion';
/** The library id a file gets when the JSON has none (same hash as songs.js libraryId). */
function fileId(file) {
  let h = 2166136261;
  for (const ch of String(file)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return 1000 + (h % 900000);
}
const ownId = (raw) => Number.isInteger(raw?.id) && raw.id >= 1000 && raw.id < 1e6 ? raw.id : null;

export function songLibraryApi({ data, songsDir, send, readJson, log }) {
  const assetsDir = path.join(data, 'song-assets');
  const staging = path.join(assetsDir, '_staging');
  const backups = path.join(data, 'backups', 'songs');
  const journalFile = path.join(data, 'song-library-journal.json');
  let queue = Promise.resolve();
  const serial = (fn) => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };

  async function readLibrary() {
    let files = [];
    try { files = (await fs.readdir(songsDir)).filter((f) => /\.json$/i.test(f)).sort((a, b) => a.localeCompare(b)); } catch { return []; }
    const out = [];
    for (const file of files.slice(0, 300)) {
      const full = path.join(songsDir, file);
      try {
        const stat = await fs.stat(full);
        if (stat.size > MAX_SONG) throw new Error('El archivo ocupa más de 512 KB');
        const text = await fs.readFile(full, 'utf8');
        const parsed = parseSongText(text);
        if (parsed.error) throw new Error(parsed.error.message);
        out.push({ file, text, raw: parsed.raw, mtime: stat.mtimeMs });
      } catch (error) { out.push({ file, error: error.message }); }
    }
    return out;
  }
  const assetFolder = (file) => path.join(assetsDir, file.replace(/\.json$/i, ''));
  async function assetsOf(file) {
    try {
      const meta = JSON.parse(await fs.readFile(path.join(assetFolder(file), 'meta.json'), 'utf8'));
      return { pdf: !!meta.pdf, pages: meta.pages ?? '', report: meta.report ?? null, pdfName: meta.pdfName ?? '', reportName: meta.reportName ?? '' };
    } catch { return null; }
  }

  /** GET /api/songs: the library for the app, with the attachments of each song. */
  async function list() {
    const songs = [], errors = [];
    for (const entry of await readLibrary()) {
      if (entry.error) { errors.push({ file: entry.file, error: entry.error }); continue; }
      const audit = auditSong(entry.raw);
      if (!audit.ok) { errors.push({ file: entry.file, error: audit.error.message }); continue; }
      const assets = await assetsOf(entry.file);
      songs.push({ file: entry.file, song: entry.raw, ...(assets ? { assets } : {}) });
    }
    return { songs, errors, dir: songsDir };
  }

  /** How an incoming song relates to the library: identical, a new version of the same arrangement, or another arrangement. */
  function matches(raw, library) {
    const key = workKey(raw.title), hash = musicHash(raw), out = [];
    for (const entry of library) {
      if (entry.error) continue;
      const same = (a, b) => !person(a) || !person(b) || person(a) === person(b);
      if (musicHash(entry.raw) === hash) { out.push({ file: entry.file, title: entry.raw.title, relation: 'identical' }); continue; }
      if (workKey(entry.raw.title) !== key || !key) continue;
      const sameArrangement = same(entry.raw.arranger, raw.arranger) && same(entry.raw.composer, raw.composer)
        && !(person(entry.raw.arranger) === '' && person(raw.arranger) !== '' && entry.raw.source && raw.source && workKey(entry.raw.source) !== workKey(raw.source));
      out.push({ file: entry.file, title: entry.raw.title, arranger: entry.raw.arranger ?? '', relation: sameArrangement ? 'version' : 'arrangement' });
    }
    const rank = { identical: 0, version: 1, arrangement: 2 };
    return out.sort((a, b) => rank[a.relation] - rank[b.relation]);
  }
  function proposal(found) {
    const top = found[0];
    if (!top) return { action: 'new' };
    if (top.relation === 'identical') return { action: 'skip', target: top.file };
    if (top.relation === 'version') return { action: 'update', target: top.file };
    return { action: 'new' };
  }

  /** POST /api/song-library/check {files: [{name, text}]}: validation, audit and library matches of each file. */
  async function check(files) {
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw Object.assign(new Error(`Elige entre 1 y ${MAX_FILES} archivos JSON.`), { status: 400 });
    const library = await readLibrary();
    return files.map((f, index) => {
      const name = String(f?.name ?? `archivo-${index + 1}.json`).slice(0, 200);
      if (typeof f?.text !== 'string') return { name, ok: false, error: { message: 'No se pudo leer el archivo.' } };
      if (f.text.length > MAX_SONG) return { name, ok: false, error: { message: 'El archivo ocupa más de 512 KB.' } };
      const parsed = parseSongText(f.text);
      if (parsed.error) return { name, ok: false, error: parsed.error };
      const audit = auditSong(parsed.raw);
      const found = audit.ok || parsed.raw?.title ? matches(parsed.raw ?? {}, library) : [];
      const warnings = [...(parsed.notice ? [{ level: 'info', message: parsed.notice }] : []), ...audit.warnings];
      if (!audit.ok) return { name, ok: false, error: audit.error, warnings, matches: found };
      const target = proposal(found);
      const updating = target.action === 'update' ? library.find((e) => e.file === target.target) : null;
      return { name, ok: true, summary: audit.summary, features: audit.features, warnings, matches: found, proposal: target,
        ...(updating ? { compatibility: compatibility(updating.raw, parsed.raw) } : {}) };
    });
  }
  /** What an update keeps: progress always (same library id); sections and bar numbers only if the form is the same. */
  function compatibility(before, after) {
    const a = auditSong(before), b = auditSong(after);
    const notes = [];
    if (a.ok && b.ok && a.summary.bars !== b.summary.bars) notes.push(`Cambia el número de compases (${a.summary.bars} → ${b.summary.bars}): las secciones automáticas pueden ser otras.`);
    if (a.ok && b.ok && a.summary.time !== b.summary.time) notes.push('Cambia el compás de la pieza.');
    if (JSON.stringify(before.sections ?? []) !== JSON.stringify(after.sections ?? [])) notes.push('Cambian las secciones escritas.');
    return { keepsProgress: true, notes };
  }

  async function readJournal() {
    try { return JSON.parse(await fs.readFile(journalFile, 'utf8')); } catch { return []; }
  }
  async function writeJournal(list) {
    const temp = `${journalFile}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(list.slice(-40), null, 1));
    await fs.rename(temp, journalFile);
  }
  async function atomicWrite(file, text) {
    const temp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(temp, text, { flag: 'wx' });
    await fs.rename(temp, file);
  }
  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
  async function freeName(base) {
    for (let n = 1; n < 1000; n++) {
      const file = `${base}${n > 1 ? `-${n}` : ''}.json`;
      if (!existsSync(path.join(songsDir, file)) && !existsSync(assetFolder(file))) return file;
    }
    throw new Error('No hay un nombre de archivo libre.');
  }
  async function stagedPath(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{24}\.(pdf|md|txt|json|html)$/.test(token)) throw Object.assign(new Error('Adjunto no válido.'), { status: 400 });
    const file = path.join(staging, token);
    if (!existsSync(file)) throw Object.assign(new Error('El adjunto ya no está disponible: vuelve a elegirlo.'), { status: 400 });
    return file;
  }
  const validPages = (pages) => pages === undefined || pages === '' || (typeof pages === 'string' && /^\d{1,4}(-\d{1,4})?(,\s*\d{1,4}(-\d{1,4})?)*$/.test(pages));

  /** Attach (or replace) the original PDF, its pages and the AI report of one song. Returns the journal step. */
  async function attach(file, { pdf, pdfName, pages, report, reportName }, opDir) {
    if (!validPages(pages)) throw Object.assign(new Error('Páginas no válidas: usa por ejemplo «3» o «20-22».'), { status: 400 });
    if (!pdf && !report && pages === undefined) return null;
    const folder = assetFolder(file);
    const existed = existsSync(folder);
    let saved = null;
    if (existed) { saved = path.join(opDir, 'assets', path.basename(folder)); await fs.mkdir(path.dirname(saved), { recursive: true }); await fs.cp(folder, saved, { recursive: true }); }
    await fs.mkdir(folder, { recursive: true });
    let meta = {};
    try { meta = JSON.parse(await fs.readFile(path.join(folder, 'meta.json'), 'utf8')); } catch {}
    if (pdf) { await fs.copyFile(await stagedPath(pdf), path.join(folder, 'original.pdf')); meta.pdf = 'original.pdf'; meta.pdfName = String(pdfName ?? '').slice(0, 200); }
    if (report) {
      const ext = path.extname(report);
      for (const old of (await fs.readdir(folder)).filter((f) => f.startsWith('report.'))) await fs.rm(path.join(folder, old));
      await fs.copyFile(await stagedPath(report), path.join(folder, `report${ext}`));
      meta.report = `report${ext}`; meta.reportName = String(reportName ?? '').slice(0, 200);
    }
    if (pages !== undefined) meta.pages = pages;
    meta.updated = new Date().toISOString();
    await atomicWrite(path.join(folder, 'meta.json'), JSON.stringify(meta, null, 1));
    return { folder: path.basename(folder), saved: saved ? path.relative(data, saved) : null, created: !existed };
  }

  /**
   * POST /api/song-library/install {items: [{name, text, action: new|update|copy, target?, assets?}]}. Each item succeeds
   * or fails on its own; the successful ones form one undoable step.
   */
  async function install(items) {
    if (!Array.isArray(items) || !items.length || items.length > MAX_FILES) throw Object.assign(new Error('Nada que importar.'), { status: 400 });
    return serial(async () => {
      const library = await readLibrary();
      const op = { id: stamp() + '-' + crypto.randomBytes(3).toString('hex'), at: new Date().toISOString(), steps: [] };
      const opDir = path.join(backups, op.id);
      const results = [];
      const takenIds = new Map(library.filter((e) => !e.error).map((e) => [ownId(e.raw) ?? fileId(e.file), e.file]));
      for (const item of items) {
        const name = String(item?.name ?? '').slice(0, 200);
        try {
          const parsed = parseSongText(item?.text);
          if (parsed.error) throw new Error(parsed.error.message);
          const audit = auditSong(parsed.raw);
          if (!audit.ok) throw new Error(audit.error.message);
          const raw = parsed.raw, notes = [];
          let file, text = String(item.text).replace(/^\uFEFF/, ''), before = null;
          if (parsed.notice) text = JSON.stringify(raw, null, 2) + '\n';
          if (item.action === 'update') {
            const target = library.find((e) => e.file === item.target && !e.error);
            if (!target) throw new Error('La canción que se iba a actualizar ya no está en la biblioteca.');
            file = target.file; before = target;
            // Progress belongs to the library id: keep the one the old file had.
            const keep = ownId(target.raw);
            if (ownId(raw) !== keep) {
              if (keep === null) delete raw.id; else raw.id = keep;
              text = JSON.stringify(raw, null, 2) + '\n';
              notes.push('Se ha conservado el identificador de la versión anterior para no perder el progreso.');
            }
          } else if (item.action === 'new' || item.action === 'copy') {
            file = await freeName(slug(`${raw.title}${raw.arranger ? ` ${raw.arranger}` : ''}`));
            const id = ownId(raw) ?? fileId(file);
            if (takenIds.has(id)) {
              delete raw.id;
              text = JSON.stringify(raw, null, 2) + '\n';
              notes.push(`El «id» ${id} ya lo usa «${takenIds.get(id)}»: se ha quitado para no mezclar el progreso de dos canciones.`);
            }
          } else throw new Error('Acción no válida.');
          const full = path.join(songsDir, file);
          const step = { file, sha: sha(text), kind: before ? 'replace' : 'create' };
          if (before) {
            const saved = path.join(opDir, file);
            await fs.mkdir(opDir, { recursive: true });
            await fs.writeFile(saved, before.text, { flag: 'wx' });
            step.backup = path.relative(data, saved);
          }
          await fs.mkdir(songsDir, { recursive: true });
          await atomicWrite(full, text);
          op.steps.push(step);
          takenIds.set(ownId(raw) ?? fileId(file), file);
          if (item.assets) {
            try {
              await fs.mkdir(opDir, { recursive: true });
              const asset = await attach(file, item.assets, opDir);
              if (asset) step.assets = asset;
            } catch (e) { notes.push(`La canción se importó, pero el adjunto no: ${e.message}`); }
          }
          results.push({ name, ok: true, file, action: before ? 'update' : 'new', notes });
        } catch (e) { results.push({ name, ok: false, error: e.message }); }
      }
      if (op.steps.length) { const journal = await readJournal(); journal.push(op); await writeJournal(journal); log?.(`Biblioteca: ${op.steps.length} canciones importadas (${op.id})`); }
      return { results, undo: op.steps.length ? { id: op.id, count: op.steps.length } : null };
    });
  }

  /** POST /api/song-library/attach {file, assets}: link the original PDF (pages) or the AI report to a library song. */
  async function attachOnly(file, assets) {
    return serial(async () => {
      if (typeof file !== 'string' || path.basename(file) !== file || !/\.json$/i.test(file) || !existsSync(path.join(songsDir, file))) {
        throw Object.assign(new Error('Canción no encontrada.'), { status: 404 });
      }
      const op = { id: stamp() + '-' + crypto.randomBytes(3).toString('hex'), at: new Date().toISOString(), steps: [] };
      const opDir = path.join(backups, op.id);
      await fs.mkdir(opDir, { recursive: true });
      const asset = await attach(file, assets ?? {}, opDir);
      if (asset) {
        op.steps.push({ file, kind: 'assets', assets: asset });
        const journal = await readJournal(); journal.push(op); await writeJournal(journal);
      }
      return { ok: true, assets: await assetsOf(file), undo: asset ? { id: op.id, count: 1 } : null };
    });
  }

  /** POST /api/song-library/undo {id}: put back what one import replaced and set aside what it created. */
  async function undo(id) {
    return serial(async () => {
      const journal = await readJournal();
      const op = journal.find((o) => o.id === id);
      if (!op || op.undone) throw Object.assign(new Error('No hay nada que deshacer con ese identificador.'), { status: 404 });
      const aside = path.join(backups, `${op.id}-deshecho`);
      const report = [];
      for (const step of [...op.steps].reverse()) {
        const full = path.join(songsDir, step.file);
        if (step.kind !== 'assets') {
          let current = null;
          try { current = await fs.readFile(full, 'utf8'); } catch {}
          if (current !== null && sha(current) !== step.sha) { report.push(`«${step.file}» ha cambiado después de importarlo: no se toca.`); continue; }
          if (current !== null) { await fs.mkdir(aside, { recursive: true }); await fs.copyFile(full, path.join(aside, step.file)); }
          if (step.kind === 'replace') await atomicWrite(full, await fs.readFile(path.join(data, step.backup), 'utf8'));
          else if (current !== null) await fs.rm(full);
        }
        if (step.assets) {
          const folder = path.join(assetsDir, step.assets.folder);
          if (existsSync(folder)) { await fs.mkdir(path.join(aside, 'assets'), { recursive: true }); await fs.cp(folder, path.join(aside, 'assets', step.assets.folder), { recursive: true }); await fs.rm(folder, { recursive: true }); }
          if (step.assets.saved) await fs.cp(path.join(data, step.assets.saved), folder, { recursive: true });
        }
        report.push(`«${step.file}» ${step.kind === 'replace' ? 'vuelve a su versión anterior' : step.kind === 'assets' ? 'recupera sus adjuntos anteriores' : 'se retira de la biblioteca'}.`);
      }
      op.undone = new Date().toISOString();
      await writeJournal(journal);
      log?.(`Biblioteca: deshecho ${op.id}`);
      return { ok: true, report, keptIn: path.relative(data, aside) };
    });
  }

  async function upload(req, url) {
    const kind = url.searchParams.get('kind'), ext = path.extname(String(url.searchParams.get('name') ?? '')).toLowerCase();
    if (!ASSET_TYPES[kind]?.includes(ext)) throw Object.assign(new Error(kind === 'pdf' ? 'El original debe ser un PDF.' : 'El informe debe ser .md, .txt, .json, .pdf o .html.'), { status: 400 });
    const chunks = []; let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_ASSET) throw Object.assign(new Error('El archivo ocupa más de 80 MB.'), { status: 413 });
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    if (kind === 'pdf' || ext === '.pdf') { if (body.subarray(0, 5).toString('latin1') !== '%PDF-') throw Object.assign(new Error('El archivo no parece un PDF.'), { status: 400 }); }
    await fs.mkdir(staging, { recursive: true });
    // Old staged files are temporary by design: they only live until the import that uses them.
    for (const f of await fs.readdir(staging)) {
      try { if (Date.now() - (await fs.stat(path.join(staging, f))).mtimeMs > 48 * 3600e3) await fs.rm(path.join(staging, f)); } catch {}
    }
    const token = `${crypto.randomBytes(12).toString('hex')}${ext}`;
    await fs.writeFile(path.join(staging, token), body);
    return { token, size: body.length };
  }

  async function asset(res, url) {
    const file = String(url.searchParams.get('file') ?? ''), kind = url.searchParams.get('kind');
    if (path.basename(file) !== file || !/\.json$/i.test(file)) return send(res, 400, { error: 'Canción no válida.' });
    const meta = await assetsOf(file);
    const name = kind === 'pdf' ? meta?.pdf && 'original.pdf' : kind === 'report' ? meta?.report : null;
    if (!name) return send(res, 404, { error: 'Esta canción no tiene ese adjunto.' });
    const full = path.join(assetFolder(file), path.basename(name));
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] ?? 'application/octet-stream', 'Cache-Control': 'no-store',
      'Content-Disposition': `inline; filename="${encodeURIComponent(name)}"` });
    createReadStream(full).pipe(res);
  }

  async function handle(req, res, url) {
    const op = url.pathname.slice('/api/song-library/'.length);
    if (op === 'check' && req.method === 'POST') return send(res, 200, { files: await check((await readJson(req, 16e6)).files) });
    if (op === 'install' && req.method === 'POST') return send(res, 200, await install((await readJson(req, 16e6)).items));
    if (op === 'attach' && req.method === 'POST') { const b = await readJson(req, 64e3); return send(res, 200, await attachOnly(b.file, b.assets)); }
    if (op === 'undo' && req.method === 'POST') return send(res, 200, await undo((await readJson(req, 4096)).id));
    if (op === 'upload' && req.method === 'POST') return send(res, 200, await upload(req, url));
    if (op === 'history' && req.method === 'GET') {
      return send(res, 200, { history: (await readJournal()).slice(-10).reverse().map((o) => ({ id: o.id, at: o.at, undone: o.undone ?? null, files: o.steps.map((s) => ({ file: s.file, kind: s.kind })) })) });
    }
    if (op === 'asset' && req.method === 'GET') return asset(res, url);
    return send(res, 404, { error: 'Operación de biblioteca desconocida' });
  }
  return { list, handle, check, install, undo };
}

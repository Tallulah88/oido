// Authoritative preparation for JSON song review and publication. Rebuild the proposal on confirmation.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseSongText, auditSong } from '../public/js/song-audit.js';

const MAX_SONG = 524288, MAX_FILES = 60, CAPACITY = 300;
const sizeError = 'El archivo supera los 512 KiB en UTF-8.';
const fullError = 'La biblioteca admite 300 archivos JSON, incluidos los que tienen errores. Revisa la carpeta antes de añadir más.';
const conflict = 'La canción o el destino ha cambiado. Vuelve a revisar la selección.';
const fold = (name) => name.toUpperCase();
export const failure = (message, status = 400) => Object.assign(new Error(message), { status });
export const validFile = (name) => typeof name === 'string' && !/[\\/:<>"|?*\x00-\x1f]/.test(name) && /^.+\.json$/i.test(name);
export const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
/** Comparable title: case, accents, punctuation and a trailing «· arranger» do not make a different work. */
export const workKey = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/\s*[·(\[].*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
const person = (s) => workKey(s).replace(/\b(arr|arreglo|by|de|por)\b/g, '').trim();
/** Exact musical revision of a validated song. Editorial metadata and section boundaries have their own scope. */
export function musicRevision(song) {
  const { id, title, composer, arranger, source, notes, level, sections, file, builtin, uuid, revision, ...music } = song;
  music.format ??= 1;
  const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, canonical(v[key])])) : v;
  return 'r1-' + sha(JSON.stringify(canonical(music)));
}

// Candidate match only. It never grants access to the history of a performance.
function musicHash(raw) {
  const { id, notes, source, level, sections, ...music } = raw;
  const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v;
  return sha(JSON.stringify(sort(music)));
}
const slug = (s) => workKey(s).replace(/ /g, '-').slice(0, 60) || 'cancion';
/** The library id a file gets when the JSON has none (same hash as songs.js libraryId). */
export function fileId(file) {
  let h = 2166136261;
  for (const ch of String(file)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return 1000 + (h % 900000);
}
const ownId = (raw) => Number.isInteger(raw?.id) && raw.id >= 1000 && raw.id < 1e6 ? raw.id : null;


export function checkBatch(items, install = false) {
  if (!Array.isArray(items) || !items.length || items.length > MAX_FILES) throw failure('Elige entre 1 y 60 archivos JSON.');
  for (const item of items) {
    if (!item || Object.keys(item).some((k) => !(install ? ['text','name','action','target','ticket'] : ['text','name']).includes(k))) {
      throw failure('Solo se admite JSON nativo de Oído. No se aceptan adjuntos ni otros campos.');
    }
    if (install && (!item.ticket || !item.target)) throw failure('Falta la revisión del archivo. Vuelve a comprobar el lote.', 428);
  }
}

function inspect(text) {
  if (typeof text !== 'string') return { error: { message: 'No se pudo leer el archivo.' } };
  if (Buffer.byteLength(text) > MAX_SONG) return { error: { message: sizeError } };
  const parsed = parseSongText(text);
  if (parsed.error) return parsed;
  const audit = auditSong(parsed.raw);
  const warnings = [...(parsed.notice ? [{ level: 'info', message: parsed.notice }] : []), ...(audit.warnings ?? [])];
  if (!audit.ok) return { error: audit.error, warnings };
  return { raw: parsed.raw, audit, warnings, format: !!parsed.notice };
}

export async function songNames(dir) {
  try {
    return (await fs.readdir(dir)).filter((f) => /\.json$/i.test(f)).sort((a, b) => a.localeCompare(b) || (a < b ? -1 : 1));
  } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}

export async function catalog(dir) {
  const names = await songNames(dir);
  const entries = [];
  for (const file of names.slice(0, CAPACITY)) {
    const full = path.join(dir, file);
    try {
      if (!validFile(file)) throw failure('Nombre de archivo JSON no admitido.');
      const stat = await fs.lstat(full);
      if (!stat.isFile() || stat.isSymbolicLink()) throw failure('Se necesita un archivo local normal.');
      if (stat.size > MAX_SONG) throw failure(sizeError);
      const bytes = await fs.readFile(full);
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      const { raw, audit, error } = inspect(text);
      if (error) throw failure(error.message);
      entries.push({ file, bytes, raw, hash: sha(bytes), revision: musicRevision(audit.song), summary: audit.summary, id: ownId(raw) ?? fileId(file), music: musicHash(raw) });
    } catch (e) { entries.push({ file, error: e.message }); }
  }
  return { entries, count: names.length, overflow: names.slice(CAPACITY) };
}

export function inventory(library, dir) {
  const songs = [], errors = [];
  for (const { file, raw, hash, error, id, uuid, revision, notice, unverified } of library.entries) {
    if (error) errors.push({ file, error });
    else {
      songs.push({ file, song: raw, id, uuid, revision, hash, ...(unverified && { unverified:true }) });
      if (notice) errors.push({ file, error:notice });
    }
  }
  const excluded = library.overflow.length;
  if (excluded) errors.push({ file: 'Biblioteca incompleta', error: `${excluded} archivos fuera del límite. ${fullError}` });
  return { songs, errors, dir, total: library.count, excluded };
}

/** How an incoming song relates to the library: identical, a new version of the same arrangement, or another arrangement. */
function matches(raw, library, revision) {
  const key = workKey(raw.title), hash = musicHash(raw), out = [];
  for (const entry of library) {
    if (entry.error) continue;
    const same = (a, b) => !person(a) || !person(b) || person(a) === person(b);
    if (entry.music === hash && JSON.stringify(raw.sections ?? []) === JSON.stringify(entry.raw.sections ?? [])) {
      out.push({ file: entry.file, title: entry.raw.title, relation: 'identical' }); continue;
    }
    if (workKey(entry.raw.title) !== key || !key) {
      if (revision && revision === entry.revision && ownId(raw) === entry.id && person(raw.composer) && person(raw.composer) === person(entry.raw.composer) &&
          person(raw.arranger) === person(entry.raw.arranger)) {
        out.push({ file:entry.file, title:entry.raw.title, relation:'editorial' });
      }
      continue;
    }
    const sameArrangement = !!person(raw.arranger) && !!person(entry.raw.arranger) && same(entry.raw.arranger, raw.arranger)
      && !!person(raw.composer) && !!person(entry.raw.composer) && same(entry.raw.composer, raw.composer);
    out.push({ file: entry.file, title: entry.raw.title, arranger: entry.raw.arranger ?? '', relation: sameArrangement ? 'version' : 'arrangement' });
  }
  const rank = { identical: 0, version: 1, arrangement: 2, editorial: 3 };
  return out.sort((a, b) => rank[a.relation] - rank[b.relation]);
}
function proposal(found) {
  const top = found[0];
  if (!top) return { action: 'new' };
  if (top.relation === 'identical') return { action: 'skip', target: top.file };
  if (top.relation === 'version') return { action: 'update', target: top.file };
  return { action: 'new' };
}


function compatibility(before, after) {
  const a = before.summary, b = after.audit.summary, notes = [];
  if (a.bars !== b.bars) notes.push(`Cambia el número de compases (${a.bars} → ${b.bars}). Revisa las secciones.`);
  if (a.time !== b.time) notes.push('Cambia el compás de la pieza.');
  if (JSON.stringify(before.raw.sections ?? []) !== JSON.stringify(after.raw.sections ?? [])) notes.push('Cambian las secciones escritas.');
  return { keepsProgress: true, notes };
}

function reservations(library, retired) {
  const ids = new Map(retired);
  for (const e of library.entries) if (!e.error) ids.set(e.id, e.file);
  return { ids, files: new Set(library.entries.map((e) => fold(e.file))), count: library.count };
}

function prepare(input, info, taken, existing, wanted) {
  const raw = { ...info.raw }, notes = [];
  const action = existing ? 'update' : 'new';
  let target = existing?.file, format = info.format;
  if (existing) {
    const keep = ownId(existing.raw);
    if (ownId(raw) !== keep) {
      if (keep === null) delete raw.id; else raw.id = keep;
      format = true;
      notes.push('Se conserva el identificador de la versión anterior.');
    }
  } else {
    if (taken.count >= CAPACITY) throw failure(fullError, 409);
    let base = slug(`${raw.title}${raw.arranger ? ' ' + raw.arranger : ''}`);
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base = 'obra-' + base;
    if (ownId(raw) && taken.ids.has(raw.id)) {
      notes.push(`El «id» ${raw.id} ya está reservado. Se usará un identificador propio para esta canción.`);
      delete raw.id; format = true;
    }
    for (let i = 1; i < 10000; i++) {
      const file = `${base}${i === 1 ? '' : '-' + i}.json`;
      if (wanted && wanted !== file) continue;
      if (!taken.files.has(fold(file)) && !taken.ids.has(ownId(raw) ?? fileId(file))) { target = file; break; }
    }
    if (!target) throw failure(conflict, 409);
  }
  const text = format ? JSON.stringify(raw, null, 2) + '\n' : input.text.replace(/^\uFEFF/, '');
  const size = Buffer.byteLength(text);
  if (size > MAX_SONG) throw failure('Tras preparar el JSON para la biblioteca, ' + sizeError.toLowerCase());
  const id = existing?.id ?? ownId(raw) ?? fileId(target);
  const hash = sha(text);
  const ticket = sha(JSON.stringify([input.name, sha(input.text), action, target, existing?.hash ?? null, hash, id, existing?.uuid ?? null]));
  const option = { action, target, ticket, notes, size, id, ...(existing ? { compatibility: compatibility(existing, info) } : {}) };
  return { option, text, before: existing, hash, revision: musicRevision(info.audit.song) };
}

function reserve(plan, taken, charge=true) {
  const { action, target, id } = plan.option;
  if (action === 'new') {
    taken.ids.set(id, target);
    taken.files.add(fold(target));
    if (charge) taken.count++;
  }
}

export function review(files, library, retired = []) {
  const taken = reservations(library, retired);
  const updates=new Set();
  return files.map((input, index) => {
    const name = String(input.name ?? `archivo-${index + 1}.json`).slice(0, 200);
    const info = inspect(input.text);
    if (info.error) return { name, ok: false, error: info.error, warnings: info.warnings };
    const { audit, warnings } = info, options = [];
    const revision=musicRevision(info.audit.song);
    const found = matches(info.raw, library.entries, revision);
    let suggestion = proposal(found);
    let fresh, reason;
    try {
      fresh = prepare(input, info, taken);
      options.push(fresh.option);
    } catch (e) { reason = e.message; }
    for (const match of found) {
      if (match.relation === 'identical') continue;
      const existing = library.entries.find((e) => e.file === match.file);
      try { options.push(prepare(input, info, taken, existing).option); }
      catch (e) { reason = e.message; }
    }
    if (!options.length && suggestion.action !== 'skip') return { name, ok: false, error: { message: reason }, warnings };
    if (reason) warnings.push({ level: 'warning', message: reason });
    const recommended = options.find((o) => o.action === suggestion.action && (o.action === 'new' || o.target === suggestion.target));
    if (!recommended) suggestion = { action: 'skip' };
    // The student can switch several skipped items or updates to independent copies.
    // Allocate each copy a distinct path/id even if only one of them will be installed.
    if (fresh) reserve(fresh,taken,suggestion.action==='new');
    if (suggestion.action==='update') {
      if (updates.has(fold(suggestion.target))) {
        warnings.push({level:'warning',message:'Otra versión ya propone sustituir el mismo archivo. Elige sólo una.'});
        suggestion={action:'skip'};
      } else updates.add(fold(suggestion.target));
    }
    return { name, ok: true, revision, summary: audit.summary, features: audit.features, warnings, matches: found, options,
      proposal: suggestion, available:Math.max(0,CAPACITY-library.count),
      compatibility: suggestion.action==='update' ? recommended?.compatibility : undefined };
  });
}

// Re-evaluate only approved actions. No replacement is inferred from a title or a proposed action.
export function approve(items, library, retired = []) {
  const taken = reservations(library, retired);
  const targets = new Set();
  for (const item of items) {
    if (!validFile(item.target)) throw failure('Destino no válido.');
    const key = fold(item.target);
    if (targets.has(key)) throw failure('Hay dos cambios para el mismo destino. Revisa el lote.', 409);
    targets.add(key);
  }
  return items.map((input, index) => {
    const name = String(input.name ?? '').slice(0, 200);
    try {
      const info = inspect(input.text);
      if (info.error) throw failure(info.error.message);
      const existing = input.action === 'update' ? library.entries.find((e) => !e.error && e.file === input.target) : null;
      if (input.action !== 'new' && !existing) throw failure(conflict, 409);
      if (existing && !matches(info.raw, [existing], musicRevision(info.audit.song)).some((m) => m.relation !== 'identical')) throw failure(conflict, 409);
      let plan = prepare(input, info, taken, existing, input.target);
      const id=ownId(info.raw);
      if (plan.option.ticket!==input.ticket && !existing && id && !taken.ids.has(id)) {
        // A preceding alternative may have reserved this explicit id in the reviewed batch
        // and then been skipped. Recover only the exact previously approved no-id candidate.
        const ids=new Map(taken.ids);ids.set(id,'');
        plan=prepare(input,info,{...taken,ids},null,input.target);
      }
      if (plan.option.ticket !== input.ticket) throw failure(conflict, 409);
      reserve(plan, taken);
      return { name, index, ...plan };
    } catch (e) { return { name, index, error: e.message, status: e.status ?? 400 }; }
  });
}

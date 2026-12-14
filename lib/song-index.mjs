// Local identities are independent of ordering, file names and metadata. No changes to the transcription.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha, fileId, failure, validFile } from './song-catalog.mjs';
import { unpackProgress } from '../public/js/progress-format.js';
import { publish } from './song-operations.mjs';

const validId = (id) => Number.isSafeInteger(id) && id >= 1000 && id < 1e6;
const uuidOK = (id) => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const hashOK = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const damaged = () => failure('No se puede verificar el índice de arreglos. Se conserva el original. Revisa la copia de seguridad antes de importar.', 409);
const key = (file) => file.toUpperCase();
async function bytesAt(file) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64*1024*1024) throw damaged();
    return await fs.readFile(file);
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function parseIndex(bytes) {
  if (!bytes) return { version:1, rows:[], reserved:[] };
  let doc;
  try { doc = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); } catch { throw damaged(); }
  if (doc?.version !== 1 || !Array.isArray(doc.rows) || !Array.isArray(doc.reserved) || !doc.reserved.every(validId)) throw damaged();
  const ids = new Set(), uuids = new Set(), files = new Set();
  for (const r of doc.rows) {
    if (!r || !validFile(r.file) || !uuidOK(r.uuid) || !validId(r.id) || !hashOK(r.hash) ||
        typeof r.active !== 'boolean' || !/^r1-[a-f0-9]{64}$/.test(r.revision) || ids.has(r.id) ||
        uuids.has(r.uuid) || (r.active && files.has(key(r.file)))) throw damaged();
    if (r.relinked && (!validFile(r.relinked.file) || !uuidOK(r.relinked.uuid) || r.relinked.uuid===r.uuid ||
        !hashOK(r.relinked.hash))) throw damaged();
    ids.add(r.id); uuids.add(r.uuid);
    if (r.active) files.add(key(r.file));
  }
  return doc;
}

async function historicalIds(data) {
  const bytes = await bytesAt(path.join(data,'progress.json'));
  if (!bytes) return [];
  let value;
  try { value = unpackProgress(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))); }
  catch { throw failure('Rescata primero el progreso para proteger los números de tu biblioteca.', 409); }
  const es = value?.exercises?.songs;
  return [value?.settings?.song, ...Object.keys(es?.items ?? {}).map(Number),
    ...[es?.trials,es?.recent].flatMap((a) => Array.isArray(a) ? a.map((t) => t?.item) : [])].filter(validId);
}

function nextId(candidate, blocked) {
  let id = candidate;
  for (let i=0; i<999000; i++) {
    if (!blocked.has(id)) return id;
    id = id === 999999 ? 1000 : id+1;
  }
  throw failure('No quedan números libres para nuevos arreglos.',409);
}

/**
 * Called by the serialized owner after it has reconciled manifests. An interrupted update can be bound
 * only when its reviewed digest and immutable id agree. Missing paths retire, never release, their numbers.
 */
export async function identify(data, library, operations) {
  const file = path.join(data,'song-index.json');
  const bytes = await bytesAt(file), doc = parseIndex(bytes);
  const old = new Map(doc.rows.filter((r) => r.active).map((r) => [key(r.file),r]));
  const rows = new Map(doc.rows.map((r) => [r.uuid,r]));
  const reserved = new Set(doc.reserved);
  const history = await historicalIds(data);
  const steps = operations.flatMap((o) => o.legacy ? [] : o.steps).filter((s) => validId(s.id));
  const blocked = new Set([...reserved, ...history, ...doc.rows.map((r) => r.id), ...steps.map((s) => s.id)]);
  const valid = library.entries.filter((e) => !e.error);
  const counts = new Map();
  for (const e of valid) counts.set(e.id,(counts.get(e.id) ?? 0)+1);
  // A new duplicate cannot displace an existing owner. On first scan neither duplicate may inherit an ambiguous id.
  for (const [id,n] of counts) if (n>1) { blocked.add(id); reserved.add(id); }
  const avoid = new Set([...blocked,...counts.keys()]);
  const seen = new Set();
  for (const e of valid) {
    const prev = old.get(key(e.file));
    const intent = steps.findLast((s) => s.uuid && key(s.file) === key(e.file) && (
      (s.state === 'applied' && s.after === e.hash) || (s.state === 'reverted' && s.before === e.hash)));
    let row = prev && (prev.hash === e.hash || prev.revision === e.revision) ? prev : null;
    if (!row && intent && (!prev || prev.uuid === intent.uuid)) {
      const known = rows.get(intent.uuid);
      if (known?.active && known.id === intent.id && key(known.file) === key(e.file)) row = known;
      else if (!known && uuidOK(intent.uuid) && !doc.rows.some((r) => r.id === intent.id)) {
        row = { uuid:intent.uuid, id:intent.id };
      }
    }
    if (!row) {
      // Preserve an unambiguous original number during migration. Subsequent discoveries cannot use a retired number.
      const legacy = !bytes && counts.get(e.id) === 1 && !reserved.has(e.id) && !steps.some((s) => s.id === e.id);
      const id = legacy || !blocked.has(e.id) ? e.id : nextId(fileId(e.file),avoid);
      if (id !== e.id || prev) e.notice = 'Arreglo separado por cambio externo o identificador duplicado. El historial anterior queda sin atribuir.';
      row = { uuid:randomUUID(), id };
    }
    if (seen.has(row.id)) throw damaged();
    seen.add(row.id); blocked.add(row.id); avoid.add(row.id);
    Object.assign(e,{id:row.id,uuid:row.uuid});
    rows.set(row.uuid,{ id:row.id, uuid:row.uuid, file:e.file, hash:e.hash, revision:e.revision, active:true,
      ...(row.relinked && {relinked:row.relinked}) });
  }
  // An excluded or temporarily unreadable file has not been removed.
  const unknown = new Set([...library.entries.filter((e) => e.error).map((e) => key(e.file)), ...library.overflow.map(key)]);
  for (const row of rows.values()) if (!seen.has(row.id) && !unknown.has(key(row.file))) row.active = false;
  const owned = new Set([...rows.values()].map((r) => r.id));
  for (const id of [...history, ...steps.map((s) => s.id)]) if (!owned.has(id)) reserved.add(id);
  const updated = { version:1, rows:[...rows.values()], reserved:[...reserved].sort((a,b) => a-b) };
  const encoded = JSON.stringify(updated) + '\n';
  if ((bytes || updated.rows.length || updated.reserved.length) && bytes?.toString('utf8') !== encoded) {
    if (Buffer.byteLength(encoded)>64*1024*1024) throw damaged();
    await publish(file,encoded,bytes ? sha(bytes) : null);
  }
  library.reserved = [...new Set([...owned,...reserved])].map((id) => [id, '']);
  return library;
}

// Offer a manual association only for a unique, byte-identical file. No metadata similarity,
// automatic adoption, combining histories or writing to the transcription. Undo switches the
// index back to the separate identities while leaving all recorded observations intact.
export async function associations(data,songsDir,library,operations,ticket=null) {
  const file=path.join(data,'song-index.json');
  const bytes=await bytesAt(file), doc=parseIndex(bytes);
  const stale=()=>failure('La asociación ya no es válida. Revisa los archivos y el historial de nuevo.',409);
  const archive=new Map(), live=new Map(), byUuid=new Map(doc.rows.map(r=>[r.uuid,r]));
  const names=new Set([...library.entries.map(e=>key(e.file)), ...library.overflow.map(key)]);
  const history=new Set(await historicalIds(data));
  const owned=new Set(operations.flatMap(o=>o.steps.map(s=>s.uuid)));
  const retired=new Set(operations.flatMap(o=>o.steps.filter(s=>s.kind==='create' && s.state==='reverted').map(s=>s.uuid)));
  for (const r of doc.rows) {
    const group=r.active?live:archive;
    group.set(r.hash,group.has(r.hash)?null:r);
  }
  const choices=[];
  for(const entry of library.entries) {
    const present=byUuid.get(entry.uuid);
    if (!present || entry.error || !present.active || present.hash!==entry.hash || key(present.file)!==key(entry.file) ||
        live.get(entry.hash)!==present) continue;
    const previous=present.relinked;
    const missing=previous?byUuid.get(previous.uuid):archive.get(entry.hash);
    if (!missing || missing.active || missing.revision!==present.revision || missing.hash!==present.hash) continue;
    if (previous) {
      if (previous.hash!==present.hash || key(missing.file)!==key(present.file) || names.has(key(previous.file))) continue;
    } else if (missing.relinked || history.has(present.id) || owned.has(present.uuid) ||
               retired.has(missing.uuid) || names.has(key(missing.file))) continue;
    const proposal={action:previous?'detach':'associate',file:present.file,oldFile:previous?.file??missing.file,
      from:present.id,to:missing.id,ticket:sha(JSON.stringify([present,missing]))};
    if (proposal.ticket!==ticket) {choices.push(proposal);continue;}
    const current=await bytesAt(path.join(songsDir,present.file));
    if (!current || sha(current)!==present.hash || await bytesAt(path.join(songsDir,proposal.oldFile))) throw stale();
    if (previous) {
      present.file=previous.file;
      delete present.relinked;
    } else {
      missing.relinked={uuid:present.uuid,file:missing.file,hash:present.hash};
      missing.file=present.file;
    }
    present.active=false;
    missing.active=true;
    const encoded=JSON.stringify(doc)+'\n';
    if (Buffer.byteLength(encoded)>64*1024*1024) throw damaged();
    parseIndex(Buffer.from(encoded));
    await publish(file,encoded,sha(bytes));
    return {ok:true,id:proposal.to,action:proposal.action};
  }
  if (ticket!==null) throw stale();
  return choices;
}

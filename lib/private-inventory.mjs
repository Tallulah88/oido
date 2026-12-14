import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonical } from './instance.mjs';
import { PROGRESS_VERSION } from '../public/js/model.js';

export const MANIFEST = 'oido-private-v1.json';
const licensed = 'localappdata/Oido/runtime/live-warm';
const areas = ['data','public/ir','public/samples',licensed];
const sha = value => createHash('sha256').update(value).digest('hex');
const inside = (a,b) => a===b || a.startsWith(b+path.sep);

export function outsideSources(root, destination, local) {
  const target = canonical(destination);
  if (inside(target,canonical(root)) || local && inside(target,canonical(path.join(local,'Oido/runtime/live-warm')))) {
    throw new Error('Elige un destino fuera del proyecto y de las carpetas privadas.');
  }
}

// Only exact relative paths from a verified inventory are ever extracted. Windows evaluates
// backslashes, trailing dots, device names, alternate streams and case differently from ZIP.
function checkNames(files) {
  if (!Array.isArray(files) || files.length>100000) throw new Error('El inventario no es válido.');
  const names = new Set();
  for (const f of files) {
    const name = f?.path;
    if (typeof name !== 'string' || name.length>4096 || !areas.some(a=>name.startsWith(a+'/')) ||
        name.split('/').some(part=>!part || /[\\:*?"<>|\x00-\x1f]|[. ]$/.test(part)
          || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part)) ||
        names.has(name.toUpperCase()) || !Number.isSafeInteger(f.bytes) || f.bytes<0 ||
        typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) {
      throw new Error('Nombre, tamaño o huella no admisible en la copia privada.');
    }
    names.add(name.toUpperCase());
  }
  for (const {path:name} of files) {
    const parts = name.toUpperCase().split('/');
    while (parts.length>1) {
      parts.pop();
      if (names.has(parts.join('/'))) throw new Error('Una entrada también figura como carpeta.');
    }
  }
}

async function hashFile(file) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of fs.createReadStream(file)) { hash.update(chunk); bytes += chunk.length; }
  return {bytes,sha256:hash.digest('hex')};
}

function info(file) {
  const st = fs.lstatSync(file,{throwIfNoEntry:false});
  if (st?.isSymbolicLink()) throw new Error('Se encontró un enlace o unión. Revisa las carpetas originales antes de copiar.');
  return st;
}

export async function inventory(root,{local,includeLicensed=false,extracted=false}={}) {
  const files = [], state = {};
  async function visit(base,key) {
    for (const name of (await fs.promises.readdir(base)).sort()) {
      const file = path.join(base,name), child = key+'/'+name;
      const st = info(file);
      if (st?.isDirectory()) await visit(file,child);
      else if (st?.isFile()) {
        const digest = await hashFile(file);
        if (st.size!==digest.bytes || info(file)?.mtimeMs!==st.mtimeMs) throw new Error('Un archivo cambió durante la copia. Reintenta con Oído cerrado.');
        files.push({path:child,...digest});
      } else throw new Error('Una entrada no se puede copiar como archivo ordinario.');
    }
  }
  for (const area of areas) {
    if (area === licensed && !includeLicensed) { state[area]='excluded'; continue; }
    const parts = area.split('/');
    let dir = root;
    if (area === licensed && !extracted) {
      if (!local) throw new Error('No se pudo identificar la carpeta de licencia.');
      dir = local; parts.shift();
    }
    let st;
    for (const part of parts) {
      dir = path.join(dir,part); st = info(dir);
      if (!st) break;
      if (!st.isDirectory()) throw new Error('Se esperaba una carpeta en la colección privada.');
    }
    if (!st) { state[area]='missing'; continue; }
    state[area]='present';
    await visit(dir,area);
  }
  checkNames(files);
  let progressVersion = null;
  const progress = files.find(f=>f.path==='data/progress.json');
  if (progress) {
    // Preserve even a newer or damaged file. A successful byte check is not a migration.
    progressVersion='unknown';
    try {
      if (progress.bytes <= 16_000_000) {
        const value = JSON.parse(await fs.promises.readFile(path.join(root,progress.path),'utf8'));
        if (Number.isSafeInteger(value?.version)) progressVersion=value.version;
      }
    } catch { /* The unmodified bytes are part of the backup. */ }
  }
  return {format:'oido-private',version:1,created:new Date().toISOString(),areas:state,
    supportedProgress:PROGRESS_VERSION,progressVersion,files};
}

export function sameInventory(actual,expected) {
  checkNames(actual); checkNames(expected);
  const items = new Map(expected.map(row=>[row.path,row]));
  if (actual.length!==expected.length || actual.some(f => f.bytes!==items.get(f.path)?.bytes || f.sha256!==items.get(f.path)?.sha256)) {
    throw new Error('La comprobación de archivos, tamaños o SHA-256 falló. Conserva los originales.');
  }
}

export function verifiedArchive(result,expectedBytes) {
  if (!result.manifest && !expectedBytes) return {legacy:true,files:result.files};
  const bytes = Buffer.from(result.manifest ?? '','base64');
  if (expectedBytes && sha(bytes)!==sha(expectedBytes)) throw new Error('El manifiesto archivado no coincide con los originales.');
  const doc = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if (doc.format!=='oido-private' || doc.version!==1 || !Array.isArray(doc.files) ||
      !Number.isInteger(doc.supportedProgress) || !doc.areas || areas.some(a=>!['missing','present','excluded'].includes(doc.areas[a]))) {
    throw new Error('Versión o estructura de manifiesto no compatible.');
  }
  sameInventory(result.files,doc.files);
  if (doc.files.some(f=>!areas.some(a=>doc.areas[a]==='present' && f.path.startsWith(a+'/')))) {
    throw new Error('El inventario contradice las carpetas incluidas.');
  }
  return doc;
}

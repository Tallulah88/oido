// Node holds the same exclusive data ownership as the server until the ZIP has been verified.
// PowerShell supplies the stock Windows ZIP64 implementation. No npm dependencies or staging
// copy of songs, licenses, samples or impulse responses are needed.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { acquireDataOwner } from '../lib/data-owner.mjs';
import { inventory, outsideSources, sameInventory, verifiedArchive } from '../lib/private-inventory.mjs';
import { PROGRESS_VERSION } from '../public/js/model.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const local = process.env.LOCALAPPDATA;
const run = promisify(execFile);
const tool = path.join(root,'tools','private-zip.ps1');
const summary = files => ({files:files.length,bytes:files.reduce((sum,f)=>sum+f.bytes,0)});

async function zip(operation,archive,manifest,dest) {
  const cmd = ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',tool,'-Operation',operation,'-Archive',archive];
  if (manifest) cmd.push('-Inventory',manifest);
  if (dest) cmd.push('-Destination',dest);
  const {stdout} = await run('powershell.exe',cmd,{windowsHide:true,maxBuffer:64*1024*1024,encoding:'utf8'});
  return operation==='extract' ? null : JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
}

function prepareFolder(destination) {
  outsideSources(root,destination,local);
  fs.mkdirSync(destination,{recursive:true});
  outsideSources(root,destination,local);
  return fs.mkdtempSync(path.join(destination,'.oido-verify-'));
}

function cleanStage(stage) {
  // Delete only the two known private staging files. An unknown file is never removed recursively.
  for (const name of ['inventory.json','pending.zip']) fs.rmSync(path.join(stage,name),{force:true});
  try { fs.rmdirSync(stage); } catch { /* Leave an interrupted extraction separate from published backups. */ }
}

async function create(destination,includeLicensed) {
  const owner = await acquireDataOwner(path.join(root,'data'),{create:false});
  try {
    outsideSources(root,destination,local);
    const doc = await inventory(root,{local,includeLicensed});
    if (!doc.files.length) throw new Error('No hay archivos privados que respaldar.');
    const bytes = Buffer.from(JSON.stringify(doc));
    if (bytes.length>16777216) throw new Error('El inventario supera 16 MB. Conserva los originales.');
    const stage = prepareFolder(destination);
    try {
      const inventoryFile = path.join(stage,'inventory.json'), archive = path.join(stage,'pending.zip');
      fs.writeFileSync(inventoryFile,bytes,{flag:'wx'});
      verifiedArchive(await zip('pack',archive,inventoryFile),bytes);
      const name = 'oido-private-' + new Date().toISOString().replaceAll(':','-') + '-' + randomUUID()+'.zip';
      const target = path.join(destination,name);
      fs.renameSync(archive,target);
      return {verified:true,archive:target,...summary(doc.files),areas:doc.areas,progressVersion:doc.progressVersion};
    } finally { cleanStage(stage); }
  } finally { owner?.close(); }
}

async function verify(archive,dest) {
  const doc = verifiedArchive(await zip('scan',archive));
  if (doc.legacy) {
    if (dest) throw new Error('Esta copia no incluye manifiesto. Solo es posible inventariarla.');
    return {verified:false,legacy:true,...summary(doc.files),inventory:doc.files.map(f=>({path:f.path,bytes:f.bytes}))};
  }
  const result = {verified:true,...summary(doc.files),areas:doc.areas,progressVersion:doc.progressVersion,
    compatible:doc.progressVersion===null || Number.isInteger(doc.progressVersion) && doc.progressVersion>0 && doc.progressVersion<=PROGRESS_VERSION};
  if (!dest) return result;
  outsideSources(root,dest,local);
  if (fs.lstatSync(dest,{throwIfNoEntry:false})) throw new Error('La recuperación requiere una carpeta nueva. No se sobrescriben archivos.');
  const stage = prepareFolder(path.dirname(dest));
  try {
    const inventoryFile = path.join(stage,'inventory.json'), output = path.join(stage,'restored');
    fs.writeFileSync(inventoryFile,JSON.stringify(doc),{flag:'wx'});
    fs.mkdirSync(output);
    // Materialize the empty areas too, using the fixed allow-list from the scanner.
    for (const area of ['data','public/ir','public/samples','localappdata/Oido/runtime/live-warm']) {
      if (doc.areas[area]==='present') fs.mkdirSync(path.join(output,area),{recursive:true});
    }
    await zip('extract',archive,inventoryFile,output);
    const readback = await inventory(output,{includeLicensed:true,extracted:true});
    sameInventory(readback.files,doc.files);
    if (readback.progressVersion!==doc.progressVersion) throw new Error('El esquema del progreso no coincide con lo anunciado.');
    if (fs.lstatSync(dest,{throwIfNoEntry:false})) throw new Error('Ya se está usando la carpeta de recuperación.');
    fs.renameSync(output,dest);
    return {...result,extracted:dest};
  } finally { cleanStage(stage); }
}

const [mode,source,option] = process.argv.slice(2);
try {
  if (!source || !['create','verify'].includes(mode) || mode==='create' && option && option!=='--include-licensed') {
    throw new Error('Usa backup-private.ps1 con -Destination o -Verify.');
  }
  const result = mode==='create' ? await create(path.resolve(source),!!option)
    : await verify(path.resolve(source),option ? path.resolve(option) : null);
  console.log(JSON.stringify(result));
} catch (error) {
  const message = error.code === 'DATA_BUSY'
    ? 'Oído está usando esta carpeta. Guarda los cambios pendientes, cierra las ventanas de esta copia y vuelve a intentarlo cuando se detenga el servidor.'
    : error.stderr?.trim()?.split(/\r?\n/)[0] || error.message;
  console.error('Copia no confirmada. ' + message);
  process.exitCode = 1;
}

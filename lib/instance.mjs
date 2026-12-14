// Local instance identity, including unpacked copies without Git. The launcher's probe is read only.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { CONTRACT,identityKey } from '../public/js/instance.js';

export function canonical(dir) {
  const full = path.resolve(dir);
  if (path.dirname(full) === full && !fs.existsSync(full)) throw new Error('La unidad de datos no está disponible.');
  const existing = fs.existsSync(full) ? fs.realpathSync.native(full)
    : path.join(canonical(path.dirname(full)),path.basename(full));
  return process.platform === 'win32' ? existing.toUpperCase() : existing;
}
function rootId(kind,dir) {
  return createHash('sha256').update('oido-root-v1\0'+kind+'\0'+canonical(dir)).digest('hex');
}
async function filesUnder(root,dir) {
  const rows = await fs.promises.readdir(path.join(root,dir),{withFileTypes:true});
  const files = [];
  for (const row of rows) {
    const file = dir+'/'+row.name;
    if (row.isDirectory()) files.push(...await filesUnder(root,file));
    else if (row.isFile() && /\.(?:m?js|css)$/.test(row.name)) files.push(file);
  }
  return files;
}
export async function sourceHash(root) {
  const files = ['server.mjs','public/index.html','tools/live-host.py','tools/live-core.py',
    ...await filesUnder(root,'lib'),...await filesUnder(root,'public/js'),...await filesUnder(root,'public/css')].sort();
  const hash = createHash('sha256').update('oido-code-v1\0');
  // Excludes data, scores, samples, IRs, generated kits and the user's VST.
  const chunks = await Promise.all(files.map(f => fs.promises.readFile(path.join(root,f))));
  for (let i=0;i<files.length;i++) hash.update(files[i]+'\0'+chunks[i].length+'\0').update(chunks[i]);
  return hash.digest('hex');
}
function gitRevision(root) {
  if (!fs.existsSync(path.join(root,'.git'))) return null;
  try {
    const head = execFileSync('git',['--no-optional-locks','-C',root,'rev-parse','--short=12','HEAD'],
      {timeout:1500,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    return /^[a-f0-9]{7,64}$/.test(head) ? head : null;
  } catch { return null; }
}
export async function instanceIdentity(root,data) {
  return {app:'oido',version:CONTRACT,copy:rootId('copy',root),data:rootId('data',data),
    build:await sourceHash(root),revision:gitRevision(root)};
}

export async function runningInstance(root,data) {
  const info = {...await instanceIdentity(root,data),boot:randomUUID()};
  const key = identityKey(info);
  let stale = false, running;
  // Share an in-flight check between windows. A detected change requires a clean restart.
  async function inspect() {
    if (!stale) {
      running ??= sourceHash(root).then(value => { stale = value !== info.build; },
        () => { stale = true; }).finally(() => { running = null; });
      await running;
    }
    return {...info,stale};
  }
  function allows(req) {
    const token = req.headers['x-oido-instance'];
    // Keep the command-line interfaces working. Older browser windows cannot write here.
    const browser = req.headers['sec-fetch-site']; // Node fetch also sends Sec-Fetch-Mode.
    return !stale && (token === key || !token && !browser);
  }
  return {key,inspect,allows};
}

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { instanceIdentity } from '../lib/instance.mjs';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
console.log(JSON.stringify(await instanceIdentity(root,process.argv[2] ?? path.join(root,'data'))));

// Genera el «Kit de transcripción para IA» de Oído: node tools/build-ai-kit.mjs [carpeta de destino]
import fs from 'node:fs';
import path from 'node:path';
import { buildKit, zip, unzip, kitFileName } from '../lib/ai-kit.mjs';

const out = path.resolve(process.argv[2] ?? 'dist');
fs.mkdirSync(out, { recursive: true });
const files = await buildKit();
const buf = zip(files);
unzip(buf); // the ZIP reads back with correct checksums
const target = path.join(out, kitFileName());
fs.writeFileSync(target, buf);
console.log(`${target} (${Math.round(buf.length / 1024)} KB)`);
for (const f of files) console.log(`  ${f.name} (${Math.round(f.data.length / 1024)} KB)`);

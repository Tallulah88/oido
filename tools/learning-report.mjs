// Learning comparison for scored pieces (reading, rhythm phrases, application), from a progress.json:
// first day vs. the same piece on a later day (delayed) vs. new, unseen pieces on later days (transfer).
// Usage: node tools/learning-report.mjs [path/to/progress.json]   (default: data/progress.json; read-only)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pieceLearning } from '../public/js/progress.js';

const file = process.argv[2] ?? fileURLToPath(new URL('../data/progress.json', import.meta.url));
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const pct = (g) => (g.n ? `${g.mean === null ? '  ?' : String(Math.round(g.mean * 100)).padStart(3)} % (n=${g.n}, ${g.pass} superadas, ${g.days} días)` : '—');
let rows = 0;
for (const [id, es] of Object.entries(data?.exercises ?? {})) {
  const levels = [...new Set((es.trials ?? []).filter((t) => t.score && t.score.mode !== 'placement').map((t) => t.level))].sort((a, b) => a - b);
  for (const level of levels) for (const mode of ['study', 'tempo']) {
    const r = pieceLearning(es, level, mode);
    if (!r?.initial.n) continue;
    rows++;
    console.log(`${id} · nivel ${level} · ${mode === 'study' ? 'estudio' : 'a tempo'}`);
    console.log(`  primer día:            ${pct(r.initial)}`);
    console.log(`  repaso diferido:       ${pct(r.delayed)}`);
    console.log(`  piezas nuevas después: ${pct(r.transfer)}`);
  }
}
if (!rows) console.log('Aún no hay piezas puntuadas sin ayuda.');

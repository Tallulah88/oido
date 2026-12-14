// Learning comparison for scored pieces (reading, rhythm phrases, application), from a progress.json:
// first day vs. the same piece on a later day (delayed) vs. new, unseen pieces on later days (transfer).
// Usage: node tools/learning-report.mjs [path/to/progress.json]   (default: data/progress.json; read-only)
import fs from 'node:fs';
import { studyReport, formatStudy } from './study-report.mjs';
import { fileURLToPath } from 'node:url';
import { normalizeProgressBackup } from '../public/js/model.js';
import { pieceLearning, performanceLabel } from '../public/js/progress.js';

// An explicitly supplied voluntary study is separate from the progress file. Neither mode writes anything.
if (process.argv[2]==='--study') {
  const name=process.argv[3];
  if (!name || !fs.statSync(name).isFile() || fs.statSync(name).size>1048576) {
    throw new Error('Indica un archivo de estudio local de hasta 1 MiB.');
  }
  const input=JSON.parse(fs.readFileSync(name,'utf8').replace(/^\uFEFF/,''));
  console.log(formatStudy(studyReport(input)));
} else {
  const file = process.argv[2] ?? fileURLToPath(new URL('../data/progress.json', import.meta.url));
  const data = normalizeProgressBackup(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/,'')));
  let rows = 0;
  for (const [id, es] of Object.entries(data?.exercises ?? {})) {
    const levels = [...new Set((es.trials ?? []).filter((t) => t.score && t.score.mode !== 'placement').map((t) => t.level))].sort((a, b) => a - b);
    for (const level of levels) for (const mode of ['study', 'tempo']) {
      const scopes = new Set(es.trials.filter((t) => t.level===level && t.score?.mode===mode).map((t) => t.scope));
      for (const scope of scopes) {
        const r = pieceLearning(es,level,mode,scope);
        if (!r) continue;
        rows++;
        console.log(`${id} · nivel ${level+1} · ${mode === 'study' ? 'estudio' : 'a tempo'} · ${scope}`);
        console.log(`  sin ayuda              ${performanceLabel(r.practice)}`);
        console.log(`  primer día             ${performanceLabel(r.initial)}`);
        console.log(`  repaso diferido        ${performanceLabel(r.delayed)}`);
        console.log(`  patrones nuevos        ${performanceLabel(r.transfer)}`);
      }
    }
  }
  if (!rows) console.log('Aún no hay piezas puntuadas sin ayuda.');
}

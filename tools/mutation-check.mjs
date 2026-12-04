// Deliberately break critical invariants in temporary copies, never the working source or personal data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const mutations = [
  ['assisted item history', 'public/js/progress.js', 'if (!assisted) {', 'if (true) {', 'delayed evidence'],
  ['scope contamination', 'public/js/progress.js',
    '.filter((r) => items.includes(r.item) && !r.assisted && (scope === undefined || r.scope === scope)).slice(-win)',
    '.filter((r) => items.includes(r.item) && !r.assisted).slice(-win)', 'readiness cannot carry over'],
  ['premature retention', 'public/js/progress.js', 'now - s.exposureAt >= DELAYED_GAP', 'now - s.exposureAt >= 0', 'delayed evidence'],
  ['in-flight draft loss', 'public/js/store.js', '!!(this.pending || this.inFlight)', '!!this.pending', 'page closing while PUT'],
  ['offline conflict overwrite', 'public/js/store.js', 'this.conflict = !!cached?.conflict;', 'this.conflict = false;', 'conflicted draft stays blocked'],
  ['overwriting another offline draft', 'public/js/store.js', 'if (latest?.dirty) {', 'if (false) {', 'stale window cannot replace'],
  ['rotation repeats the same skill', 'public/js/practice.js', 'a.last - b.last || rotation.indexOf', '0 || rotation.indexOf', 'practice reaches every active skill'],
  ['same variant across registers', 'public/js/exercises.js', "settings.range === 'wide' ? `${session.tonic}:${target}` : session.tonic", 'session.tonic', 'wide tonal questions'],
  ['future data overwrite', 'public/js/model.js', 'raw.version > 6', 'raw.version > 999', 'future schema'],
  ['melody octave confusion', 'public/js/exercises.js', 'notes[i] !== n', 'pc(notes[i]) !== pc(n)', 'melodic phrases vary'],
  ['context item contamination', 'public/js/progress.js', 'const h = itemHistory(state, item, scope)?.independentHist', 'const h = state.items[item]?.independentHist', 'context histories'],
  ['reading octave confusion', 'public/js/musical.js', 'notes[i] !== n', 'notes[i] % 12 !== n % 12', 'reading varies'],
  ['rhythm extra attacks', 'public/js/musical.js', 'if (times.length !== q.onsets.length)', 'if (false)', 'rhythm scoring'],
  ['rhythm arbitrary tempo', 'public/js/musical.js', "? 'tempo' : maxBeatError", "? 'none' : maxBeatError", 'rhythm scoring'],
  ['stale bar-extract references', 'public/js/piece-session.js', 'refs: e.refs.map(([s, k]) => [s, evMap[s].get(k)])', 'refs: e.refs.map(([s, k]) => [s, k])', 'bar extract after the first'],
  ['take closed before the final note', 'public/js/piece-session.js', 'due ? (due.beat - pos + 1) * beat : 0', '0', 'not closed before the final note'],
  ['rolled chord with a wrong key passes', 'public/js/performance.js', 'if (!missing && !extra) {', 'if (!missing) {', 'rolled chord completed late'],
  ['extra key on beat 5', 'public/js/performance.js', 'Math.round(Math.max(0, beat) * 2) / 2', 'Math.max(0, beat)', 'extra key just before a barline'],
  ['fixed 90 ms chord window', 'public/js/performance.js', 'Math.max(40, Math.min(CHORD_MS,', 'Math.max(CHORD_MS, Math.min(CHORD_MS,', 'fast alternating sixteenths'],
  ['placement without a pass', 'public/js/progress.js', 'Math.min(recommendLevel(state, levels), firstPiece)', 'firstPiece', 'placement that passes nothing'],
  ['replaying a seed from an older generator', 'public/js/musical.js', 'variantSeed(kind, r.variant) !== null', '/^s\\d+/.test(r.variant)', 'older generator revision'],
  // Same onsets and pitches, different written durations: only a fingerprint of the whole score notices.
  ['generator change without a revision bump', 'public/js/pieces.js', "'q q h', 'h h', 'w', 'q q h', 'h. rq'", "'q q h', 'h h', 'w', 'q q h', 'w'", 'only changes together with its revision'],
];
const results = [];
for (const [name, relative, original, replacement, selector] of mutations) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-mutation-'));
  try {
    for (const folder of ['public', 'lib']) fs.cpSync(path.join(root, folder), path.join(dir, folder),
      { recursive: true, filter: (source) => !source.includes(`${path.sep}samples`) && !source.includes(`${path.sep}ir`) });
    fs.mkdirSync(path.join(dir, 'test'));
    for (const file of ['learning.test.mjs', 'adversarial.test.mjs', 'musical.test.mjs', 'piece-session.test.mjs', 'score.test.mjs', 'pieces.test.mjs']) fs.copyFileSync(path.join(root, 'test', file), path.join(dir, 'test', file));
    fs.copyFileSync(path.join(root, 'package.json'), path.join(dir, 'package.json'));
    const file = path.join(dir, relative);
    const source = fs.readFileSync(file, 'utf8');
    if (!source.includes(original)) throw new Error(`Mutation target missing: ${name}`);
    fs.writeFileSync(file, source.replace(original, replacement));
    const run = spawnSync(process.execPath, ['--test', '--test-name-pattern', selector], { cwd: dir, encoding: 'utf8', timeout: 15000 });
    if (run.error || run.status === null) throw run.error ?? new Error(`Mutation runner failed: ${name}`);
    const killed = run.status !== 0 && /AssertionError/.test(run.stdout);
    results.push({ name, killed });
    console.log(`${killed ? 'DETECTED' : 'SURVIVED'}: ${name}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
fs.mkdirSync(path.join(root, 'test', 'out'), { recursive: true });
fs.writeFileSync(path.join(root, 'test', 'out', 'mutation-result.json'), JSON.stringify(results, null, 2));
if (results.some((r) => !r.killed)) process.exitCode = 1;

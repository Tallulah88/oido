// Deliberately break critical invariants in temporary copies, never the working source or personal data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const mutations = [
  ['selection biased to the last option', 'public/js/apply.js','Math.floor(rand()*(i+1))','Math.floor(rand()*i)',
    'cada una de las seis permutaciones'],
  ['help counts as a recurring error', 'public/js/practice.js','t.trace?.session && !t.assisted && !t.trace.help','t.trace?.session',
    'one trial or six guided errors'],
  ['unfinished time estimate truncates a task', 'public/js/practice.js','Math.floor(left/block.unit)','Math.ceil(left/block.unit)',
    'per-scope median excludes legacy durations'],
  ['assisted item history', 'public/js/progress.js', 'if (!assisted) {\n    s.independentN', 'if (true) {\n    s.independentN', 'delayed evidence'],
  ['scope contamination', 'public/js/progress.js',
    '.filter((r) => items.includes(r.item) && !r.assisted && !r.legacy && (scope === undefined || r.scope === scope))',
    '.filter((r) => items.includes(r.item) && !r.assisted && !r.legacy)', 'readiness cannot carry over'],
  ['premature retention', 'public/js/progress.js', 'now - s.exposureAt >= DELAYED_GAP', 'now - s.exposureAt >= 0', 'delayed evidence'],
  ['in-flight draft loss', 'public/js/store.js', '!!(this.pending || this.inFlight)', '!!this.pending', 'page closing while PUT'],
  ['offline conflict overwrite', 'public/js/store.js', 'this.conflict = !!cached?.conflict;', 'this.conflict = false;', 'conflicted draft stays blocked'],
  ['overwriting another offline draft', 'public/js/store.js', 'if (this.hasOtherDraft(current)) {', 'if (false) {', 'stale window cannot replace'],
  ['rotation repeats the same skill', 'public/js/practice.js', 'const least=cs=>[...cs].sort((a,b)=>a.last-b.last);', 'const least=cs=>[...cs];', 'practice reaches every active skill'],
  ['same variant across registers', 'public/js/exercises.js', "settings.range === 'wide' ? `${session.tonic}:${target}` : session.tonic", 'session.tonic', 'wide tonal questions'],
  ['future data overwrite', 'public/js/model.js', 'raw.version > PROGRESS_VERSION', 'raw.version > 999', 'future schema'],
  ['melody octave confusion', 'public/js/exercises.js', 'notes[i] !== n', 'pc(notes[i]) !== pc(n)', 'melodic phrases vary'],
  ['context item contamination', 'public/js/progress.js', 'const h = itemHistory(state, item, scope)?.independentHist', 'const h = state.items[item]?.independentHist', 'context histories'],
  ['reading octave confusion', 'public/js/musical.js', 'notes[i] !== n', 'notes[i] % 12 !== n % 12', 'reading varies'],
  ['rhythm extra attacks', 'public/js/musical.js', 'if (times.length !== q.onsets.length)', 'if (false)', 'rhythm scoring'],
  ['rhythm arbitrary tempo', 'public/js/musical.js', "? 'tempo' : maxBeatError", "? 'none' : maxBeatError", 'rhythm scoring'],
  ['stale bar-extract references', 'public/js/piece-session.js', 'const perf = indexAttacks(staves, holds, compiled.optionalNotes);', '$& for (const p of perf) p.refs = p.refs.map(([s,k]) => [s,(k+from)%staves[s].events.length]);', 'bar extract after the first'],
  ['take closed before the final note', 'public/js/piece-session.js', 'due ? (due.beat - pos + 1) * beat : 0', '0', 'not closed before the final note'],
  ['rolled chord with a wrong key passes', 'public/js/performance.js', 'const pitchGood = pitchCost(E[i], got, wildcard) === 0;', 'const pitchGood = E[i].notes.length > 1 || pitchCost(E[i], got, wildcard) === 0;', 'rolled chord completed late'],
  ['extra key on beat 5', 'public/js/performance.js', 'const pos = Math.round(Math.max(0, beat) * 2) / 2;', 'const pos = Math.max(0, beat);', 'extra key just before a barline'],
  ['fixed 90 ms chord window', 'public/js/performance.js', 'const gap = Math.min(CHORD_MS, 0.45 * (iois.length ? Math.min(...iois) : 1) * target / tempoRange[1]);', 'const gap = CHORD_MS;', 'fast alternating sixteenths'],
  ['placement without a pass', 'public/js/progress.js', 'Math.min(recommendLevel(state, levels), firstPiece)', 'firstPiece', 'placement that passes nothing'],
  ['replaying a seed from an older generator', 'public/js/musical.js', 'variantSeed(kind, r.variant) !== null', '/^s\\d+/.test(r.variant)', 'older generator revision'],
  // Same onsets and pitches, different written durations: only a fingerprint of the whole score notices.
  ['generator change without a revision bump', 'public/js/pieces.js', "'q q h', 'h h', 'w', 'q q h', 'h. rq'", "'q q h', 'h h', 'w', 'q q h', 'w'", 'only changes together with its revision'],
];
// TAP is stable across local reporter defaults. Require the selected assertion, never just a failing process.
function run(dir, selector) {
  const cmd = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', selector],
    { cwd: dir, encoding: 'utf8', timeout: 20000 });
  if (cmd.error || cmd.status === null) return 'runner-error';
  const lines = cmd.stdout.split(/\r?\n/);
  const hits = lines.filter((s) => /^(?:not )?ok \d+ /.test(s) && s.includes(selector) && !s.includes('# SKIP'));
  if (!hits.length) return cmd.status ? 'runner-error' : 'no-test';
  if (!cmd.status) return hits.every((s) => s.startsWith('ok ')) ? 'passed' : 'runner-error';
  const failures = lines.filter((s) => /^not ok \d+ /.test(s));
  if (failures.length !== 1 || !hits.includes(failures[0])) return 'runner-error';
  const detail = lines.slice(lines.indexOf(failures[0]) + 1).join('\n').split(/^\.\.\.|^# Subtest:/m)[0];
  return /(?:ERR_ASSERTION|AssertionError)/.test(detail) ? 'assertion' : 'runner-error';
}

function check(dir, [name, relative, original, replacement, selector]) {
  const file = path.join(dir, relative);
  const source = fs.readFileSync(file, 'utf8');
  const normalized = source.replaceAll('\r\n','\n');
  if (normalized.split(original).length !== 2) return { name, result: 'missing-or-ambiguous-target' };
  const baseline = run(dir, selector);
  if (baseline !== 'passed') return { name, baseline, result: 'invalid-baseline' };
  try {
    fs.writeFileSync(file, normalized.replace(original, replacement));
    const outcome = run(dir, selector);
    const result = outcome === 'assertion' ? 'detected' : outcome === 'passed' ? 'survived' : outcome;
    return { name, baseline, result };
  } finally { fs.writeFileSync(file, source); }
}

const results = [];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-mutation-'));
try {
  for (const folder of ['public/js', 'lib']) fs.cpSync(path.join(root, folder), path.join(dir, folder), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'));
  for (const file of ['learning.test.mjs', 'adversarial.test.mjs', 'musical.test.mjs', 'piece-session.test.mjs', 'score.test.mjs', 'pieces.test.mjs',
    'session-plan.test.mjs', 'apply-motifs.test.mjs']) {
    fs.copyFileSync(path.join(root, 'test', file), path.join(dir, 'test', file));
  }
  fs.copyFileSync(path.join(root, 'package.json'), path.join(dir, 'package.json'));
  for (const mutation of mutations) {
    let report;
    try { report = check(dir, mutation); }
    catch (error) { report = { name: mutation[0], result: 'runner-error', code: error.code }; }
    const killed = report.result === 'detected';
    results.push({ ...report, killed });
    console.log(`${report.result.toUpperCase()}: ${report.name}`);
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
fs.mkdirSync(path.join(root, 'test', 'out'), { recursive: true });
fs.writeFileSync(path.join(root, 'test', 'out', 'mutation-result.json'), JSON.stringify(results, null, 2));
if (results.some((r) => !r.killed)) process.exitCode = 1;

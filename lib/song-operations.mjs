// Recoverable per-file publications. Only the single owner and the serialized library queue call this module.
// The reviewed candidate and previous bytes are durable before any catalog path is changed.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha, failure, validFile, songNames } from './song-catalog.mjs';

const opName = /^op-[a-f0-9-]{36}$/;
const digest = /^[a-f0-9]{64}$/;
const applied = (step) => ['applied', 'undo-conflict', 'undoing'].includes(step.state);
const incomplete = (step) => ['prepared', 'conflict', 'undoing', 'undo-conflict'].includes(step.state);
const hashOf = (bytes) => bytes == null ? null : sha(bytes);
const states = ['prepared', 'applied', 'conflict', 'skipped', 'undoing', 'undo-conflict', 'reverted'];
const damaged = () => failure('No se puede verificar el registro de importaciones. Se conserva intacto. Revisa las copias antes de volver a importar.', 409);

async function optional(file) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw damaged();
    return await fs.readFile(file);
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function synced(file, bytes) {
  const fd = await fs.open(file, 'wx');
  try { await fd.writeFile(bytes); await fd.sync(); }
  finally { await fd.close(); }
}

export async function publish(file, bytes, before) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await synced(tmp, bytes);
    if (before === null) {
      // Exclusive publication, including on Windows. The candidate in backups is a separate file.
      await fs.link(tmp, file);
    } else {
      if (before !== undefined && hashOf(await optional(file)) !== before) throw failure('Ha cambiado el archivo.', 409);
      await fs.rename(tmp, file);
    }
  } finally {
    try { await fs.unlink(tmp); } catch (e) { if (e.code !== 'ENOENT') console.warn('Temporal de importación pendiente', e.code); }
  }
}

function parse(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw damaged(); }
}

export function songOperations(data, songsDir) {
  const root = path.join(data, 'backups', 'songs');
  const folder = (op) => path.join(root, op.id);
  const target = (s) => path.join(songsDir, s.file);
  const copy = (op, s, which) => path.join(folder(op), `${s.index}-${which}.json`);
  const save = (op) => publish(path.join(folder(op), 'manifest.json'), JSON.stringify(op, null, 1));
  const readTarget = (s) => optional(target(s));

  async function legacy() {
    const bytes = await optional(path.join(data, 'song-library-journal.json'));
    if (!bytes) return [];
    const list = parse(bytes);
    if (!Array.isArray(list) || list.some((o) => !o || typeof o.id !== 'string' || !Array.isArray(o.steps) ||
      !o.steps.length || o.steps.some((s) => !s || !validFile(s.file)))) throw damaged();
    return list.map((o) => ({ ...o, legacy: true, protected: o.steps.some((s) => s.assets || s.kind === 'assets') }));
  }

  async function reconcile(op) {
    let changed = false;
    for (const step of op.steps) {
      if (!['prepared', 'undoing'].includes(step.state)) continue;
      const hash = hashOf(await readTarget(step));
      if (step.state === 'prepared') {
        step.state = hash === step.after ? 'applied' : hash === step.before ? 'skipped' : 'conflict';
      } else {
        step.state = hash === step.before ? 'reverted' : hash === step.after ? 'applied' : 'undo-conflict';
      }
      changed = true;
    }
    if (changed) {
      markUndone(op);
      await save(op);
    }
  }

  async function read() {
    const old = await legacy();
    let dirs;
    try { dirs = await fs.readdir(root, { withFileTypes: true }); }
    catch (e) { if (e.code === 'ENOENT') return old; throw e; }
    const operations = [];
    for (const dir of dirs) {
      if (!opName.test(dir.name)) continue;
      if (!dir.isDirectory() || dir.isSymbolicLink()) throw damaged();
      const bytes = await optional(path.join(root, dir.name, 'manifest.json'));
      // No published manifest means no catalog mutation was yet allowed.
      if (bytes === null) continue;
      const op = parse(bytes);
      if (op?.version !== 1 || op.id !== dir.name || !Array.isArray(op.results) || !Array.isArray(op.steps) ||
        op.steps.some((s) => !s || !validFile(s.file) || !Number.isSafeInteger(s.index) || s.index < 0 ||
          s.index >= op.results.length || !states.includes(s.state) || !digest.test(s.after) ||
          !(s.before === null && s.kind === 'create' || digest.test(s.before) && s.kind === 'replace'))) throw damaged();
      operations.push(op);
    }
    for (const op of operations) await reconcile(op);
    return [...old.filter((o) => !operations.some((n) => n.legacyId === o.id)), ...operations]
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }

  function history(ops) {
    return ops.filter((o, i) => i >= ops.length - 40 || o.steps.some(incomplete)).reverse().map((o) => ({
      id: o.legacyId ?? o.id, at: o.at, undone: o.undone ?? null, protected: !!o.protected,
      canUndo: !o.undone && !o.protected && (o.legacy || o.steps.some(applied)), pending: o.steps.some(incomplete),
      files: o.steps.map((s) => ({ file: s.file, kind: s.kind, state: s.state ?? 'legacy' })),
    }));
  }

  function result(op) {
    const results = [...op.results];
    for (const s of op.steps) {
      if (applied(s)) continue;
      const error = s.state === 'conflict' ? 'El destino ha cambiado. Revisa la biblioteca antes de reintentar.'
        : s.state === 'reverted' ? 'Esta importación ya fue deshecha.' : 'La publicación no se completó. Vuelve a revisar el archivo.';
      results[s.index] = { name: results[s.index].name, ok: false, error, status: 409 };
    }
    const count = op.steps.filter(applied).length;
    return { results, undo: count ? { id: op.id, count } : null };
  }

  async function create(plans, requestId, requestHash) {
    const op = { version: 1, id: 'op-' + randomUUID(), at: new Date().toISOString(), requestId, requestHash, steps: [], results: [] };
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(folder(op));
    for (const plan of plans) {
      const { name, error, status, option, index } = plan;
      if (error) { op.results.push({ name, ok: false, error, status }); continue; }
      const { target: file, id, action, notes } = option;
      const step = { index, file, kind: plan.before ? 'replace' : 'create', id,
        before: plan.before?.hash ?? null, after: plan.hash, state: 'prepared',
        uuid: plan.before?.uuid ?? randomUUID(), revision: plan.revision, priorRevision: plan.before?.revision ?? null };
      if (plan.before) await synced(copy(op, step, 'before'), plan.before.bytes);
      await synced(copy(op, step, 'after'), plan.text);
      op.steps.push(step);
      op.results.push({ name, ok: true, file, action, notes, hash: plan.hash, id });
    }
    await save(op);
    await fs.mkdir(songsDir, { recursive: true });
    for (const step of op.steps) {
      try {
        const bytes = await optional(copy(op, step, 'after'));
        if (hashOf(bytes) !== step.after) throw damaged();
        if (step.before === null && (await songNames(songsDir)).length >= 300) throw failure('Biblioteca llena.', 409);
        await publish(target(step), bytes, step.before);
        step.state = 'applied';
      } catch (e) {
        const actual = hashOf(await readTarget(step));
        step.state = actual === step.before ? 'skipped' : 'conflict';
        if (e.code !== 'EEXIST' && !e.status) throw e;
      }
      await save(op);
    }
    return result(op);
  }
  function markUndone(op) {
    if (op.steps.some((s) => s.state === 'reverted') && op.steps.every((s) => ['skipped', 'reverted'].includes(s.state))) {
      op.undone ??= new Date().toISOString();
    }
  }

// Adapt old JSON-only undo operations without writing to the legacy journal or touching any other assets.
  async function adapt(old) {
    if (old.protected) throw failure('Operación antigua con adjuntos protegidos. Revisa por separado la copia del JSON y sus respaldos.', 409);
    if (!/^[\dTZ-]+-[a-f0-9]{6}$/.test(old.id)) throw damaged();
    const op = { version: 1, id: 'op-' + randomUUID(), at: old.at, legacyId: old.id, results: [], steps: [] };
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(folder(op));
    for (const [index, prev] of old.steps.entries()) {
      if (!['create', 'replace'].includes(prev.kind) || !digest.test(prev.sha)) throw damaged();
      const step = { index, file: prev.file, kind: prev.kind, before: null, after: prev.sha, state: 'applied' };
      if (step.kind === 'replace') {
        const previous = path.join(root, old.id, step.file);
        if (!prev.backup || path.resolve(data, prev.backup) !== previous) throw damaged();
        const bytes = await optional(previous);
        if (!bytes) throw damaged();
        await synced(copy(op, step, 'before'), bytes);
        step.before = sha(bytes);
      }
      op.steps.push(step);
      op.results.push({ name: step.file, file: step.file, ok: true });
    }
    await save(op);
    return op;
  }
  async function undo(operation) {
    if (!operation || operation.undone) throw failure('No hay nada que deshacer con ese identificador.', 404);
    const op = operation.legacy ? await adapt(operation) : operation;
    const report = [];
    for (const step of [...op.steps].reverse()) {
      if (!applied(step)) continue;
      const current = await readTarget(step);
      if (hashOf(current) !== step.after) {
        step.state = 'undo-conflict';
        report.push(`«${step.file}» ha cambiado después de importarlo. Se conserva.`);
      } else {
        const before = step.before ? await optional(copy(op, step, 'before')) : null;
        if (hashOf(before) !== step.before) throw damaged();
        const retired = copy(op, step, 'retired');
        if (await optional(retired) === null) await synced(retired, current);
        if (hashOf(await optional(retired)) !== step.after) throw damaged();
        step.state = 'undoing';
        await save(op);
        if (before) await publish(target(step), before, step.after);
        else {
          if (hashOf(await readTarget(step)) !== step.after) throw failure('El archivo cambió durante la operación.', 409);
          await fs.unlink(target(step));
        }
        step.state = 'reverted';
        report.push(`«${step.file}» ${before ? 'vuelve a su versión anterior' : 'se retira de la biblioteca'}.`);
      }
      markUndone(op);
      await save(op);
    }
    if (!op.undone && !report.length) report.push('No hay más pasos verificables. Conserva los archivos y revisa las copias.');
    return { ok: !!op.undone, retry: op.steps.some(applied), report, keptIn: path.relative(data, folder(op)) };
  }
  return { read, history, create, undo, result };
}

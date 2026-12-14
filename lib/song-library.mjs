// Local JSON-only library. The single process owner serializes review, publication, recovery and undo.
import { randomUUID } from 'node:crypto';
import { approve, catalog, checkBatch, failure, inventory, review, sha, songNames } from './song-catalog.mjs';
import { identify, associations } from './song-index.mjs';
import { songOperations } from './song-operations.mjs';
export { workKey } from './song-catalog.mjs';

export function songLibraryApi({ data, songsDir, send, readJson, log }) {
  const ops = songOperations(data, songsDir);
  let queue = Promise.resolve();
  const serial = (fn) => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };

  async function verified(operations) {
    return identify(data, await catalog(songsDir), operations);
  }
  const list = () => serial(async () => {
    let notice, library;
    try {
      library = await verified(await ops.read());
    } catch (e) {
      notice = (e.status === 409 ? e.message : 'No se pudo verificar el registro.') + ' Las importaciones quedan bloqueadas hasta resolverlo.';
      library = await catalog(songsDir);
      for (const entry of library.entries) entry.unverified = true;
    }
    const result = inventory(library, songsDir);
    if (notice) result.errors.unshift({ file: 'Historial de importaciones', error: notice });
    return result;
  });
  const check = (files) => serial(async () => {
    checkBatch(files);
    const library = await verified(await ops.read());
    return review(files, library, library.reserved);
  });
  function install(items, requestId = randomUUID()) {
    return serial(async () => {
      checkBatch(items, true);
      if (typeof requestId !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(requestId)) throw failure('Identificador de importación inválido.');
      const requestHash = sha(JSON.stringify(items.map((i) => [i.name, i.text, i.action, i.target, i.ticket])));
      const operations = await ops.read();
      const previous = operations.find((o) => o.requestId === requestId);
      if (previous) {
        if (previous.requestHash !== requestHash) throw failure('La solicitud anterior contenía otras canciones. Revisa el lote.', 409);
        return ops.result(previous);
      }
      const library = await verified(operations);
      const plans = approve(items, library, library.reserved);
      const done = await ops.create(plans, requestId, requestHash);
      log?.(`Biblioteca. ${done.undo?.count ?? 0} canciones importadas.`);
      return done;
    });
  }
  const undo = (id) => serial(async () => {
    const operations = await ops.read();
    await verified(operations);
    return ops.undo(operations.find((o) => o.id === id || (o.legacyId && o.legacyId === id)));
  });
  const history = () => serial(async () => ops.history(await ops.read()));
  const links=(ticket=null)=>serial(async()=>{
    const operations=await ops.read();
    return associations(data,songsDir,await verified(operations),operations,ticket);
  });
  async function handle(req, res, url) {
    const op = url.pathname.slice('/api/song-library/'.length);
    if (['check','install'].includes(op) && req.method === 'POST') {
      const body = await readJson(req, 16e6);
      if (!body || Object.keys(body).some((k) => !(op === 'check' ? ['files'] : ['items', 'requestId']).includes(k))) {
        throw failure('Solo se admite JSON nativo de Oído, sin adjuntos.');
      }
      if (op === 'check') return send(res, 200, { files: await check(body.files) });
      return send(res, 200, await install(body.items, body.requestId));
    }
    if (op==='links' && req.method==='GET') return send(res,200,{links:await links()});
    if (op==='links' && req.method==='POST') {
      const body=await readJson(req,4096);
      if (typeof body?.ticket!=='string' || Object.keys(body).length!==1 || !/^[a-f0-9]{64}$/.test(body.ticket)) {
        throw failure('Revisa la asociación antes de confirmarla.',428);
      }
      return send(res,200,await links(body.ticket));
    }
    if (op === 'undo' && req.method === 'POST') return send(res, 200, await undo((await readJson(req, 4096))?.id));
    if (op === 'history' && req.method === 'GET') return send(res, 200, { history: await history() });
    if (op === 'excluded' && req.method === 'GET') {
      const names = (await serial(() => songNames(songsDir))).slice(300);
      const page = Math.max(0, Math.floor(Number(url.searchParams.get('page')) || 0));
      return send(res, 200, { files: names.slice(page * 40, page * 40 + 40), total: names.length });
    }
    return send(res, 404, { error: 'Operación de biblioteca desconocida' });
  }
  return { list, handle, check, install, undo, history, links };
}

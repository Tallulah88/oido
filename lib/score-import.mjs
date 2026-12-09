import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs, createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { validateSong } from '../public/js/songs.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const extensions = new Set(['.pdf', '.xml', '.musicxml', '.mxl']);
const editable = ['title', 'composer', 'arranger', 'bpm', 'rh', 'rh2', 'lh', 'lh2'];
const validMeterOverride = (value) => value === null || value === '6/8' || (Number.isInteger(value) && value >= 2 && value <= 7);
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
async function write(file, data) {
  const temp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(data), { flag: 'wx' });
  try { await fs.rename(temp, file); }
  finally { await fs.rm(temp, { force: true }); }
}

export function scoreImport({ root, data, songsDir, send, readJson, log }) {
  const base = path.join(data, 'imports', 'gui');
  const sources = path.join(base, 'sources'), jobs = path.join(base, 'jobs');
  const worker = path.join(root, 'tools', 'score-worker.py');
  const python = process.env.OIDO_IMPORT_PYTHON || (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || root, 'Oido', 'import-env', 'Scripts', 'python.exe') : 'python3');
  const run = (command, args, timeout = 30000) => new Promise((resolve, reject) => {
    execFile(python, [worker, command, ...args], { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err?.code === 'ENOENT') return reject(bad('Falta el entorno local de importación de Oído.', 503));
      try {
        const value = JSON.parse(stdout);
        if (value.error) return reject(bad(value.error));
        if (err) return reject(bad('El proceso local no terminó correctamente.'));
        resolve(value);
      } catch { reject(bad(`No se pudo ejecutar el trabajador local (${err?.code ?? 'respuesta inválida'}).`)); }
    });
  });
  const cachePage = new Map();
  const byId = async (dir, id, file) => {
    if (!idPattern.test(id ?? '')) throw bad('Identificador inválido.');
    try { return await read(path.join(dir, id, file)); }
    catch (e) { if (e.code === 'ENOENT') throw bad('El elemento ya no está disponible.', 404); throw e; }
  };
  const jobFile = (id) => path.join(jobs, id, 'state.json');
  let operation = Promise.resolve(), running = null, inFlight = null, closing = false;
  const serialize = (fn) => {
    const call = operation.then(fn);
    operation = call.catch(() => {});
    return call;
  };
  const list = async () => {
    await fs.mkdir(jobs, { recursive: true });
    const entries = (await fs.readdir(jobs)).filter((id) => idPattern.test(id));
    return (await Promise.all(entries.map(async (id) => {
      let state;
      try { state = await read(jobFile(id)); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      if ((state.status === 'convirtiendo' || state.status === 'cancelando') && running !== id) {
        state.status = 'cancelada';
        await write(jobFile(id), state);
      }
      return state;
    }))).filter(Boolean).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  };
  async function pump() {
    const task = await serialize(async () => {
      if (closing || running) return null;
      const next = (await list()).find((row) => row.status === 'en cola');
      if (!next) return null;
      const folder = path.join(jobs, next.id, randomUUID());
      await fs.mkdir(folder);
      await write(path.join(folder, 'job.json'), next.options);
      next.folder = path.basename(folder);
      next.status = 'convirtiendo';
      await write(jobFile(next.id), next);
      running = next.id;
      return { next, folder };
    });
    if (!task) return;
    const { next, folder } = task;
    let error;
    try { await run('draft', [path.join(sources, next.source), folder], 950000); }
    catch (e) { error = e.message; }
    await serialize(async () => {
      try {
        const state = await byId(jobs, next.id, 'state.json');
        state.status = state.status === 'cancelando' ? 'cancelada' : error ? 'error' : 'revisar';
        state.error = state.status === 'error' ? error : null;
        await write(jobFile(next.id), state);
      } finally { running = null; }
    });
    return true;
  }
  function kick() {
    if (closing || inFlight) return;
    inFlight = pump().then((processed) => {
      inFlight = null;
      if (processed) kick();
    }, (error) => {
      inFlight = null;
      log('Importación:', error.message);
    });
  }
  async function close() {
    closing = true;
    await serialize(async () => {
      if (!running) return;
      const state = await byId(jobs, running, 'state.json');
      await fs.writeFile(path.join(jobs, state.id, state.folder, 'cancel'), '');
      state.status = 'cancelando';
      await write(jobFile(state.id), state);
    });
    await inFlight;
  }

  async function upload(req, url) {
    const name = url.searchParams.get('name') || '';
    const ext = path.extname(name).toLowerCase();
    if (!extensions.has(ext) || name.length > 255 || /[\\/]/.test(name)) throw bad('Selecciona un archivo PDF o MusicXML.');
    const limit = ext === '.pdf' ? 96 * 1024 * 1024 : 16 * 1024 * 1024;
    if (Number(req.headers['content-length']) > limit) throw bad('El archivo supera el tamaño admitido.', 413);
    const id = randomUUID(), folder = path.join(sources, id);
    await fs.mkdir(folder, { recursive: true });
    try {
      let size = 0;
      const counter = new Transform({ transform(chunk, _, done) {
        size += chunk.length; done(size > limit ? bad('El archivo supera el tamaño admitido.', 413) : null, chunk);
      } });
      await pipeline(req, counter, createWriteStream(path.join(folder, `source${ext}`), { flags: 'wx' }));
      const { pages } = await run('inspect', [folder]);
      const item = { id, name, pages };
      await write(path.join(folder, 'source.json'), item);
      return item;
    } catch (error) { await fs.rm(folder, { recursive: true, force: true }); throw error; }
  }

  async function add(raw) {
    const source = await byId(sources, raw.source, 'source.json');
    const title = typeof raw.title === 'string' && raw.title.trim();
    if (!title || title.length > 80) throw bad('Escribe un título de hasta 80 caracteres.');
    const pages = raw.pages ?? [];
    if (!Array.isArray(pages) || (source.pages && !pages.length) || pages.length > 50 ||
        pages.some((n) => !Number.isInteger(n) || n < 1 || n > source.pages) || new Set(pages).size !== pages.length) {
      throw bad('Selecciona entre 1 y 50 páginas distintas del PDF.');
    }
    const tempo = raw.tempo ?? null, meter = raw.meter ?? null;
    if (tempo !== null && (!Number.isInteger(tempo) || tempo < 30 || tempo > 260)) throw bad('Tempo: 30–260 negras por minuto.');
    if (!validMeterOverride(meter)) throw bad('Compás inicial no admitido.');
    const part = typeof raw.part === 'string' ? raw.part.trim().slice(0, 40) : '';
    const composer = typeof raw.composer === 'string' ? raw.composer.trim().slice(0, 120) : '';
    const arranger = typeof raw.arranger === 'string' ? raw.arranger.trim().slice(0, 120) : '';
    const id = randomUUID();
    const state = { id, source: source.id, file: source.name, selected: [...pages].sort((a, b) => a - b),
      position: Math.max(Date.now(), ((await list()).at(-1)?.position ?? 0) + 1), title, composer, arranger, status: 'guardada', options: {
        pages: pages.length ? [...pages].sort((a, b) => a - b).join(',') : null,
        part: part || null, title, tempo, meter, level: 2, key: null,
      } };
    await fs.mkdir(path.join(jobs, id), { recursive: true });
    await write(jobFile(id), state);
    return state;
  }

  const active = () => running !== null;
  const withCredits = (draft, state) => ({
    ...draft, composer: state.composer || draft.composer, arranger: state.arranger || draft.arranger,
  });
  async function handle(req, res, url) {
    const [, , , kind = '', id, action] = url.pathname.split('/');
    const method = req.method;
    if (kind === 'sources' && !id && method === 'POST') return send(res, 201, await upload(req, url));
    if (kind === 'sources' && !id && method === 'GET') {
      await fs.mkdir(sources, { recursive: true });
      const dirs = (await fs.readdir(sources)).filter((entry) => idPattern.test(entry));
      const items = await Promise.all(dirs.map(async (entry) => {
        try { return await read(path.join(sources, entry, 'source.json')); }
        catch (e) { if (e.code === 'ENOENT') return null; throw e; }
      }));
      return send(res, 200, items.filter(Boolean));
    }
    if (kind === 'sources' && id && action === 'page' && method === 'GET') {
      const source = await byId(sources, id, 'source.json');
      const page = Number(url.searchParams.get('n'));
      if (!Number.isInteger(page) || page < 1 || page > source.pages) throw bad('Página no válida.');
      const folder = path.join(sources, id), file = path.join(folder, `page-${page}.png`);
      try { await fs.access(file); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (!cachePage.has(file)) {
          if (cachePage.size >= 4) throw bad('Espera a que terminen las vistas previas.', 429);
          cachePage.set(file, run('page', [folder, String(page)]).finally(() => cachePage.delete(file)));
        }
        await cachePage.get(file);
      }
      const image = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      return res.end(image);
    }
    if (kind === 'jobs' && !id && method === 'GET') return send(res, 200, await serialize(list));
    if (kind === 'jobs' && !id && method === 'POST') {
      const raw = await readJson(req, 10000);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('Datos de pieza no válidos.');
      return send(res, 201, await serialize(() => add(raw)));
    }
    if (kind === 'jobs' && id && action === 'review' && method === 'GET') {
      const state = await byId(jobs, id, 'state.json');
      if (!['revisar', 'error', 'instalada'].includes(state.status)) throw bad('La revisión aún no está disponible.');
      const folder = path.join(jobs, id, state.folder);
      let report;
      try { report = await read(path.join(folder, 'revision.json')); }
      catch (e) { if (e.code !== 'ENOENT') throw e; report = { error: state.error, warnings: [] }; }
      const draft = report.draft_valid ? await read(path.join(folder, 'borrador.json')) : null;
      return send(res, 200, { report, draft: draft && { ...withCredits(draft, state), ...state.edits } });
    }
    if (kind === 'jobs' && method === 'POST') {
      const raw = await readJson(req, 512 * 1024);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('Datos de operación no válidos.');
      await serialize(async () => {
        const batch = id === 'batch' && action === 'start';
        const selected = batch ? await list() : [await byId(jobs, id, 'state.json')];
        for (const state of selected) {
          if (action === 'cancel') {
            if (state.status === 'en cola') state.status = 'cancelada';
            else if (state.status === 'convirtiendo') {
              await fs.writeFile(path.join(jobs, state.id, state.folder, 'cancel'), '');
              state.status = 'cancelando';
            } else throw bad('No hay una conversión activa.');
          } else if (action === 'start') {
            if (!(batch ? ['guardada', 'cancelada'] : ['guardada', 'error', 'cancelada']).includes(state.status)) continue;
            if (!batch && Object.hasOwn(raw, 'meter')) {
              if (!validMeterOverride(raw.meter)) throw bad('Compás inicial inválido.');
              state.options.meter = raw.meter;
            }
            if (!batch && typeof raw.part === 'string') state.options.part = raw.part.trim().slice(0, 40) || null;
            state.status = 'en cola';
            state.error = null;
          } else if (['save', 'install'].includes(action) && state.status === 'revisar') {
            if (action === 'install' && raw.approved !== true) throw bad('Confirma la revisión musical antes de instalar.');
            const draft = await read(path.join(jobs, id, state.folder, 'borrador.json'));
            const edits = Object.fromEntries(editable.filter((key) => Object.hasOwn(raw.edits ?? {}, key)).map((key) => [key, raw.edits[key]]));
            const song = { ...withCredits(draft, state), ...state.edits, ...edits };
            try { validateSong(song); } catch (e) { throw bad(e.message); }
            if (action === 'install') {
              const destination = path.join(songsDir, `import-${id}.json`);
              const staging = path.join(jobs, id, `${randomUUID()}.json`);
              await write(staging, song);
              try { await fs.link(staging, destination); }
              finally { await fs.rm(staging, { force: true }); }
              state.status = 'instalada';
            }
            state.title = song.title;
            state.edits = { ...state.edits, ...edits };
          } else throw bad('Acción no disponible.');
          await write(jobFile(state.id), state);
        }
      });
      kick();
      return send(res, 200, { ok: true });
    }
    throw bad('Ruta de importación desconocida.', 404);
  }
  return { handle, active, close, resume: kick };
}

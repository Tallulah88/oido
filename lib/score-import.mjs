import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs, createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { songPiece, validateSong } from '../public/js/songs.js';
import { EXTRA_METERS, KEYS } from '../public/js/score.js';
import { captureFigureEdits, documentFigureEdits, figureLanes, measureBinding, measureEditorVoices, projectFigureEdits, readMeasureSequence,
  voiceBars } from './score-measure-edit.mjs';
import { repeatedBarSuspicions, unwrittenTimeSuspicions } from './score-consistency.mjs';
import { reviewCoverage, setReviewCoverage } from './score-coverage.mjs';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const extensions = new Set(['.pdf', '.xml', '.musicxml', '.mxl', '.mid', '.midi']);
const manifestPattern = /^lote(?:-[\p{L}\p{N}_-]+)?\.json$/iu;
const defaultManifest = 'lote-pendientes-oido.json';
const sourceLimit = (ext) => (ext === '.pdf' ? 96 : 16) * 1024 * 1024;
const editable = ['title', 'composer', 'arranger', 'bpm', 'openingTempoText', 'key', 'time', 'changes', 'rhClef', 'lhClef',
  'rh', 'rh2', 'lh', 'lh2', 'dynamics', 'slurs', 'wedges', 'repeats'];
const validMeterOverride = (value) => value === null || EXTRA_METERS.includes(value) || (Number.isInteger(value) && value >= 2 && value <= 7);
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const reviewHash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const legacyNoteKey = (index, event) => `${index}:${event}`;
const editExists = (edits, index, event) => !!(edits?.[`m${index + 1}:n${event + 1}`] ?? edits?.[legacyNoteKey(index, event)]);
const editBar = (key) => key.startsWith('m') ? Number(key.slice(1).split(':')[0]) - 1 : Number(key.split(':')[0]);
const measureTarget = (report, index) => ({ target: measureBinding(report, index) });
const withFigureEdits = (draft, report, state) => state.figureEdits?.length ? ({
  ...state, edits: { ...state.edits, ...projectFigureEdits(draft, report, state.figureEdits, state.edits) },
}) : state;
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const figureSnapshot = (edits, operations = []) => ({
  overrides: Object.fromEntries(figureLanes.filter((lane) => Object.hasOwn(edits ?? {}, lane)).map((lane) => [lane, edits[lane]])),
  operations,
});
const noFigureLanes = (edits) => Object.fromEntries(Object.entries(edits ?? {}).filter(([key]) => !figureLanes.includes(key)));
const figureHistoryStatus = (history) => ({
  revision: history?.revision ?? null, undo: (history?.cursor ?? 0) > 0,
  redo: (history?.cursor ?? 0) < (history?.entries.length ?? 0),
});

function recordFigureHistory(state, before, after) {
  if (sameValue(before, after)) return;
  const history = state.figureHistory;
  const entries = [...(history?.entries.slice(0, history.cursor) ?? []), { before, after }].slice(-40);
  while (entries.length > 1 && Buffer.byteLength(JSON.stringify(entries)) > 1024 * 1024) entries.shift();
  state.figureHistory = { entries, cursor: entries.length, revision: randomUUID() };
}

function saveMeasureEdit(state, kind, index, after) {
  const before = state.options[kind]?.[index] ?? null;
  if (!sameValue(before, after)) {
    if (after.target) {
      const history = state.measureHistory ?? { entries: [], cursor: 0 };
      const entries = [...history.entries.slice(0, history.cursor), { kind, index, before, after }].slice(-40);
      state.measureHistory = { entries, cursor: entries.length };
    }
    if (state.compare) state.compare.corrections++;
  }
  state.options[kind] = { ...state.options[kind], [index]: after };
}
function invalidateMeasureEdit(state, index, repair) {
  if (!state.coverage?.byBar) return;
  delete state.coverage.byBar[index];
  const operation = repair?.operation;
  if ((operation?.steps ?? [operation]).some((step) => step?.kind === 'unlink-interrupted-tie')) {
    delete state.coverage.byBar[index + 1];
  }
}
const adoptedReadings = (repairs = {}) => Object.entries(repairs).flatMap(([bar, { operation }]) =>
  (operation?.steps ?? [operation]).filter((step) =>
    ['adopt-secondary-staff', 'patch-secondary-pitches'].includes(step?.kind))
    .map((step) => ({ bar: Number(bar), staff: step.staff })));
const incidentScope = (state, report) => reviewHash([
  !state.pdf && report?.musicxml_sha256 ? state.source
    : report?.reused_musicxml && report.review_origin ? report.review_origin : state.folder,
  report?.musicxml_sha256, report?.preview_part,
]);

const staffNames = { 1: 'pentagrama superior', 2: 'pentagrama inferior' };
const discrepancyKinds = {
  pitch: 'Mismas figuras con alturas distintas', rhythm: 'Duraciones o ataques distintos', timing: 'Mismas notas en otros tiempos',
  count: 'Distinto número de notas', rests: 'Mismas notas con silencios distintos', 'missing-staff': 'Un lector no ve este pentagrama',
};
function crosscheckIncidents(report, decisions = {}, adopted = []) {
  const check = report?.crosscheck;
  if (!check?.units || check.primary_sha256 !== report.musicxml_sha256) return [];
  const taken = new Set(adopted.map(({ bar, staff }) => `${bar}:${staff}`));
  return check.units.filter((unit) => unit.status === 'differ' && Number.isInteger(unit.bar) && report.measures?.[unit.bar] &&
    !decisions[`${unit.bar}:${unit.staff}`] && !taken.has(`${unit.bar}:${unit.staff}`)).map((unit) => ({
    index: unit.bar, kind: 'Discrepancia', cause: 'lecturas', crosscheck: unit,
    message: `Las dos lecturas no coinciden en el ${staffNames[unit.staff] ?? `pentagrama ${unit.staff}`}: ${discrepancyKinds[unit.kind] ?? unit.kind}.` +
      (supportNotes[unit.midi_support?.verdict] ? ` ${supportNotes[unit.midi_support.verdict]}` : ''),
  }));
}
const supportNotes = {
  secondary: 'El MIDI respalda la lectura alternativa.', partial: 'El MIDI respalda parte de la lectura alternativa.',
  primary: 'El MIDI respalda la lectura principal.', neither: 'El MIDI no coincide con ninguna de las dos lecturas.',
  neutral: 'El MIDI no puede decidir esta diferencia (solo afecta a duraciones o silencios).',
};

// Bars a second reader could not see are one unverified zone, not one independent error per bar.
function coverageIncidents(report) {
  const check = report?.crosscheck;
  const gaps = check?.primary_sha256 && check.primary_sha256 === report.musicxml_sha256 ? check.coverage ?? [] : [];
  if (!gaps.length) return [];
  const aligned = report.midi_verification?.status === 'aligned';
  const disputed = new Set(aligned ? (report.midi_verification.units ?? []).map((unit) => unit.bar) : []);
  return gaps.flatMap((gap) => {
    const bars = gap.bars.filter((bar) => report.measures?.[bar] && (!aligned || disputed.has(bar)));
    if (!bars.length) return [];
    return [{ index: bars[0], kind: 'Aviso', cause: 'cobertura', coverage: { ...gap, bars },
      message: `HOMR no leyó el ${staffNames[gap.staff] ?? `pentagrama ${gap.staff}`} en ${bars.length} compás${bars.length === 1 ? '' : 'es'} ` +
        `(${bars.map((bar) => bar + 1).join(', ')}): solo una lectura cubre esa zona.` }];
  });
}

function midiIncidents(report) {
  const verification = report?.midi_verification;
  if (verification?.status !== 'aligned') return [];
  return (verification.units ?? []).filter((unit) => {
    if (!Number.isInteger(unit.bar) || !report.measures?.[unit.bar] || unit.explained_by_crosscheck) return false;
    if (unit.timing_suspected || !unit.patches?.length ||
        unit.patches.length !== unit.missing?.length || unit.patches.length !== unit.extra?.length) return true;
    const notes = report.measures[unit.bar].notes ?? [];
    return !unit.patches.every((patch) => {
      const note = notes[patch.ordinal];
      const pitchClass = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[note?.step];
      const octave = Number(note?.octave);
      const current = Number.isInteger(octave) && pitchClass != null
        ? (octave + 1) * 12 + pitchClass + Number(note.alter ?? 0) : NaN;
      return current === patch.to_midi;
    });
  })
    .map((unit) => {
      const patch = unit.patches?.length === 1 ? unit.patches[0] : null;
      return {
      index: unit.bar, event: patch?.ordinal, kind: 'MIDI asociado', cause: 'midi', midi: unit,
      ...(patch && { proposal: { step: patch.step, alter: patch.alter, octave: patch.octave } }),
      message: unit.timing_suspected
        ? 'El orden de los ataques del MIDI difiere localmente; confirma el mismo arreglo y coteja el compás.'
        : 'El MIDI y el MusicXML difieren en las notas de este compás; confirma que corresponden al mismo arreglo.',
      };
    });
}

function tempoIncidents(report) {
  const evidence = report?.tempo_evidence;
  if (!evidence?.proposal) return [];
  return [{ index: 0, kind: 'Aviso', cause: 'tempo', tempo: evidence,
    message: evidence.status === 'conflict'
      ? `El tempo escrito (${Math.round(evidence.written)} BPM) y el del MIDI (${evidence.proposal} BPM) no coinciden.`
      : `No se reconoció el tempo escrito. El MIDI se interpreta a ${evidence.proposal} BPM; confirma en el original si ese es el tempo marcado.` }];
}

function reviewIncidents(report, draft, error, pitches, consistency, discrepancies = [], midiFindings = []) {
  const notes = draft ? [] : report.issues;
  const blocked = !draft && (report.repair || !notes.some(({ index }) => index === report.blocked_measure))
    && (report.error || error);
  const sourceFixes = [
    ...Object.keys(report.repair?.tiedTransfers ?? {}).map((event) => ({ event: Number(event), sourceFix: 'transfer',
      hint: 'Puede continuar una nota de otra voz. Coteja la ligadura en el original.' })),
    ...Object.keys(report.repair?.overlappingRests ?? {}).map((event) => ({ event: Number(event), sourceFix: 'rest',
      hint: 'Un silencio más corto coincide con otro de la misma voz. Coteja cuál aparece en el original.' })),
    ...Object.keys(report.interrupted_ties ?? {}).map((event) => ({ event: Number(event), sourceFix: 'unlink',
      hint: 'Una ligadura va de un compás a otro pasando por un silencio. Coteja sus extremos en el original.' })),
  ];
  const onlyFix = sourceFixes.length === 1 ? sourceFixes[0] : null;
  return [
    ...(blocked ? [{ index: report.blocked_measure, message: report.error || error, kind: 'Bloqueo',
      ...(onlyFix && { event: onlyFix.event, sourceFix: onlyFix.sourceFix }) }] : []),
    ...(blocked && sourceFixes.length > 1 ? sourceFixes.map(({ event, sourceFix, hint }) => ({
      index: report.blocked_measure, event, kind: 'Sospecha', sourceFix, message: hint })) : []),
    ...notes.map((issue) => ({ ...issue, kind: 'Error confirmado' })),
    ...[...pitches, ...consistency].map((issue) => ({ ...issue, kind: 'Sospecha' })),
    ...discrepancies,
    ...midiFindings,
    ...coverageIncidents(report),
    ...tempoIncidents(report),
    ...(report.warnings ?? []).map((issue) => ({ ...issue, kind: 'Aviso' })),
  ].map((issue) => {
    const measure = report.measures?.[issue.index];
    const anchor = measure?.notes?.[issue.event]?.id ?? [issue.index, issue.event];
    return { ...issue, id: reviewHash([anchor, issue.kind, issue.cause, issue.message, issue.proposal]) };
  });
}

function manifestPages(value) {
  if (typeof value !== 'string' || !value.trim()) throw bad('Indica páginas como «8» o «20-22,25».');
  const pages = [];
  for (const item of value.trim().split(/[,\s]+/)) {
    const range = /^([1-9][0-9]*)(?:-([1-9][0-9]*))?$/.exec(item);
    const first = Number(range?.[1]), last = Number(range?.[2] ?? range?.[1]);
    if (!range || last > 100000 || first > last || first <= (pages.at(-1) ?? 0) || pages.length + last - first + 1 > 50) {
      throw bad('Usa hasta 50 páginas, en orden y sin repetir.');
    }
    for (let n = first; n <= last; n++) pages.push(n);
  }
  return pages;
}

function localPath(value) {
  return process.platform !== 'win32' || /^[a-z]:\\[^:]*$/i.test(value);
}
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
  const run = (command, args, timeout = 30000, executable = python, env = process.env, input) => new Promise((resolve, reject) => {
    const workerProcess = execFile(executable, [worker, command, ...args],
      { timeout, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err?.code === 'ENOENT') return reject(bad('Falta el entorno local de importación de Oído.', 503));
      try {
        const value = JSON.parse(stdout);
        if (value.error) return reject(bad(value.error));
        if (err) return reject(bad('El proceso local no terminó correctamente.'));
        resolve(value);
      } catch { reject(bad(`No se pudo ejecutar el trabajador local (${err?.code ?? 'respuesta inválida'}).`)); }
    });
    if (input !== undefined) {
      workerProcess.stdin.on('error', (error) => {
        if (error.code !== 'EPIPE') reject(bad('No se pudo enviar la revisión al trabajador local.'));
      });
      workerProcess.stdin.end(JSON.stringify(input));
    }
  });
  const cachePage = new Map();
  const legacyPitchTasks = new Map();
  async function recoverLegacyPitches(folder, state, report) {
    if (!state.pdf || !reusable(report) || report.engine !== 'copisteria' || report.raster_dpi !== 300 ||
        report.image_sha256?.length !== report.pages.length) return [];
    const rows = Object.values(report.source_note_boxes ?? {}).flatMap((part) => part);
    const boxes = rows.flatMap((row) => Object.values(row));
    if (!boxes.length || boxes.some((box) => box.geometry)) return [];
    if (!legacyPitchTasks.has(folder)) {
      const lab = path.join(process.env.LOCALAPPDATA || root, 'Oido', 'omr-lab');
      const task = run('legacy-pitches', [folder, path.join(sources, state.source)], 30000,
        path.join(lab, 'env', 'Scripts', 'python.exe'), { ...process.env, PYTHONUTF8: '1', PYTHONPATH: path.join(lab, 'copisteria', 'src') })
        .then(({ findings }) => findings).catch((error) => {
          log('Verificación geométrica de importación anterior:', error.message);
          return [];
        }).finally(() => legacyPitchTasks.delete(folder));
      legacyPitchTasks.set(folder, task);
    }
    return legacyPitchTasks.get(folder);
  }
  const byId = async (dir, id, file) => {
    if (!idPattern.test(id ?? '')) throw bad('Identificador inválido.');
    try { return await read(path.join(dir, id, file)); }
    catch (e) { if (e.code === 'ENOENT') throw bad('El elemento ya no está disponible.', 404); throw e; }
  };
  const jobFile = (id) => path.join(jobs, id, 'state.json');
  async function attemptReport(state) {
    if (!idPattern.test(state.folder ?? '')) return null;
    const folder = path.join(jobs, state.id, state.folder);
    try { return await read(path.join(folder, 'revision.json')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  function reusable(report) {
    return !!report?.pages?.length && exportedMusicxml(report);
  }
  function exportedMusicxml(report) {
    return typeof report?.musicxml === 'string' &&
      path.basename(report.musicxml) === report.musicxml && /\.(mxl|musicxml|xml)$/i.test(report.musicxml);
  }
  function legacyPitchIssues(report) {
    if (!report?.error?.includes('Fuera del teclado: ')) return [];
    const pitch = report.error.split('Fuera del teclado: ').at(-1).trim();
    const accidentals = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: 'x' };
    return (report.measures ?? []).flatMap((bar, index) => (bar.notes ?? []).flatMap((note, event) =>
      note.step && `${note.step}${accidentals[note.alter ?? 0]}${note.octave}` === pitch
        ? [{ index, event, message: `Nota ${pitch} fuera del teclado. Coteja su altura con el original.` }] : []));
  }
  function reanalyzeExport(state, report) {
    const { source_regions, source_note_boxes, image_sha256, engine, raster_dpi, page_measure_counts,
      second_reading, crosscheck } = report;
    const second = second_reading?.status === 'ready' && /^[\w.-]+\.musicxml$/.test(second_reading.musicxml ?? '')
      ? { cached_second: path.join(state.folder, second_reading.musicxml) } : {};
    return { cached_xml: path.join(state.folder, report.musicxml), cached_pages: report.pages, ...second,
      comparison_metadata: { source_regions, source_note_boxes, image_sha256, engine, raster_dpi, page_measure_counts,
        second_reading, crosscheck, review_origin: report.review_origin ?? state.folder },
      explicit_reanalysis: true };
  }
  function repairInputs(report, raw) {
    const repair = report?.repair;
    if (!repair || raw.index !== repair.index) throw bad('La edición no corresponde al compás bloqueado en este intento.');
    if (!raw.voices || typeof raw.voices !== 'object' || Array.isArray(raw.voices) ||
        Object.keys(raw.voices).length !== Object.keys(repair.voices).length) throw bad('Incluye todas las voces mostradas.');
    return Object.fromEntries(Object.keys(repair.voices).map((key) => {
      const voice = raw.voices[key];
      if (typeof voice !== 'string' || voice.length > 2000) throw bad(`Pentagrama y voz ${key}: edición no válida.`);
      return [key, voice];
    }));
  }
  function repairVoices(report, raw) {
    if (raw.confirmed !== true) throw bad('Confirma el cotejo del compás antes de aplicar las figuras.');
    const repair = report?.repair;
    const binding = measureTarget(report, repair.index);
    if (!binding.target) throw bad('Vuelve a interpretar el MusicXML para identificar este compás antes de corregirlo.');
    const inputs = Object.entries(repairInputs(report, raw));
    const sequences = inputs.map(([key, text], i) => {
      const [staff, voice] = [key.slice(0, 1), key.slice(2)];
      try {
        const events = readMeasureSequence(text, repair.beats);
        if (repair.partialVoices && events.some((event) => event.clef)) {
          throw new Error('La corrección de una voz no puede cambiar la clave de las demás.');
        }
        if (events.some((event) => event.clef) && inputs.slice(0, i).some(([other]) => other.startsWith(`${staff}:`))) {
          throw new Error('Una clave cambia el pentagrama completo, no una voz secundaria.');
        }
        return { staff: Number(staff), voice, events };
      }
      catch (e) { throw bad(`Pentagrama y voz ${key}: ${e.message}`); }
    });
    return { part: repair.part, label: repair.label, beats: repair.beats, ...binding,
      operation: { kind: repair.partialVoices ? 'replace-overlapping-voices' : 'replace-measure',
        version: 1, ticksPerQuarter: 48, sequences } };
  }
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
      const recognition = { ...(/\.pdf$/i.test(next.file) && { compare_engine: 'copisteria' }),
        ...next.options, ...next.recognition };
      if (next.midiSource) {
        const metadata = await byId(sources, next.midiSource.id, 'source.json');
        const extension = path.extname(metadata.name).toLowerCase();
        if (!next.pdf || metadata.kind !== 'midi' || !['.mid', '.midi'].includes(extension)) {
          throw bad('El MIDI solo se puede asociar a un PDF y debe ser un archivo MIDI validado.');
        }
        const midiFile = `associated${extension}`;
        await fs.copyFile(path.join(sources, metadata.id, `source${extension}`),
          path.join(folder, midiFile), constants.COPYFILE_EXCL);
        recognition.midi_file = midiFile;
        recognition.midi_name = metadata.name;
      }
      await write(path.join(folder, 'job.json'), {
        ...recognition,
      });
      next.folder = path.basename(folder);
      next.status = 'convirtiendo';
      await write(jobFile(next.id), next);
      running = next.id;
      return { next, folder };
    });
    if (!task) return;
    const { next, folder } = task;
    let error, replayWarning;
    try {
      if (next.manifest) await stageManifestSource(next);
      if (await fs.stat(path.join(folder, 'cancel')).then(() => true, (e) => {
        if (e.code === 'ENOENT') return false;
        throw e;
      })) throw bad('Conversión cancelada.');
      await run('draft', [path.join(sources, next.source), folder], /\.pdf$/i.test(next.file) ? 1900000 : 1250000);
      if (next.reanalysis && next.figureEdits?.length) {
        const report = await read(path.join(folder, 'revision.json'));
        const draft = await read(path.join(folder, 'borrador.json'));
        try {
          validateSong({ ...draft, ...projectFigureEdits(draft, report, next.figureEdits) });
        } catch (e) {
          replayWarning = `No se trasladaron las correcciones de figuras: ${e.message} La revisión anterior las conserva.`;
        }
      }
    } catch (e) { error = e.message; }
    await serialize(async () => {
      try {
        const state = await byId(jobs, next.id, 'state.json');
        if (state.compare) {
          const report = await attemptReport(state);
          state.compare = { ...state.compare,
            recognitionSeconds: report?.reused_musicxml ? state.compare.recognitionSeconds : report?.recognition_seconds ?? state.compare.recognitionSeconds,
            interpretationSeconds: report?.interpretation_seconds,
            warnings: report?.warnings?.length ?? 0 };
        }
        state.status = state.status === 'cancelando' ? 'cancelada' : error ? 'error' : 'revisar';
        state.error = state.status === 'error' ? error : null;
        if (replayWarning) {
          state.figureReplayWarning = replayWarning;
          delete state.figureEdits;
        }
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
    const limit = sourceLimit(ext);
    if (Number(req.headers['content-length']) > limit) throw bad('El archivo supera el tamaño admitido.', 413);
    const id = randomUUID(), folder = path.join(sources, id);
    await fs.mkdir(folder, { recursive: true });
    try {
      let size = 0;
      const counter = new Transform({ transform(chunk, _, done) {
        size += chunk.length; done(size > limit ? bad('El archivo supera el tamaño admitido.', 413) : null, chunk);
      } });
      await pipeline(req, counter, createWriteStream(path.join(folder, `source${ext}`), { flags: 'wx' }));
      const midi = ext === '.mid' || ext === '.midi';
      const { pages, ...details } = midi ? await run('inspect-midi', [folder]) : await run('inspect', [folder]);
      const item = { id, name, pages, kind: midi ? 'midi' : pages ? 'pdf' : 'musicxml', ...details };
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
    let midiSource = null;
    if (raw.midiSource != null && raw.midiSource !== '') {
      const midi = await byId(sources, raw.midiSource, 'source.json');
      if (!source.pages || midi.kind !== 'midi' || !['.mid', '.midi'].includes(path.extname(midi.name).toLowerCase())) {
        throw bad('Asocia un MIDI validado solo a una pieza PDF.');
      }
      midiSource = { id: midi.id, name: midi.name };
    }
    let referencePdf;
    if (raw.referencePdf != null) {
      if (source.pages || typeof raw.referencePdf.id !== 'string') throw bad('Adjunta un PDF solo para cotejar un MusicXML.');
      const original = await byId(sources, raw.referencePdf.id, 'source.json');
      const selected = raw.referencePdf.pages;
      if (!original.pages || !Array.isArray(selected) || !selected.length || selected.length > 50 ||
          selected.some((n) => !Number.isInteger(n) || n < 1 || n > original.pages) || new Set(selected).size !== selected.length) {
        throw bad('Selecciona entre 1 y 50 páginas distintas del PDF original.');
      }
      referencePdf = { id: original.id, name: original.name, pages: [...selected].sort((a, b) => a - b) };
    }
    const tempo = raw.tempo ?? null, meter = raw.meter ?? null;
    if (tempo !== null && (!Number.isInteger(tempo) || tempo < 30 || tempo > 260)) throw bad('Tempo: 30–260 negras por minuto.');
    if (!validMeterOverride(meter)) throw bad('Compás inicial no admitido.');
    const part = typeof raw.part === 'string' ? raw.part.trim().slice(0, 80) : '';
    const composer = typeof raw.composer === 'string' ? raw.composer.trim().slice(0, 120) : '';
    const arranger = typeof raw.arranger === 'string' ? raw.arranger.trim().slice(0, 120) : '';
    const id = randomUUID();
    const state = { id, source: source.id, file: source.name, selected: [...pages].sort((a, b) => a - b), referencePdf, midiSource,
      pdf: Boolean(source.pages),
      position: Math.max(Date.now(), ((await list()).at(-1)?.position ?? 0) + 1), title, composer, arranger, status: 'guardada', options: {
        pages: pages.length ? [...pages].sort((a, b) => a - b).join(',') : null,
        part: part || null, title, tempo, meter, level: 2, key: null,
      } };
    return saveJob(state);
  }

  async function saveJob(state, input) {
    const folder = path.join(jobs, state.id);
    await fs.mkdir(folder, { recursive: true });
    try {
      if (input) await write(path.join(folder, 'input.json'), { input });
      await write(jobFile(state.id), state);
      return state;
    } catch (error) {
      await fs.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async function copyForReview(state, report) {
    const id = randomUUID(), folder = path.join(jobs, id);
    const cache = path.join('export-cache', report.musicxml);
    const secondCache = reanalyzeExport(state, report).cached_second && path.join('export-cache', report.second_reading.musicxml);
    const position = Math.max(Date.now(), ((await list()).at(-1)?.position ?? 0) + 1);
    await fs.mkdir(path.join(folder, 'export-cache'), { recursive: true });
    try {
      await fs.copyFile(path.join(jobs, state.id, state.folder, report.musicxml), path.join(folder, cache), constants.COPYFILE_EXCL);
      if (secondCache) {
        await fs.copyFile(path.join(jobs, state.id, state.folder, report.second_reading.musicxml), path.join(folder, secondCache),
          constants.COPYFILE_EXCL);
      }
      await write(jobFile(id), {
        id, source: state.source, file: state.file, selected: report.pages, pdf: state.pdf, position,
        referencePdf: state.referencePdf, midiSource: state.midiSource,
        title: state.options.title, composer: state.composer, arranger: state.arranger, status: 'en cola', reanalysis: true,
        options: state.options, figureEdits: state.figureEdits, coverage: state.coverage, sourceMarks: state.sourceMarks,
        recognition: { ...reanalyzeExport(state, report), cached_xml: cache, ...(secondCache && { cached_second: secondCache }),
          cached_fingerprint: report.fingerprint, cached_profile: report.profile },
      });
    } catch (error) {
      await fs.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async function keepCorrectedReview(state, report) {
    if (!reusable(report) || !['error', 'revisar'].includes(state.status) ||
        (!state.measureHistory?.entries.length && !state.sourceMarks?.length &&
          ![state.edits, state.figureEdits, state.pendingFigures, state.pendingRepair, state.options.repairs, state.options.partials,
            state.options.note_edits, state.options.omit_unpitched_rhythm]
            .some((edits) => Object.keys(edits ?? {}).length))) return;
    const id = randomUUID(), folder = path.join(jobs, id);
    const attempt = path.join(folder, state.folder);
    const old = path.join(jobs, state.id, state.folder);
    try {
      await fs.mkdir(attempt, { recursive: true });
      for (const file of ['revision.json', report.musicxml, ...(report.draft_valid ? ['borrador.json'] : [])]) {
        await fs.copyFile(path.join(old, file), path.join(attempt, file), constants.COPYFILE_EXCL);
      }
      const { manifest, manifestKey, recognition, ...previous } = state;
      await write(jobFile(id), { ...previous, id, archivedReview: true });
    } catch (error) {
      await fs.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async function manifestNames() {
    return (await fs.readdir(data, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && manifestPattern.test(entry.name)).map((entry) => entry.name).sort();
  }

  async function loadManifest(name) {
    if (typeof name !== 'string' || !(await manifestNames()).includes(name)) throw bad('Lote local no disponible.', 404);
    const handle = await fs.open(path.join(data, name), 'r');
    let entries;
    try {
      const buffer = Buffer.alloc(128 * 1024 + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length === buffer.length) throw bad('El archivo del lote supera los 128 KB.');
      try { entries = JSON.parse(buffer.toString('utf8', 0, length).replace(/^\uFEFF/, '')); }
      catch { throw bad('El archivo del lote no contiene JSON válido.'); }
    } finally { await handle.close(); }
    if (!Array.isArray(entries) || !entries.length || entries.length > 100) throw bad('El lote debe contener de 1 a 100 piezas.');
    const names = new Set();
    const prepared = entries.map((entry, i) => {
      try {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
            Object.keys(entry).some((key) => !['name', 'title', 'input', 'pages'].includes(key))) throw bad('Usa name, title, input y, opcionalmente, pages.');
        if (typeof entry.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.name) ||
            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(entry.name) || names.has(entry.name)) {
          throw bad('Cada pieza debe tener un identificador válido y único (name).');
        }
        names.add(entry.name);
        const title = typeof entry.title === 'string' && entry.title.trim();
        if (!title || title.length > 80) throw bad('El título debe tener entre 1 y 80 caracteres.');
        if (typeof entry.input !== 'string' || !entry.input.trim() || /[\u0000-\u001f]/.test(entry.input) ||
            (process.platform === 'win32' && /^(?:[\\/]|[a-z]:(?![\\/]))/i.test(entry.input))) throw bad('Indica una ruta de archivo local válida.');
        const input = path.resolve(data, entry.input);
        if (!localPath(input)) throw bad('No se admiten rutas de red ni dispositivos.');
        const file = path.basename(input), ext = path.extname(file).toLowerCase();
        if (!extensions.has(ext)) throw bad('El archivo debe ser PDF o MusicXML.');
        const pdf = ext === '.pdf';
        if (!pdf && Object.hasOwn(entry, 'pages')) throw bad('Solo los PDF admiten páginas.');
        const selected = Object.hasOwn(entry, 'pages') ? manifestPages(entry.pages) : [];
        const key = createHash('sha256').update(JSON.stringify([name, entry.name, title, input, selected])).digest('hex');
        return { key, title, input, file, selected, pdf };
      } catch (error) { throw bad(`Pieza ${i + 1}: ${error.message}`); }
    });
    return serialize(async () => {
      const rows = await list();
      const known = new Set(rows.map((row) => row.manifestKey));
      let position = Math.max(Date.now(), (rows.at(-1)?.position ?? 0) + 1), added = 0;
      for (const { key, title, input, file, selected, pdf } of prepared) {
        if (known.has(key)) continue;
        const id = randomUUID();
        await saveJob({ id, source: id, file, selected, pdf, position: position++, title, status: 'guardada',
          manifest: name, manifestKey: key, options: { title, pages: selected.join(',') || null,
            part: null, tempo: null, meter: null, level: 2, key: null } }, input);
        added++;
      }
      return { added, existing: prepared.length - added };
    });
  }

  async function stageManifestSource(job) {
    const folder = path.join(sources, job.source);
    const sourceFile = path.join(folder, 'source.json');
    let pages;
    try { ({ pages } = await read(sourceFile)); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const { input } = await read(path.join(jobs, job.id, 'input.json'));
      const ext = path.extname(job.file).toLowerCase();
      try {
        const resolved = await fs.realpath(input);
        if (!localPath(resolved)) throw bad('No se admiten archivos en rutas de red ni dispositivos.');
        const stat = await fs.stat(resolved);
        if (!stat.isFile() || stat.size > sourceLimit(ext)) throw bad('El archivo no es legible o supera el tamaño admitido.');
        await fs.mkdir(folder, { recursive: true });
        const target = path.join(folder, `source${ext}`);
        // A process interrupted before saving source.json may have left a partial copy.
        await fs.rm(target, { force: true });
        await fs.copyFile(resolved, target, constants.COPYFILE_EXCL);
        ({ pages } = await run('inspect', [folder]));
        await write(sourceFile, { id: job.source, name: job.file, pages, fromManifest: true });
      } catch (e) {
        if (e.code === 'ENOENT') throw bad('No se encontró el archivo del lote. Devuélvelo a su carpeta original y reintenta.');
        if (e.code && !e.status) throw bad('No se pudo leer o copiar el archivo del lote. Comprueba el acceso y el espacio disponible.');
        throw e;
      }
    }
    if (job.pdf && (!pages || (job.selected.at(-1) ?? 0) > pages)) throw bad(`Las páginas solicitadas no existen en este PDF (${pages} páginas).`);
    if (job.pdf && !job.selected.length && pages > 50) throw bad('El PDF tiene más de 50 páginas. Indica las páginas de la pieza en el lote.');
  }

  const active = () => running !== null;
  const withCredits = (draft, state) => ({
    ...draft, composer: state.composer || draft.composer, arranger: state.arranger || draft.arranger,
  });
  async function handle(req, res, url) {
    const [, , , kind = '', id, action] = url.pathname.split('/');
    const method = req.method;
    if (kind === 'manifests' && !id && method === 'GET') {
      const names = await manifestNames();
      return send(res, 200, { names, preferred: names.includes(defaultManifest) ? defaultManifest : null });
    }
    if (kind === 'manifests' && id === 'load' && !action && method === 'POST') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw bad('Se requiere una solicitud JSON.', 415);
      const raw = await readJson(req, 2048);
      return send(res, 200, await loadManifest(raw?.name));
    }
    if (kind === 'sources' && !id && method === 'POST') return send(res, 201, await upload(req, url));
    if (kind === 'sources' && !id && method === 'GET') {
      await fs.mkdir(sources, { recursive: true });
      const dirs = (await fs.readdir(sources)).filter((entry) => idPattern.test(entry));
      const items = await Promise.all(dirs.map(async (entry) => {
        try { return await read(path.join(sources, entry, 'source.json')); }
        catch (e) { if (e.code === 'ENOENT') return null; throw e; }
      }));
      return send(res, 200, items.filter((item) => item && !item.fromManifest));
    }
    if (kind === 'sources' && id && ['page', 'header-tempo'].includes(action) && method === 'GET') {
      const source = await byId(sources, id, 'source.json');
      const page = Number(url.searchParams.get('n'));
      if (!Number.isInteger(page) || page < 1 || page > source.pages) throw bad('Página no válida.');
      const folder = path.join(sources, id), file = path.join(folder, `page-${page}-review.png`);
      if (action === 'header-tempo') return send(res, 200, await run(action, [folder, String(page)]));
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
    if (kind === 'engines' && !id && method === 'GET') return send(res, 200, await run('engines', [root]));
    if (kind === 'jobs' && !id && method === 'GET') {
      return send(res, 200, (await serialize(list)).map(({ figureHistory, ...state }) => state));
    }
    if (kind === 'jobs' && !id && method === 'POST') {
      const raw = await readJson(req, 10000);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('Datos de pieza no válidos.');
      return send(res, 201, await serialize(() => add(raw)));
    }
    if (kind === 'jobs' && id && action === 'engraving' && method === 'GET') {
      const state = await byId(jobs, id, 'state.json');
      if (!idPattern.test(state.folder ?? '') || !['revisar', 'error', 'instalada'].includes(state.status) ||
          url.searchParams.get('attempt') !== state.folder) throw bad('La revisión activa ha cambiado.', 409);
      const at = url.searchParams.get('measure') ?? '';
      if (!/^(0|[1-9][0-9]{0,5})$/.test(at)) throw bad('Compás del documento no válido.');
      const folder = path.join(jobs, id, state.folder);
      const report = await attemptReport(state);
      if (!exportedMusicxml(report)) throw bad('Esta revisión no tiene una exportación MusicXML.');
      let projectionEdits = [];
      let hasUnmaterializedOverrides = !report.draft_valid && !!state.edits;
      const draft = report.draft_valid && (state.figureEdits?.length || state.edits)
        ? await read(path.join(folder, 'borrador.json')) : null;
      if (draft && state.figureEdits?.length) {
        projectionEdits = documentFigureEdits(draft, report, state.figureEdits);
      }
      if (draft && state.edits) {
        const baseline = songPiece(validateSong(draft));
        const corrected = songPiece(validateSong({ ...draft, ...state.edits }));
        hasUnmaterializedOverrides = !sameValue(baseline, { ...corrected, title: baseline.title });
      }
      const result = await run('engrave-document', [folder, at], 30000, python, process.env,
        { ...state, projectionEdits, hasUnmaterializedOverrides });
      return send(res, 200, result);
    }
    if (kind === 'jobs' && id && action === 'review' && method === 'GET') {
      const state = await byId(jobs, id, 'state.json');
      if (!['revisar', 'error', 'instalada'].includes(state.status)) throw bad('La revisión aún no está disponible.');
      const folder = path.join(jobs, id, state.folder);
      let report;
      try { report = await read(path.join(folder, 'revision.json')); }
      catch (e) { if (e.code !== 'ENOENT') throw e; report = { error: state.error, warnings: [] }; }
      const draft = report.draft_valid ? await read(path.join(folder, 'borrador.json')) : null;
      report.engraving_available = exportedMusicxml(report);
      if (state.figureReplayWarning) (report.warnings ??= []).push({ message: state.figureReplayWarning });
      report.issues ??= legacyPitchIssues(report);
      if (report.blocked_measure == null && report.issues.length) report.blocked_measure = report.issues[0].index;
      if (!report.stage && reusable(report)) report.stage = draft ? 'review' : 'musicxml';
      const firstNote = report.measures?.find((bar) => bar.notes?.length)?.notes[0];
      const missingTiming = !draft && firstNote && !Number.isFinite(firstNote.duration);
      if (exportedMusicxml(report) && (missingTiming || (!report.measure_preview_complete &&
          (!report.measures?.[0]?.notes || Number.isInteger(report.blocked_measure))))) {
        try {
          const { measures } = await run('legacy-preview', [path.join(folder, report.musicxml), state.options.part || '']);
          if (measures.length) report.measures = measures;
        } catch (error) {
          log('Vista parcial de importación:', error.message);
          report.preview_error = 'No se pudo recuperar el detalle del MusicXML anterior. Reintenta para actualizar el informe.';
        }
      }
      let pages = report.pages ?? [];
      if (state.pdf && !pages.length) {
        try {
          const source = await byId(sources, state.source, 'source.json');
          pages = state.selected.filter((page) => page <= source.pages);
        } catch (error) { if (error.status !== 404) throw error; }
      } else if (!state.manifest && state.selected.length) pages = state.selected;
      const projected = draft ? withFigureEdits(draft, report, state) : state;
      const changedSourceBars = {};
      if (draft && (projected.edits || state.pendingFigures)) {
        for (const key of figureLanes) {
          const edited = state.pendingFigures?.voices[key] ?? projected.edits?.[key];
          if (typeof draft[key] !== 'string' || typeof edited !== 'string' || draft[key] === edited) continue;
          const saved = voiceBars(edited);
          changedSourceBars[key] = voiceBars(draft[key]).flatMap((bar, i) => bar === saved[i] ? [] : [i]);
        }
      }
      const firstBar = draft?.pickup ? 0 : 1;
      const alteredBars = new Set((report.measures ?? []).flatMap((bar, index) =>
        Object.values(changedSourceBars).some((bars) => bars.includes(bar.oido - firstBar)) ? [index] : []));
      for (const index of [state.pendingRepair?.index, ...Object.keys(state.options.repairs ?? {}),
        ...Object.keys(state.options.partials ?? {}), ...Object.keys(state.options.note_edits ?? {}).map(editBar)]) {
        if (index != null) alteredBars.add(Number(index));
      }
      const pitchSuspicions = new Map((report.pitch_suspicions ?? []).map((item) => [`${item.index}:${item.event}`, item]));
      for (const finding of await recoverLegacyPitches(folder, state, report)) {
        const address = `${finding.index}:${finding.event}`;
        const bar = report.measures?.[finding.index];
        if (!bar?.notes?.[finding.event] || editExists(state.options.note_edits, finding.index, finding.event) ||
            state.options.repairs?.[finding.index] || state.options.partials?.[finding.index] ||
            report.issues.some((issue) => issue.index === finding.index && issue.event === finding.event) ||
            Object.values(changedSourceBars).some((bars) => bars.includes(bar.oido - firstBar))) continue;
        pitchSuspicions.set(address, finding);
      }
      const tracks = new Map();
      for (const [index, bar] of (report.measures ?? []).entries()) {
        for (const [event, note] of (bar.notes ?? []).entries()) {
          const semitone = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[note.step];
          const midi = note.octave == null ? NaN : (Number(note.octave) + 1) * 12 + semitone + Number(note.alter ?? 0);
          if (note.rhythm_only || note.grace || !Number.isInteger(midi) || midi < 21 || midi > 108) continue;
          const address = `${index}:${event}`;
          if (midi >= 105 && !pitchSuspicions.has(address) && !editExists(state.options.note_edits, index, event)) {
            pitchSuspicions.set(address, { index, event, cause: 'registro',
              message: 'Nota en el extremo agudo del piano. Coteja su altura; el registro por sí solo no indica un error.' });
          }
          if (note.chord) continue;
          const key = `${note.staff}:${note.voice}`;
          if (!tracks.has(key)) tracks.set(key, []);
          tracks.get(key).push({ index, event, midi });
        }
      }
      for (const track of tracks.values()) {
        for (const [i, note] of track.entries()) {
          const key = `${note.index}:${note.event}`;
          if (pitchSuspicions.has(key) || editExists(state.options.note_edits, note.index, note.event)) continue;
          const neighbors = [track[i - 1], track[i + 1]].filter((n) => n && Math.abs(n.index - note.index) <= 1);
          const isolated = neighbors.length === 2 && Math.abs(neighbors[0].midi - neighbors[1].midi) <= 7 &&
            neighbors.every((n) => Math.abs(n.midi - note.midi) >= 19);
          if (isolated) pitchSuspicions.set(key, { index: note.index, event: note.event, cause: 'salto',
            message: 'Salto de registro aislado en la misma voz. Escucha y coteja la nota; puede ser intencional.' });
        }
      }
      for (const issue of report.issues) alteredBars.add(issue.index);
      const consistencySuspicions = [
        ...(state.pdf && report.engine === 'copisteria' ? repeatedBarSuspicions(report.measures ?? [], alteredBars) : []),
        ...unwrittenTimeSuspicions(report.measures ?? [], new Set([...alteredBars,
          ...Object.keys(state.options.partials ?? {}).map(Number)])),
      ];
      const scope = incidentScope(state, report);
      const crosscheckDecisions = state.crosscheckDecisions?.scope ===
        reviewHash([report?.musicxml_sha256, report?.crosscheck?.secondary_sha256]) ? state.crosscheckDecisions.items : {};
      const midiFindings = midiIncidents(report);
      return send(res, 200, { report, pages: state.referencePdf?.pages ?? pages, referencePdf: state.referencePdf,
        canReuse: reusable(report), savedRepair: measureEditorVoices(state.options.repairs?.[report.repair?.index]),
        pendingRepair: state.pendingRepair?.attempt === state.folder && state.pendingRepair?.index === report.repair?.index
          ? state.pendingRepair?.voices : undefined,
        savedPartial: !!state.options.partials?.[report.partial_candidate?.index],
        sourceMarks: (state.sourceMarks ?? []).filter((mark) => mark.source === (state.referencePdf?.id ?? state.source) &&
          mark.origin === (state.referencePdf ? state.source : report.review_origin ?? state.folder) &&
          sameValue(measureTarget(report, mark.index).target, mark.target)),
        pendingFigures: state.pendingFigures,
        figureHistory: figureHistoryStatus(state.figureHistory),
        changedSourceBars,
        pitchSuspicions: [...pitchSuspicions.values()],
        consistencySuspicions,
        incidents: reviewIncidents(report, draft, state.error, pitchSuspicions.values(), consistencySuspicions,
          crosscheckIncidents(report, crosscheckDecisions, adoptedReadings(state.options.repairs)), midiFindings),
        deferredIncidents: state.deferredIncidents?.scope === scope ? state.deferredIncidents.ids : [],
        crosscheckDecisions,
        adoptedReadings: adoptedReadings(state.options.repairs),
        verifiedBars: !state.pendingFigures ? reviewCoverage(draft, projected, report) : [],
        canPatchPitch: !state.edits && !state.figureEdits?.length && !state.pendingFigures && !state.pendingRepair &&
          exportedMusicxml(report) && state.status !== 'instalada',
        draft: draft && { ...withCredits(draft, state), ...projected.edits } });
    }
    if (kind === 'jobs' && method === 'POST') {
      const raw = await readJson(req, 512 * 1024);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('Datos de operación no válidos.');
      let verifiedBars, figureHistory;
      await serialize(async () => {
        const batch = id === 'batch' && action === 'start';
        const failed = id === 'batch' && action === 'retry-failed';
        const restart = id === 'batch' && action === 'recognize';
        const selected = batch || failed || restart ? await list() : [await byId(jobs, id, 'state.json')];
        if (restart && selected.some((state) => ['en cola', 'convirtiendo', 'cancelando'].includes(state.status))) {
          throw bad('Espera a que termine o cancela el lote en curso antes de volver a reconocerlo.', 409);
        }
        for (const state of selected) {
          if (action === 'compare') {
            if (state.compare || ['en cola', 'convirtiendo', 'cancelando'].includes(state.status) ||
                path.extname(state.file).toLowerCase() !== '.pdf') {
              throw bad('Selecciona un PDF del lote que no se esté convirtiendo.');
            }
            const capabilities = await run('engines', [root]);
            const engines = ['audiveris', 'copisteria', 'homr'];
            if (engines.some((engine) => !capabilities[engine])) throw bad('Falta un motor experimental local.');
            const existing = (await list()).filter((row) => row.compare && !row.compare.hidden &&
              (row.compare.parent === state.id || (!row.compare.parent && row.source === state.source &&
                JSON.stringify(row.selected) === JSON.stringify(state.selected))));
            if (existing.some((row) => ['en cola', 'convirtiendo', 'cancelando'].includes(row.status)) ||
                (existing.length && raw.newRun !== true)) continue;
            const group = randomUUID();
            const { repairs, partials, note_edits, ...options } = state.options;
            const position = Math.max(Date.now(), ((await list()).at(-1)?.position ?? 0) + 1);
            for (const [index, engine] of engines.entries()) {
              await saveJob({ id: randomUUID(), source: state.source, file: state.file, selected: state.selected,
                manifest: state.manifest, pdf: true, position: position + index, title: state.title, composer: state.composer,
                arranger: state.arranger, status: 'en cola', options: { ...options, compare_engine: engine },
                compare: { group, engine, parent: state.id, corrections: 0, activeSeconds: 0 } },
              state.manifest ? (await read(path.join(jobs, state.id, 'input.json'))).input : undefined);
            }
            continue;
          } else if (action === 'hide-experiment' && state.compare && !['en cola', 'convirtiendo', 'cancelando'].includes(state.status)) {
            state.compare.hidden = raw.hidden !== false;
          } else if (action === 'mark-source' && ['error', 'revisar'].includes(state.status)) {
            if (raw.attempt !== state.folder) throw bad('El intento cambió. Vuelve a abrir la revisión.', 409);
            const report = await attemptReport(state), { index, page, point } = raw;
            const { target } = measureTarget(report, index);
            if (!Number.isInteger(index) || !target) throw bad('Selecciona primero un compás reconocido.');
            const source = state.referencePdf?.id ?? state.source;
            const origin = state.referencePdf ? state.source : report.review_origin ?? state.folder;
            const marks = state.sourceMarks ?? [];
            const matches = (mark) => mark.source === source && mark.origin === origin && sameValue(mark.target, target);
            if (point !== null) {
              const pages = state.referencePdf?.pages ?? report.pages;
              if (!pages?.includes(page) || (!state.referencePdf && report.measures[index].page !== page) ||
                  !Array.isArray(point) || point.length !== 2 ||
                  !point.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) {
                throw bad('La marca debe estar en la página original del compás.');
              }
              if (marks.length >= 500 && !marks.some(matches)) throw bad('Quita una marca anterior antes de guardar otra.');
            }
            state.sourceMarks = marks.filter((mark) => !matches(mark));
            if (point !== null) state.sourceMarks.push({ source, origin, index, target, page, point });
          } else if (action === 'verify-bar' && state.status === 'revisar') {
            if (raw.attempt !== state.folder || state.pendingFigures || !Number.isInteger(raw.bar)) {
              throw bad('Guarda las correcciones válidas antes de confirmar el compás.');
            }
            const report = await attemptReport(state);
            if (!report?.draft_valid || raw.bar < 0 || raw.bar >= report.measures?.length) throw bad('Compás no disponible.');
            const draft = await read(path.join(jobs, id, state.folder, 'borrador.json'));
            state.coverage = setReviewCoverage(draft, withFigureEdits(draft, report, state), report, raw.bar, raw.verified === true);
          } else if (['defer-incident', 'restore-incidents'].includes(action) && ['error', 'revisar', 'instalada'].includes(state.status)) {
            if (raw.attempt !== state.folder) throw bad('El intento cambió. Vuelve a abrir la revisión.', 409);
            if (action === 'restore-incidents') {
              delete state.deferredIncidents;
            } else {
              if (typeof raw.incident !== 'string' || !/^[a-f0-9]{64}$/.test(raw.incident)) throw bad('Incidencia no válida.');
              const scope = incidentScope(state, await attemptReport(state));
              const ids = new Set(state.deferredIncidents?.scope === scope ? state.deferredIncidents.ids : []);
              if (ids.size >= 3000 && !ids.has(raw.incident)) throw bad('Recupera incidencias pospuestas antes de guardar más.');
              ids.add(raw.incident);
              state.deferredIncidents = { scope, ids: [...ids] };
            }
          } else if (action === 'adopt-reading' && ['error', 'revisar'].includes(state.status)) {
            if (raw.attempt !== state.folder || raw.confirmed !== true) throw bad('Confirma primero la lectura alternativa.', 409);
            if (state.pendingRepair || state.pendingFigures || state.options.partials?.[raw.bar]) {
              throw bad('Termina o descarta primero las ediciones en curso de este compás.');
            }
            const report = await attemptReport(state);
            const check = report?.crosscheck;
            const unit = check?.primary_sha256 === report?.musicxml_sha256 && check?.units?.find((u) =>
              u.bar === raw.bar && u.staff === raw.staff && u.status === 'differ' && u.patches?.length);
            if (!unit || !exportedMusicxml(report) || !measureTarget(report, raw.bar).target) {
              throw bad('Esta lectura alternativa ya no corresponde a la revisión abierta.', 409);
            }
            const previous = state.options.repairs?.[raw.bar]?.operation;
            const sourceOperation = ['source-measure-edits', 'transfer-tied-note', 'remove-overlapping-rest',
              'unlink-interrupted-tie', 'adopt-secondary-staff', 'patch-secondary-pitches'].includes(previous?.kind);
            if (previous && !sourceOperation) throw bad('Deshaz primero la corrección de figuras de este compás.');
            const steps = previous?.steps ?? (previous ? [previous] : []);
            if (steps.some((step) => ['adopt-secondary-staff', 'patch-secondary-pitches'].includes(step.kind) &&
                step.staff === raw.staff)) {
              throw bad('Este pentagrama ya tiene una corrección desde la lectura alternativa. Deshazla para volver a elegir.');
            }
            if (steps.length >= 32) throw bad('Este compás ya tiene 32 correcciones puntuales.');
            const next = { kind: 'patch-secondary-pitches', version: 1, source: report.second_reading?.engine ?? 'homr',
              staff: unit.staff, patches: unit.patches };
            const repair = { ...measureTarget(report, raw.bar),
              operation: steps.length ? { kind: 'source-measure-edits', version: 1, steps: [...steps, next] } : next };
            state.recognition = reanalyzeExport(state, report);
            state.status = 'en cola';
            state.error = null;
            invalidateMeasureEdit(state, raw.bar, repair);
            saveMeasureEdit(state, 'repairs', raw.bar, repair);
          } else if (action === 'crosscheck-decision' && ['error', 'revisar', 'instalada'].includes(state.status)) {
            if (raw.attempt !== state.folder || !Number.isInteger(raw.bar) || ![1, 2].includes(raw.staff) ||
                !['primary', 'later', null].includes(raw.decision)) throw bad('Decisión no válida.');
            const report = await attemptReport(state);
            const scope = reviewHash([report?.musicxml_sha256, report?.crosscheck?.secondary_sha256]);
            const items = state.crosscheckDecisions?.scope === scope ? { ...state.crosscheckDecisions.items } : {};
            const key = `${raw.bar}:${raw.staff}`;
            if (raw.decision === null) delete items[key];
            else items[key] = raw.decision;
            state.crosscheckDecisions = { scope, items };
          } else if (action === 'review-time' && state.compare && ['error', 'revisar'].includes(state.status)) {
            if (raw.attempt !== state.folder || !Number.isInteger(raw.seconds) || raw.seconds < 1 || raw.seconds > 15) {
              throw bad('Intervalo de revisión no válido.');
            }
            state.compare.activeSeconds += raw.seconds;
          } else if (action === 'cancel') {
            if (state.status === 'en cola') state.status = 'cancelada';
            else if (state.status === 'convirtiendo') {
              await fs.writeFile(path.join(jobs, state.id, state.folder, 'cancel'), '');
              state.status = 'cancelando';
            } else throw bad('No hay una conversión activa.');
          } else if (action === 'reanalyze' && state.status === 'revisar') {
            if (raw.attempt !== state.folder) throw bad('El intento cambió. Vuelve a abrir la revisión.', 409);
            if (state.pendingFigures) throw bad('Termina o descarta las figuras en curso antes de crear otra revisión.');
            const report = await attemptReport(state);
            if (state.compare) throw bad('Esta lectura experimental se vuelve a interpretar desde su propia ficha.');
            if (!reusable(report)) throw bad('No hay un MusicXML de PDF que se pueda volver a interpretar.');
            let options = state.options;
            if (typeof raw.part === 'string') {
              const part = raw.part.trim().slice(0, 80) || null;
              if (part !== (state.options.part ?? null)) {
                if (Object.keys(state.options.note_edits ?? {}).length) {
                  throw bad('No se puede cambiar de parte mientras haya cambios de altura guardados en esta lectura.');
                }
                options = { ...state.options, part, repairs: {}, partials: {} };
              }
            }
            await copyForReview({ ...state, options }, report);
            continue;
          } else if (action === 'rhythm-policy' && ['error', 'revisar'].includes(state.status)) {
            if (raw.attempt !== state.folder) throw bad('El intento cambió. Vuelve a abrir la revisión.', 409);
            if (state.pendingRepair || state.pendingFigures) throw bad('Termina las figuras en curso antes de cambiar la adaptación.');
            const report = await attemptReport(state);
            if (!exportedMusicxml(report) || !report.review_document) throw bad('No se encontró el MusicXML de esta lectura.');
            if (raw.choice === 'omit' && state.status === 'error' && report.rhythm_policy_candidate) {
              const { sha256, part } = report.review_document;
              state.options.omit_unpitched_rhythm = { sha256, part };
              for (const [index, measure] of (report.measures ?? []).entries()) {
                if (state.coverage?.byBar && (measure.notes_truncated || measure.notes?.some((note) => note.rhythm_only))) {
                  delete state.coverage.byBar[index];
                }
              }
              state.recognition = reanalyzeExport(state, report);
              state.status = 'en cola';
              state.error = null;
            } else if (raw.choice === 'without-omission' && state.options.omit_unpitched_rhythm) {
              const { omit_unpitched_rhythm, ...options } = state.options;
              await copyForReview({ ...state, options, coverage: undefined }, report);
              continue;
            } else throw bad('No hay una adaptación rítmica disponible para esta revisión.');
          } else if (['save-repair-draft', 'discard-repair-draft', 'save-repair', 'save-partial', 'discard-repair'].includes(action) && state.status === 'error') {
            if (raw.attempt !== state.folder) throw bad('El intento cambió. Vuelve a abrir la revisión.', 409);
            if (action === 'save-repair-draft') {
              const voices = repairInputs(await attemptReport(state), raw);
              state.pendingRepair = { attempt: raw.attempt, index: raw.index, voices };
            } else if (action === 'discard-repair-draft') {
              delete state.pendingRepair;
            } else if (action === 'discard-repair') {
              delete state.pendingRepair;
              delete state.measureHistory;
              state.options.repairs = {};
              state.options.partials = {};
            } else if (action === 'save-partial') {
              if (state.pendingRepair) throw bad('Aplica o descarta el borrador de figuras antes de confirmar un compás parcial.');
              const report = await attemptReport(state);
              const partial = report?.partial_candidate;
              if (!partial || raw.confirmed !== true || raw.index !== partial.index) throw bad('Confirma primero la duración del compás en el original.');
              if (state.options.repairs?.[partial.index]) throw bad('Ya hay una corrección de figuras para este compás. Descártala antes de anotarlo como parcial.');
              const confirmation = { ...partial, ...measureTarget(report, partial.index) };
              saveMeasureEdit(state, 'partials', partial.index, confirmation);
            } else {
              if (state.options.partials?.[raw.index]) throw bad('Ya hay una confirmación de compás parcial. Descártala antes de editar sus figuras.');
              const report = await attemptReport(state);
              let repair;
              const previous = state.options.repairs?.[raw.index]?.operation;
              const sourceOperation = ['source-measure-edits', 'transfer-tied-note', 'remove-overlapping-rest',
                'unlink-interrupted-tie'].includes(previous?.kind);
              if (raw.transfer !== undefined || raw.removeRest !== undefined || raw.unlinkTie !== undefined) {
                const proposed = report?.repair;
                const [event, index, candidates, kind] = raw.unlinkTie !== undefined
                  ? [raw.unlinkTie, report?.blocked_measure, report?.interrupted_ties, 'unlink-interrupted-tie']
                  : raw.transfer !== undefined
                    ? [raw.transfer, proposed?.index, proposed?.tiedTransfers, 'transfer-tied-note']
                    : [raw.removeRest, proposed?.index, proposed?.overlappingRests, 'remove-overlapping-rest'];
                const candidate = candidates?.[event];
                if (raw.confirmed !== true || !Number.isInteger(event) || index !== raw.index || !candidate) {
                  throw bad('Selecciona y coteja primero la figura en el original.');
                }
                if (state.pendingRepair || (state.options.repairs?.[raw.index] && !sourceOperation)) {
                  throw bad('Aplica o descarta primero el borrador o la corrección anterior del compás.');
                }
                if (!exportedMusicxml(report)) throw bad('No se encontró el MusicXML de esta lectura.');
                const next = { kind, version: 1, ...candidate };
                const steps = previous?.steps ?? (sourceOperation ? [previous] : []);
                if (steps.length >= 32) throw bad('Este compás ya tiene 32 correcciones puntuales.');
                repair = { ...measureTarget(report, raw.index),
                  operation: steps.length ? { kind: 'source-measure-edits', version: 1, steps: [...steps, next] } : next };
                state.recognition = reanalyzeExport(state, report);
                state.status = 'en cola';
                state.error = null;
                invalidateMeasureEdit(state, raw.index, repair);
              } else {
                if (sourceOperation) {
                  throw bad('Deshaz primero las correcciones puntuales de este compás.');
                }
                repair = repairVoices(report, raw);
              }
              saveMeasureEdit(state, 'repairs', raw.index, repair);
              delete state.pendingRepair;
            }
          } else if (action === 'measure-history' && ['error', 'revisar'].includes(state.status)) {
            if (state.pendingRepair || state.edits || state.figureEdits?.length || state.pendingFigures) throw bad('Guarda o descarta primero las figuras en edición.');
            const report = await attemptReport(state);
            if (raw.attempt !== state.folder || !exportedMusicxml(report)) throw bad('La lectura cambió. Vuelve a abrir la revisión.', 409);
            if (!['undo', 'redo'].includes(raw.direction)) throw bad('Dirección del cambio no válida.');
            const history = state.measureHistory, undo = raw.direction === 'undo';
            const change = history?.entries[history.cursor + (undo ? -1 : 0)];
            if (!change) throw bad('No hay ningún cambio de compás en esa dirección.');
            const { kind, index, before, after } = change;
            if (!sameValue(measureTarget(report, index).target, after.target) ||
                !sameValue(state.options[kind]?.[index] ?? null, undo ? after : before)) {
              throw bad('El cambio guardado no corresponde a esta lectura o el compás ya se modificó.', 409);
            }
            const value = undo ? before : after;
            state.options[kind] ??= {};
            if (value) state.options[kind][index] = value;
            else delete state.options[kind][index];
            history.cursor += undo ? -1 : 1;
            invalidateMeasureEdit(state, index, after);
            state.recognition = reanalyzeExport(state, report);
            state.status = 'en cola';
            state.error = null;
          } else if (action === 'figure-history' && state.status === 'revisar') {
            if (state.pendingFigures || state.pendingRepair) throw bad('Termina o descarta primero las figuras en curso.');
            if (!['undo', 'redo'].includes(raw.direction)) throw bad('Dirección del cambio no válida.');
            const history = state.figureHistory, undo = raw.direction === 'undo';
            if (raw.attempt !== state.folder || !history || raw.revision !== history.revision) {
              throw bad('El historial cambió. Vuelve a abrir la revisión.', 409);
            }
            const entry = history.entries[history.cursor - (undo ? 1 : 0)];
            if (!entry) throw bad('No hay un cambio de figuras en esa dirección.');
            if (!sameValue(figureSnapshot(state.edits, state.figureEdits), undo ? entry.after : entry.before)) {
              throw bad('Las figuras guardadas no corresponden a este cambio.', 409);
            }
            const draft = await read(path.join(jobs, id, state.folder, 'borrador.json'));
            const report = await attemptReport(state);
            const selected = undo ? entry.before : entry.after;
            const edits = { ...noFigureLanes(state.edits), ...selected.overrides };
            const coverage = setReviewCoverage(draft, withFigureEdits(draft, report, state), report);
            const next = { ...state, edits, figureEdits: selected.operations, coverage };
            const projected = withFigureEdits(draft, report, next);
            try { validateSong({ ...draft, ...projected.edits }); } catch (e) { throw bad(e.message); }
            state.edits = edits;
            state.figureEdits = selected.operations;
            state.coverage = setReviewCoverage(draft, projected, report);
            history.cursor += undo ? -1 : 1;
            history.revision = randomUUID();
            verifiedBars = reviewCoverage(draft, { ...projected, coverage: state.coverage }, report);
            figureHistory = figureHistoryStatus(history);
          } else if (action === 'note-history' && ['error', 'revisar'].includes(state.status) && !state.edits && !state.figureEdits?.length && !state.pendingFigures) {
            if (state.pendingRepair) throw bad('Aplica o descarta el borrador de figuras antes de comprobar otra corrección.');
            const previous = await attemptReport(state);
            if (state.folder !== raw.attempt || !exportedMusicxml(previous)) throw bad('Selección desactualizada.');
            const history = state.noteHistory;
            if (!history || !['undo', 'redo'].includes(raw.direction)) throw bad('No hay un cambio de altura pendiente.');
            const undo = raw.direction === 'undo';
            const index = undo ? history.cursor - 1 : history.cursor;
            const change = history.entries[index];
            if (!change) throw bad('No hay un cambio de altura en esa dirección.');
            const value = undo ? change.before : change.after;
            state.options.note_edits ??= {};
            if (value) state.options.note_edits[change.key] = value;
            else delete state.options.note_edits[change.key];
            history.cursor += undo ? -1 : 1;
            state.recognition = reanalyzeExport(state, previous);
            state.status = 'en cola';
            state.error = null;
          } else if (action === 'save-note' && ['error', 'revisar'].includes(state.status)) {
            if (state.pendingRepair || state.pendingFigures || state.edits || state.figureEdits?.length) {
              throw bad('Hay correcciones en el editor. Usa los controles de figuras para no sustituirlas.');
            }
            const previous = await attemptReport(state);
            if (state.folder !== raw.attempt || !exportedMusicxml(previous) ||
                !Number.isInteger(raw.index) || !Number.isInteger(raw.event)) throw bad('Selección desactualizada.');
            const note = previous.measures?.[raw.index]?.notes?.[raw.event];
            if (raw.noteId !== undefined && note?.id !== raw.noteId) throw bad('La figura ya no corresponde a esta lectura.', 409);
            if (!note?.step || !/^[A-G]$/.test(raw.step) || !Number.isInteger(raw.alter) || Math.abs(raw.alter) > 2 ||
                !Number.isInteger(raw.octave)) throw bad('Elige una altura para la nota seleccionada.');
            const midi = (raw.octave + 1) * 12 + { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[raw.step] + raw.alter;
            if (midi < 21 || midi > 108) throw bad('La altura elegida está fuera del teclado.');
            const legacy = legacyNoteKey(raw.index, raw.event);
            const key = previous.review_document && note.id ? note.id : legacy;
            const edit = { step: raw.step, alter: raw.alter, octave: raw.octave };
            if (note.step === edit.step && Number(note.alter ?? 0) === edit.alter && Number(note.octave) === edit.octave) {
              throw bad('La altura no ha cambiado.');
            }
            if (previous.preview_part && !state.options.note_edit_source) {
              const sha256 = previous.musicxml_sha256 ?? createHash('sha256').update(await fs.readFile(
                path.join(jobs, state.id, state.folder, previous.musicxml))).digest('hex');
              state.options.note_edit_source = { sha256, part: previous.preview_part };
            }
            const history = state.noteHistory ?? { entries: [], cursor: 0 };
            const edits = { ...state.options.note_edits };
            const before = edits[key] ?? edits[legacy] ?? null;
            if (key !== legacy) delete edits[legacy];
            const entries = [...history.entries.slice(0, history.cursor).map((operation) =>
              operation.key === legacy && key !== legacy ? { ...operation, key } : operation),
            { key, before, after: edit }].slice(-100);
            state.noteHistory = { entries, cursor: entries.length };
            state.options.note_edits = { ...edits, [key]: edit };
            if (state.compare) state.compare.corrections++;
            state.recognition = reanalyzeExport(state, previous);
            state.status = 'en cola';
            state.error = null;
          } else if (action === 'start' || failed || restart) {
            if ((restart || failed) && (state.archivedReview || state.compare)) continue;
            if (!restart && state.pendingRepair) {
              if (batch || failed) continue;
              throw bad('Aplica o descarta el borrador de figuras antes de comprobar otra conversión.');
            }
            if (!(restart ? ['guardada', 'error', 'cancelada', 'revisar'] : failed ? ['error'] : batch
              ? ['guardada'] : ['guardada', 'error', 'cancelada']).includes(state.status) ||
                (restart && path.extname(state.file).toLowerCase() !== '.pdf')) continue;
            const previous = await attemptReport(state);
            if (raw.dpi != null && ![250, 300, 400].includes(raw.dpi)) throw bad('Resolución no admitida.');
            if (raw.contrast != null && typeof raw.contrast !== 'boolean') throw bad('Estrategia de reconocimiento no admitida.');
            if (raw.contrast && path.extname(state.file).toLowerCase() !== '.pdf') throw bad('El ajuste de contraste solo se aplica a PDF.');
            const fresh = restart || raw.dpi || raw.contrast;
            const repair = Object.keys(state.options.repairs ?? {}).length || Object.keys(state.options.partials ?? {}).length ||
              Object.keys(state.options.note_edits ?? {}).length || state.measureHistory?.entries.length;
            const interpretation = !batch && !failed && raw.reuse === true;
            state.recognition = restart ? { adaptive: true } : fresh ? { dpi: raw.dpi ?? 300,
              ...(raw.contrast ? { contrast: previous?.failed_pages ?? [] } : {}) } : (repair || interpretation) && reusable(previous)
              ? { compare_engine: null, cached_xml: path.join(state.folder, previous.musicxml), cached_pages: previous.pages,
                cached_fingerprint: previous.fingerprint, cached_profile: previous.profile, adaptive: true }
              : { adaptive: true };
            if (raw.dpi || raw.contrast) state.recognition.compare_engine = null;
            if ((state.compare || previous?.engine === 'copisteria') && reusable(previous) && !restart && !fresh) {
              if (raw.homrHeader === true) {
                if (state.compare.engine !== 'homr' || !previous.homr_header_candidates || repair ||
                    Object.keys(state.edits ?? {}).length || Object.keys(state.pendingFigures ?? {}).length) {
                  throw bad('No hay una cabecera sin figuras que se pueda trasladar.');
                }
                state.options.homr_header_confirmed = true;
                state.compare.corrections++;
              }
              state.recognition = reanalyzeExport(state, previous);
            }
            if (restart) {
              await keepCorrectedReview(state, previous);
              if (idPattern.test(state.folder ?? '')) await write(path.join(jobs, state.id, state.folder, 'revision-archive.json'),
                { options: state.options, edits: state.edits, figureEdits: state.figureEdits, pendingFigures: state.pendingFigures,
                  pendingRepair: state.pendingRepair, measureHistory: state.measureHistory, sourceMarks: state.sourceMarks,
                  status: state.status });
              state.options = { ...state.options, repairs: {}, partials: {}, note_edits: {} };
              delete state.options.note_edit_source;
              delete state.options.omit_unpitched_rhythm;
              delete state.edits;
              delete state.figureEdits;
              delete state.figureHistory;
              delete state.pendingFigures;
              delete state.pendingRepair;
              delete state.noteHistory;
              delete state.measureHistory;
              delete state.sourceMarks;
            } else if (!batch && !failed) {
              if (fresh && repair) {
                throw bad('Hay correcciones guardadas para este MusicXML. Usa el reconocimiento existente o importa el PDF como una pieza nueva.');
              }
              if (raw.key != null && !Object.hasOwn(KEYS, raw.key)) throw bad('Armadura no admitida.');
              if (Object.hasOwn(raw, 'key')) state.options.key = raw.key;
              if (Object.hasOwn(raw, 'tempo')) {
                if (raw.tempo !== null && (!Number.isInteger(raw.tempo) || raw.tempo < 30 || raw.tempo > 260)) throw bad('Tempo no admitido.');
                state.options.tempo = raw.tempo;
              }
              if (Object.hasOwn(raw, 'pickup')) {
                if (raw.pickup !== null && (!Number.isFinite(raw.pickup) || raw.pickup <= 0 || raw.pickup >= 7 || !Number.isInteger(raw.pickup * 4))) throw bad('Anacrusa no admitida.');
                state.options.pickup = raw.pickup;
              }
            }
            if (!batch && Object.hasOwn(raw, 'meter')) {
              if (!validMeterOverride(raw.meter)) throw bad('Compás inicial inválido.');
              state.options.meter = raw.meter;
            }
            if (!batch && typeof raw.part === 'string') {
              const part = raw.part.trim().slice(0, 80) || null;
              if (part !== state.options.part && Object.keys(state.options.note_edits ?? {}).length) {
                throw bad('No se puede cambiar de parte mientras haya cambios de altura guardados en esta lectura.');
              }
              state.options.part = part;
            }
            state.status = 'en cola';
            state.error = null;
          } else if (['save', 'save-figures', 'install'].includes(action) && state.status === 'revisar') {
            if ((action === 'save-figures' || raw.attempt !== undefined) && raw.attempt !== state.folder) {
              throw bad('El intento cambió. Vuelve a abrir la revisión.', 409);
            }
            if (action === 'install' && raw.approved !== true) throw bad('Confirma la revisión musical antes de instalar.');
            const draft = await read(path.join(jobs, id, state.folder, 'borrador.json'));
            const report = await attemptReport(state);
            const previousState = withFigureEdits(draft, report, state);
            const prior = previousState.edits ?? {};
            if (action === 'save-figures') {
              const keys = ['rh', 'rh2', 'lh', 'lh2'].filter((key) => typeof draft[key] === 'string' && draft[key].trim());
              const pending = raw.voices;
              if (!Number.isInteger(raw.bar) || raw.bar < 0 || raw.bar >= validateSong(draft).bars ||
                  !pending || typeof pending !== 'object' || Object.keys(pending).length !== keys.length ||
                  !keys.every((key) => typeof pending[key] === 'string' &&
                    pending[key].split('|').length === draft[key].trim().replace(/\|\s*$/, '').split('|').length)) {
                throw bad('Las voces en curso no corresponden al borrador.');
              }
              const previous = state.pendingFigures?.voices ?? { ...draft, ...prior };
              if (state.compare && keys.some((key) => pending[key] !== previous[key])) state.compare.corrections++;
              state.pendingFigures = { voices: pending, bar: raw.bar };
              await write(jobFile(state.id), state);
              continue;
            }
            const edits = Object.fromEntries(editable.filter((key) => Object.hasOwn(raw.edits ?? {}, key)).map((key) => [key, raw.edits[key]]));
            const merged = { ...prior, ...edits };
            const { operations, overrides } = captureFigureEdits(draft, report, merged);
            const nonVoices = noFigureLanes(merged);
            const song = { ...withCredits(draft, state), ...nonVoices, ...overrides, ...projectFigureEdits(draft, report, operations, overrides) };
            try { validateSong(song); } catch (e) { throw bad(e.message); }
            if (state.coverage?.version) state.coverage = setReviewCoverage(draft, previousState, report);
            if (action === 'install') {
              const destination = path.join(songsDir, `import-${id}.json`);
              const staging = path.join(jobs, id, `${randomUUID()}.json`);
              await write(staging, song);
              try { await fs.link(staging, destination); }
              finally { await fs.rm(staging, { force: true }); }
              state.status = 'instalada';
            }
            state.title = song.title;
            if (state.compare && Object.entries(edits).some(([key, value]) =>
              JSON.stringify(prior[key] ?? draft[key]) !== JSON.stringify(value))) state.compare.corrections++;
            recordFigureHistory(state, figureSnapshot(state.edits, state.figureEdits), figureSnapshot(overrides, operations));
            state.edits = { ...nonVoices, ...overrides };
            state.figureEdits = operations;
            delete state.pendingFigures;
            if (action === 'save') {
              verifiedBars = reviewCoverage(draft, withFigureEdits(draft, report, state), report);
              figureHistory = figureHistoryStatus(state.figureHistory);
            }
          } else throw bad('Acción no disponible.');
          await write(jobFile(state.id), state);
        }
      });
      kick();
      return send(res, 200, { ok: true, verifiedBars, figureHistory });
    }
    throw bad('Ruta de importación desconocida.', 404);
  }
  return { handle, active, close, resume: kick };
}

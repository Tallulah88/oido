// Oído — local server: static files, progress persistence and a live Pianoteq bridge.
// Usage: node server.mjs [--port 8765] [--auto-exit] [--no-pianoteq] [--data-dir DIR] [--assets-dir DIR (tests)]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { probeOutput, verifyRoute } from './lib/output-probe.mjs';
import { AudioLease, audioKey } from './lib/audio-lease.mjs';
import { runningInstance } from './lib/instance.mjs';
import { acquireDataOwner } from './lib/data-owner.mjs';
import { ProgressFiles } from './lib/storage.mjs';
import { PROGRESS_LIMIT } from './public/js/model.js';
import { schedule, validateEvents, filterMusicalMidi, panic } from './public/js/midi-events.js';
import { normalizeProfile, dbToGain, GAIN_DB } from './public/js/audio-profile.js';
import { createHash } from 'node:crypto';
import { IR_ALGORITHM, irLatency } from './public/js/ir-resample.js';
import { validateIr } from './lib/wav.mjs';
import { LiveHost, liveEvents } from './lib/live-host.mjs';
import { applyPreset, presetCatalog, validPreset } from './lib/pianoteq-presets.mjs';
import { songLibraryApi } from './lib/song-library.mjs';
import { buildKitArchive } from './lib/ai-kit.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const DATA = path.resolve(opt('--data-dir', path.join(ROOT, 'data')));
const PORT = Number(opt('--port', 8765));
const AUTO_EXIT = args.includes('--auto-exit');
const PT_PORT = Number(opt('--pianoteq-port', 8766));
// Tests on a public clone point samples/ and ir/ at synthetic fixtures; daily use always serves public/.
const ASSETS = opt('--assets-dir') ? path.resolve(opt('--assets-dir')) : null;
const IR_DIR = path.join(ASSETS ?? PUBLIC, 'ir');
const PT_PRESET = process.env.OIDO_PIANOTEQ_PRESET || 'Shigeru Kawai SK-EX Warm';
const PT_DEFAULT = Object.freeze({ name: PT_PRESET, bank: '' });
const PT_AUDIO_STOPPED = 'La salida de audio de Pianoteq está detenida. Elige o revisa la salida en Opciones → Dispositivos de Pianoteq, cierra Pianoteq y pulsa el indicador de sonido de Oído para reintentar';
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

const instance = await runningInstance(ROOT,DATA);
const owner = await acquireDataOwner(DATA);
owner?.unref(); // Keep ownership until process exit, even if an incomplete request outlives server.close().
// ───────────────────────────── local song library ─────────────────────────────
// data/songs/*.json: the player's own transcriptions (not in the repository). Each file is checked with the same
// validator the app uses, so a mistake is reported with its file name instead of breaking the exercise.
const SONGS_DIR = path.join(DATA, 'songs');
fs.mkdirSync(SONGS_DIR, { recursive: true });

// ───────────────────────────── Pianoteq bridge ─────────────────────────────
const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
const pt = { state: 'off', reason: '', proc: null, ownProcess: false, timers: new Set(), notesOn: new Set(), starting: null, dropped: {},
  want: PT_DEFAULT, effective: null, presetNote: '', catalog: null };
const ptStatus = () => ({ state: pt.state, reason: pt.reason, device: pt.device, bufferMs: pt.bufferMs,
  preset: pt.effective?.name ?? PT_PRESET, presetBank: pt.effective?.bank ?? '', presetInstrument: pt.effective?.instrument ?? '',
  presetNote: pt.presetNote, requested: pt.want, verified: !!pt.effective });
let midiQueue = Promise.resolve();
let closing = false;
const live = new LiveHost(ROOT, args.includes('--no-pianoteq'));
let routeTarget = 'standalone', routeQueue = Promise.resolve();
function routeChange(action) {
  const call = routeQueue.catch(() => {}).then(async () => {
    if (closing) throw new Error('El servidor se está cerrando');
    return action();
  });
  routeQueue = call;
  return call;
}

const audioLease = new AudioLease(async () => {
  liveRequested = null;
  routeTarget = null;
  if (pt.starting) await pt.starting.catch(() => {});
  const results = await Promise.allSettled([live.deactivate(), stopOwnedPianoteq()]);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw Object.assign(new Error('Cierre de la salida sin confirmar'), {code:'close_failed', status:503});
}, {log:(event, ms) => log('Audio',event,Math.round(ms))});
let leaseSweep = false;
setInterval(() => {
  if (closing || leaseSweep || !audioLease.due()) return;
  probeController?.abort();
  leaseSweep = true;
  routeChange(() => audioLease.sweep()).catch(() => log('Audio release not confirmed'))
    .finally(() => { leaseSweep = false; });
}, 1000).unref();

function audioCommand(req, action, allowIdle = false) {
  const key = audioKey(req);
  return routeChange(() => {
    audioLease.require(key, {allowIdle});
    return action();
  });
}

function findPianoteq() {
  if (process.env.OIDO_PIANOTEQ_EXE) return fs.existsSync(process.env.OIDO_PIANOTEQ_EXE) ? process.env.OIDO_PIANOTEQ_EXE : null;
  const base = 'C:\\Program Files\\Modartt';
  try {
    const dirs = fs.readdirSync(base).filter((d) => /^Pianoteq \d+/.test(d)).sort((a, b) => parseInt(b.split(' ')[1]) - parseInt(a.split(' ')[1]));
    for (const d of dirs) {
      const exe = fs.readdirSync(path.join(base, d)).find((f) => /^Pianoteq.*\.exe$/i.test(f));
      if (exe) return path.join(base, d, exe);
    }
  } catch {}
  return null;
}

function rpc(method, params = []) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 });
    const req = http.request({ host: '127.0.0.1', port: PT_PORT, path: '/jsonrpc', method: 'POST', agent, timeout: 1500,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let d = ''; res.on('data', (c) => (d += c));
      res.on('end', () => { try { const j = JSON.parse(d); j.error ? reject(new Error(j.error.message)) : resolve(j.result); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

function midiSend(bytes) {
  const call = midiQueue.then(() => rpc('midiSend', [bytes]));
  midiQueue = call.catch((e) => {
    log('midiSend failed', e.message);
    pt.state = 'unavailable'; pt.reason = `Pianoteq no responde (${e.message})`;
    for (const t of pt.timers) clearTimeout(t);
    pt.timers.clear();
  });
  return call;
}

function pianoteqProcesses(includeHosts = false) {
  return new Promise((resolve, reject) => execFile('tasklist', ['/FO', 'CSV', '/NH'], (error, out) => {
    if (error) return reject(new Error('No se pudieron consultar las otras aplicaciones musicales'));
    resolve(out.split('\n').filter((line) => /^"Pianoteq \d+/i.test(line) || (includeHosts && /^"Cantabile\b/i.test(line))));
  }));
}

function startPianoteq() {
  if (pt.starting) return pt.starting;
  pt.starting = launchPianoteq().catch((e) => {
    pt.state = 'unavailable'; pt.reason = e.message; log('Pianoteq start failed', e.message);
  }).finally(() => { pt.starting = null; });
  return pt.starting;
}
async function launchPianoteq() {
  if (args.includes('--no-pianoteq')) { pt.state = 'unavailable'; pt.reason = 'Pianoteq desactivado en esta ejecución'; return; }
  if (routeTarget !== 'standalone' || live.proc) { pt.state = 'off'; return; }
  // A retry must read the audio setup again in case the user corrected it in Pianoteq.
  if (pt.proc) await stopOwnedPianoteq();
  if (closing || routeTarget !== 'standalone') return;
  pt.state = 'starting'; pt.reason = '';
  try {
    await rpc('getInfo');
    pt.state = 'unavailable'; pt.reason = 'El puerto de Pianoteq pertenece a otra instancia. No se modificará su preset.';
    return;
  } catch { /* An unused RPC port is required before launching an owned process. */ }
  const exe = findPianoteq();
  if (!exe) { pt.state = 'unavailable'; pt.reason = 'Pianoteq no está instalado'; return; }
  if ((await pianoteqProcesses()).length) {
    pt.state = 'unavailable'; pt.reason = 'Pianoteq ya está abierto en otra ventana (ocupa la tarjeta de sonido). Ciérralo y pulsa "Reintentar".';
    return;
  }
  if (closing || routeTarget !== 'standalone') return;
  log('Launching', exe);
  const privatePrefs = path.join(process.env.LOCALAPPDATA ?? DATA, 'Oido', 'runtime', `pianoteq-${PT_PORT}.prefs`);
  await new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(ROOT, 'tools', 'prepare-pianoteq.ps1'), '-Destination', privatePrefs],
  { windowsHide: true }, (error) => error ? reject(new Error('No se pudieron preparar las preferencias privadas de Pianoteq')) : resolve()));
  if (closing || routeTarget !== 'standalone') { pt.state = 'off'; return; }
  // --prefs-read-only: uses the user's audio device / licence but never modifies their preferences
  pt.proc = spawn(exe, ['--headless', '--prefs', privatePrefs, '--prefs-read-only', '--serve', `127.0.0.1:${PT_PORT}`, '--preset', PT_PRESET, '--do-not-block-screensaver', '--midi-channel', 'all', '--midi-transpose', '0'],
    { stdio: 'ignore', windowsHide: true });
  pt.ownProcess = true;
  const proc = pt.proc;
  proc.on('error', (e) => { pt.state = 'unavailable'; pt.reason = `No se pudo ejecutar Pianoteq: ${e.message}`; log(pt.reason); });
  proc.on('exit', (code) => {
    log('Pianoteq exited', code);
    if (pt.proc !== proc) return;
    pt.proc = null;
    for (const t of pt.timers) clearTimeout(t);
    pt.timers.clear(); pt.notesOn.clear(); pt.effective = null; pt.catalog = null;
    if (!closing) { pt.state = 'unavailable'; pt.reason = 'Pianoteq se ha cerrado; usando muestras hasta recuperarlo'; }
  });
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { await rpc('getInfo'); break; } catch {}
    if (!pt.proc) return;
  }
  try {
    await ensurePreset();
    await checkAudio();
  } catch (e) { pt.state = 'unavailable'; pt.reason = `No se pudo preparar Pianoteq (${e.message})`; }
}
async function getPianoteqAudio() {
  const dev = await rpc('getAudioDeviceInfo');
  if (dev?.status !== 'running' && dev?.status !== 'stopped') throw new Error('Estado de la salida de audio desconocido');
  return dev;
}
async function checkAudio() {
  const dev = await getPianoteqAudio();
  if (dev.status === 'stopped') {
    await stopOwnedPianoteq();
    pt.state = 'unavailable'; pt.reason = PT_AUDIO_STOPPED;
    log(pt.reason);
    return;
  }
  pt.state = 'ready'; pt.device = dev.audio_output_device_name;
  pt.bufferMs = (1000 * dev.buffer_size / dev.sample_rate).toFixed(1);
  log('Pianoteq ready', dev.device_type, dev.audio_output_device_name, `${dev.buffer_size}@${dev.sample_rate}`);
}

/** Load the wanted preset (verified by getInfo); on failure the previous verified one, then the default Warm. */
async function ensurePreset() {
  if (!pt.catalog) pt.catalog = await presetCatalog(rpc).catch(() => null);
  const previous = pt.effective;
  pt.effective = null;
  const { effective, note } = await applyPreset(rpc, pt.want, previous, pt.catalog ?? [], PT_DEFAULT);
  pt.effective = effective; pt.presetNote = note;
  if (note) log('Preset:', note);
}

async function stopAll(all = false) {
  for (const t of pt.timers) clearTimeout(t);
  pt.timers.clear();
  const notes = [...pt.notesOn].flatMap((n) => [0x81, n, 0]);
  pt.notesOn.clear();
  if (pt.ownProcess && pt.proc && (all || notes.length)) await midiSend(all ? panic() : notes);
}

/** events: [{t, notes, dur, vel}] — scheduled here (close to Pianoteq) for steady timing. */
function playEvents(events) {
  const at = (sec, fn) => { const h = setTimeout(() => { pt.timers.delete(h); fn(); }, Math.max(0, sec * 1000)); pt.timers.add(h); };
  for (const { ms, bytes } of schedule(events)) {
    at(ms / 1000, () => {
      for (let i = 0; i < bytes.length; i += 3) (bytes[i] === 0x91 ? pt.notesOn.add(bytes[i + 1]) : pt.notesOn.delete(bytes[i + 1]));
      midiSend(bytes).catch((e) => log('Scheduled audio failed', e.message));
    });
  }
}

async function stopOwnedPianoteq() {
  try { await stopAll(true); } catch (e) { log('Panic during close', e.message); }
  if (pt.ownProcess && pt.proc) {
    const proc = pt.proc;
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    pt.state = 'stopping';
    try { await rpc('quit'); } catch (e) { log('Pianoteq quit failed', e.message); proc.kill(); }
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1000))]);
    if (pt.proc === proc) proc.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1000))]);
    if (pt.proc === proc) throw new Error('No se pudo cerrar el Pianoteq privado; no se abrirá otro motor');
  }
  pt.state = 'off'; pt.ownProcess = false; pt.device = null;
}
async function shutdown() {
  if (closing) return;
  closing = true;
  log('Shutting down');
  probeController?.abort();
  await routeQueue.catch((e) => log('Audio switch during shutdown', e.message));
  try { await live.close(); } catch (e) { log('Live close failed', e.message); }
  try { await stopOwnedPianoteq(); } catch (e) { log('Native close failed', e.message); }
  agent.destroy();
  server.close(() => {
    owner?.close();
    setTimeout(() => process.exit(0), 50);
  });
  server.closeIdleConnections?.();
  setTimeout(() => process.exit(1), 16000).unref();
}

// ───────────────────────────── Progress storage ─────────────────────────────
const progress = new ProgressFiles(DATA, { allowReadOnly: true });
if (progress.notice) log(progress.notice);

// ───────────────────────────── HTTP ─────────────────────────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.otf': 'font/otf', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
let lastSeen = Date.now();

async function readBody(req, limit = 2e6) {
  // An oversized body is still read (and discarded) up to a hard cap: leaving the loop destroys the socket mid-upload,
  // and the client then sees a connection reset instead of the 413 explaining why nothing was saved.
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit * 8) break;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) { const error = new Error('Petición demasiado grande'); error.status = 413; throw error; }
  return Buffer.concat(chunks).toString('utf8');
}
async function readJson(req, limit) {
  try { return JSON.parse(await readBody(req, limit)); }
  catch (e) { e.status ??= 400; throw e; }
}
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const library = songLibraryApi({ data: DATA, songsDir: SONGS_DIR, send, readJson, log });

// ───────────────────── Speaker-correction impulse responses ─────────────────────
// Built-in IRs live in public/ir; the user can add more (stored in data/ir, served at /user-ir/).
const USER_IR = path.join(DATA, 'ir');
fs.mkdirSync(USER_IR, { recursive: true });
const BUILTIN_IR = { 'clp825-bass-boost.wav': 'CLP-825 · REW bass boost (la de Cantabile)', 'clp825.wav': 'CLP-825 · REW plana' };
const listIr = () => [
  ...Object.entries(BUILTIN_IR).filter(([f]) => fs.existsSync(path.join(IR_DIR, f))).map(([f, name]) => ({ url: `ir/${f}`, name, builtin: true })),
  ...fs.readdirSync(USER_IR).filter((f) => /\.wav$/i.test(f)).sort().map((f) => ({ url: `user-ir/${encodeURIComponent(f)}`, name: f.replace(/\.wav$/i, ''), builtin: false })),
];
const irName = (s) => path.basename(String(s ?? '')).replace(/[^\w .()+-]/g, '_').replace(/\.wav$/i, '').slice(0, 80) + '.wav';
const invalid = (message) => { const error = new Error(message); error.status = 400; throw error; };
function correctionFile(correction) {
  if (correction === '') return null;
  if (typeof correction !== 'string' || !/^(ir|user-ir)\/[^/\\]+\.wav$/i.test(correction)) invalid('Ruta de corrección inválida');
  const [folder, encoded] = correction.split('/');
  let name;
  try { name = decodeURIComponent(encoded); } catch { invalid('Nombre de corrección inválido'); }
  if (path.basename(name) !== name) invalid('Nombre de corrección inválido');
  const base = folder.toLowerCase() === 'ir' ? IR_DIR : USER_IR;
  try {
    const irPath = fs.realpathSync(path.join(base, name));
    if (!irPath.startsWith(fs.realpathSync(base) + path.sep)) invalid('Corrección fuera de su carpeta');
    if (fs.statSync(irPath).size > 50e6) invalid('Corrección demasiado grande');
    const data = fs.readFileSync(irPath);
    return {irPath, ...validateIr(data), sha256:createHash('sha256').update(data).digest('hex')};
  } catch (error) { invalid(`No se pudo validar la corrección: ${error.message}`); }
}
function midiRouting(raw) {
  if (raw === undefined) return undefined;
  const inputs = raw?.inputs ?? [], ignoreCC = raw?.ignoreCC ?? [];
  if (!Array.isArray(inputs) || inputs.length > 8 || inputs.some((n) => typeof n !== 'string' || !n || n.length > 200) ||
    !Array.isArray(ignoreCC) || ignoreCC.some((c) => ![66, 67].includes(c))) invalid('Entrada MIDI nativa inválida');
  const channel = raw?.channel ?? 0;
  if (!Number.isInteger(channel) || channel < 0 || channel > 16) invalid('Canal MIDI no válido');
  return { inputs, ignoreCC, ...(channel ? {channel} : {}) };
}
/** A complete, explicit host configuration: no silent default-device fallback. */
function liveConfiguration(raw, devices = live.devices ?? []) {
  if (!raw || typeof raw.profile !== 'object' || raw.profile === null) invalid('Perfil de directo inválido');
  const filter = correctionFile(raw.profile.correction ?? ''); // reject, rather than silently drop, a bad correction path
  const profile = normalizeProfile(raw.profile);
  if (profile.engine !== 'live' || !profile.api || !profile.device) invalid('Perfil de directo incompleto: falta el controlador o el dispositivo');
  let rate = profile.rate;
  if (profile.api === 'wasapi' && !profile.exclusive) {
    // Shared WASAPI must run at the Windows mixer rate; Oído never asks Windows to resample silently.
    const device = devices.find((d) => d.api === 'wasapi' && d.name === profile.device);
    if (device && ![44100,48000].includes(device.defaultRate)) invalid('El mezclador de Windows requiere 44,1 o 48 kHz');
    if (device) rate = device.defaultRate;
  }
  if (filter && irLatency(filter.rate,rate) === null) invalid(`Conversión de ${filter.rate} a ${rate} Hz sin validar. Elige un filtro nativo.`);
  // The ceiling is only a full-scale safety net (counted in diagnostics); the level is set by the profile's gain.
  return { label: profile.name, api: profile.api, device: profile.device, block: profile.block, rate, exclusive: profile.exclusive,
    gain: dbToGain(profile.gainDb), ceiling: 1, irPath: filter?.irPath ?? '', measurementWindow: 2048,
    ...(filter ? {irKey:{hash:filter.sha256,algorithm:IR_ALGORITHM,channels:filter.channels,sourceRate:filter.rate}} : {}),
    ...(raw.midi !== undefined ? { midi: midiRouting(raw.midi) } : {}) };
}
let liveRequested = null;
let probeController;
async function detectOutput(raw, key) {
  if (!raw?.profile || typeof raw.profile !== 'object') invalid('Perfil inválido');
  const requested = normalizeProfile(raw.profile);
  if (requested.device && !requested.api) invalid('Elige el controlador del dispositivo');
  if (requested.correction && !requested.device) invalid('Elige un dispositivo explícito antes de aplicar una corrección');
  const correctionRate = correctionFile(raw.profile.correction ?? '')?.rate ?? null;
  probeController = new AbortController();
  try {
    const report = await probeOutput({host:live, requested, correctionRate,
      current:() => !closing && audioLease.current(key), signal:probeController.signal,
      configure:(profile,devices) => liveConfiguration({profile},devices)});
    return report;
  } finally {
    probeController = null;
    if (!live.info?.active) liveRequested = null;
  }
}
async function handleIr(req, res, url) {
  if (req.method === 'GET') return send(res, 200, listIr());
  if (req.method === 'DELETE' && url.searchParams.has('file')) {
    // Exact stored file name: a display name like "sala.wav" must never resolve to a different file.
    const stored = url.searchParams.get('file');
    if (!fs.readdirSync(USER_IR).includes(stored) || !/\.wav$/i.test(stored)) return send(res, 404, { error: 'La corrección ya no existe' });
    fs.unlinkSync(path.join(USER_IR, stored)); log('IR removed', stored);
    return send(res, 200, listIr());
  }
  const name = irName(url.searchParams.get('name'));
  if (name === '.wav') return send(res, 400, { error: 'nombre vacío' });
  const file = path.join(USER_IR, name);
  if (req.method === 'DELETE') {
    if (!fs.existsSync(file)) return send(res, 404, { error: 'La corrección ya no existe' });
    fs.unlinkSync(file); return send(res, 200, listIr());
  }
  if (req.method === 'POST') {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 50e6) return send(res, 413, { error: 'archivo demasiado grande (máx. 50 MB)' }); chunks.push(c); }
    const buf = Buffer.concat(chunks);
    try { validateIr(buf); } catch (e) { return send(res, 400, { error: e.message }); }
    if (fs.existsSync(file)) return send(res, 409, { error: 'Ya existe una corrección con ese nombre; usa otro nombre para conservar ambas.' });
    fs.writeFileSync(file, buf, { flag: 'wx' });
    log('IR added', name, buf.length);
    return send(res, 200, { url: `user-ir/${encodeURIComponent(name)}`, list: listIr() });
  }
  return send(res, 405, { error: 'method' });
}

const server = http.createServer(async (req, res) => {
  if (closing) return send(res, 503, { error: 'Oído se está cerrando.' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  try {
    const listeningPort = server.address()?.port ?? PORT;
    if (![`localhost:${listeningPort}`, `127.0.0.1:${listeningPort}`].includes(req.headers.host) ||
      req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Solicitud local no admitida' });
    const origin = req.headers.origin;
    if (origin && ![`http://localhost:${listeningPort}`, `http://127.0.0.1:${listeningPort}`].includes(origin)) return send(res, 403, { error: 'Origen no admitido' });
    lastSeen = Date.now();
    let url;
    try { url = new URL(req.url, 'http://x'); decodeURIComponent(url.pathname); }
    catch { return send(res, 400, { error: 'URL inválida' }); }
    if (url.pathname === '/api/heartbeat') return send(res,200,{ok:true,...await instance.inspect()});
    const write = !['GET','HEAD'].includes(req.method) && url.pathname.startsWith('/api/');
    const release = url.pathname === '/api/audio/release';
    const guarded = write || req.headers['x-oido-instance'];
    if (guarded && !release && !instance.allows(req)) {
      return send(res,412,{error:'El servidor o el código ha cambiado. Reinicia la copia correspondiente de Oído.'});
    }
    if (url.pathname === '/api/progress') {
      if (req.method === 'GET') {
        progress.refresh();
        res.setHeader('ETag', `"${progress.revision}"`);
        if (progress.blocked) res.setHeader('X-Oido-Recovery', progress.blocked);
        if (progress.notice) res.setHeader('X-Oido-Notice', encodeURIComponent(progress.notice));
        return send(res, 200, progress.data);
      }
      if (req.method === 'PUT') {
        const expected = req.headers['if-match']?.replaceAll('"', '');
        if (expected === undefined) return send(res, 428, { error: 'Falta la revisión del progreso' });
        const raw = await readJson(req, PROGRESS_LIMIT);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return send(res, 400, { error: 'Documento de progreso inválido' });
        const revision = progress.save(raw, expected);
        return send(res, 200, { ok: true, revision, notice: progress.maintenance });
      }
    }
    if (url.pathname === '/api/progress/restore' && req.method === 'POST') {
      const expected = req.headers['if-match']?.replaceAll('"', '');
      if (expected === undefined) return send(res, 428, { error: 'Falta la revisión del progreso' });
      const raw = await readJson(req, PROGRESS_LIMIT);
      return send(res, 200, progress.restore(raw, expected));
    }
    if (url.pathname.startsWith('/api/audio/') && req.method === 'POST') {
      const key = await readJson(req, 1024);
      if (url.pathname === '/api/audio/acquire') return send(res, 200, await routeChange(() => audioLease.acquire(key)));
      if (url.pathname === '/api/audio/renew') return send(res, 200, audioLease.renew(key));
      if (url.pathname === '/api/audio/cancel') {
        audioLease.require(key);
        probeController?.abort();
        return send(res, 200, {ok:true});
      }
      if (url.pathname === '/api/audio/release') {
        const accepted = audioLease.depart(key, key?.immediate === true);
        if (accepted) probeController?.abort();
        if (accepted && key.immediate) await routeChange(() => audioLease.sweep());
        return send(res, 200, {accepted, ...audioLease.snapshot()});
      }
    }
    if (url.pathname === '/api/diagnostics') return send(res, 200, {
      ...await instance.inspect(), uptimeSeconds: Math.round(process.uptime()), progressRevision: progress.revision,
      audio:audioLease.snapshot(),
      pianoteq: { state: pt.state, reason: pt.reason, owned: pt.ownProcess, scheduled: pt.timers.size, bufferMs: pt.bufferMs, device: pt.device, droppedMidi: pt.dropped },
      live: { ...(await live.status()), requested: liveRequested },
    });
    if (url.pathname === '/api/pianoteq/status') return send(res, 200, ptStatus());
    if (url.pathname === '/api/pianoteq/presets') {
      if (pt.state !== 'ready') return send(res, 409, { error: 'Pianoteq como aplicación no está activo', ...ptStatus() });
      try { pt.catalog ??= await presetCatalog(rpc); }
      catch (e) { return send(res, 502, { error: `Pianoteq no devolvió el catálogo (${e.message})` }); }
      return send(res, 200, { presets: pt.catalog.filter((p) => p.licensed).map(({ name, bank, instrument }) => ({ name, bank, instrument })),
        unlicensed: pt.catalog.filter((p) => !p.licensed).length, ...ptStatus() });
    }
    if (url.pathname === '/api/pianoteq/preset' && req.method === 'POST') {
      const want = validPreset(await readJson(req, 4096));
      if (!want) return send(res, 400, { error: 'Preset inválido' });
      await audioCommand(req, async () => {
        pt.want = want;
        if (pt.state !== 'ready' || !pt.proc) return;
        await stopAll(true);
        try { await ensurePreset(); } catch (e) { pt.state = 'unavailable'; pt.reason = e.message; }
      }, true);
      return send(res, 200, ptStatus());
    }
    if (url.pathname === '/api/pianoteq/activate' && req.method === 'POST') {
      const body = await readBody(req, 4096);
      let want;
      if (body.trim()) { try { want = JSON.parse(body).preset; } catch { return send(res, 400, { error: 'Petición inválida' }); } }
      if (want !== undefined && want !== null && !validPreset(want)) return send(res, 400, { error: 'Preset inválido' });
      await audioCommand(req, async () => {
        if (want !== undefined) pt.want = validPreset(want) ?? PT_DEFAULT;
        routeTarget = 'standalone'; await live.close();
        if (pt.state !== 'ready') await startPianoteq();
        else if (pt.proc && (pt.effective?.name !== pt.want.name || pt.effective?.bank !== pt.want.bank)) {
          await stopAll(true);
          try { await ensurePreset(); } catch (e) { pt.state = 'unavailable'; pt.reason = e.message; }
        }
      });
      return send(res, 200, ptStatus());
    }
    if (url.pathname === '/api/pianoteq/retry' && req.method === 'POST') {
      await audioCommand(req, async () => {
        if (audioLease.current(audioKey(req)) && routeTarget === 'standalone' && !live.proc && pt.state !== 'starting' && pt.state !== 'ready') await startPianoteq();
      }, true);
      return send(res, 200, { ok:true });
    }
    if (url.pathname === '/api/pianoteq/close' && req.method === 'POST') {
      await audioCommand(req, async () => {
        if (pt.starting) await pt.starting;
        await stopOwnedPianoteq();
        if (routeTarget === 'standalone') routeTarget = null;
      }, true);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/live/status') return send(res, 200, { ...(await live.status()), requested: liveRequested });
    if (url.pathname === '/api/live/devices') {
      const result = await routeChange(async () => {
        if (pt.proc || pt.starting || (audioLease.owner && !audioLease.current(audioKey(req)))) {
          return {devices:live.devices ?? [], midiPorts:live.midiPorts ?? [], stale:true};
        }
        await live.refreshDevices();
        return { devices:live.devices, midiPorts:live.midiPorts, stale:!!live.info?.active };
      });
      return send(res, 200, result);
    }
    if (['/api/live/configure', '/api/live/detect'].includes(url.pathname) && req.method === 'POST') {
      const body = await readJson(req);
      const detect = url.pathname.endsWith('/detect');
      if (!detect) liveConfiguration(body); // reject malformed profiles before touching any engine
      const result = await audioCommand(req, async () => {
        routeTarget = 'live';
        if (pt.starting) await pt.starting;
        await stopOwnedPianoteq();
        if ((await pianoteqProcesses(true)).length) throw new Error('Hay otro Pianoteq o Cantabile abierto; no se bloquearán sus preferencias. Usa muestras o cierra esa instancia.');
        if (detect) return detectOutput(body, audioKey(req));
        try {
          await live.start();
          const effective = liveConfiguration(body);
          const snapshot = await live.configure(effective);
          try { verifyRoute(snapshot, effective, snapshot.configurationId); }
          catch (error) { await live.deactivate(); throw error; }
          const {irKey, ...publicRoute} = effective;
          liveRequested = { ...publicRoute, irPath: effective.irPath ? path.basename(effective.irPath) : '' };
          return snapshot;
        } catch (error) {
          if (!error.facts?.previousPreserved) liveRequested = null;
          if (live.state !== 'ready') { await live.close(); live.fail(error); }
          throw error;
        }
      });
      return send(res, 200, detect ? result : { ...result, requested: liveRequested });
    }
    if (url.pathname === '/api/live/close' && req.method === 'POST') {
      await audioCommand(req, async () => { await live.deactivate(); liveRequested = null; if (routeTarget === 'live') routeTarget = null; }, true);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/live/gain' && req.method === 'POST') {
      const { gainDb, configurationId } = await readJson(req);
      if (!Number.isFinite(gainDb) || gainDb < GAIN_DB.min || gainDb > GAIN_DB.max) invalid('Ganancia inválida');
      const result = await audioCommand(req, async () => {
        if (!liveRequested) return { applied: false };
        const applied = await live.setGain(dbToGain(gainDb), configurationId);
        if (!applied.applied) return applied;
        // Keep the requested configuration in step, so re-applying the same profile does not reopen the stream.
        liveRequested = { ...liveRequested, gain: dbToGain(gainDb) };
        return { applied: true };
      }, true);
      return send(res, 200, result);
    }
    if (url.pathname === '/api/live/bypass' && req.method === 'POST') {
      const { bypass, configurationId } = await readJson(req);
      if (typeof bypass !== 'boolean') invalid('Comparación A/B inválida');
      return send(res, 200, await audioCommand(req, async () => (liveRequested ? live.setBypass(bypass, configurationId) : { applied: false }), true));
    }
    if (url.pathname.startsWith('/api/live/') && req.method === 'POST') {
      const op = url.pathname.slice('/api/live/'.length);
      try {
        if (!['play','midi','stop','pause','resume'].includes(op)) return send(res, 404, { error: 'Operación de directo desconocida' });
        const events = op === 'play' ? liveEvents((await readJson(req)).events) : null;
        const bytes = op === 'midi' ? (await readJson(req)).bytes : null;
        const result = await audioCommand(req, async () => {
          if (op === 'stop') return live.request(url.searchParams.has('all') ? 'panic' : 'stop');
          if (!live.info?.active || routeTarget !== 'live') throw Object.assign(new Error('Salida de directo inactiva'), {status:409});
          if (op === 'play') return live.request('play', {events});
          if (op === 'midi') return live.midi(bytes);
          return live.request(op);
        }, op === 'stop');
        return send(res, 200, { ok: true, ...(result ?? {}) });
      } catch (error) { if (/inválid|no admitido|incompleto|Demasiadas notas/.test(error.message)) error.status = 400; throw error; }
    }
    if (url.pathname === '/api/pianoteq/play' && req.method === 'POST') {
      const { events, stop } = await readJson(req);
      try { validateEvents(events); } catch (e) { e.status = 400; throw e; }
      await audioCommand(req, async () => {
        if (pt.state !== 'ready') throw Object.assign(new Error(pt.state), {status:503});
        if (stop) await stopAll();
        playEvents(events);
      });
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/pianoteq/stop' && req.method === 'POST') {
      await audioCommand(req, () => stopAll(url.searchParams.has('all')), true);
      return send(res, 200, { ok:true });
    }
    if (url.pathname === '/api/pianoteq/midi' && req.method === 'POST') {
      const { bytes } = await readJson(req);
      let filtered;
      try { filtered = filterMusicalMidi(bytes); } catch (e) { e.status = 400; throw e; }
      await audioCommand(req, async () => {
        if (pt.state !== 'ready') throw Object.assign(new Error(pt.state), {status:503});
        for (const [reason, n] of Object.entries(filtered.dropped)) pt.dropped[reason] = (pt.dropped[reason] ?? 0) + n;
        if (filtered.bytes.length) await midiSend(filtered.bytes);
      });
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/shutdown' && req.method === 'POST') { send(res, 200, { ok: true }); return shutdown(); }
    if (url.pathname === '/api/songs') return send(res, 200, await library.list());
    if (url.pathname === '/api/ai-kit' && req.method === 'GET') {
      const { name, bytes:zip } = await buildKitArchive();
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="${name}"` });
      return res.end(zip);
    }
    if (url.pathname.startsWith('/api/song-library/')) {
      if (closing) return send(res, 503, { error: 'Oído se está cerrando.' });
      return await library.handle(req, res, url);
    }
    if (url.pathname === '/api/ir') return await handleIr(req, res, url);
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'API desconocida' });

    // static (public/, plus user-added speaker corrections from data/ir)
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const base = p.startsWith('/user-ir/') ? USER_IR : ASSETS && /^\/(samples|ir)\//.test(p) ? ASSETS : PUBLIC;
    if (base === USER_IR) p = p.slice('/user-ir'.length);
    const file = path.normalize(path.join(base, p));
    // A public clone has no rendered library: say so plainly instead of logging a 404 in every browser console.
    if (/^\/samples\/[\w-]+\/manifest\.json$/.test(p) && file.startsWith(base + path.sep) && !fs.existsSync(file)) return send(res, 200, { missing: true });
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(file).toLowerCase();
    if (file === path.join(PUBLIC,'index.html')) {
      const html = await fs.promises.readFile(file,'utf8');
      res.writeHead(200,{'Content-Type':TYPES[ext],'Cache-Control':'no-store'});
      return res.end(html.replace('content="OIDO_INSTANCE"',`content="${instance.key}"`));
    }
    res.writeHead(200, { 'Content-Type': TYPES[ext] ?? 'application/octet-stream', 'Cache-Control': ext === '.ogg' ? 'max-age=86400' : 'no-cache' });
    const stream = fs.createReadStream(file);
    stream.on('error', (e) => { log('Static read failed', e.message); res.destroy(); });
    stream.pipe(res);
  } catch (e) {
    log('Error', req.url, e.message);
    // A rejected body can abort the request; its socket must not re-enter the keep-alive pool.
    if (e.status === 413) res.setHeader('Connection', 'close');
    send(res, e.status ?? 500, { error:e.message, ...(e.code ? {code:e.code, facts:e.facts} : {}) });
  }
});

server.on('error', (e) => { owner?.close(); log('Server cannot start', e.message); process.exit(1); });
server.requestTimeout = 15000;
// No engine starts here: the browser chooses one, and low-latency drivers (ASIO) may admit a single client.
server.listen(PORT, '127.0.0.1', () => { log(`Oído at http://localhost:${server.address().port}`); });

if (AUTO_EXIT) {
  let lastCheck = Date.now();
  setInterval(() => {
    const now = Date.now();
    // A suspended machine can resume this timer before Edge sends its next heartbeat.
    if (now - lastCheck > 45_000) lastSeen = now;
    lastCheck = now;
    if (now - lastSeen > 90_000) shutdown();
  }, 10_000);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
setInterval(async () => {
  const proc = pt.proc;
  if (closing || pt.starting || !proc || pt.state !== 'ready') return;
  let reason;
  try {
    if ((await getPianoteqAudio()).status === 'stopped') reason = PT_AUDIO_STOPPED;
  } catch (e) { reason = `Pianoteq dejó de responder (${e.message})`; }
  if (!reason || pt.proc !== proc || pt.state !== 'ready') return;
  pt.state = 'unavailable'; pt.reason = reason;
  log(pt.reason);
}, 5000).unref();

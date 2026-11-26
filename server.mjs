// Oído — local server: static files, progress persistence and a live Pianoteq bridge.
// Usage: node server.mjs [--port 8765] [--auto-exit] [--no-pianoteq]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const PORT = Number(opt('--port', 8765));
const AUTO_EXIT = args.includes('--auto-exit');
const PT_PORT = Number(opt('--pianoteq-port', 8766));
const PT_PRESET = 'Shigeru Kawai SK-EX Warm';
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

fs.mkdirSync(path.join(DATA, 'backups'), { recursive: true });

// ───────────────────────────── Pianoteq bridge ─────────────────────────────
const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
const pt = { state: 'off', reason: '', proc: null, ownProcess: false, timers: new Set(), notesOn: new Set() };

function findPianoteq() {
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

const midiSend = (bytes) => rpc('midiSend', [bytes]).catch((e) => log('midiSend failed', e.message));

function pianoteqProcesses() {
  return new Promise((res) => execFile('tasklist', ['/FO', 'CSV', '/NH'], (e, out) => res(e ? [] : out.split('\n').filter((l) => /"Pianoteq \d+/i.test(l)))));
}

async function startPianoteq() {
  if (args.includes('--no-pianoteq')) { pt.state = 'unavailable'; pt.reason = 'disabled'; return; }
  pt.state = 'starting'; pt.reason = '';
  try { await rpc('getInfo'); pt.state = 'ready'; log('Pianoteq already serving'); return ensurePreset(); } catch {}
  const exe = findPianoteq();
  if (!exe) { pt.state = 'unavailable'; pt.reason = 'Pianoteq no está instalado'; return; }
  if ((await pianoteqProcesses()).length) {
    pt.state = 'unavailable'; pt.reason = 'Pianoteq ya está abierto en otra ventana (ocupa la tarjeta de sonido). Ciérralo y pulsa "Reintentar".';
    return;
  }
  log('Launching', exe);
  // --prefs-read-only: uses the user's audio device / licence but never modifies their preferences
  pt.proc = spawn(exe, ['--headless', '--prefs-read-only', '--serve', `127.0.0.1:${PT_PORT}`, '--preset', PT_PRESET, '--do-not-block-screensaver'],
    { stdio: 'ignore', windowsHide: true });
  pt.ownProcess = true;
  pt.proc.on('exit', (code) => { log('Pianoteq exited', code); pt.proc = null; if (pt.state !== 'stopping') { pt.state = 'unavailable'; pt.reason = 'Pianoteq se ha cerrado'; } });
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { await rpc('getInfo'); break; } catch {}
    if (!pt.proc) return;
  }
  try {
    await ensurePreset();
    const dev = await rpc('getAudioDeviceInfo');
    if (dev.status !== 'running') throw new Error(`audio ${dev.status}`);
    pt.state = 'ready'; pt.device = dev.audio_output_device_name; pt.bufferMs = (1000 * dev.buffer_size / dev.sample_rate).toFixed(1);
    log('Pianoteq ready', dev.device_type, dev.audio_output_device_name, `${dev.buffer_size}@${dev.sample_rate}`);
  } catch (e) { pt.state = 'unavailable'; pt.reason = `Pianoteq no responde (${e.message})`; }
}

async function ensurePreset() {
  const info = (await rpc('getInfo'))[0];
  if (info.current_preset?.name !== PT_PRESET || info.modified) await rpc('loadPreset', { name: PT_PRESET, bank: '' });
}

function stopAll() {
  for (const t of pt.timers) clearTimeout(t);
  pt.timers.clear();
  if (pt.notesOn.size) midiSend([...pt.notesOn].flatMap((n) => [0x80, n, 0]));
  pt.notesOn.clear();
}

/** events: [{t, notes, dur, vel}] — scheduled here (close to Pianoteq) for steady timing. */
function playEvents(events) {
  const at = (sec, fn) => { const h = setTimeout(() => { pt.timers.delete(h); fn(); }, Math.max(0, sec * 1000)); pt.timers.add(h); };
  // group simultaneous messages so chords are sent in a single call
  const byTime = new Map();
  const push = (t, msg) => { const k = Math.round(t * 1000); (byTime.get(k) ?? byTime.set(k, []).get(k)).push(msg); };
  for (const e of events) {
    const vel = Math.max(1, Math.min(127, Math.round(20 + 85 * (e.vel ?? 1))));
    for (const n of e.notes) { push(e.t, [0x90, n, vel]); push(e.t + e.dur, [0x80, n, 0]); }
  }
  for (const [ms, msgs] of [...byTime].sort((a, b) => a[0] - b[0])) {
    at(ms / 1000, () => {
      for (const m of msgs) (m[0] === 0x90 ? pt.notesOn.add(m[1]) : pt.notesOn.delete(m[1]));
      midiSend(msgs.flat());
    });
  }
}

async function shutdown() {
  log('Shutting down');
  stopAll();
  if (pt.ownProcess && pt.proc) { pt.state = 'stopping'; try { await rpc('quit'); } catch { pt.proc?.kill(); } }
  setTimeout(() => process.exit(0), 300);
}

// ───────────────────────────── Progress storage ─────────────────────────────
const PROGRESS = path.join(DATA, 'progress.json');
function saveProgress(json) {
  const tmp = PROGRESS + '.tmp';
  fs.writeFileSync(tmp, json);
  fs.renameSync(tmp, PROGRESS);
  const day = new Date().toISOString().slice(0, 10);
  const bk = path.join(DATA, 'backups', `progress-${day}.json`);
  if (!fs.existsSync(bk)) {
    fs.writeFileSync(bk, json);
    const all = fs.readdirSync(path.join(DATA, 'backups')).sort();
    for (const f of all.slice(0, Math.max(0, all.length - 30))) fs.unlinkSync(path.join(DATA, 'backups', f));
  }
}

// ───────────────────────────── HTTP ─────────────────────────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
let lastSeen = Date.now();

const readBody = (req) => new Promise((res, rej) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => res(d)); req.on('error', rej); });
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

// ───────────────────── Speaker-correction impulse responses ─────────────────────
// Built-in IRs live in public/ir; the user can add more (stored in data/ir, served at /user-ir/).
const USER_IR = path.join(DATA, 'ir');
fs.mkdirSync(USER_IR, { recursive: true });
const BUILTIN_IR = { 'clp825-bass-boost.wav': 'CLP-825 · REW bass boost (la de Cantabile)', 'clp825.wav': 'CLP-825 · REW plana' };
const listIr = () => [
  ...Object.entries(BUILTIN_IR).filter(([f]) => fs.existsSync(path.join(PUBLIC, 'ir', f))).map(([f, name]) => ({ url: `ir/${f}`, name, builtin: true })),
  ...fs.readdirSync(USER_IR).filter((f) => /\.wav$/i.test(f)).sort().map((f) => ({ url: `user-ir/${encodeURIComponent(f)}`, name: f.replace(/\.wav$/i, ''), builtin: false })),
];
const irName = (s) => path.basename(String(s ?? '')).replace(/[^\w .()+-]/g, '_').replace(/\.wav$/i, '').slice(0, 80) + '.wav';
async function handleIr(req, res, url) {
  if (req.method === 'GET') return send(res, 200, listIr());
  const name = irName(url.searchParams.get('name'));
  if (name === '.wav') return send(res, 400, { error: 'nombre vacío' });
  const file = path.join(USER_IR, name);
  if (req.method === 'DELETE') { fs.rmSync(file, { force: true }); return send(res, 200, listIr()); }
  if (req.method === 'POST') {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 50e6) return send(res, 413, { error: 'archivo demasiado grande (máx. 50 MB)' }); chunks.push(c); }
    const buf = Buffer.concat(chunks);
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return send(res, 400, { error: 'no es un archivo WAV' });
    fs.writeFileSync(file, buf);
    log('IR added', name, buf.length);
    return send(res, 200, { url: `user-ir/${encodeURIComponent(name)}`, list: listIr() });
  }
  return send(res, 405, { error: 'method' });
}

const server = http.createServer(async (req, res) => {
  lastSeen = Date.now();
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/progress') {
      if (req.method === 'GET') {
        if (!fs.existsSync(PROGRESS)) return send(res, 200, null);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(PROGRESS));
      }
      if (req.method === 'PUT') { const b = await readBody(req); JSON.parse(b); saveProgress(b); return send(res, 200, { ok: true }); }
    }
    if (url.pathname === '/api/heartbeat') return send(res, 200, { ok: true });
    if (url.pathname === '/api/pianoteq/status') return send(res, 200, { state: pt.state, reason: pt.reason, device: pt.device, bufferMs: pt.bufferMs, preset: PT_PRESET });
    if (url.pathname === '/api/pianoteq/retry' && req.method === 'POST') { if (pt.state !== 'starting' && pt.state !== 'ready') startPianoteq(); return send(res, 200, { ok: true }); }
    if (url.pathname === '/api/pianoteq/play' && req.method === 'POST') {
      const { events, stop } = JSON.parse(await readBody(req));
      if (pt.state !== 'ready') return send(res, 503, { error: pt.state });
      if (stop) stopAll();
      playEvents(events);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/pianoteq/stop' && req.method === 'POST') { stopAll(); return send(res, 200, { ok: true }); }
    if (url.pathname === '/api/pianoteq/midi' && req.method === 'POST') {
      const { bytes } = JSON.parse(await readBody(req));
      if (pt.state !== 'ready') return send(res, 503, { error: pt.state });
      await midiSend(bytes);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/shutdown' && req.method === 'POST') { send(res, 200, { ok: true }); return shutdown(); }
    if (url.pathname === '/api/ir') return handleIr(req, res, url);

    // static (public/, plus user-added speaker corrections from data/ir)
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const base = p.startsWith('/user-ir/') ? USER_IR : PUBLIC;
    if (base === USER_IR) p = p.slice('/user-ir'.length);
    const file = path.normalize(path.join(base, p));
    if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': TYPES[ext] ?? 'application/octet-stream', 'Cache-Control': ext === '.ogg' ? 'max-age=86400' : 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    log('Error', req.url, e.message);
    send(res, 500, { error: e.message });
  }
});

server.on('error', (e) => { if (e.code === 'EADDRINUSE') { log(`Port ${PORT} in use: server already running.`); process.exit(0); } throw e; });
server.listen(PORT, '127.0.0.1', () => { log(`Oído at http://localhost:${PORT}`); startPianoteq(); });

if (AUTO_EXIT) setInterval(() => { if (Date.now() - lastSeen > 90_000) shutdown(); }, 10_000);
process.on('SIGINT', shutdown);

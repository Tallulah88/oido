// Real check of the preset selector against a private, silent Pianoteq instance (no audio device, no MIDI input,
// read-only private copy of the preferences). Prints counts and verified names only, never paths or user data.
// Usage: node tools/preset-check.mjs [--port 8799]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyPreset, presetCatalog, currentPreset, DEFAULT_PRESET } from '../lib/pianoteq-presets.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 8799;
const base = 'C:\\Program Files\\Modartt';
const dir = fs.existsSync(base) ? fs.readdirSync(base).filter((d) => /^Pianoteq \d+/.test(d)).sort().reverse()[0] : null;
const exe = process.env.OIDO_PIANOTEQ_EXE ?? (dir && path.join(base, dir, fs.readdirSync(path.join(base, dir)).find((f) => /^Pianoteq.*\.exe$/i.test(f))));
if (!exe || !fs.existsSync(exe)) { console.log('Pianoteq no está instalado: comprobación real omitida'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oido-preset-'));
const prefs = path.join(tmp, 'private.prefs');
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'tools', 'prepare-pianoteq.ps1'), '-Destination', prefs], { windowsHide: true });
const proc = spawn(exe, ['--headless', '--prefs', prefs, '--prefs-read-only', '--no-audio-prefs', '--serve', `127.0.0.1:${port}`,
  '--midi-channel', 'none', '--preset', DEFAULT_PRESET.name, '--do-not-block-screensaver'], { stdio: 'ignore', windowsHide: true });

const rpc = (method, params = []) => new Promise((resolve, reject) => {
  const body = JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 });
  const req = http.request({ host: '127.0.0.1', port, path: '/jsonrpc', method: 'POST', timeout: 5000,
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
    let d = ''; res.on('data', (c) => (d += c));
    res.on('end', () => { try { const j = JSON.parse(d); j.error ? reject(new Error(j.error.message)) : resolve(j.result); } catch (e) { reject(e); } });
  });
  req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject); req.end(body);
});

const results = [];
const check = (label, ok, detail = '') => { results.push({ label, ok }); console.log(`${ok ? 'OK ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`); };
try {
  for (let i = 0; i < 80; i++) { try { await rpc('getInfo'); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  const catalog = await presetCatalog(rpc);
  const licensed = catalog.filter((p) => p.licensed);
  check('catálogo real', licensed.length > 0, `${catalog.length} presets, ${licensed.length} con licencia`);
  const start = await currentPreset(rpc);
  check('arranca con el SK-EX Warm original', start.name === DEFAULT_PRESET.name && !start.bank && !start.modified, start.name);
  const other = licensed.find((p) => !p.bank && p.instrument === licensed.find((x) => x.name === DEFAULT_PRESET.name)?.instrument && p.name !== DEFAULT_PRESET.name)
    ?? licensed.find((p) => p.name !== DEFAULT_PRESET.name && !p.bank);
  const other2 = licensed.find((p) => p.instrument !== other.instrument && !p.bank);
  const a = await applyPreset(rpc, other, start, catalog);
  check('cambio a otro preset con licencia', a.effective.name === other.name && !a.note, `${other.name} (${a.effective.instrument})`);
  const b = await applyPreset(rpc, other2, a.effective, catalog);
  check('cambio a otro instrumento', b.effective.name === other2.name && b.effective.instrument === other2.instrument, `${other2.name} (${b.effective.instrument})`);
  const demo = catalog.find((p) => !p.licensed);
  if (demo) {
    const d = await applyPreset(rpc, demo, b.effective, catalog);
    check('preset de demostración rechazado y se conserva el anterior', d.effective.name === other2.name && /licencia/.test(d.note));
  }
  const m = await applyPreset(rpc, { name: 'Oido preset inexistente', bank: '' }, b.effective, catalog);
  check('preset ausente: se recupera el anterior', m.effective.name === other2.name && /no está/.test(m.note));
  const t0 = performance.now();
  const seq = [other, other2, other, DEFAULT_PRESET, other2];
  let last = b.effective;
  for (const p of seq) last = (await applyPreset(rpc, p, last, catalog)).effective;
  const per = (performance.now() - t0) / seq.length;
  check('cambios rápidos consecutivos terminan en el último pedido', last.name === other2.name, `${per.toFixed(0)} ms por cambio verificado`);
  const back = await applyPreset(rpc, DEFAULT_PRESET, last, catalog);
  const verify = await currentPreset(rpc);
  check('vuelta al SK-EX Warm original sin modificar', back.effective.name === DEFAULT_PRESET.name && verify.name === DEFAULT_PRESET.name && !verify.modified && !verify.bank);
} catch (e) { check('ejecución', false, e.message); }
finally {
  try { await rpc('quit'); } catch {}
  await new Promise((r) => { proc.once('exit', r); setTimeout(r, 3000); });
  if (proc.exitCode === null) proc.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} comprobaciones fallidas` : 'PRESETS OK (Pianoteq real, instancia privada y silenciosa)');
process.exit(failed ? 1 : 0);

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DEFAULTS, normalizeProgress, normalizeProgressBackup, PROGRESS_LIMIT } from '../public/js/model.js';

const contentVersion = (content) => createHash('sha256').update(content).digest('hex');

function progressConflict() {
  const error = new Error('El progreso cambió en otra ventana o fuera de Oído');
  error.status = 409;
  return error;
}

function writeAtomic(file, body) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

export class ProgressFiles {
  constructor(dir) {
    this.dir = dir; this.file = path.join(dir, 'progress.json'); this.notice = '';
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    this.counter = 0; this.revision = '0';
    this.data = this.read();
  }
  fileVersion() {
    try { return contentVersion(fs.readFileSync(this.file)); }
    catch (e) { if (e.code === 'ENOENT') return '0'; throw e; }
  }
  refresh() {
    if (this.fileVersion() === this.revision) return;
    this.notice = 'El archivo de progreso cambió fuera de Oído. Se volvió a leer; las copias antiguas no podrán sobrescribirlo.';
    this.data = this.read();
  }
  read() {
    if (!fs.existsSync(this.file)) { this.revision = '0'; return null; }
    const text = fs.readFileSync(this.file, 'utf8');
    let raw, data;
    try {
      raw = JSON.parse(text);
      data = normalizeProgress(raw);
    } catch (e) {
      if (e.code === 'UNSUPPORTED_VERSION') throw e;
      fs.renameSync(this.file, `${this.file}.damaged-${Date.now()}`);
      const backups = fs.readdirSync(path.join(this.dir, 'backups')).filter((s) => /^progress-.*\.json$/.test(s)).sort().reverse();
      for (const name of backups) {
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(this.dir, 'backups', name), 'utf8'));
          data = normalizeProgress(raw);
          this.counter = Number.isSafeInteger(raw._revision) ? raw._revision : 0;
          this.notice = `El archivo estaba dañado (${e.message}). Se recuperó ${name}; el original se conserva.`;
        } catch { /* Try the next independent backup; the failure is disclosed in notice. */ }
        if (data) { this.write(data, this.counter); return data; }
      }
      this.notice = 'El progreso estaba dañado y no había una copia válida. Se conserva el archivo original para recuperarlo; esta sesión empieza sin historial.';
      this.revision = '0';
      return null;
    }
    this.counter = Number.isSafeInteger(raw._revision) ? raw._revision : 0;
    this.revision = contentVersion(text);
    if (JSON.stringify(data) !== JSON.stringify({ ...raw, _revision: undefined })) {
      this.notice = 'Se actualizó o revisó el formato del progreso; el archivo original se conserva en backups.';
      fs.copyFileSync(this.file, path.join(this.dir, 'backups', `original-${Date.now()}.json`));
    }
    return data;
  }
  write(data, revision) {
    const text = JSON.stringify({ ...data, _revision: revision });
    writeAtomic(this.file, text);
    this.revision = contentVersion(text);
  }
  requireRevision(expected) {
    this.refresh();
    if (String(expected) !== this.revision) throw progressConflict();
  }
  save(raw, expected) {
    this.requireRevision(expected);
    const data = normalizeProgress(raw);
    const day = new Date().toLocaleDateString('sv-SE');
    const backup = path.join(this.dir, 'backups', `progress-${day}.json`);
    if (fs.existsSync(this.file) && !fs.existsSync(backup)) fs.copyFileSync(this.file, backup);
    this.write(data, this.counter + 1);
    this.data = data; this.counter++;
    const all = fs.readdirSync(path.join(this.dir, 'backups')).filter((s) => /^progress-.*\.json$/.test(s)).sort();
    for (const name of all.slice(0, -30)) fs.unlinkSync(path.join(this.dir, 'backups', name));
    return this.revision;
  }
  restore(raw, expected) {
    this.requireRevision(expected);
    const data = normalizeProgressBackup(raw);
    const local = this.data?.settings ?? DEFAULTS;
    // Audio paths, gains, physical inputs and their calibration belong to this computer.
    for (const key of ['profiles', 'profile', 'midiIn', 'pedalControls', 'strictLatency', 'pianoteqPreset', 'latencyChecks']) {
      data.settings[key] = local[key];
    }
    if (Buffer.byteLength(JSON.stringify(data)) > PROGRESS_LIMIT) {
      const error = new Error('El progreso restaurado supera el límite de 4 MB');
      error.status = 413; throw error;
    }
    let backup = null;
    if (this.revision !== '0') {
      const previous = fs.readFileSync(this.file);
      if (contentVersion(previous) !== this.revision) throw progressConflict();
      backup = `antes-de-restaurar-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.json`;
      writeAtomic(path.join(this.dir, 'backups', backup), previous);
    }
    this.write(data, this.counter + 1);
    this.data = data; this.counter++; this.notice = '';
    return { data, revision: this.revision, backup };
  }
}

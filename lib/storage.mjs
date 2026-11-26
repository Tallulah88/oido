import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { normalizeProgress } from '../public/js/model.js';

export class ProgressFiles {
  constructor(dir) {
    this.dir = dir; this.file = path.join(dir, 'progress.json'); this.notice = '';
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    this.counter = 0; this.revision = '0';
    this.data = this.read();
  }
  fileVersion() {
    try { return createHash('sha256').update(fs.readFileSync(this.file)).digest('hex'); }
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
    this.revision = createHash('sha256').update(text).digest('hex');
    if (JSON.stringify(data) !== JSON.stringify({ ...raw, _revision: undefined })) {
      this.notice = 'Se actualizó o revisó el formato del progreso; el archivo original se conserva en backups.';
      fs.copyFileSync(this.file, path.join(this.dir, 'backups', `original-${Date.now()}.json`));
    }
    return data;
  }
  write(data, revision) {
    const tmp = `${this.file}.${process.pid}.tmp`;
    const text = JSON.stringify({ ...data, _revision: revision });
    try {
      const fd = fs.openSync(tmp, 'w');
      try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(tmp, this.file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    this.revision = createHash('sha256').update(text).digest('hex');
  }
  save(raw, expected) {
    this.refresh();
    if (String(expected) !== String(this.revision)) {
      const error = new Error('El progreso cambió en otra ventana'); error.status = 409; throw error;
    }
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
}

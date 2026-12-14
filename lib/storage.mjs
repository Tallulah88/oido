import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { progressText, unpackProgress } from '../public/js/progress-format.js';
import { DEFAULTS, normalizeProgressBackup, PROGRESS_LIMIT } from '../public/js/model.js';

const contentVersion = (content) => createHash('sha256').update(content).digest('hex');

function progressConflict() {
  const error = new Error('El progreso cambió en otra ventana o fuera de Oído');
  error.status = 409;
  return error;
}


const dailyName = /^progress-\d{4}-\d{2}-\d{2}\.json$/;
function readOptional(file) {
  try { return fs.readFileSync(file); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

// Temp and target share a volume. Never truncate another writer's temp or publish a partial backup.
function staged(file, body, publish) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, 'wx');
  try {
    try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    publish(tmp);
  } finally {
    try { fs.unlinkSync(tmp); }
    catch (e) { if (e.code !== 'ENOENT') console.warn('Oído no pudo retirar un temporal de progreso', e.code); }
  }
}

function snapshot(file, bytes) {
  staged(file, bytes, (tmp) => fs.linkSync(tmp, file));
  if (!fs.readFileSync(file).equals(bytes)) throw new Error('No se pudo verificar la copia de progreso.');
}

function preserve(dir, prefix, bytes, ext = '') {
  const target = path.join(dir, prefix + contentVersion(bytes) + ext);
  const existing = readOptional(target);
  if (existing?.equals(bytes)) return '';
  const warning = existing ? ' El nombre de la copia estaba ocupado por otro contenido. Se conservan ambos.' : '';
  // Same bytes under the old timestamp convention, or an earlier collision.
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith(ext)) continue;
    const candidate = path.join(dir, name);
    if (fs.statSync(candidate).size === bytes.length && fs.readFileSync(candidate).equals(bytes)) return warning;
  }
  try { snapshot(existing ? target.slice(0, target.length - ext.length) + '-' + randomUUID() + ext : target, bytes); }
  catch (e) {
    if (e.code !== 'EEXIST' || !fs.readFileSync(target).equals(bytes)) throw e;
  }
  return warning;
}

function inspect(bytes) {
  let raw;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { return { reason: 'JSON dañado' }; }
  try {
    const data = normalizeProgressBackup(raw);
    const counter = Number.isSafeInteger(raw._revision) && raw._revision >= 0 ? raw._revision : 0;
    const { _revision, ...original } = unpackProgress(raw);
    const converted = !isDeepStrictEqual(JSON.parse(JSON.stringify(data)), original);
    return { data, counter, converted };
  } catch (e) {
    if (e.code === 'INVALID_PROGRESS') return { reason: 'estructura incompleta' };
    if (['INVALID_VERSION', 'UNSUPPORTED_VERSION', 'INVALID_ENCODING'].includes(e.code)) return { versionError: e };
    throw e;
  }
}

function checkSize(data) {
  if (Buffer.byteLength(progressText(data)) > PROGRESS_LIMIT) {
    throw Object.assign(new Error('El progreso supera el límite de 4 MB.'), { status: 413 });
  }
}

export class ProgressFiles {
  constructor(dir, { allowReadOnly = false } = {}) {
    this.dir = dir; this.file = path.join(dir, 'progress.json'); this.notice = '';
    this.backups = path.join(dir, 'backups'); this.allowReadOnly = allowReadOnly;
    fs.mkdirSync(this.backups, { recursive: true });
    this.counter = 0; this.revision = '0'; this.blocked = '';
    this.data = this.read();
  }
  fileVersion() {
    const bytes = readOptional(this.file);
    return bytes ? contentVersion(bytes) : '0';
  }
  refresh() {
    if (this.fileVersion() === this.revision) return;
    this.notice = 'El archivo de progreso cambió fuera de Oído. Se volvió a leer.';
    this.data = this.read();
  }
  read() {
    // Do not advance this.revision until inspection, rescue and any publication have succeeded.
    const bytes = readOptional(this.file);
    const revision = bytes ? contentVersion(bytes) : '0';
    const current = bytes ? inspect(bytes) : { reason: 'falta el principal' };
    const block = (reason, error) => {
      if (error && !this.allowReadOnly) throw error;
      this.blocked = error ? 'version' : 'damaged';
      this.notice = reason; this.revision = revision;
      return null;
    };
    if (current.versionError) return block(current.versionError.message, current.versionError);
    if (current.data) {
      if (current.converted) {
        const warning = preserve(this.backups, 'original-', bytes, '.json');
        this.notice = 'Se revisó el formato del progreso. El archivo original se conserva en backups.' + warning;
      }
      this.revision = revision; this.counter = current.counter; this.blocked = '';
      return current.data;
    }
    const names = fs.readdirSync(this.backups);
    const copies = names.filter((name) => dailyName.test(name)).sort().reverse();
    if (!bytes && this.revision === '0' && !this.blocked && !copies.length &&
      !names.some((n) => /^(original-|antes-de-restaurar-)/.test(n)) &&
      !fs.readdirSync(this.dir).some((n) => n.startsWith('progress.json.'))) return null;
    const warning = bytes ? preserve(this.dir, 'progress.json.damaged-', bytes) : '';
    const skipped = [];
    for (const name of copies) {
      const candidate = fs.readFileSync(path.join(this.backups, name));
      const info = inspect(candidate);
      if (info.versionError) return block(`${name}. ${info.versionError.message} Recuperación detenida.`, info.versionError);
      if (!info.data) { skipped.push(`${name} (${info.reason})`); continue; }
      checkSize(info.data);
      this.write(info.data, info.counter, revision);
      this.counter = info.counter; this.blocked = '';
      const details = skipped.length ? ` Se descartaron ${skipped.length} copias, entre ellas ${skipped[0]}.` : '';
      this.notice = `Se recuperó ${name} (${current.reason}).${details}${warning}`;
      return info.data;
    }
    return block(`Progreso protegido (${current.reason}). Sin copia diaria válida. Restaura una copia reconocible para continuar.${warning}`);
  }
  write(data, revision, expected = this.revision) {
    const text = progressText({ ...data, _revision: revision });
    if (Buffer.byteLength(text) > PROGRESS_LIMIT) throw Object.assign(new Error('El progreso con su revisión supera los 4 MB.'), { status: 413 });
    staged(this.file, text, (tmp) => {
      if (this.fileVersion() !== expected) throw progressConflict();
      fs.renameSync(tmp, this.file);
    });
    this.revision = contentVersion(text);
  }
  requireRevision(expected) {
    this.refresh();
    if (String(expected) !== this.revision) throw progressConflict();
  }
  save(raw, expected) {
    this.requireRevision(expected);
    if (this.blocked) throw Object.assign(new Error(this.notice), { status: 409 });
    const data = normalizeProgressBackup(raw);
    checkSize(data);
    const day = new Date().toLocaleDateString('sv-SE');
    const backup = path.join(this.backups, `progress-${day}.json`);
    if (this.revision !== '0' && readOptional(backup) === null) {
      const previous = fs.readFileSync(this.file);
      if (contentVersion(previous) !== this.revision) throw progressConflict();
      snapshot(backup, previous);
    }
    this.write(data, this.counter + 1);
    this.data = data; this.counter++;
    // The new revision already exists. Housekeeping cannot turn that fact into a failed save.
    this.maintenance = '';
    try {
      const all = fs.readdirSync(this.backups).filter((s) => dailyName.test(s)).sort();
      for (const name of all.slice(0, -30)) fs.unlinkSync(path.join(this.backups, name));
    } catch { this.maintenance = 'Historial guardado. No se pudieron rotar las copias diarias.'; }
    return this.revision;
  }
  restore(raw, expected) {
    this.requireRevision(expected);
    const data = normalizeProgressBackup(raw);
    if (this.blocked === 'version') throw Object.assign(new Error(this.notice), { status: 409 });
    const local = this.data?.settings ?? DEFAULTS;
    // Audio paths, gains, physical inputs and their calibration belong to this computer.
    for (const key of ['profiles', 'profile', 'midiIn', 'midiChannel', 'pedalControls', 'strictLatency', 'pianoteqPreset', 'latencyChecks']) {
      data.settings[key] = local[key];
    }
    checkSize(data);
    let backup = null;
    if (this.revision !== '0') {
      const previous = fs.readFileSync(this.file);
      if (contentVersion(previous) !== this.revision) throw progressConflict();
      backup = `antes-de-restaurar-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.json`;
      snapshot(path.join(this.backups, backup), previous);
    }
    this.write(data, this.counter + 1);
    this.data = data; this.counter++; this.notice = ''; this.blocked = '';
    return { data, revision: this.revision, backup };
  }
}

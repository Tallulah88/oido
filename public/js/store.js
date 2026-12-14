import { instanceFetch,identityKey } from './instance.js';
import { progressText } from './progress-format.js';
import { normalizeProgress, normalizeProgressBackup, PROGRESS_LIMIT } from './model.js';

const byteSize = (text) => new TextEncoder().encode(text).length;
const bytesLabel = (size) => `${size.toLocaleString('es')} de ${PROGRESS_LIMIT.toLocaleString('es')} bytes`;
const stable = (value) => JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]])) : v);

function parseCache(text) {
  if (text == null) return null;
  const raw = JSON.parse(text);
  return { ...raw, data: normalizeProgressBackup(raw?.data ?? raw) };
}

async function remoteProgress(instance) {
  const r = await instanceFetch('/api/progress', { signal: AbortSignal.timeout(7000) },instance);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const revision = r.headers.get('ETag')?.replaceAll('"', '');
  if (!revision) throw new Error('Falta la revisión del servidor.');
  const raw = await r.json();
  const blocked = r.headers.get('X-Oido-Recovery') || '';
  const notice = decodeURIComponent(r.headers.get('X-Oido-Notice') || '');
  const data = raw === null ? normalizeProgress({}) : normalizeProgressBackup(raw);
  if (!blocked && raw === null && revision !== '0') throw new Error('El historial está vacío sin autorización de inicio.');
  return { data, revision, blocked, notice };
}

export class ProgressStore {
  constructor(notify = () => {}) {
    this.notify = notify; this.data = null; this.revision = '0'; this.pending = null;
    this.busy = null; this.conflict = false; this.status = '';
  }
  report(message) { this.status = message; this.notify(message); }
  hasOtherDraft(current) {
    if (current == null || current === this.cacheSnapshot) return false;
    try { return !!parseCache(current)?.dirty; }
    catch { return true; }
  }
  cache() {
    if (!this.data || this.blocked || this.invalidCache != null) return false;
    try {
      const current = localStorage.getItem(this.cacheKey);
      if (this.hasOtherDraft(current)) {
        this.draftBlocked = true;
        return false;
      }
      const flags = JSON.stringify({ revision:this.revision, dirty:!!(this.pending || this.inFlight), conflict:this.conflict });
      const value = `{"data":${this.pending ?? progressText(this.data)},${flags.slice(1)}`;
      localStorage.setItem(this.cacheKey, value);
      this.cacheSnapshot = value;
      this.draftBlocked = false;
      return true;
    } catch { this.draftBlocked = false; return false; }
  }
  pendingMessage() {
    if (this.draftBlocked) return 'Otra ventana conserva una copia pendiente. Los cambios de esta ventana no tienen copia local: exporta el progreso en Ajustes antes de cerrarla.';
    return this.draftSaved ? 'La copia local está pendiente de guardar.'
      : 'No hay una copia local actualizada: exporta el progreso en Ajustes antes de cerrar.';
  }
  disconnected(error) {
    this.offline = true;
    this.report(`Servidor desconectado (${error.message}). ${this.pending || this.inFlight ? this.pendingMessage() : 'No hay cambios pendientes en esta ventana.'}`);
  }
  reconnected() {
    if (!this.offline) return;
    this.offline = false;
    if (this.conflict) this.report(`El archivo cambió. ${this.pendingMessage()} Resuelve el conflicto en Ajustes.`);
    else if (!this.pending && !this.inFlight) this.report('');
  }
  async load(instance) {
    if (instance && !identityKey(instance)) throw new Error('No se puede identificar el historial.');
    this.instance = instance;
    this.cacheKey = instance ? 'oido-progress:' + instance.data : 'oido-progress';
    let cached;
    try {
      this.cacheSnapshot = localStorage.getItem(this.cacheKey);
      cached = parseCache(this.cacheSnapshot);
      this.draftSaved = !!cached?.dirty;
    } catch {
      // An unreadable or newer draft must survive even a successful server save.
      this.invalidCache = this.cacheSnapshot;
    }
    if (instance) this.readLegacy();
    try {
      const remote = await remoteProgress(this.instance);
      this.data = remote.data; this.revision = remote.revision; this.blocked = remote.blocked;
      if (remote.notice) this.report(remote.notice);
      if (this.blocked) {
        this.savedDraft = cached?.data;
        this.keepDraft = !!cached?.dirty;
        return;
      }
      if (cached?.dirty) {
        this.data = cached.data;
        this.pending = progressText(this.data);
        this.conflict = !!cached.conflict || String(cached.revision) !== this.revision;
        this.report(this.conflict
          ? 'Hay una copia local sin guardar y el archivo cambió. En Ajustes puedes exportarla y cargar el archivo del servidor.'
          : 'Se recuperó una copia local pendiente de guardar.');
      }
    } catch (e) {
      this.data = cached?.data ?? normalizeProgress({});
      this.revision = cached?.revision ?? '0';
      this.conflict = !!cached?.conflict;
      if (cached?.dirty) this.pending = progressText(this.data);
      this.offline = true;
      this.report(this.conflict
        ? `Servidor no disponible (${e.message}). La copia local sigue en conflicto y protegida. Resuélvelo en Ajustes cuando vuelva el servidor.`
        : `Servidor no disponible (${e.message}). ${this.pending ? 'Se abrió el borrador local. Se reintentará guardar.' : 'No se pudo confirmar el progreso del servidor.'}`);
    }
    if (this.invalidCache != null) this.report('La copia del navegador es ilegible o de otra versión. Se conserva intacta. Puedes exportarla en Ajustes.');
  }
  // The old origin-wide cache did not identify its data directory. Keep it byte-for-byte.
  readLegacy() {
    try {
      this.legacyText = localStorage.getItem('oido-progress');
      const old = parseCache(this.legacyText);
      if (old?.dirty) this.legacy = old;
      else this.legacyText = null;
    } catch { /* An unreadable legacy cache is still available for export. */ }
  }
  legacyCandidate() {
    const old = this.legacy;
    if (!old || old.conflict || this.offline || this.blocked || this.pending || this.conflict || this.inFlight ||
        old.revision == null || String(old.revision) !== this.revision ||
        localStorage.getItem('oido-progress') !== this.legacyText) {
      throw new Error('El borrador anterior o su revisión no coincide. Expórtalo y revisa la copia antes de restaurar.');
    }
    return old.data;
  }
  tooLarge(body) {
    this.rejected = body;
    this.pending ??= body;
    this.inFlight = null;
    this.draftSaved = this.cache();
    this.report(`No se guardó en disco (${bytesLabel(byteSize(body))}, sin contar la revisión). Exporta el progreso en Ajustes. ${this.pendingMessage()}`);
  }
  async recoverReceipt() {
    if (!this.uncertain) return false;
    const remote = await remoteProgress(this.instance);
    if (remote.blocked || stable(remote.data) !== stable(normalizeProgressBackup(JSON.parse(this.uncertain)))) return false;
    this.revision = remote.revision;
    return true;
  }
  save(now = false) {
    if (this.blocked) return;
    this.pending = progressText(this.data);
    if (this.pending !== this.rejected) this.rejected = null;
    if (this.pending === this.rejected || byteSize(this.pending) > PROGRESS_LIMIT) {
      if (!this.inFlight) this.tooLarge(this.pending);
      else this.draftSaved = this.cache();
      return this.busy;
    }
    this.draftSaved = this.cache();
    if (!this.draftSaved || this.offline || this.conflict) this.report(this.pendingMessage());
    clearTimeout(this.timer);
    if (now) return this.flush();
    this.timer = setTimeout(() => this.flush(), 500);
  }
  async flush() {
    if (this.busy || this.restoring || this.blocked || this.conflict || !this.pending || this.pending === this.rejected) return this.busy;
    this.busy = (async () => {
      while (this.pending && !this.conflict) {
        const body = this.pending;
        if (body === this.rejected || byteSize(body) > PROGRESS_LIMIT) { this.tooLarge(body); break; }
        this.pending = null; this.inFlight = body;
        try {
          const r = await instanceFetch('/api/progress', {
            method: 'PUT', body, signal: AbortSignal.timeout(7000), headers: { 'Content-Type': 'application/json', 'If-Match': `"${this.revision}"` },
          },this.instance,true);
          if (r.status === 413) {
            this.tooLarge(body);
            if (this.pending === body) break;
            continue;
          }
          if (r.status === 409) {
            if (await this.recoverReceipt().catch(() => false)) {
              if (this.uncertain !== body) this.pending ??= body;
              this.uncertain = null; this.inFlight = null;
              this.draftSaved = this.cache(); this.report('');
              continue;
            }
            this.conflict = true;
            this.pending ??= body;
            this.inFlight = null;
            this.draftSaved = this.cache();
            this.report(`El archivo cambió en otra ventana o fuera de Oído. ${this.pendingMessage()} En Ajustes puedes exportar esta versión y cargar el archivo del servidor.`);
            break;
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const saved = await r.json();
          this.revision = String(saved.revision ?? this.revision);
          this.inFlight = null;
          this.draftSaved = this.cache();
          this.uncertain = null;
          this.report(saved.notice || (byteSize(body) >= 0.8 * PROGRESS_LIMIT
            ? `Progreso guardado. ${bytesLabel(byteSize(body))}. Exporta una copia en Ajustes.` : ''));
        } catch (e) {
          this.uncertain = body;
          this.pending ??= body;
          this.inFlight = null;
          this.draftSaved = this.cache();
          this.report(`No se pudo guardar en disco (${e.message}). ${this.pendingMessage()} Se reintentará.`);
          break;
        }
      }
    })();
    try { await this.busy; } finally { this.busy = null; }
  }
  async loadServer(snapshot) {
    await this.busy;
    if (this.restoring || this.blocked) throw new Error('No se puede cambiar de historial ahora.');
    if (typeof snapshot!=='string' || JSON.stringify(this.data)!==snapshot) {
      throw new Error('Falta verificar la copia actual o has hecho cambios desde la descarga. Conserva el borrador y vuelve a exportar.');
    }
    const remote = await remoteProgress(this.instance);
    if (remote.blocked) throw new Error(remote.notice);
    if (JSON.stringify(this.data) !== snapshot) throw new Error('Se hicieron nuevos cambios durante la carga. La copia local sigue protegida; vuelve a exportarla.');
    this.data = remote.data; this.revision = remote.revision;
    this.pending = this.rejected = this.uncertain = null; this.conflict = false; clearTimeout(this.timer);
    this.report(remote.notice);
    this.draftSaved = this.cache();
  }
  async restore(raw, expected) {
    await this.busy;
    let cached = null;
    try { cached = localStorage.getItem(this.cacheKey); } catch { /* The server also protects its own revision. */ }
    if (this.blocked === 'version') throw new Error(this.status);
    if (this.restoring) throw new Error('Ya hay una restauración en curso.');
    if (this.hasOtherDraft(cached)) throw new Error('Otra ventana tiene cambios pendientes. Guárdalos desde esa ventana antes de restaurar.');
    if (this.pending || this.conflict) throw new Error('Resuelve primero los cambios pendientes en Ajustes.');
    if (this.revision !== expected) throw new Error('El progreso cambió desde la vista previa. Vuelve a seleccionar la copia.');
    const body = progressText(raw);
    if (new TextEncoder().encode(body).length > PROGRESS_LIMIT) throw new Error('La copia supera el límite de 4 MB de progreso.');
    const current = JSON.stringify(this.data);
    this.restoring = true;
    try {
      const response = await instanceFetch('/api/progress/restore', {
        method: 'POST', body, signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json', 'If-Match': `"${expected}"` },
      },this.instance,true).catch(() => { throw new Error('No se pudo confirmar la restauración. Vuelve a abrir Oído para comprobar qué historial quedó guardado.'); });
      const saved = await response.json();
      if (!response.ok) throw new Error(saved.error || `HTTP ${response.status}`);
      if (this.pending || JSON.stringify(this.data) !== current) {
        this.pending = progressText(this.data);
        this.conflict = true;
        this.draftSaved = this.cache();
        const message = `Se restauró el historial en disco mientras esta ventana tenía cambios nuevos. ${this.pendingMessage()}`;
        this.report(message);
        throw new Error(message);
      }
      this.data = normalizeProgressBackup(saved.data);
      this.revision = saved.revision;
      this.blocked = ''; this.rejected = this.uncertain = null;
      this.offline = false;
      if (!this.keepDraft) this.draftSaved = this.cache();
      this.report('');
      return saved.backup;
    } finally { this.restoring = false; }
  }
}

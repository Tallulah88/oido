import { normalizeProgress, PROGRESS_LIMIT } from './model.js';

export class ProgressStore {
  constructor(notify = () => {}) {
    this.notify = notify; this.data = null; this.revision = '0'; this.pending = null;
    this.busy = null; this.conflict = false; this.status = '';
  }
  report(message) { this.status = message; this.notify(message); }
  hasOtherDraft(current) {
    if (current == null || current === this.cacheSnapshot) return false;
    try { return !!JSON.parse(current)?.dirty; }
    catch { return false; }
  }
  cache() {
    if (!this.data) return false;
    try {
      const current = localStorage.getItem('oido-progress');
      if (this.hasOtherDraft(current)) {
        this.draftBlocked = true;
        return false;
      }
      const value = JSON.stringify({ data: this.data, revision: this.revision, dirty: !!(this.pending || this.inFlight), conflict: this.conflict });
      localStorage.setItem('oido-progress', value);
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
  async load() {
    let cached;
    try {
      this.cacheSnapshot = localStorage.getItem('oido-progress');
      cached = JSON.parse(this.cacheSnapshot);
      this.draftSaved = !!cached?.dirty;
    } catch { /* Invalid cache cannot replace the server file. */ }
    try {
      const r = await fetch('/api/progress', { signal: AbortSignal.timeout(7000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.data = normalizeProgress(await r.json() ?? {});
      this.revision = r.headers.get('ETag')?.replaceAll('"', '') ?? '0';
      const notice = r.headers.get('X-Oido-Notice');
      if (notice) this.report(decodeURIComponent(notice));
      if (cached?.dirty && cached.data) {
        this.data = normalizeProgress(cached.data);
        this.pending = JSON.stringify(this.data);
        this.conflict = !!cached.conflict || String(cached.revision) !== this.revision;
        this.report(this.conflict
          ? 'Hay una copia local sin guardar y el archivo cambió. En Ajustes puedes exportarla y cargar el archivo del servidor; no se sobrescribirá.'
          : 'Se recuperó una copia local pendiente de guardar.');
      }
    } catch (e) {
      this.data = normalizeProgress(cached?.data ?? cached ?? {});
      this.revision = cached?.revision ?? '0';
      this.conflict = !!cached?.conflict;
      if (cached?.dirty) this.pending = JSON.stringify(this.data);
      this.offline = true;
      this.report(this.conflict
        ? `Servidor no disponible (${e.message}). La copia local sigue en conflicto y protegida; resuélvelo en Ajustes cuando vuelva el servidor.`
        : `Servidor no disponible (${e.message}). ${this.pending ? 'Se abrió el borrador local; se reintentará guardar.' : 'No se pudo confirmar el progreso del servidor.'}`);
    }
  }
  save(now = false) {
    this.pending = JSON.stringify(this.data);
    this.draftSaved = this.cache();
    if (!this.draftSaved || this.offline || this.conflict) this.report(this.pendingMessage());
    clearTimeout(this.timer);
    if (now) return this.flush();
    this.timer = setTimeout(() => this.flush(), 500);
  }
  async flush() {
    if (this.busy || this.restoring || this.conflict || !this.pending) return this.busy;
    this.busy = (async () => {
      while (this.pending && !this.conflict) {
        const body = this.pending; this.pending = null; this.inFlight = body;
        try {
          const r = await fetch('/api/progress', {
            method: 'PUT', body, signal: AbortSignal.timeout(7000), headers: { 'Content-Type': 'application/json', 'If-Match': `"${this.revision}"` },
          });
          if (r.status === 409) {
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
          this.report('');
        } catch (e) {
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
  async loadServer() {
    await this.busy;
    const snapshot = JSON.stringify(this.data);
    const r = await fetch('/api/progress', { signal: AbortSignal.timeout(7000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = normalizeProgress(await r.json() ?? {});
    if (JSON.stringify(this.data) !== snapshot) throw new Error('Se hicieron nuevos cambios durante la carga. La copia local sigue protegida; vuelve a exportarla.');
    this.data = data; this.revision = r.headers.get('ETag')?.replaceAll('"', '') ?? '0';
    this.pending = null; this.conflict = false; clearTimeout(this.timer);
    const notice = r.headers.get('X-Oido-Notice');
    this.report(notice ? decodeURIComponent(notice) : '');
    this.draftSaved = this.cache();
  }
  async restore(raw, expected) {
    await this.busy;
    let cached = null;
    try { cached = localStorage.getItem('oido-progress'); } catch { /* The server also protects its own revision. */ }
    if (this.restoring) throw new Error('Ya hay una restauración en curso.');
    if (this.hasOtherDraft(cached)) throw new Error('Otra ventana tiene cambios pendientes. Guárdalos desde esa ventana antes de restaurar.');
    if (this.pending || this.conflict) throw new Error('Resuelve primero los cambios pendientes en Ajustes.');
    if (this.revision !== expected) throw new Error('El progreso cambió desde la vista previa. Vuelve a seleccionar la copia.');
    const body = JSON.stringify(raw);
    if (new TextEncoder().encode(body).length > PROGRESS_LIMIT) throw new Error('La copia supera el límite de 4 MB de progreso.');
    const current = JSON.stringify(this.data);
    this.restoring = true;
    try {
      const response = await fetch('/api/progress/restore', {
        method: 'POST', body, signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json', 'If-Match': `"${expected}"` },
      }).catch(() => { throw new Error('No se pudo confirmar la restauración. Vuelve a abrir Oído para comprobar qué historial quedó guardado.'); });
      const saved = await response.json();
      if (!response.ok) throw new Error(saved.error || `HTTP ${response.status}`);
      if (this.pending || JSON.stringify(this.data) !== current) {
        this.pending = JSON.stringify(this.data);
        this.conflict = true;
        this.draftSaved = this.cache();
        const message = `Se restauró el historial en disco mientras esta ventana tenía cambios nuevos. ${this.pendingMessage()}`;
        this.report(message);
        throw new Error(message);
      }
      this.data = normalizeProgress(saved.data);
      this.revision = saved.revision;
      this.offline = false;
      this.draftSaved = this.cache();
      this.report('');
      return saved.backup;
    } finally { this.restoring = false; }
  }
}

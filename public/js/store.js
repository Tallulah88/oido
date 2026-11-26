import { normalizeProgress } from './model.js';

export class ProgressStore {
  constructor(notify = () => {}) {
    this.notify = notify; this.data = null; this.revision = '0'; this.pending = null;
    this.busy = null; this.conflict = false; this.status = '';
  }
  report(message) { this.status = message; this.notify(message); }
  cache() {
    try { localStorage.setItem('oido-progress', JSON.stringify({ data: this.data, revision: this.revision, dirty: !!(this.pending || this.inFlight), conflict: this.conflict })); }
    catch { this.report('No se pudo guardar una copia en el navegador. Se intentará guardar en el servidor.'); }
  }
  async load() {
    let cached;
    try { cached = JSON.parse(localStorage.getItem('oido-progress')); } catch { /* Invalid cache cannot replace the server file. */ }
    try {
      const r = await fetch('/api/progress');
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
      this.report(this.conflict
        ? `Servidor no disponible (${e.message}). La copia local sigue en conflicto y protegida; resuélvelo en Ajustes cuando vuelva el servidor.`
        : `Servidor no disponible (${e.message}). Progreso local; el guardado se reintentará.`);
    }
  }
  save(now = false) {
    this.pending = JSON.stringify(this.data);
    this.cache();
    clearTimeout(this.timer);
    if (now) return this.flush();
    this.timer = setTimeout(() => this.flush(), 500);
  }
  async flush() {
    if (this.busy || this.conflict || !this.pending) return this.busy;
    this.busy = (async () => {
      while (this.pending && !this.conflict) {
        const body = this.pending; this.pending = null; this.inFlight = body;
        try {
          const r = await fetch('/api/progress', {
            method: 'PUT', body, headers: { 'Content-Type': 'application/json', 'If-Match': `"${this.revision}"` },
          });
          if (r.status === 409) {
            this.conflict = true;
            this.pending ??= body;
            this.inFlight = null;
            this.report('El archivo cambió en otra ventana o fuera de Oído. Esta copia queda protegida: en Ajustes puedes exportarla y cargar el archivo del servidor. No se sobrescribirá.');
            this.cache();
            break;
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const saved = await r.json();
          this.revision = String(saved.revision ?? this.revision);
          this.inFlight = null;
          this.cache();
          this.report('');
        } catch (e) {
          this.pending ??= body;
          this.inFlight = null;
          this.cache();
          this.report(`No se pudo guardar en disco (${e.message}). La copia local está pendiente; se reintentará.`);
          break;
        }
      }
    })();
    try { await this.busy; } finally { this.busy = null; }
  }
  async loadServer() {
    await this.busy;
    const snapshot = JSON.stringify(this.data);
    const r = await fetch('/api/progress');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = normalizeProgress(await r.json() ?? {});
    if (JSON.stringify(this.data) !== snapshot) throw new Error('Se hicieron nuevos cambios durante la carga. La copia local sigue protegida; vuelve a exportarla.');
    this.data = data; this.revision = r.headers.get('ETag')?.replaceAll('"', '') ?? '0';
    this.pending = null; this.conflict = false; clearTimeout(this.timer);
    const notice = r.headers.get('X-Oido-Notice');
    this.report(notice ? decodeURIComponent(notice) : '');
    this.cache();
  }
}

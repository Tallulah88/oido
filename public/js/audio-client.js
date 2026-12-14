import { instanceFetch } from './instance.js';
/** One ID per document (a duplicate tab must never inherit it). No persisted capabilities. */
export class AudioClient {
  constructor(onLoss = () => {}) {
    this.windowId = crypto.randomUUID(); this.key = null; this.revision = 0; this.onLoss = onLoss;
  }
  async post(operation, body, timeout = 5000) {
    const response = await instanceFetch('/api/audio/' + operation, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      signal:AbortSignal.timeout(timeout),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || 'Error al reservar la salida'), {code:data.code});
    return data;
  }
  async acquire() {
    const revision = ++this.revision;
    const key = await this.post('acquire', this.key ?? {windowId:this.windowId}, 15000);
    if (revision !== this.revision) {
      this.beacon(key);
      throw new Error('Cambio de salida cancelado');
    }
    this.key = key; this.renewed = performance.now();
    clearInterval(this.interval);
    this.interval = setInterval(() => this.heartbeat(), 5000);
  }
  headers(key = this.key) {
    return key ? {'X-Oido-Window':key.windowId, 'X-Oido-Generation':key.generation} : {};
  }
  async heartbeat() {
    const key = this.key;
    if (!key || this.renewing === key) return;
    this.renewing = key;
    try {
      await this.post('renew', key, 3500);
      if (this.key === key) this.renewed = performance.now();
    } catch (error) {
      if (this.key === key && (error.code === 'audio_expired' || error.code === 'audio_busy' ||
          performance.now() - this.renewed >= 15000)) {
        this.release(true);
        this.onLoss(error);
      }
    } finally { if (this.renewing === key) this.renewing = null; }
  }
  beacon(key) {
    const body = JSON.stringify(key), url = '/api/audio/release';
    try { if (navigator.sendBeacon?.(url, body)) return; } catch {}
    fetch(url, {method:'POST', body, keepalive:true}).catch(() => {});
  }
  async release(leaving = false) {
    this.revision++;
    clearInterval(this.interval);
    const key = this.key;
    this.key = null;
    if (!key) return;
    if (leaving) return this.beacon(key);
    const reply = await this.post('release', {...key, immediate:true}, 15000);
    if (reply.accepted && reply.lastRelease === 'unconfirmed') throw new Error('Cierre de la salida sin confirmar');
  }
}

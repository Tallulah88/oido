import { randomUUID } from 'node:crypto';

// All ownership changes and actual I/O run inside the server's route queue.
// Renewals and departure notices are synchronous so a slow driver cannot delay them.
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fault = (message, code, status = 409) => Object.assign(new Error(message), {code, status});
export const audioKey = (req) => ({ windowId:req.headers['x-oido-window'], generation:req.headers['x-oido-generation'] });

export class AudioLease {
  constructor(close, {now = () => performance.now(), log = () => {}} = {}) {
    this.now = now; this.log = log; this.close = close; this.owner = null;
  }
  matches(key) {
    return !!this.owner && this.owner.windowId === key?.windowId && this.owner.generation === key?.generation;
  }
  current(key) {
    return this.matches(key) && !this.owner.departing && this.now() < this.owner.until;
  }
  require(key, {allowIdle = false} = {}) {
    if (this.current(key) || (allowIdle && !this.owner && !key?.windowId && !key?.generation)) return;
    if (this.owner && key?.windowId !== this.owner.windowId) {
      throw fault('Otra ventana de Oído está usando la salida. Libérala allí y pulsa Activar sonido aquí.', 'audio_busy');
    }
    throw fault('Esta ventana ya no controla el audio. Pulsa Activar sonido.', 'audio_expired');
  }
  snapshot() {
    return {state:!this.owner ? 'free' : this.owner.departing ? 'releasing' : 'in_use',
      lastRelease:this.lastRelease ?? null};
  }
  async acquire(key) {
    if (!UUID.test(key?.windowId ?? '')) throw fault('Ventana de audio inválida', 'audio_window', 400);
    if (this.owner && (this.owner.departing || this.now() >= this.owner.until)) {
      await this.finish(this.owner.departing ? 'reload' : 'timeout');
    }
    if (this.owner) this.require(key);
    else if (key.generation) this.require(key); // stale renewals cannot restart an idle route
    this.owner = {windowId:key.windowId, generation:randomUUID(), until:this.now() + 20000, departing:false};
    this.log('acquired', this.now());
    return {windowId:key.windowId, generation:this.owner.generation};
  }
  renew(key) {
    this.require(key);
    this.owner.until = this.now() + 20000;
    return {ok:true};
  }
  depart(key, immediate = false) {
    if (!this.matches(key)) return false;
    const now = this.now();
    this.owner.departing = true;
    this.owner.until = Math.min(this.owner.until, now + (immediate ? 0 : 2000));
    this.log(immediate ? 'release' : 'pagehide', now);
    return true;
  }
  due() { return !!this.owner && this.now() >= this.owner.until; }
  async sweep() {
    if (!this.due()) return false;
    return this.finish(this.owner.departing ? 'release' : 'timeout');
  }
  async finish(reason) {
    this.owner = null;
    this.log(reason, this.now());
    try {
      await this.close();
      this.lastRelease = 'closed';
      this.log('closed', this.now());
      return true;
    } catch (error) {
      this.lastRelease = 'unconfirmed';
      this.log('unconfirmed', this.now());
      throw error;
    }
  }
}

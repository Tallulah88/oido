import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { validateEvents, filterMusicalMidi, AUDIO_LIMITS } from '../public/js/midi-events.js';

export function liveEvents(events) {
  validateEvents(events);
  return events.flatMap((e) => e.notes.flatMap((note) => {
    const atMs = Math.min(AUDIO_LIMITS.seconds * 1000 - 1, Math.round(e.t * 1000));
    return [{ atMs, bytes: [0x91, note, Math.max(1, Math.round(20 + 85 * (e.vel ?? 1)))] },
      { atMs: Math.max(atMs + 1, Math.round((e.t + e.dur) * 1000)), bytes: [0x81, note, 0] }];
  })).sort((a, b) => a.atMs - b.atMs || Number((a.bytes[0] & 0xf0) === 0x90) - Number((b.bytes[0] & 0xf0) === 0x90));
}

/** Owns one bounded JSONL worker tree, never a user's musical application. */
export class LiveHost {
  constructor(root, disabled = false, spawnProcess = spawn) {
    this.root = root; this.disabled = disabled;
    this.spawnProcess = spawnProcess; this.epoch = 0;
    this.python = path.join(root, 'tools', 'live-env', 'Scripts', 'python.exe');
    this.state = 'off'; this.reason = ''; this.pending = new Map(); this.sequence = 0;
    this.info = null; this.outputState = 'inactive'; this.proc = null; this.starting = null; this.closing = null;
    this.preset = process.env.OIDO_PIANOTEQ_PRESET || 'Shigeru Kawai SK-EX Warm'; this.dropped = {};
  }
  get available() { return !this.disabled && fs.existsSync(this.python); }
  snapshot() {
    return { state: this.state, available: this.available, reason: this.reason, outputState: this.outputState, configurationId: this.configurationId ?? null,
      preset: this.preset, device: this.info?.config?.device, info: this.info, dropped: this.dropped,
      devices: this.devices, midiPorts: this.midiPorts, nativeMidiAvailable: this.nativeMidiAvailable,
      ownedPid: this.proc?.pid, workerPid: this.proc ? this.workerPid : undefined,
      preferencesUnchanged: this.preferencesUnchanged, instrument: this.instrument };
  }
  invalidate(outputState = 'unconfirmed') {
    this.configurationId = this.configKey = this.info = null;
    this.outputState = outputState;
  }
  fail(error) {
    if (this.info || this.configurationId) this.invalidate();
    this.state = 'unavailable'; this.reason = error.message;
    for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(error); }
    this.pending.clear();
  }
  start() {
    if (this.starting) return this.starting;
    if (this.proc && this.state === 'ready') return Promise.resolve();
    this.starting = this.launch().finally(() => { this.starting = null; });
    return this.starting;
  }
  async launch() {
    await this.close();
    if (!this.available) throw new Error('El entorno de Pianoteq VST no está disponible en esta ejecución');
    const epoch = this.epoch;
    this.state = 'starting'; this.reason = '';
    this.stopRequested = false;
    const proc = this.proc = this.spawnProcess(this.python, ['-u', path.join(this.root, 'tools', 'live-host.py')],
      { cwd: this.root, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.preferencesUnchanged = undefined;
    proc.stdout.setEncoding('utf8');
    this.exited = new Promise((resolve) => proc.once('exit', resolve));
    await new Promise((resolve, reject) => {
      let buffer = '', ready = false;
      const timer = setTimeout(() => { const error = new Error('Pianoteq VST tardó demasiado en prepararse'); this.fail(error); reject(error); }, 60000);
      const startupFailure = (error) => {
        if (this.proc !== proc && ready) return;
        this.fail(error);
        if (!ready) { clearTimeout(timer); reject(error); }
        else if (this.proc === proc && this.state !== 'stopping') this.close().catch((e) => this.fail(e));
      };
      proc.on('error', startupFailure);
      proc.stdin.on('error', startupFailure);
      proc.on('exit', (code) => {
        if (this.proc !== proc) return;
        if (this.stopRequested && ready) { this.proc = null; return; }
        const error = new Error(`El host de piano se cerró (${code ?? 'interrumpido'})`);
        if (ready) this.fail(error);
        else startupFailure(error);
        this.proc = null;
      });
      proc.stdout.on('data', (chunk) => {
        if (this.proc !== proc) return;
        buffer += chunk;
        if (buffer.length > 2e6) { buffer = ''; return startupFailure(new Error('Respuesta del host demasiado grande')); }
        let line;
        while ((line = buffer.indexOf('\n')) >= 0) {
          const text = buffer.slice(0, line); buffer = buffer.slice(line + 1);
          let message;
          try { message = JSON.parse(text); } catch { startupFailure(new Error('Respuesta JSONL inválida del host')); return; }
          if (!message || typeof message !== 'object' || Array.isArray(message)) { startupFailure(new Error('Respuesta JSONL inválida: se esperaba un objeto')); return; }
          if (message.event === 'ready') {
            if (this.epoch !== epoch) return startupFailure(new Error('Preparación del host cancelada'));
            if (message.instrument?.preset !== this.preset ||
              !Number.isInteger(message.instrument?.factoryParametersCompared) || message.instrument.factoryParametersCompared < 200 ||
              !Number.isFinite(message.instrument?.maximumNormalizedFactoryDifference) || message.instrument.maximumNormalizedFactoryDifference < 0 ||
              message.instrument.maximumNormalizedFactoryDifference > 1e-6 ||
              message.midiInputsOpen !== 0 || message.outputStreams !== 0) return startupFailure(new Error('No se pudo verificar el instrumento original'));
            ready = true; clearTimeout(timer); this.state = 'ready'; this.instrument = message.instrument; this.workerPid = message.pid;
            this.devices = message.devices; this.midiPorts = message.midiPorts; this.nativeMidiAvailable = !!message.nativeMidiInput; resolve();
          } else if (message.event === 'fatal') {
            startupFailure(new Error(`No se pudo preparar Pianoteq VST: ${message.detail || message.error}`));
          } else if (message.event === 'guard') {
            this.preferencesUnchanged = message.preferencesUnchanged;
          } else {
            const request = this.pending.get(message.id);
            if (!request) continue;
            clearTimeout(request.timer); this.pending.delete(message.id);
            if (message.ok) request.resolve(message.result);
            else {
              const error = Object.assign(new Error(message.detail || message.error || 'Error del host'),
                { code:message.code, facts:message.facts });
              if (message.code === 'callback_timeout' || message.code === 'inactive' || message.code === 'close_failed') {
                this.invalidate(message.facts?.closed ? 'closed' : 'unconfirmed');
                this.reason = error.message;
                if (message.code === 'close_failed') {
                  this.fail(error);
                  this.close().catch((e) => this.fail(e));
                }
              }
              request.reject(error);
            }
          }
        }
      });
    }).catch(async (error) => { await this.close(); this.fail(error); throw error; });
  }
  request(op, fields = {}) {
    if ((op === 'stop' || op === 'panic') && !this.info?.configured) return Promise.resolve({ inactive:true });
    if (this.closing && op !== 'quit') return Promise.reject(new Error('El host se está cerrando'));
    if (!this.proc || this.proc.exitCode !== null || this.state !== 'ready') return Promise.reject(new Error(this.reason || 'Host de piano no preparado'));
    if (this.pending.size >= 128) return Promise.reject(new Error('Demasiadas peticiones al host de piano'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        const error = Object.assign(new Error(`El host no respondió a ${op}`), {code:'host_timeout'});
        this.invalidate(); this.fail(error); reject(error);
        this.close().catch((e) => this.fail(e));
      }, op === 'configure' ? 15000 : 5000);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ ...fields, id, op }) + '\n', (error) => {
        if (!error) return;
        clearTimeout(timer); this.pending.delete(id); reject(error);
      });
    });
  }
  async configure(fields) {
    await this.start();
    const epoch = this.epoch, key = JSON.stringify(fields);
    try {
      let info = null;
      if (this.configKey === key && this.info?.active) {
        info = await this.request('status');
        if (info.active && !info.callbackError && info.correctionBypassed) {
          await this.request('bypass', { bypass: false });
          info = await this.request('status');
        }
      }
      if (!info?.active || info.callbackError || info.callbackClockPacingOk === false) info = await this.request('configure', fields);
      if (epoch !== this.epoch || !info?.configured || !info.active || info.callbackError || info.callbackClockPacingOk === false) {
        throw new Error('La salida del host no está activa');
      }
      this.info = info; this.configKey = key; this.configurationId = randomUUID();
      this.outputState = 'open'; this.reason = '';
      return this.snapshot();
    } catch (error) {
      // Only a failed enumeration before close_stream can vouch for the previous stream.
      if (epoch === this.epoch && !error.facts?.previousPreserved) {
        this.invalidate();
        this.reason = error.message;
        await this.deactivate();
      }
      throw error;
    }
  }
  /** Called inside the server's route queue; an old slider request can never change a different configuration. */
  async setGain(gain, configurationId) {
    if (!configurationId || configurationId !== this.configurationId || !this.info?.active) return { applied: false };
    await this.request('gain', { gain });
    if (this.configKey) this.configKey = JSON.stringify({ ...JSON.parse(this.configKey), gain });
    return { applied: true };
  }
  /** Temporary A/B bypass of the correction of the current configuration (never stored in its key). */
  async setBypass(bypass, configurationId) {
    if (!configurationId || configurationId !== this.configurationId || !this.info?.active || !this.info.effective?.correction) return { applied: false };
    await this.request('bypass', { bypass });
    this.info = { ...this.info, correctionBypassed: bypass };
    return { applied: true };
  }
  async status() {
    if (this.proc && this.state === 'ready' && this.info?.configured) {
      const id = this.configurationId;
      try {
        const info = await this.request('status');
        if (id !== this.configurationId) return this.snapshot();
        this.info = info;
        if (!this.info?.configured || !this.info.active || this.info.callbackError || this.info.callbackClockPacingOk === false) {
          await this.close(); this.fail(new Error('Se interrumpió la salida o el reloj de Pianoteq VST'));
        }
      } catch (error) {
        if (id === this.configurationId || !this.configurationId) { await this.close(); this.fail(error); }
      }
    }
    return this.snapshot();
  }
  async refreshDevices() {
    await this.start();
    const result = await this.request('devices');
    this.devices = result.devices; this.midiPorts = result.midiPorts;
    return result;
  }
  /** Releases the audio device (another app or engine may need it) but keeps the verified plugin warm. */
  async deactivate() {
    const shouldClose = this.info?.configured || this.outputState === 'unconfirmed';
    this.invalidate(shouldClose ? 'unconfirmed' : this.outputState);
    if (!shouldClose) return;
    if (this.closing) await this.closing;
    if (!this.proc || this.state !== 'ready') {
      if (this.outputState === 'unconfirmed') throw Object.assign(new Error('Cierre de audio sin confirmar'), {code:'close_failed'});
      return;
    }
    try {
      const result = await this.request('close');
      if (!result?.closed || result.configured !== false || result.active !== false) {
        throw Object.assign(new Error('Cierre de audio sin confirmar'), {code:'close_failed'});
      }
      this.outputState = 'closed';
    } catch (error) {
      this.reason = error.message;
      await this.close();
      throw error;
    }
  }
  /** Unsupported controllers (e.g. a piano's CC19) are counted and dropped; they never fail the engine. */
  async midi(bytes) {
    const filtered = filterMusicalMidi(bytes);
    for (const [reason, count] of Object.entries(filtered.dropped)) this.dropped[reason] = (this.dropped[reason] ?? 0) + count;
    const messages = [];
    for (let i = 0; i < filtered.bytes.length;) {
      const length = (filtered.bytes[i] & 0xf0) === 0xd0 ? 2 : 3;
      messages.push(filtered.bytes.slice(i, i + length)); i += length;
    }
    for (let start = 0; start < messages.length; start += 128) await this.request('midi', { messages: messages.slice(start, start + 128) });
    return filtered.dropped;
  }
  close() {
    if (this.closing) return this.closing;
    this.closing = this.shutdown().finally(() => { this.closing = null; });
    return this.closing;
  }
  async shutdown() {
    if (this.info) this.invalidate();
    this.epoch++;
    const proc = this.proc;
    if (!proc) { this.state = 'off'; return; }
    const wasReady = this.state === 'ready';
    this.stopRequested = true;
    this.state = 'stopping';
    if (wasReady) {
      this.state = 'ready';
      try {
        const reply = await this.request('quit');
        if (reply?.closed) this.outputState = 'closed';
      } catch (error) { this.reason = error.message; }
    }
    this.state = 'stopping';
    proc.stdin.end();
    await Promise.race([this.exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    if (proc.exitCode === null && proc.signalCode === null) {
      await new Promise((resolve) => execFile('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'],
        { windowsHide: true }, resolve));
      await Promise.race([this.exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    }
    if (proc.exitCode === null && proc.signalCode === null) {
      const error = new Error('Cierre del proceso de audio sin confirmar');
      this.invalidate(); this.fail(error);
      throw error; // keep ownership until the tracked process actually exits
    }
    this.proc = null; this.state = 'off';
    for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(new Error('Host cerrado')); }
    this.pending.clear();
    if (this.preferencesUnchanged === false) throw new Error('La comprobación de preferencias originales falló; no se sobrescribirán');
  }
}

// Sound output. Interchangeable engines behind the same `play(events)` API, chosen by the active audio profile:
//  • LiveEngine — guarded Pianoteq VST3 hosted natively by the local server (ASIO/WASAPI, correction, gain)
//  • PianoteqEngine — the standalone Pianoteq application driven over MIDI by the local server
//  • SampleEngine — recorded notes via Web Audio (any browser output via setSinkId, optional correction)
//  • MidiOutEngine — sends the notes to a MIDI instrument so they sound from its own engine
// events: [{t: seconds offset, notes: [midi], dur: seconds, vel: 0..1}]
import { schedule, validateEvents } from './midi-events.js';
import { dbToGain } from './audio-profile.js';

/** Samples at 0 dB sit at the same level as the live Pianoteq engine at 0 dB in demanding chords (see PHASE7). */
export const SAMPLE_LEVEL = 0.6;
/** Overload curve: identity up to OVERLOAD_KNEE (−3 dBFS), then a smooth bend that never exceeds full scale. */
export const OVERLOAD_KNEE = 0.7, OVERLOAD_RANGE = 4;
export function overloadCurve(points = 8193) {
  return Float32Array.from({ length: points }, (_, i) => {
    const x = (i / (points - 1) * 2 - 1) * OVERLOAD_RANGE, a = Math.abs(x);
    const y = a <= OVERLOAD_KNEE ? a : OVERLOAD_KNEE + (1 - OVERLOAD_KNEE) * Math.tanh((a - OVERLOAD_KNEE) / (1 - OVERLOAD_KNEE));
    return Math.sign(x) * y;
  });
}

export class SampleEngine {
  constructor(base = 'samples/skex-warm/', onRoutingError = () => {}) {
    this.base = base;
    this.buffers = new Map();
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx.addEventListener('sinkchange', () => {
      if (this.outputDeviceId && this.ctx.sinkId !== this.outputDeviceId) {
        this.pre.gain.value = 0;
        this.stopAll(true);
        onRoutingError(new Error('La salida del navegador cambió; el sonido se ha silenciado para no trasladar su corrección a otro dispositivo.'));
      }
    });
    this.master = this.ctx.createGain();
    this.master.gain.value = SAMPLE_LEVEL;
    // No compressor: dynamics stay intact. The WaveShaper only sees ±1, so the signal is scaled into it and the curve
    // (identity below −3 dBFS) covers ±OVERLOAD_RANGE; only rare overloads are bent smoothly instead of hard-clipped.
    this.pre = this.ctx.createGain();
    this.pre.gain.value = 1 / OVERLOAD_RANGE;
    const overload = this.ctx.createWaveShaper();
    overload.curve = overloadCurve();
    this.master.connect(this.pre).connect(overload).connect(this.ctx.destination);
    this.conv = null; this.correction = '';
    this.voices = new Set();
    this.tails = new Set();
    this.loaded = 0; this.total = 0;
  }

  /**
   * Room/speaker correction: stereo impulse response (L→L, R→R) inserted after the gain, before the overload curve.
   * Unnormalized, exactly as designed (e.g. a REW minimum-phase filter), like the live engine's exact convolution.
   */
  async setCorrection(url) {
    if ((url || '') === this.correction) return;
    let conv = null;
    if (url) {
      const buf = await this.ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
      conv = this.ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = buf;
    }
    this.master.disconnect();
    this.conv?.disconnect(); this.wet?.disconnect(); this.dry?.disconnect();
    this.wet = this.dry = null;
    if (conv) {
      // Parallel dry path, silent unless the correction is bypassed for an A/B comparison.
      this.wet = this.ctx.createGain(); this.dry = this.ctx.createGain(); this.dry.gain.value = 0;
      this.master.connect(conv).connect(this.wet).connect(this.pre);
      this.master.connect(this.dry).connect(this.pre);
    } else this.master.connect(this.pre);
    this.conv = conv; this.correction = url || '';
  }

  /** A/B: crossfade (≈10 ms) between the corrected and the uncorrected sound, without touching the routing. */
  setBypass(bypass) {
    if (!this.conv) return { applied: false };
    const t = this.ctx.currentTime;
    this.wet.gain.setTargetAtTime(bypass ? 0 : 1, t, 0.004);
    this.dry.gain.setTargetAtTime(bypass ? 1 : 0, t, 0.004);
    return { applied: true };
  }

  /** Route to a specific audio output (deviceId from enumerateDevices); '' = system default. */
  async setSink(id) {
    if (!this.ctx.setSinkId && id) throw new Error('Este navegador no permite elegir una salida de audio');
    if ((this.ctx.sinkId || '') === (id || '')) return;
    await this.ctx.setSinkId(id || '');
  }

  /** A route transition stays muted until its sink, correction and exact initial gain are all ready. */
  async configureOutput({ deviceId = '', correction = '', gainDb }) {
    this.pre.gain.value = 0;
    this.stopAll(true);
    for (const v of this.tails) {
      v.src.disconnect(); v.g.disconnect();
      try { v.src.stop(); } catch (e) { if (e.name !== 'InvalidStateError') throw e; }
    }
    this.tails.clear();
    await this.setCorrection(''); // discard the previous convolution's tail before changing the physical output
    this.outputDeviceId = deviceId;
    await this.setSink(deviceId);
    await this.setCorrection(correction);
    this._gainDb = gainDb;
    this.master.gain.cancelScheduledValues(this.ctx.currentTime);
    this.master.gain.setValueAtTime(SAMPLE_LEVEL * dbToGain(gainDb), this.ctx.currentTime);
    this.pre.gain.value = 1 / OVERLOAD_RANGE;
  }

  /** Load all samples; notes in `priority` first. onProgress(loaded,total). */
  async load(priority = [], onProgress = () => {}) {
    const res = await fetch(this.base + 'manifest.json');
    const info = res.ok ? await res.json() : null;
    if (res.status === 404 || info?.missing) {
      // Fresh public checkout: the Pianoteq-rendered library is not redistributed.
      this.synthetic = true;
      this.manifest = { low: 21, high: 108 };
      this.total = this.loaded = 88;
      onProgress(this.loaded, this.total);
      return;
    }
    if (!res.ok) throw new Error(`No se pudo leer el índice de muestras (HTTP ${res.status})`);
    const m = info;
    this.manifest = m;
    const all = [];
    for (let n = m.low; n <= m.high; n++) all.push(n);
    const order = [...new Set([...priority.filter((n) => n >= m.low && n <= m.high), ...all])];
    this.total = order.length;
    const one = async (n) => {
      if (this.buffers.has(n)) return;
      const r = await fetch(`${this.base}${n}.${m.format}`);
      if (!r.ok) throw new Error(`Falta la muestra ${n} (HTTP ${r.status})`);
      const data = await r.arrayBuffer();
      this.buffers.set(n, await this.ctx.decodeAudioData(data));
      onProgress(++this.loaded, this.total);
    };
    // limited parallelism keeps the first (priority) notes ready quickly
    const queue = [...order];
    await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await one(queue.shift()); }));
  }

  get ready() { return this.loaded === this.total && this.total > 0; }
  /** Profile output gain in dB (smoothed, so a moving slider never clicks). */
  get gainDb() { return this._gainDb ?? 0; }
  set gainDb(db) { this._gainDb = db; this.master.gain.setTargetAtTime(SAMPLE_LEVEL * dbToGain(db), this.ctx.currentTime, 0.02); }
  async resume() { if (this.ctx.state !== 'running') await this.ctx.resume(); }
  async suspend() { if (this.ctx.state === 'running') await this.ctx.suspend(); }

  async play(events) {
    validateEvents(events);
    const epoch = this.epoch ?? 0;
    await this.resume();
    if (epoch !== (this.epoch ?? 0)) return { endsIn: 0, cancelled: true };
    for (const n of new Set(events.flatMap((e) => e.notes))) {
      if (!this.buffers.has(n) && this.synthetic) this._synth(n);
      if (!this.buffers.has(n)) throw new Error(`La nota ${n} todavía no está cargada`);
    }
    const t0 = this.ctx.currentTime + 0.03;
    let end = 0;
    for (const e of [...events].sort((a, b) => a.t - b.t)) {
      for (const n of e.notes) this._voice(n, t0 + e.t, e.dur, (e.vel ?? 1) * (e.notes.length > 1 ? 0.7 : 1));
      end = Math.max(end, e.t + e.dur);
    }
    return { endsIn: end + 0.03, startAt: t0, targetLead: 0.03 };
  }

  _voice(n, when, dur, vel, live = false) {
    const buf = this.buffers.get(n) ?? (this.synthetic ? this._synth(n) : null);
    if (!buf) throw new Error(`La nota ${n} todavía no está cargada`);
    // Polyphony is simultaneous sound, not every note scheduled for the rest of the song.
    // Steal at the new onset, never now: stopping future sources here silenced long songs.
    const sounding = [...this.voices].filter((v) => v.when <= when && v.end > when);
    if (sounding.length >= 96) this._release(sounding[0], when);
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.value = vel * vel; // perceptual-ish velocity curve
    src.connect(g).connect(this.master);
    src.start(when);
    const off = Math.min(when + dur, when + buf.duration - 0.05);
    g.gain.setTargetAtTime(0, off, 0.07); // damper: ~0.3 s release
    src.stop(off + 0.6);
    const v = { src, g, live, when, end: off }; this.voices.add(v);
    src.onended = () => { this.voices.delete(v); this.tails.delete(v); src.disconnect(); g.disconnect(); };
    return v;
  }

  /** Basic additive piano-like tone, generated once per note when no sample library exists. */
  _synth(n) {
    const rate = this.ctx.sampleRate, f0 = 440 * 2 ** ((n - 69) / 12);
    const len = Math.round(rate * 4), buf = this.ctx.createBuffer(1, len, rate), out = buf.getChannelData(0);
    const base = 0.9 + 3.5 * Math.max(0, (108 - n) / 87);
    let peak = 0;
    for (let k = 1; k <= 10; k++) {
      const f = f0 * k * Math.sqrt(1 + 0.0004 * k * k);
      if (k > 1 && f > rate * 0.45) break;
      const amp = 1 / k ** 1.4, w = 2 * Math.PI * f / rate, tau = base / (1 + 0.6 * (k - 1)) * rate;
      for (let i = 0; i < len; i++) out[i] += amp * Math.sin(w * i) * Math.exp(-i / tau);
    }
    const attack = Math.round(rate * 0.004);
    for (let i = 0; i < len; i++) { if (i < attack) out[i] *= i / attack; peak = Math.max(peak, Math.abs(out[i])); }
    for (let i = 0; i < len; i++) out[i] *= 0.5 / (peak || 1);
    this.buffers.set(n, buf);
    return buf;
  }

  _release(voice, at = this.ctx.currentTime) {
    if (!voice) return;
    const now = Math.max(at, this.ctx.currentTime);
    voice.g.gain.cancelScheduledValues(now);
    voice.g.gain.setTargetAtTime(0, now, 0.03);
    this.voices.delete(voice);
    this.tails.add(voice);
    try { voice.src.stop(now + 0.2); } catch (e) { if (e.name !== 'InvalidStateError') throw e; }
  }
  stopAll(all = true) {
    this.epoch = (this.epoch ?? 0) + 1;
    const now = this.ctx.currentTime;
    for (const voice of this.voices) if (all || !voice.live) this._release(voice);
    if (all) { this.held?.clear(); this.sustained?.clear(); this.sustain?.clear(); this.sostenuto?.clear(); this.keysDown?.clear(); this.soft?.clear(); }
  }

  /** Live MIDI from the piano (monitoring): note on/off with velocity + damper pedal. */
  live([st, n, v]) {
    const type = st & 0xf0;
    const channel = st & 15, key = channel * 128 + n;
    this.held ??= new Map(); this.sustained ??= new Set(); this.keysDown ??= new Set();
    this.sustain ??= new Map(); this.sostenuto ??= new Map(); this.soft ??= new Map();
    const release = (k) => { this._release(this.held.get(k)); this.held.delete(k); this.sustained.delete(k); };
    const releasePedals = () => {
      for (const k of this.sustained) if (Math.floor(k / 128) === channel && !this.keysDown.has(k) &&
          !this.sustain.get(channel) && !this.sostenuto.get(channel)?.has(k)) release(k);
    };
    if (type === 0x90 && v > 0) {
      this.resume().catch((e) => console.error('Cannot resume audio', e));
      release(key);
      const voice = this._voice(n, this.ctx.currentTime, 60, v / 127 * (this.soft.get(channel) ? 0.8 : 1), true);
      this.held.set(key, voice); this.keysDown.add(key);
    } else if (type === 0x80 || type === 0x90) {
      this.keysDown.delete(key);
      if (this.sustain.get(channel) || this.sostenuto.get(channel)?.has(key)) this.sustained.add(key);
      else release(key);
    } else if (type === 0xb0 && n === 64) {
      this.sustain.set(channel, v >= 64); releasePedals();
    } else if (type === 0xb0 && n === 66) {
      if (v >= 64 && !this.sostenuto.has(channel)) this.sostenuto.set(channel, new Set([...this.keysDown].filter((k) => Math.floor(k / 128) === channel)));
      if (v < 64) this.sostenuto.delete(channel);
      releasePedals();
    } else if (type === 0xb0 && n === 67) {
      this.soft.set(channel, v >= 64);
    } else if (type === 0xb0 && [120, 121, 123].includes(n)) this.stopAll();
  }

  /** Seconds from now until audio scheduled "now" is actually heard (for timing). */
  get outputLatency() { return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0); }
}

export class PianoteqEngine {
  constructor(onError = () => {}, base = '/api/pianoteq') { this.base = base; this.state = 'off'; this.info = {}; this.queue = Promise.resolve(); this.onError = onError; }
  request(url, body, timeout = 4000) {
    const call = this.queue.then(async () => {
      const r = await fetch(url, { method: 'POST', body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(timeout) });
      if (!r.ok) { const j = await r.json(); throw new Error(j.error || `HTTP ${r.status}`); }
      return r.json();
    });
    this.queue = call.catch((e) => { this.state = 'unavailable'; this.info = { ...this.info, state: 'unavailable', reason: e.message }; this.onError(e); });
    return call;
  }
  async refresh() {
    const previous = this.info;
    let info;
    try {
      const r = await fetch(this.base + '/status', { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      info = await r.json();
    } catch (e) { info = { state: 'unavailable', reason: `servidor no disponible (${e.message})` }; }
    if (previous !== this.info) return this.info; // a newer configure/close won while this GET was in flight
    this.info = info;
    this.state = this.info.state;
    return this.info;
  }
  get ready() { return this.state === 'ready'; }
  /** preset: {name, bank} or null for the default; undefined keeps the server's current wish. */
  async activate(preset) {
    this.info = await this.request(this.base + '/activate', preset === undefined ? undefined : { preset }, 60000);
    this.state = this.info.state;
  }
  /** The licensed catalogue of the running standalone application (only licensed presets are offered). */
  async presets() {
    const r = await fetch(this.base + '/presets', { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  /** Load a preset; the reply reports the effective one (verified by name and bank, or the recovered previous/default). */
  async setPreset(preset) {
    this.info = await this.request(this.base + '/preset', preset, 30000);
    this.state = this.info.state;
    return this.info;
  }
  async deactivate() {
    if (this.state === 'off') return;
    await this.request(this.base + '/close');
    this.info = { ...this.info, state: 'off' };
    this.state = 'off';
  }
  set gainDb(_) {} // the standalone application keeps its own volume (its preferences are never modified)
  async resume() {}
  get outputLatency() { return 0; } // Unknown end-to-end latency; do not invent a 6 ms measurement.
  async play(events) {
    await this.request(this.base + '/play', { events, stop: true });
    return { endsIn: Math.max(0, ...events.map((e) => e.t + e.dur)) };
  }
  stopAll(all = true) { if (all) this._pending = []; return this.request(`${this.base}/stop${all ? '?all' : ''}`); }
  retry() { return fetch(this.base + '/retry', { method: 'POST' }); }
  /** Forward live MIDI from the piano. Messages are batched while a request is in flight so order is preserved. */
  live(bytes) {
    if (this._midiBlocked) return;
    (this._pending ??= []).push(...bytes);
    if (this._pending.length > 4095 * 16) {
      this._midiBlocked = true; this._pending = [];
      this.onError(new Error('La cola MIDI se saturó; se detendrá el sonido para evitar notas atascadas'));
      this.stopAll(true).catch(() => {}).finally(() => { this._midiBlocked = false; });
      return;
    }
    if (this._busy) return;
    const flush = () => {
      if (!this._pending.length) { this._busy = false; return; }
      const b = this._pending.splice(0, 4095); // Whole three-byte messages within the server's 4096-byte limit.
      this._busy = true;
      this.request(this.base + '/midi', { bytes: b }).catch(() => { this._pending = []; }).finally(flush);
    };
    flush();
  }
}

export class LiveEngine extends PianoteqEngine {
  constructor(onError) { super(onError, '/api/live'); }
  async play(events) {
    const result = await this.request(this.base + '/play', { events });
    const endsIn = Math.max(0, ...events.map((event) => event.t + event.dur));
    return { endsIn, targetLead: 0,
      ...(Number.isInteger(result.acceptedAtAudioFrame) && Number.isFinite(result.rate)
        ? { startFrame: result.acceptedAtAudioFrame, sampleRate: result.rate } : {}) };
  }
  pausePlayback() { return this.request(this.base + '/pause'); }
  resumePlayback() { return this.request(this.base + '/resume'); }
  async configure(fields) {
    this.info = await this.request(this.base + '/configure', fields, 65000);
    this.state = this.info.state;
  }
  /** Silently opens each plausible driver for this profile's device and reports the lowest stable declared latency. */
  async detect(hints, profile) {
    const result = await this.request(this.base + '/detect', { hints, profile }, 90000);
    this.info = { ...this.info, state: 'off', configurationId: null };
    this.state = 'off';
    return result;
  }
  /** Changes the output gain of the running stream (one-block ramp in the host; no reopening, no click). */
  setGain(gainDb) { return this.request(this.base + '/gain', { gainDb, configurationId: this.info.configurationId }); }
  /** A/B comparison: plays the instrument without its correction (one-block crossfade in the host, no reopening). */
  setBypass(bypass) { return this.request(this.base + '/bypass', { bypass, configurationId: this.info.configurationId }); }
  async devices() {
    const r = await fetch(this.base + '/devices', { signal: AbortSignal.timeout(65000) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  /** The host reads the instrument itself (lower latency than relaying through the browser). */
  get nativeMidi() { return !!this.info?.info?.midiInput?.open?.length; }
  async deactivate() {
    this._pending = [];
    await this.request(this.base + '/close');
    this.info = { ...this.info, state: 'off', configurationId: null };
    this.state = 'off';
  }
}

export class MidiOutEngine {
  constructor(output) { this.output = output; this.on = new Set(); this.screen = new Set(); }
  get ready() { return !!this.output && this.output.state === 'connected'; }
  set gainDb(_) {} // the instrument's own volume control applies
  async resume() {}
  get outputLatency() { return 0; }
  play(events) {
    if (!this.ready) throw new Error('El piano dejó de estar disponible por MIDI');
    let end = 0;
    const t0 = performance.now() + 30;
    for (const { ms, bytes } of schedule(events)) {
      this.output.send(bytes, t0 + ms);
      for (let i = 0; i < bytes.length; i += 3) if (bytes[i] === 0x91) this.on.add(bytes[i + 1]);
      end = Math.max(end, ms / 1000);
    }
    return { endsIn: end + 0.03, targetLead: 0.03 };
  }
  live(bytes) {
    if (!this.ready) return;
    this.output.send(bytes);
    if (bytes[0] === 0x9f) this.screen.add(bytes[1]);
    else this.screen.delete(bytes[1]);
  }
  stopAll(all = true) {
    if (!this.ready) { this.on.clear(); this.screen.clear(); return; }
    this.output.clear();
    for (const n of this.on) this.output.send([0x81, n, 0]);
    this.output.send([0xb1, 64, 0, 0xb1, 120, 0]);
    this.on.clear();
    if (all) {
      for (const n of this.screen) this.output.send([0x8f, n, 0]);
      this.screen.clear();
    }
  }
}

// Sound output. Interchangeable engines behind the same `play(events)` API:
//  • PianoteqEngine — live headless Pianoteq through the local server (default, headphones/PC)
//  • SampleEngine — Pianoteq-rendered samples via Web Audio; fallback, and the piano-speaker mode
//    (setSinkId to the Clavinova's USB audio + room-correction convolution)
//  • MidiOutEngine — sends the notes to the Clavinova so they sound from the piano's own engine
// events: [{t: seconds offset, notes: [midi], dur: seconds, vel: 0..1}]

export class SampleEngine {
  constructor(base = 'samples/skex-warm/') {
    this.base = base;
    this.buffers = new Map();
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.8;
    // gentle limiter so 4-note chords never clip
    const lim = this.ctx.createDynamicsCompressor();
    lim.threshold.value = -6; lim.knee.value = 6; lim.ratio.value = 8; lim.attack.value = 0.003; lim.release.value = 0.15;
    this.lim = lim;
    this.master.connect(lim).connect(this.ctx.destination);
    this.conv = null; this.correction = '';
    this.voices = new Set();
    this.loaded = 0; this.total = 0;
  }

  /**
   * Room/speaker correction: stereo impulse response (L→L, R→R) inserted between master and limiter.
   * Used for the Clavinova's own speakers (REW-designed minimum-phase IR, unity gain as in the user's Cantabile chain).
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
    this.conv?.disconnect();
    if (conv) this.master.connect(conv).connect(this.lim); else this.master.connect(this.lim);
    this.conv = conv; this.correction = url || '';
  }

  /** Route to a specific audio output (deviceId from enumerateDevices); '' = system default. */
  async setSink(id) {
    if (!this.ctx.setSinkId || (this.ctx.sinkId || '') === (id || '')) return;
    await this.ctx.setSinkId(id || '');
  }

  /** Load all samples; notes in `priority` first. onProgress(loaded,total). */
  async load(priority = [], onProgress = () => {}) {
    const m = await (await fetch(this.base + 'manifest.json')).json();
    this.manifest = m;
    const all = [];
    for (let n = m.low; n <= m.high; n++) all.push(n);
    const order = [...new Set([...priority.filter((n) => n >= m.low && n <= m.high), ...all])];
    this.total = order.length;
    const one = async (n) => {
      const data = await (await fetch(`${this.base}${n}.${m.format}`)).arrayBuffer();
      this.buffers.set(n, await this.ctx.decodeAudioData(data));
      onProgress(++this.loaded, this.total);
    };
    // limited parallelism keeps the first (priority) notes ready quickly
    const queue = [...order];
    await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await one(queue.shift()); }));
  }

  get ready() { return this.loaded === this.total && this.total > 0; }
  set volume(v) { this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); }
  async resume() { if (this.ctx.state !== 'running') await this.ctx.resume(); }

  play(events) {
    this.resume();
    const t0 = this.ctx.currentTime + 0.03;
    let end = 0;
    for (const e of events) {
      for (const n of e.notes) this._voice(n, t0 + e.t, e.dur, (e.vel ?? 1) * (e.notes.length > 1 ? 0.7 : 1));
      end = Math.max(end, e.t + e.dur);
    }
    return { endsIn: end, startAt: t0 };
  }

  _voice(n, when, dur, vel) {
    const buf = this.buffers.get(n);
    if (!buf) return;
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.value = vel * vel; // perceptual-ish velocity curve
    src.connect(g).connect(this.master);
    src.start(when);
    const off = Math.min(when + dur, when + buf.duration - 0.05);
    g.gain.setTargetAtTime(0, off, 0.07); // damper: ~0.3 s release
    src.stop(off + 0.6);
    const v = { src, g }; this.voices.add(v);
    src.onended = () => { this.voices.delete(v); g.disconnect(); };
    return v;
  }

  stopAll() {
    const now = this.ctx.currentTime;
    for (const { src, g } of this.voices) { g.gain.cancelScheduledValues(now); g.gain.setTargetAtTime(0, now, 0.03); try { src.stop(now + 0.2); } catch {} }
  }

  /** Live MIDI from the piano (monitoring): note on/off with velocity + damper pedal. */
  live([st, n, v]) {
    const type = st & 0xf0;
    this.held ??= new Map(); this.sustained ??= new Set();
    const release = (voice) => { if (!voice) return; const t = this.ctx.currentTime; voice.g.gain.cancelScheduledValues(t); voice.g.gain.setTargetAtTime(0, t, 0.07); try { voice.src.stop(t + 0.6); } catch {} };
    if (type === 0x90 && v > 0) {
      this.resume();
      release(this.held.get(n));
      const voice = this._voice(n, this.ctx.currentTime, 60, Math.min(1, 0.25 + v / 127));
      this.held.set(n, voice); this.sustained.delete(n);
    } else if (type === 0x80 || type === 0x90) {
      if (this.sustain) this.sustained.add(n); else { release(this.held.get(n)); this.held.delete(n); }
    } else if (type === 0xb0 && n === 64) {
      this.sustain = v >= 64;
      if (!this.sustain) { for (const k of this.sustained) { release(this.held.get(k)); this.held.delete(k); } this.sustained.clear(); }
    }
  }

  /** Seconds from now until audio scheduled "now" is actually heard (for timing). */
  get outputLatency() { return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0); }
}

export class PianoteqEngine {
  constructor() { this.state = 'off'; this.info = {}; }
  async refresh() {
    try { this.info = await (await fetch('/api/pianoteq/status')).json(); } catch { this.info = { state: 'unavailable', reason: 'servidor no disponible' }; }
    this.state = this.info.state;
    return this.info;
  }
  get ready() { return this.state === 'ready'; }
  set volume(_) {}
  async resume() {}
  get outputLatency() { return 0.006; }
  play(events) {
    fetch('/api/pianoteq/play', { method: 'POST', body: JSON.stringify({ events, stop: true }) })
      .then((r) => { if (!r.ok) this.state = 'unavailable'; }).catch(() => { this.state = 'unavailable'; });
    return { endsIn: Math.max(0, ...events.map((e) => e.t + e.dur)) };
  }
  stopAll() { fetch('/api/pianoteq/stop', { method: 'POST' }).catch(() => {}); }
  retry() { return fetch('/api/pianoteq/retry', { method: 'POST' }); }
  /** Forward live MIDI from the piano. Messages are batched while a request is in flight so order is preserved. */
  live(bytes) {
    (this._pending ??= []).push(...bytes);
    if (this._busy) return;
    const flush = () => {
      if (!this._pending.length) { this._busy = false; return; }
      const b = this._pending; this._pending = [];
      this._busy = true;
      fetch('/api/pianoteq/midi', { method: 'POST', body: JSON.stringify({ bytes: b }) }).catch(() => {}).finally(flush);
    };
    flush();
  }
}

export class MidiOutEngine {
  constructor(output) { this.output = output; this.timers = []; this.on = new Set(); }
  get ready() { return !!this.output && this.output.state === 'connected'; }
  set volume(_) {}
  async resume() {}
  get outputLatency() { return 0; }
  play(events) {
    let end = 0;
    const at = (sec, fn) => this.timers.push(setTimeout(fn, 30 + sec * 1000));
    for (const e of events) {
      const vel = Math.max(1, Math.min(127, Math.round(25 + 75 * (e.vel ?? 1))));
      for (const n of e.notes) {
        at(e.t, () => { this.output.send([0x90, n, vel]); this.on.add(n); });
        at(e.t + e.dur, () => { this.output.send([0x80, n, 64]); this.on.delete(n); });
      }
      end = Math.max(end, e.t + e.dur);
    }
    return { endsIn: end };
  }
  stopAll() {
    this.timers.forEach(clearTimeout); this.timers = [];
    for (const n of this.on) this.output.send([0x80, n, 64]);
    this.on.clear();
  }
}

// One selected Web MIDI piano. Keep the physical channel voices for monitoring,
// but present one key and one pedal to the student, even in a layered sound.
const normalizedName = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g,' ');
// Raw input and voice identifiers are emitted only for messages from MIDI ports.

export class Midi extends EventTarget {
  constructor() {
    super();
    this.access = null;
    this.status = 'init'; // init | unsupported | denied | nodevice | connected
    this.inputs = []; this.outputs = []; this.available = []; this.preferred = '';
    this.pedals = new Map(); this.held = new Map(); this.keys = new Map();
    this.preferredChannel = 0; this.generation = 0; this.issue = '';
    this.diagnostics = { messages: 0, attacks: 0, releases: 0, pedals: 0, lastEvents: [] };
  }

  async init() {
    if (!navigator.requestMIDIAccess) return this._set('unsupported');
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
    } catch (e) {
      console.warn('MIDI access denied', e);
      return this._set('denied');
    }
    this.access.onstatechange = () => this._scan();
    this._scan();
  }

  _scan() {
    const connected = [...this.access.inputs.values()].filter((i) => i.state === 'connected');
    const physical = connected.filter((i) => !VIRTUAL.test(i.name));
    const pinned = this.preferred ? physical.filter((i) => normalizedName(i.name) === normalizedName(this.preferred)) : [];
    const existing = physical.find((i) => i === this.inputs[0]);
    const choices = this.preferred ? pinned : existing ? [existing] : physical;
    const ins = choices.length === 1 ? choices : [];
    this.issue = choices.length > 1 ? 'ambiguous' : this.preferred && !ins.length ? 'missing' : '';
    this.available = physical.map((i) => i.name);
    if (this.inputs.length && this.inputs[0] !== ins[0]) this._disconnect();
    this.inputs = ins;
    const generation = this.generation;
    for (const i of ins) i.onmidimessage = (m) => {
      if (this.generation === generation && this.inputs[0] === i) this._msg(m, i);
    };
    this.outputs = [...this.access.outputs.values()].filter((o) => o.state === 'connected' && !/wavetable/i.test(o.name));
    this._set(ins.length ? 'connected' : 'nodevice');
  }

  _disconnect() {
    this.generation++;
    const inputs = this.inputs.map((i) => i.id);
    for (const i of this.inputs) i.onmidimessage = null;
    this.inputs = [];
    for (const [note, k] of this.keys) this._emit('noteoff', { note, source:'midi', voice:k.voice });
    this.held.clear(); this.keys.clear(); this.pedals.clear();
    this._emit('disconnect', {inputs});
  }

  _up(key) {
    const note = this.held.get(key);
    if (!this.held.delete(key)) return;
    const k = this.keys.get(note);
    if (k && --k.count === 0) {
      this.keys.delete(note);
      this._emit('noteoff', { note, source:'midi', voice:k.voice });
    }
  }

  _pedal(key, cc, down, reset = false) {
    if (down === this.pedals.has(key)) return;
    const another = [...this.pedals].some(([k, number]) => k !== key && number === cc);
    if (down) this.pedals.set(key,cc); else this.pedals.delete(key);
    if (!another) this._emit('pedal', { cc, down, reset });
  }

  _set(s) {
    this.status = s;
    this.dispatchEvent(new CustomEvent('status', { detail: { status: s, inputs: this.inputs.map((i) => i.name), outputs: this.outputs.map((o) => o.name) } }));
  }

  _msg({ data, timeStamp }, input) {
    const [st, d1, d2] = data;
    if (data.length !== 3 || ![st, d1, d2].every(Number.isInteger) || st < 0x80 || st > 0xef || d1 > 127 || d2 > 127 || d1 < 0 || d2 < 0) return;
    const type = st & 0xf0;
    if ([0x80, 0x90, 0xb0].includes(type)) {
      const d = this.diagnostics;
      d.messages++;
      if (type === 0x90 && d2 > 0) d.attacks++;
      else if (type === 0x80 || type === 0x90) d.releases++;
      else if ([64, 66, 67].includes(d1)) d.pedals++;
      d.lastEvents.push({ input: input.name, bytes: [st, d1, d2], receivedAt: Math.round(timeStamp) });
      d.lastEvents = d.lastEvents.slice(-20);
    }
    if (this.preferredChannel && (st & 15)+1 !== this.preferredChannel) return;
    const prefix = `${input.id}:${st & 15}:`, key = prefix + d1;
    if (type === 0x80 || type === 0x90 || type === 0xb0) this._emit('raw', { data: [st, d1, d2], source: 'midi', input: input.id });
    if (type === 0x90 && d2 > 0) {
      if (this.held.has(key)) return;
      this.held.set(key, d1);
      const old = this.keys.get(d1);
      if (old) { old.count++; return; }
      const voice = `piano:${this.generation}:${d1}`;
      this.keys.set(d1,{ voice, count:1 });
      this._emit('noteon', {note:d1,vel:d2,time:timeStamp,source:'midi',voice});
    } else if (type === 0x80 || type === 0x90) {
      this._up(key);
    } else if (type === 0xb0 && [120,121,123].includes(d1)) {
      if (d1 !== 121) for (const voice of this.held.keys()) if (voice.startsWith(prefix)) this._up(voice);
      if (d1 !== 123) for (const cc of [64,66,67]) this._pedal(prefix+cc, cc, false, true);
    } else if (type === 0xb0 && [64, 66, 67].includes(d1)) {
      this._pedal(key, d1, d2 >= 64);
    }
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /** Inject a note from the on-screen / computer keyboard (or tests). */
  simulate(type, detail) { this._emit(type, { time: performance.now(), source: 'screen', ...detail }); }

  findOutput(name) {
    const input = this.inputs[0];
    const wanted = normalizedName(name ?? input?.name);
    if (!input || !wanted || normalizedName(input.name) !== wanted) return;
    const outputs = this.outputs.filter((o) => normalizedName(o.name) === wanted);
    if (outputs.length === 1) return outputs[0];
  }
  prefer(name, channel = 0) {
    if (this.preferredChannel !== channel && this.inputs.length) this._disconnect();
    this.preferredChannel = channel;
    this.preferred = name || '';
    if (this.access) this._scan();
  }
  get deviceName() { return this.inputs[0]?.name ?? ''; }
  /** Available for diagnostics only. A MIDI name does not select an audio endpoint. */
  get hints() { const i = this.inputs[0]; return i ? [i.name, i.manufacturer].filter(Boolean) : []; }
}
const VIRTUAL = /loop|virtual|oido|through|wavetable|microsoft gs/i;

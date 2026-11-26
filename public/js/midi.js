// MIDI input/output manager (Web MIDI). Listens to every input; handles hot-plug (piano auto power-off).
// Raw input and voice identifiers are emitted only for messages from MIDI ports.

export class Midi extends EventTarget {
  constructor() {
    super();
    this.access = null;
    this.status = 'init'; // init | unsupported | denied | nodevice | connected
    this.inputs = []; this.outputs = [];
    this.pedals = new Map(); this.held = new Map();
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
    const pianos = connected.filter((i) => /clavinova|yamaha|digital piano/i.test(i.name));
    const ins = pianos.length ? pianos : connected.filter((i) => !/loop|virtual|oido/i.test(i.name)).slice(0, 1);
    const lost = this.inputs.filter((i) => !ins.some((j) => j.id === i.id));
    for (const i of lost) {
      i.onmidimessage = null;
      for (const [key, note] of this.held) if (key.startsWith(`${i.id}:`)) {
        this._emit('noteoff', { note, source: 'midi', voice: key }); this.held.delete(key);
      }
      for (const key of this.pedals.keys()) if (key.startsWith(`${i.id}:`)) this.pedals.delete(key);
    }
    if (lost.length) this._emit('disconnect', { inputs: lost.map((i) => i.id) });
    for (const i of ins) i.onmidimessage = (m) => this._msg(m, i);
    this.inputs = ins;
    this.outputs = [...this.access.outputs.values()].filter((o) => o.state === 'connected' && !/wavetable/i.test(o.name));
    this._set(ins.length ? 'connected' : 'nodevice');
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
    const key = `${input.id}:${st & 15}:${d1}`;
    if (type === 0x80 || type === 0x90 || type === 0xb0) this._emit('raw', { data: [st, d1, d2], source: 'midi', input: input.id });
    if (type === 0x90 && d2 > 0) {
      if (!this.held.has(key)) this._emit('noteon', { note: d1, vel: d2, time: timeStamp, source: 'midi', voice: key });
      this.held.set(key, d1);
    } else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
      if (this.held.delete(key)) this._emit('noteoff', { note: d1, source: 'midi', voice: key });
    } else if (type === 0xb0 && (d1 === 120 || d1 === 123)) {
      for (const [voice, note] of this.held) if (voice.startsWith(`${input.id}:${st & 15}:`)) {
        this.held.delete(voice); this._emit('noteoff', { note, source: 'midi', voice });
      }
    } else if (type === 0xb0 && [64, 66, 67].includes(d1)) {
      const down = d2 >= 64;
      if (down !== !!this.pedals.get(key)) { this.pedals.set(key, down); this._emit('pedal', { cc: d1, down }); }
    }
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /** Inject a note from the on-screen / computer keyboard (or tests). */
  simulate(type, detail) { this._emit(type, { time: performance.now(), source: 'screen', ...detail }); }

  findOutput(name) { return this.outputs.find((o) => o.name === name) ?? this.outputs.find((o) => /clavinova|yamaha|digital piano/i.test(o.name)); }
  get deviceName() { return this.inputs[0]?.name?.replace(/-\d+$/, '').replace(/\s+\d+$/, '') ?? ''; }
}

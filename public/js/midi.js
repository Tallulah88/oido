// MIDI input/output manager (Web MIDI). Listens to every input; handles hot-plug (piano auto power-off).
// Emits: 'status', 'noteon' {note, vel, time}, 'noteoff' {note}, 'pedal' {cc, down}, 'raw' {data} (notes + CCs, for monitoring)

export class Midi extends EventTarget {
  constructor() {
    super();
    this.access = null;
    this.status = 'init'; // init | unsupported | denied | nodevice | connected
    this.inputs = []; this.outputs = [];
    this.pedals = {};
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
    const ins = [...this.access.inputs.values()].filter((i) => i.state === 'connected');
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
    const type = st & 0xf0;
    if (type === 0x80 || type === 0x90 || type === 0xb0) this._emit('raw', { data: [st, d1, d2], source: 'midi' });
    if (type === 0x90 && d2 > 0) this._emit('noteon', { note: d1, vel: d2, time: timeStamp, source: 'midi' });
    else if (type === 0x80 || (type === 0x90 && d2 === 0)) this._emit('noteoff', { note: d1, source: 'midi' });
    else if (type === 0xb0 && [64, 66, 67].includes(d1)) {
      const down = d2 >= 64;
      if (down !== !!this.pedals[d1]) { this.pedals[d1] = down; this._emit('pedal', { cc: d1, down }); }
    }
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  /** Inject a note from the on-screen / computer keyboard (or tests). */
  simulate(type, detail) { this._emit(type, { time: performance.now(), source: 'screen', ...detail }); }

  findOutput(name) { return this.outputs.find((o) => o.name === name) ?? this.outputs.find((o) => /clavinova|yamaha|digital piano/i.test(o.name)) ?? this.outputs[0]; }
  get deviceName() { return this.inputs[0]?.name?.replace(/-\d+$/, '').replace(/\s+\d+$/, '') ?? ''; }
}

// A short onset window for exercises that ask for one key at a time, never for played scores or chords.
// Classify by MIDI event times. Timers only close the final group, including when a batch arrived late.
export const LINE_WINDOW_MS = 20;
export class LineInput {
  constructor({ delay = (fn, ms) => setTimeout(fn, ms), clear = (timer) => clearTimeout(timer) } = {}) {
    this.delay = delay; this.clear = clear;
  }
  cancel() {
    this.clear(this.timer); this.group = null;
  }
  release(note) {
    if (this.group?.note === note) this.group.released = true;
  }
  flush() {
    const group = this.group;
    if (!group) return;
    this.cancel();
    group.resolve({ note:group.note, time:group.time, ambiguous:group.ambiguous });
  }
  press(note, time, resolve) {
    const g = this.group;
    if (g && (time - g.time > LINE_WINDOW_MS || (g.note === note && g.released && !g.ambiguous))) this.flush();
    if (this.group) {
      if (this.group.note !== note || !Number.isFinite(time) || time < this.group.time) this.group.ambiguous = true;
      return;
    }
    const group = this.group = { note, time, resolve, ambiguous:!Number.isFinite(time), released:false };
    this.timer = this.delay(() => { if (group === this.group) this.flush(); }, LINE_WINDOW_MS + 1);
  }
}

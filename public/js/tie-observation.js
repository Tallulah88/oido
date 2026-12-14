// Observations belong to one physical onset, not to each written head. A cursor can advance without an attack.
export class TieObservation {
  constructor(chains) {
    this.byRef = new Map();
    this.byId = new Map(chains.map((chain) => [chain.id, chain]));
    for (const chain of chains) for (const part of chain.segments) this.byRef.set(part.ref, chain.id);
    this.positions = new Map();
    this.held = new Map();
  }
  start(id) {
    if (this.byId.has(id)) this.held.set(id, 'sounding');
  }
  release(midi, pedal) {
    for (const [id,state] of this.held) {
      if (state === 'sounding' && this.byId.get(id).midi === midi) this.held.set(id, pedal ? 'pedal' : 'released');
    }
  }
  liftPedal() {
    for (const [id,state] of this.held) if (state === 'pedal') this.held.set(id, 'released');
  }
  clear() { this.held.clear(); }
  advance(ref, position) {
    this.positions.set(ref, position);
    return this.state(ref);
  }
  state(ref) {
    const position = this.positions.get(ref);
    if (!position || position === 'future') return 'pending';
    const signal = this.held.get(this.byRef.get(ref));
    if (position === 'past' || !signal) return 'neutral';
    return signal;
  }
}

/** Best eligible written source, allowing a slightly early onset. Prefer another demand to alleging a reattack. */
export function tiedOnset(take, midi, beat) {
  const close = (point) => Math.abs(point - beat) < 0.3;
  const near = take.tieChains.filter((c) => c.midi === midi && close(c.startBeat));
  const nearest = near.sort((a,b) => Math.abs(a.startBeat - beat) - Math.abs(b.startBeat - beat))[0];
  const independent = take.compiled.perf.some((p) => {
    if (close(p.beat) && (p.notes.includes(midi) || p.optional?.includes(midi))) {
      if (!nearest || p.beat !== nearest.startBeat) return true;
      for (const [si,ei] of [...p.refs, ...(p.optionalBeforeRefs ?? [])]) {
        const notes = take.compiled.staves[si].events[ei].notes;
        if (notes.some((n) => n.midi === midi && !n.tieIn && !n.tieOut)) return true;
      }
    }
    return [...(p.before ?? []), ...(p.after ?? [])].some((q) =>
      close(q.beat) && q.notes.includes(midi) && q.beat !== nearest?.startBeat);
  });
  const starts = nearest && !independent ? near.filter((c) => c.startBeat === nearest.startBeat && !take.observation.held.has(c.id)) : [];
  return { starts, independent };
}

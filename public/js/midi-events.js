export const panic = () => Array.from({ length: 16 }, (_, ch) => [
  0xb0 | ch, 64, 0, 0xb0 | ch, 66, 0, 0xb0 | ch, 67, 0, 0xb0 | ch, 120, 0,
]).flat();

export function validateMidi(bytes) {
  if (!Array.isArray(bytes) || bytes.length > 4096 || bytes.length % 3 ||
      bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) throw new Error('MIDI inválido');
  for (let i = 0; i < bytes.length; i += 3) {
    if (![0x80, 0x90, 0xb0].includes(bytes[i] & 0xf0) || bytes[i + 1] > 127 || bytes[i + 2] > 127) throw new Error('Mensaje MIDI no admitido');
  }
  return bytes;
}
export function validateEvents(events) {
  if (!Array.isArray(events) || events.length > 512) throw new Error('Guion de audio inválido');
  let count = 0;
  for (const e of events) {
    if (!e || !Number.isFinite(e.t) || e.t < 0 || !Number.isFinite(e.dur) || e.dur <= 0 || e.t + e.dur > 300 ||
        !Array.isArray(e.notes) || !e.notes.length || e.notes.length > 32 ||
        e.notes.some((n) => !Number.isInteger(n) || n < 0 || n > 127) ||
        (e.vel !== undefined && (!Number.isFinite(e.vel) || e.vel < 0 || e.vel > 1))) throw new Error('Nota o duración inválida');
    count += e.notes.length;
  }
  if (count > 2048) throw new Error('Demasiadas notas');
  return events;
}
/** Reference counts prevent the first release cutting off a later overlapping note of the same pitch. */
export function schedule(events, channel = 1) {
  validateEvents(events);
  const points = [];
  for (const e of events) for (const n of e.notes) {
    const start = Math.round(e.t * 1000);
    points.push({ ms: start, n, on: true, vel: Math.max(1, Math.round(20 + 85 * (e.vel ?? 1))) });
    points.push({ ms: Math.max(start + 1, Math.round((e.t + e.dur) * 1000)), n, on: false });
  }
  points.sort((a, b) => a.ms - b.ms || Number(a.on) - Number(b.on));
  const counts = new Map(), groups = new Map();
  for (const p of points) {
    const count = counts.get(p.n) ?? 0;
    counts.set(p.n, count + (p.on ? 1 : -1));
    if (!p.on && count > 1) continue;
    const bytes = p.on ? [0x90 | channel, p.n, p.vel] : [0x80 | channel, p.n, 0];
    if (!groups.has(p.ms)) groups.set(p.ms, []);
    groups.get(p.ms).push(...bytes);
  }
  return [...groups].map(([ms, bytes]) => ({ ms, bytes }));
}

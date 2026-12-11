export const panic = () => Array.from({ length: 16 }, (_, ch) => [
  0xb0 | ch, 64, 0, 0xb0 | ch, 66, 0, 0xb0 | ch, 67, 0, 0xb0 | ch, 120, 0,
]).flat();

/** Controllers that reach an instrument. CC88 is the high-resolution velocity prefix
 * (Clavinovas and other pianos send it with notes); everything else is dropped, never fatal. */
export const MUSICAL_CC = Object.freeze([64, 66, 67, 88, 120, 123]);
const messageLength = (status) => ((status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 2 : 3);

/** Structural validation: a flat list of complete channel-voice messages. */
export function parseMidi(bytes) {
  if (!Array.isArray(bytes) || !bytes.length || bytes.length > 4096 ||
      bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) throw new Error('MIDI inválido');
  const messages = [];
  for (let i = 0; i < bytes.length;) {
    const status = bytes[i];
    if (status < 0x80 || status > 0xef) throw new Error('Mensaje MIDI no admitido');
    const length = messageLength(status), message = bytes.slice(i, i + length);
    if (message.length !== length || message.slice(1).some((b) => b > 127)) throw new Error('Mensaje MIDI incompleto');
    messages.push(message); i += length;
  }
  return messages;
}
export function validateMidi(bytes) { parseMidi(bytes); return bytes; }
/** Null when an instrument may receive it, otherwise a short reason for counters. */
export function midiDropReason(message) {
  const kind = message[0] & 0xf0;
  if (kind === 0xb0) return MUSICAL_CC.includes(message[1]) ? null : `cc${message[1]}`;
  if (kind === 0xc0) return 'program';
  return null;
}
export function filterMusicalMidi(bytes) {
  const kept = [], dropped = {};
  for (const message of parseMidi(bytes)) {
    const reason = midiDropReason(message);
    if (reason) dropped[reason] = (dropped[reason] ?? 0) + 1;
    else kept.push(...message);
  }
  return { bytes: kept, dropped };
}
export const AUDIO_LIMITS = Object.freeze({ events: 16384, notes: 32768, seconds: 7200 });
export function validateEvents(events) {
  if (!Array.isArray(events)) throw new Error('El guion de audio no es una lista de eventos');
  if (events.length > AUDIO_LIMITS.events) throw new Error(`La reproducción supera ${AUDIO_LIMITS.events} eventos; elige una sección más corta`);
  let count = 0;
  for (const [i, e] of events.entries()) {
    if (!e || !Number.isFinite(e.t) || e.t < 0 || !Number.isFinite(e.dur) || e.dur <= 0 ||
        !Array.isArray(e.notes) || !e.notes.length || e.notes.length > 32 ||
        e.notes.some((n) => !Number.isInteger(n) || n < 0 || n > 127) ||
        (e.vel !== undefined && (!Number.isFinite(e.vel) || e.vel < 0 || e.vel > 1))) throw new Error(`Nota o duración inválida en el evento de audio ${i + 1}`);
    if (e.t + e.dur > AUDIO_LIMITS.seconds) throw new Error('La reproducción supera dos horas; elige una sección más corta');
    count += e.notes.length;
  }
  if (count > AUDIO_LIMITS.notes) throw new Error(`La reproducción supera ${AUDIO_LIMITS.notes} notas; elige una sección más corta`);
  return events;
}
/** Remaining audio after a pause; active notes resume with only their unplayed duration. */
export function remainingEvents(events, elapsed) {
  validateEvents(events);
  if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('La posición de pausa no es válida');
  return events.flatMap((event) => {
    const end = event.t + event.dur;
    if (end <= elapsed + 1e-9) return [];
    const start = Math.max(event.t, elapsed);
    return [{ ...event, t: Math.max(0, event.t - elapsed), dur: end - start }];
  });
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

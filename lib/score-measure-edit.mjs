import { parseToken } from '../public/js/score.js';

const values = { 4: 'w', 2: 'h', 1: 'q', .5: 'e', .25: 's', .125: 't' };
const pitch = ({ step, alter, octave }) => `${step}${({ '-1': 'b', 1: '#', 2: 'x' })[alter] ?? ''}${octave}`;
const written = ({ step, alter, octave }) => ({ step, alter, octave });

export function readMeasureSequence(text, expectedBeats) {
  const events = [];
  let at = 0;
  for (const token of text.trim().match(/\[[^\]]*\]\S*|\S+/g) ?? []) {
    if (token === '{treble}' || token === '{bass}') {
      events.push({ at, clef: token.slice(1, -1) });
      continue;
    }
    const f = parseToken(token);
    if (f.spacer || f.notes.some((n) => n.tieOut)) throw new Error('No se admiten espacios gráficos ni ligaduras nuevas.');
    const ticks = Math.round(f.dur * 48);
    events.push({ at, ticks, value: values[f.base], dotted: f.dotted, triplet: f.tuplet === 3,
      notes: f.notes.map((n) => ({ ...written(n), ...(n.finger && { finger: n.finger }) })),
      ...(f.fermata && { fermata: true }), ...(f.arpeggio && { arpeggio: f.arpeggio }),
      ...(f.ornament && { ornament: { kind: f.ornament.kind, pitch: written(f.ornament.note) } }),
      ...(f.articulation && { articulation: f.articulation }) });
    at += ticks;
  }
  if (Math.abs(at / 48 - expectedBeats) > 1e-8) throw new Error(`dura ${Number((at / 48).toFixed(4))} negras; debe durar ${expectedBeats}.`);
  return events;
}

export function measureEditorVoices(repair) {
  if (!repair?.operation) return repair?.voices;
  return Object.fromEntries(repair.operation.sequences.map(({ staff, voice, events }) => [`${staff}:${voice}`, events.map((e) => {
    if (e.clef) return `{${e.clef}}`;
    const notes = e.notes.map(pitch);
    return (notes.length > 1 ? `[${notes.join(' ')}]` : notes[0] ?? 'r') +
      e.value + (e.triplet ? '3' : '') + (e.dotted ? '.' : '') +
      (e.notes[0]?.finger ? '/' + e.notes.map((n) => n.finger).join('') : '') + (e.fermata ? '^' : '') +
      (e.arpeggio ? '!' + (e.arpeggio === 'plain' ? '' : e.arpeggio) : '') +
      (e.ornament ? '@' + e.ornament.kind + pitch(e.ornament.pitch) : '') +
      (e.articulation ? '%' + e.articulation : '');
  }).join(' ')]));
}

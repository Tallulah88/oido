import { isDeepStrictEqual } from 'node:util';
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
      ...(f.tuplet === 2 && { duplet: true }),
      notes: f.notes.map((n) => ({ ...written(n), ...(n.finger && { finger: n.finger }) })),
      ...(f.fermata && { fermata: true }), ...(f.arpeggio && { arpeggio: f.arpeggio }),
      ...(f.ornament && { ornament: { kind: f.ornament.kind, pitch: written(f.ornament.note) } }),
      ...(f.articulation && { articulation: f.articulation }) });
    at += ticks;
  }
  if (expectedBeats !== undefined && Math.abs(at / 48 - expectedBeats) > 1e-8) {
    throw new Error(`dura ${Number((at / 48).toFixed(4))} negras; debe durar ${expectedBeats}.`);
  }
  return events;
}

export const figureLanes = ['rh', 'rh2', 'lh', 'lh2'];
export const voiceBars = (voice) => voice.trim().replace(/\|\s*$/, '').split('|').map((bar) => bar.trim());
export const measureBinding = (report, index) => {
  const doc = report?.review_document, measure = report?.measures?.[index];
  return doc?.sha256 && measure?.id ? { sha256: doc.sha256, part: doc.part, id: measure.id } : undefined;
};

function sequenceLane(measure, op) {
  return figureLanes.find((key) => {
    const owner = measure?.practice_lanes?.[key];
    return owner?.staff === op.staff && owner.voice === op.voice && !owner.reason;
  });
}

export function documentFigureEdits(draft, report, operations = []) {
  const result = [];
  for (const op of operations) {
    const measure = report?.measures?.[op.index], lane = sequenceLane(measure, op);
    const target = measureBinding(report, op.index);
    const bar = measure?.oido - (draft.pickup ? 0 : 1);
    if (op.kind !== 'replace-voice-sequence' || op.version !== 1 || op.ticksPerQuarter !== 48 ||
      !target || !isDeepStrictEqual(target, op.target) || !lane || !draft[lane] ||
      !Number.isInteger(bar) || bar < 0 || !Array.isArray(op.events)) continue;
    const text = voiceBars(draft[lane])[bar];
    if (!text) continue;
    let original;
    try { original = readMeasureSequence(text); }
    catch { continue; } // Spacers and ties need their own source-aware operations.
    const onlyMarks = ({ notes, ticks, value, dotted, ...marks }) =>
      notes?.length ? { ...marks, at: undefined, notes: notes.map(({ finger }) => ({ finger })) }
        : { ...marks, notes, ticks, value, dotted };
    if (original.length !== op.events.length ||
      original.some((event, i) => !isDeepStrictEqual(onlyMarks(event), onlyMarks(op.events[i])))) continue;
    let ordinal = 0;
    const changes = [];
    const timing = ({ at, ticks, value, dotted }) => ({ at, ticks, value, dotted });
    const sourcePitch = (note) => ({ step: note.step, octave: Number(note.octave), alter: Number(note.alter ?? 0) });
    const samePitch = (a, b) => isDeepStrictEqual(written(a), written(b));
    const changed = (event, revised) => event.notes?.length && (!isDeepStrictEqual(timing(event), timing(revised)) ||
      event.notes.some((note, n) => !samePitch(note, revised.notes[n])));
    for (const [i, event] of original.entries()) {
      if (event.clef) continue;
      const source = measure.figure_sources?.[lane]?.[ordinal++];
      const updated = op.events[i];
      if (!changed(event, updated)) continue;
      const changesTiming = !isDeepStrictEqual(timing(event), timing(updated));
      let before = event.notes[0], after = updated.notes[0], note = measure.notes?.[source];
      if (event.notes.length > 1) {
        if (changesTiming || !Array.isArray(source) || source.length !== event.notes.length) break;
        const removed = event.notes.filter((original) => !updated.notes.some((revised) => samePitch(original, revised)));
        const added = updated.notes.filter((revised) => !event.notes.some((original) => samePitch(original, revised)));
        if (removed.length !== 1 || added.length !== 1 || removed[0].finger !== added[0].finger) break;
        [before] = removed;
        [after] = added;
        const members = source.map((member) => measure.notes?.[member]);
        if (members.some((member) => !member?.id) ||
          event.notes.some((original) => members.filter((member) => samePitch(original, sourcePitch(member))).length !== 1)) break;
        note = members.find((member) => samePitch(before, sourcePitch(member)));
      }
      const at = note?.attack_exact, duration = note?.duration_exact;
      if (!note?.id || !at?.[1] || !duration?.[1] || note.grace || (event.notes.length === 1 && note.chord) ||
        note.tie_next || note.tie_previous || Number(note.staff) !== op.staff || note.voice !== op.voice ||
        at[0] * 48 !== event.at * at[1] || duration[0] * 48 !== event.ticks * duration[1] ||
        !samePitch(sourcePitch(note), before)) break;
      if (changesTiming && (event.triplet || event.duplet)) break;
      changes.push({ id: note.id, before: written(before), after: written(after),
        ...(changesTiming && { timing: { before: timing(event), after: timing(updated) } }) });
    }
    const count = original.filter((event, i) => changed(event, op.events[i])).length;
    if (count && count === changes.length) result.push({ target, changes });
  }
  return result;
}

export function captureFigureEdits(draft, report, edits) {
  const overrides = {}, operations = [];
  const measures = new Map((report?.measures ?? []).map((m, index) => [m.oido, [m, index]]));
  for (const lane of figureLanes) {
    const value = edits[lane];
    if (typeof value !== 'string' || typeof draft[lane] !== 'string') continue;
    const original = voiceBars(draft[lane]), revised = voiceBars(value);
    if (revised.length !== original.length) {
      overrides[lane] = value;
      continue;
    }
    const fallback = original.slice();
    for (const [bar, text] of revised.entries()) {
      if (text === original[bar]) continue;
      const [measure, index] = measures.get(bar + (draft.pickup ? 0 : 1)) ?? [];
      const target = measureBinding(report, index), owner = measure?.practice_lanes?.[lane];
      // A split chord lane and an invented voice cannot be addressed as full written voices.
      if (!target || !owner?.voice || owner.reason || Object.values(measure.practice_lanes)
        .some((part) => part.reason && part.staff === owner.staff && part.voice === owner.voice) ||
        original[bar].includes('~') || measure.notes?.some((n) => n.tie_next || n.tie_previous)) {
        fallback[bar] = text;
        continue;
      }
      let events;
      try {
        events = readMeasureSequence(text);
      } catch {
        // The caller still validates projection-only edits as part of the entire song.
        fallback[bar] = text;
        continue;
      }
      if (!events.length || (lane.endsWith('2') && events.some((event) => event.clef))) {
        fallback[bar] = text;
        continue;
      }
      operations.push({ kind: 'replace-voice-sequence', version: 1, ticksPerQuarter: 48,
        target, index, staff: owner.staff, voice: owner.voice, events });
    }
    if (fallback.some((text, bar) => text !== original[bar])) overrides[lane] = fallback.join(' | ');
  }
  return { overrides, operations };
}

export function projectFigureEdits(draft, report, operations = [], overrides = {}) {
  const overlay = {};
  for (const op of operations) {
    const target = measureBinding(report, op.index), measure = report?.measures?.[op.index];
    const lane = sequenceLane(measure, op);
    const index = measure?.oido - (draft.pickup ? 0 : 1);
    if (op.kind !== 'replace-voice-sequence' || op.version !== 1 || op.ticksPerQuarter !== 48 ||
      !lane || !draft[lane] || !Number.isInteger(index) || index < 0 ||
      JSON.stringify(target) !== JSON.stringify(op.target)) throw new Error('La corrección de figuras pertenece a otra lectura.');
    const bars = overlay[lane] ??= voiceBars(overrides[lane] ?? draft[lane]);
    if (index >= bars.length) throw new Error('La corrección apunta a un compás que no está disponible.');
    bars[index] = measureEditorVoices({ operation: { sequences: [op] } })[`${op.staff}:${op.voice}`];
  }
  return Object.fromEntries(Object.entries(overlay).map(([lane, bars]) => [lane, bars.join(' | ')]));
}

export function measureEditorVoices(repair) {
  if (!repair?.operation) return repair?.voices;
  if (!repair.operation.sequences) return undefined;
  return Object.fromEntries(repair.operation.sequences.map(({ staff, voice, events }) => [`${staff}:${voice}`, events.map((e) => {
    if (e.clef) return `{${e.clef}}`;
    const notes = e.notes.map(pitch);
    return (notes.length > 1 ? `[${notes.join(' ')}]` : notes[0] ?? 'r') +
      e.value + (e.duplet ? '2' : e.triplet ? '3' : '') + (e.dotted ? '.' : '') +
      (e.notes[0]?.finger ? '/' + e.notes.map((n) => n.finger).join('') : '') + (e.fermata ? '^' : '') +
      (e.arpeggio ? '!' + (e.arpeggio === 'plain' ? '' : e.arpeggio) : '') +
      (e.ornament ? '@' + e.ornament.kind + pitch(e.ornament.pitch) : '') +
      (e.articulation ? '%' + e.articulation : '');
  }).join(' ')]));
}

// Oído — song audit: everything about a song file that is worth knowing but is not an error.
// Shared by the import screen, the server and the portable validator of the AI transcription kit, so all three say the
// same thing. A song that passes validateSong is technically compatible; the audit helps judge musical fidelity, which
// no validator can guarantee.
import { validateSong, songPiece, SONG_FORMAT, SONG_LEVELS } from './songs.js';
import { compilePiece, keyAlter, keyName, barTime, barNo, hasForm, performanceOrder, markFreeEnding } from './score.js';

/** Every top-level field Oído reads. Anything else is reported (and ignored), never silently trusted. */
export const SONG_FIELDS = ['id', 'format', 'title', 'composer', 'arranger', 'source', 'notes', 'level', 'key', 'time', 'bpm', 'pickup',
  'openingTempoText', 'rh', 'lh', 'rh2', 'lh2', 'rhClef', 'lhClef', 'chords', 'practiceGrouping', 'changes', 'tempoChanges', 'partialBars',
  'repeats', 'markers', 'jumps', 'dynamics', 'crossStaffTies', 'slurs', 'wedges', 'pedal', 'jointArpeggios', 'swing', 'freeEnding',
  'tempoDirections', 'expression', 'sections'];
/** Fields that only format 2 and later accept (tokens have their own list in score.js). */
export const FORMAT2_FIELDS = ['markers', 'jumps', 'pedal', 'jointArpeggios', 'swing'];

const HAND = { right: 'MD', left: 'MI' };

/** JSON text → value, or an error that says where (line and column) the text stops being JSON. */
export function parseSongText(text) {
  let clean = String(text ?? '').replace(/^\uFEFF/, '');
  // AI chats often wrap the file in a Markdown code block; the fences are not part of the music.
  const fenced = /^\s*```[a-zA-Z]*\s*\n([\s\S]*?)\n\s*```\s*$/.exec(clean);
  if (fenced) clean = fenced[1];
  try { return { raw: JSON.parse(clean), ...(fenced ? { notice: 'Se han quitado las marcas ``` de bloque de código que rodeaban el JSON.' } : {}) }; } catch {
    const { at, why } = jsonErrorAt(clean);
    const before = clean.slice(0, at).split('\n');
    const line = before.length, column = before.at(-1).length + 1;
    const near = clean.slice(Math.max(0, at - 25), at + 15).replace(/\s+/g, ' ');
    return { error: { message: `El archivo no es JSON válido (línea ${line}, columna ${column}): ${why}. Cerca de: «${near}»`, line, column } };
  }
}

// A small JSON scanner, only used to point at the first error (JSON.parse messages differ between engines).
function jsonErrorAt(s) {
  let i = 0;
  const fail = (why) => { throw { at: i, why }; };
  const ws = () => { while (/[\s]/.test(s[i] ?? '')) i++; };
  const str = () => {
    i++;
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\\') i++;
      else if (s[i] < ' ') fail('salto de línea o carácter de control dentro de un texto');
      i++;
    }
    if (s[i] !== '"') fail('texto sin comillas de cierre');
    i++;
  };
  const value = () => {
    ws();
    const ch = s[i];
    if (ch === '{') {
      i++; ws();
      if (s[i] === '}') { i++; return; }
      for (;;) {
        ws(); if (s[i] !== '"') fail('se esperaba el nombre de un campo entre comillas dobles'); str(); ws();
        if (s[i] !== ':') fail('faltan los dos puntos después del nombre del campo'); i++; value(); ws();
        if (s[i] === ',') { i++; ws(); if (s[i] === '}') fail('sobra una coma antes de «}»'); continue; }
        if (s[i] === '}') { i++; return; }
        fail('falta una coma o «}»');
      }
    }
    if (ch === '[') {
      i++; ws();
      if (s[i] === ']') { i++; return; }
      for (;;) {
        value(); ws();
        if (s[i] === ',') { i++; ws(); if (s[i] === ']') fail('sobra una coma antes de «]»'); continue; }
        if (s[i] === ']') { i++; return; }
        fail('falta una coma o «]»');
      }
    }
    if (ch === '"') return str();
    const lit = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(s.slice(i));
    if (!lit) fail(ch === "'" ? 'los textos van entre comillas dobles, no simples' : ch === undefined ? 'el archivo termina antes de tiempo' : `valor no válido «${ch}»`);
    i += lit[0].length;
  };
  try { value(); ws(); if (i < s.length) fail('hay texto después del final del JSON'); return { at: s.length, why: 'error de formato' }; }
  catch (e) { if (e && typeof e.at === 'number') return e; return { at: i, why: 'error de formato' }; }
}

/** Where an error message points: the printed bar and the field, when it says so. */
export function errorLocation(message) {
  const bar = /compás (\d+)/i.exec(message)?.[1];
  const field = /«([a-zA-Z0-9.]+)»/.exec(message)?.[1];
  return { ...(bar !== undefined ? { bar: Number(bar) } : {}), ...(field ? { field } : {}) };
}

/**
 * Audit a parsed song. Returns {ok, error?, song?, summary, features, warnings, listing}. Warnings never block an import;
 * they point at what a careful musician would check against the original score.
 */
export function auditSong(raw, { listing = false } = {}) {
  let song;
  try { song = validateSong(raw); } catch (e) {
    return { ok: false, error: { message: e.message, ...errorLocation(e.message) }, warnings: unknownFields(raw), features: [], summary: null };
  }
  const c = compilePiece(songPiece(song));
  if (song.freeEnding && c.perf.length) {
    const end = c.perf.at(-1);
    const classes = (song.format ?? 1) >= 3
      ? freeEndingPitchClasses(c, end.beat)
      : [...new Set(end.notes.map((midi) => midi % 12))];
    markFreeEnding(c, classes, end);
  }
  const warnings = [...unknownFields(raw)];
  const warn = (message, bar, level = 'warning') => warnings.push({ level, message, ...(bar !== undefined ? { bar } : {}) });
  const label = (bar) => barNo(c, bar);
  if (raw.bpm === undefined) warn('Sin «bpm»: se usa 80. Indica el tempo de la partitura (o uno razonable si no lo escribe).');
  if (raw.key === undefined) warn('Sin «key»: se supone Do mayor. Comprueba la armadura.', undefined, 'info');
  if (!song.composer && !song.arranger) warn('Sin compositor ni arreglista: cuesta distinguir versiones y arreglos de la misma obra.', undefined, 'info');
  if (raw.format === 2 && !usesFormat2(raw, c)) warn('Declara "format": 2 pero no usa nada propio de ese formato (no es un problema).', undefined, 'info');
  if (raw.format === 3 && !usesFormat3(raw, c)) warn('Declara "format": 3 pero no usa nada propio de ese formato (no es un problema).', undefined, 'info');

  // Notes outside the 88 keys and leaps that usually mean a wrong octave.
  const leaps = [];
  for (const st of c.staves) {
    let prev = null;
    for (const e of st.events) {
      if (e.rest) continue;
      for (const n of e.notes) if (n.midi < 21 || n.midi > 108) warn(`Nota fuera del piano (${n.step}${n.alter ? (n.alter > 0 ? '#' : 'b') : ''}${n.octave}).`, label(e.bar));
      const top = Math.max(...e.notes.map((n) => n.midi)), low = Math.min(...e.notes.map((n) => n.midi));
      if (prev && (Math.abs(low - prev.low) > 19 && Math.abs(top - prev.top) > 19)) leaps.push({ bar: e.bar, size: Math.abs(top - prev.top), hand: st.hand });
      prev = { top, low };
    }
  }
  for (const l of leaps.slice(0, 6)) warn(`Salto de ${l.size} semitonos en ${HAND[l.hand]}: comprueba la octava (o un cambio de clave u 8va).`, label(l.bar), 'info');
  if (leaps.length > 6) warn(`Hay ${leaps.length - 6} saltos grandes más.`, undefined, 'info');

  // What one hand would have to reach at once.
  const reach = new Map();
  for (const st of c.staves) for (const e of st.events) for (const n of e.notes) {
    if (n.tieIn || n.optional) continue;
    const hand = n.hand ?? st.hand, key = `${hand}|${Math.round(e.beat * 1000)}`;
    const r = reach.get(key) ?? { hand, bar: e.bar, lo: 200, hi: 0 };
    r.lo = Math.min(r.lo, n.midi); r.hi = Math.max(r.hi, n.midi); reach.set(key, r);
  }
  const wide = [...reach.values()].filter((r) => r.hi - r.lo > 16 && !c.staves.some((st) => st.events.some((e) => e.bar === r.bar && e.arpeggio)));
  for (const r of wide.slice(0, 6)) warn(`La ${r.hand === 'left' ? 'mano izquierda' : 'mano derecha'} abarca ${r.hi - r.lo} semitonos a la vez: revisa la mano, el pentagrama, la octava o si es un arpegio.`, label(r.bar));
  if (wide.length > 6) warn(`Hay ${wide.length - 6} acordes más que superan una décima en una mano.`);

  // A missing or wrong key signature shows up as the same accidental written again and again.
  const steps = new Map();
  for (const st of c.staves) for (const e of st.events) for (const n of e.notes) {
    if (n.tieIn) continue;
    const s = steps.get(n.step) ?? { all: 0, off: 0, alter: new Map() };
    s.all++;
    if (n.alter !== keyAlter(c.fifthsBars[e.bar], n.step)) { s.off++; s.alter.set(n.alter, (s.alter.get(n.alter) ?? 0) + 1); }
    steps.set(n.step, s);
  }
  for (const [step, s] of steps) if (s.all >= 8 && s.off / s.all >= 0.75) {
    warn(`${Math.round(100 * s.off / s.all)} % de los ${step} llevan alteración propia: ¿falta o sobra algo en la armadura (${keyName(song.key)})?`);
  }

  const silent = [];
  for (let b = 0; b < c.bars; b++) if (!c.perf.some((p) => p.bar === b) && !c.staves.some((st) => st.events.some((e) => e.bar === b && e.notes.some((n) => n.tieIn)))) silent.push(label(b));
  if (silent.length) warn(`${silent.length === 1 ? 'El compás' : 'Los compases'} ${silent.join(', ')} no ${silent.length === 1 ? 'tiene' : 'tienen'} ninguna nota (solo silencios). Si la partitura sí las tiene, faltan.`, undefined, 'info');

  const attacks = c.perf.length, sounding = c.staves.flatMap((st) => st.events.filter((e) => e.notes.some((n) => !n.tieIn)));
  const fingered = sounding.filter((e) => e.notes.some((n) => n.finger));
  const order = hasForm(c) ? performanceOrder(c) : null;
  const notes = c.staves.flatMap((st) => st.events.flatMap((e) => e.notes.filter((n) => !n.tieIn)));
  const summary = {
    title: song.title, composer: song.composer, arranger: song.arranger, source: song.source, format: song.format ?? 1,
    level: SONG_LEVELS[song.level], key: keyName(song.key), time: song.time.join('/'), bpm: song.bpm, bars: c.bars, pickup: !!song.pickup,
    playedBars: order ? order.length : c.bars, hands: [...new Set(c.perf.flatMap((p) => p.hands))].map((h) => HAND[h]),
    voices: c.staves.length, attacks, notes: notes.length,
    range: notes.length ? [Math.min(...notes.map((n) => n.midi)), Math.max(...notes.map((n) => n.midi))] : null,
    minutes: Math.round((order ? order.reduce((a, o) => a + c.barLens[o.bar], 0) : c.totalBeats) * 60 / song.bpm / 6) / 10,
  };
  return { ok: true, song, compiled: c, summary, features: features(raw, c, fingered.length, sounding.length), warnings,
    ...(listing ? { listing: barListing(raw, c) } : {}) };
}

function unknownFields(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.keys(raw).filter((k) => !SONG_FIELDS.includes(k))
    .map((k) => ({ level: 'warning', message: `Campo desconocido «${k}»: Oído lo ignora. Si contiene música, no se representará ni se practicará.` }));
}

function usesFormat2(raw, c) {
  if (FORMAT2_FIELDS.some((k) => raw[k] !== undefined)) return true;
  if (raw.repeats?.some((r) => r.endings || r.open || r.times > 4)) return true;
  if (raw.expression?.some((x) => ['fromBeat', 'toBeat', 'target', 'hold'].some((k) => x[k] !== undefined))) return true;
  if (raw.tempoDirections?.some((m) => m.beat !== undefined)) return true;
  return c.staves.some((st) => st.events.some((e) => e.drawStaff !== undefined || e.notes.some((n) => n.optional || (n.hand && n.hand !== st.hand))))
    || /\/[1-5]*x/.test(`${raw.rh ?? ''} ${raw.lh ?? ''} ${raw.rh2 ?? ''} ${raw.lh2 ?? ''}`);
}

function mixedOptionalTies(c) {
  return c.staves.some((st) => st.events.some((e, i) => e.notes.some((n) => n.tieOut
    && st.events[i + 1]?.notes.some((next) => next.midi === n.midi && !!next.optional !== !!n.optional))));
}

function freeEndingPitchClasses(c, beat) {
  const classes = new Set();
  for (const st of c.staves) for (const e of st.events) {
    const starts = Math.abs(e.beat - beat) < 1e-9;
    const sustains = e.beat < beat - 1e-9 && e.beat + e.dur > beat + 1e-9;
    if (starts || sustains) for (const n of e.notes) classes.add(n.midi % 12);
  }
  return [...classes];
}

function usesFormat3(raw, c) {
  if (c.staves.some((st) => st.events.some((e) => e.notes.some((n) => n.parenthetical))) || mixedOptionalTies(c)) return true;
  const ending = raw.freeEnding && c.perf.at(-1);
  if (!ending) return false;
  const classes = freeEndingPitchClasses(c, ending.beat);
  const legacyChord = classes.length === 3 && classes.some((root) =>
    classes.includes((root + 7) % 12) && (classes.includes((root + 4) % 12) || classes.includes((root + 3) % 12)));
  return !legacyChord || ending.inBar !== 0 || ending.dur !== c.barLens.at(-1)
    || c.perf.filter((event) => event.bar === c.bars - 1).length !== 1;
}

/** Musical features found in the file, in words a student understands. */
function features(raw, c, fingered, attacks) {
  const events = c.staves.flatMap((st) => st.events.map((e) => ({ e, st })));
  const any = (f) => events.some(({ e, st }) => f(e, st));
  const out = [];
  const add = (cond, text) => { if (cond) out.push(text); };
  add(c.pickup, 'Anacrusa');
  add(raw.rh2 || raw.lh2, 'Dos voces en un pentagrama');
  add(raw.changes?.some((ch) => ch.key), 'Cambios de armadura');
  add(raw.changes?.some((ch) => ch.time), 'Cambios de compás');
  add(c.repeats?.length, `Repeticiones${c.repeats.some((r) => r.endings) ? ' con casillas' : ''}${c.repeats.some((r) => r.open) ? ' (abiertas)' : ''}`);
  add(c.jumps?.length, 'D.C./D.S., Coda o Fine');
  add(any((e) => e.tuplet === 3), 'Tresillos');
  add(any((e) => e.tuplet === 2), 'Dosillos');
  add(any((e) => e.notes.some((n) => n.tieOut)), 'Ligaduras de prolongación');
  add(c.crossStaffTies?.length, 'Ligaduras entre pentagramas');
  add(raw.slurs?.length, 'Ligaduras de fraseo');
  add(c.dynamics?.length, 'Dinámicas');
  add(c.wedges?.length, 'Reguladores');
  add(any((e) => e.articulation), 'Articulaciones');
  add(any((e) => e.ornament), 'Adornos');
  add(any((e) => e.arpeggio && e.jointArpeggio === undefined), 'Arpegios');
  add(any((e) => e.jointArpeggio !== undefined), 'Arpegio entre los dos pentagramas');
  add(any((e) => e.fermata), 'Calderones');
  add(c.tempo?.changes.length, 'Cambios de tempo');
  add(c.tempo?.ramps?.length, 'rit./accel. con curva de tempo');
  add(c.expression?.length && !c.tempo?.ramps?.length, 'Pasajes rit./accel./rubato');
  add(c.swing, 'Swing');
  add(c.pedal?.length, 'Pedal');
  add(any((e) => e.notes.some((n) => n.optional)), 'Notas opcionales (entre paréntesis)');
  add(any((e) => e.notes.some((n) => n.parenthetical)), 'Paréntesis editoriales en notas obligatorias');
  add(mixedOptionalTies(c), 'Ligaduras entre notas opcionales y obligatorias');
  add(any((e, st) => e.notes.some((n) => n.hand && n.hand !== st.hand)), 'Notas tocadas por la otra mano');
  add(any((e) => e.drawStaff !== undefined), 'Notas escritas en el otro pentagrama');
  add(any((e) => e.ott), 'Líneas de 8va');
  add(events.some(({ e, st }) => e.drawStaff === undefined && e.clef && e.clef !== st.clef), 'Cambios de clave');
  add(c.chords?.length, 'Cifrado americano');
  const ending = raw.freeEnding && c.perf.at(-1);
  const endingClasses = ending ? freeEndingPitchClasses(c, ending.beat) : [];
  add(raw.freeEnding, 'Final libre');
  add(ending && ending.inBar !== 0, 'Final libre dentro del compás');
  add(ending && endingClasses.length > 3, 'Acorde de cierre extendido');
  if (fingered) out.push(`Digitación en ${Math.round(100 * fingered / Math.max(1, attacks))} % de los ataques`);
  return out;
}

/** One line per written bar: metre, key and each voice as written, for cross-checking against the original score. */
function barListing(raw, c) {
  const lanes = ['rh', 'rh2', 'lh', 'lh2'].filter((k) => raw[k]);
  const text = Object.fromEntries(lanes.map((k) => [k, String(raw[k]).trim().replace(/\|\s*$/, '').split('|').map((s) => s.trim())]));
  const chords = raw.chords ? String(raw.chords).trim().replace(/\|\s*$/, '').split('|').map((s) => s.trim()) : null;
  const name = { rh: 'MD', rh2: 'MD2', lh: 'MI', lh2: 'MI2' };
  const lines = [];
  for (let b = 0; b < c.bars; b++) {
    const head = `c.${barNo(c, b)} [${barTime(c, b).join('/')}, ${keyName(c.keyBars[b])}, ${c.barLens[b]} pulsos de negra, ${c.perf.filter((p) => p.bar === b).length} ataques]`;
    lines.push(head, ...lanes.map((k) => `  ${name[k]}: ${text[k][b] ?? '(falta)'}`), ...(chords?.[b] ? [`  Cifrado: ${chords[b]}`] : []));
  }
  return lines.join('\n');
}

export { SONG_FORMAT };

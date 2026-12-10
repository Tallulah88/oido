function describe(bar) {
  if (!bar.notes?.length || bar.notes_truncated) return null;
  const staves = [[], []], end = [0, 0];
  for (const note of bar.notes) {
    const staff = Number(note.staff) - 1;
    if ((staff !== 0 && staff !== 1) || note.grace || note.ratio ||
        !Number.isFinite(note.onset) || note.onset < 0 || !Number.isFinite(note.duration) || note.duration <= 0) return null;
    end[staff] = Math.max(end[staff], note.onset + note.duration);
    if (note.rest) continue;
    if (!note.step || note.octave == null) return null;
    staves[staff].push(note);
  }
  if (staves.some((notes) => notes.length < 3 || new Set(notes.map((n) => `${n.step}${n.octave}`)).size < 2)) return null;
  const precision = (n) => Number(n.toFixed(8));
  const material = JSON.stringify([end.map(precision), staves.map((notes) =>
    notes.map((n) => [n.step, Number(n.octave), Number(n.alter ?? 0)]))]);
  const profiles = staves.map((notes) => {
    const voices = new Map();
    return notes.map((n) => {
      if (!voices.has(n.voice)) voices.set(n.voice, voices.size);
      return [precision(n.onset), precision(n.duration), voices.get(n.voice)];
    });
  });
  return { material, profiles, events: staves.map((notes) => notes.map((n) => n.index)) };
}

const FRACTIONS = { '1/2': '½', '1/3': '⅓', '2/3': '⅔', '1/4': '¼', '3/4': '¾', '1/6': '⅙', '5/6': '⅚',
  '1/8': '⅛', '3/8': '⅜', '5/8': '⅝', '7/8': '⅞' };
const EPSILON = 1e-6;

function exact(pair, fallback) {
  return Array.isArray(pair) && pair.length === 2 && Number.isInteger(pair[0]) && Number.isInteger(pair[1]) && pair[1] > 0
    ? pair[0] / pair[1] : fallback;
}

function quarters(value) {
  const whole = Math.floor(value + EPSILON);
  const rest = value - whole;
  if (rest < EPSILON) return String(whole);
  for (let d = 2; d <= 48; d++) {
    const n = Math.round(rest * d);
    if (Math.abs(rest - n / d) < EPSILON) {
      const fraction = FRACTIONS[`${n}/${d}`] ?? `${n}/${d}`;
      return whole ? `${whole} ${fraction}` : fraction;
    }
  }
  return value.toFixed(3);
}

function uncovered(spans, start, stop) {
  const gaps = [];
  let cursor = start;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a > cursor + EPSILON) gaps.push([cursor, Math.min(a, stop)]);
    cursor = Math.max(cursor, b);
    if (cursor >= stop - EPSILON) break;
  }
  if (cursor < stop - EPSILON) gaps.push([cursor, stop]);
  return gaps.filter(([a, b]) => b - a > EPSILON);
}

const overlaps = ([a, b], [c, d]) => a < d - EPSILON && c < b - EPSILON;

function spanOf(bar) {
  let end = 0;
  for (const note of bar?.notes ?? []) {
    if (note.grace) continue;
    end = Math.max(end, exact(note.attack_exact, note.onset) + exact(note.duration_exact, note.duration));
  }
  return end;
}

/**
 * Time in a staff with no written note or rest. A recognizer that misses a notehead often keeps the next
 * attack in place and advances time invisibly (MusicXML <forward>), so the bar still adds up. When the missing
 * figure is the last one, every voice may stop early: the metre then sets the end, except where a short bar is
 * legitimate (a bar marked implicit, the first bar as a possible unmarked pickup, the last bar completing it,
 * or a partial bar the user confirmed, which callers pass as excluded).
 * Cross-staff writing legitimately leaves a staff blank. It is recognized when the voice continues on the
 * other staff, or when that staff carries an additional voice during the gap (the visiting notes).
 */
export function unwrittenTimeSuspicions(measures, excluded = new Set()) {
  const findings = [];
  const nominalOf = (bar) => exact(bar?.nominal_exact, NaN);
  const first = measures[0], pickup = !!first?.notes?.length && (first.implicit ||
    (Number.isFinite(nominalOf(first)) && spanOf(first) < nominalOf(first) - EPSILON));
  for (const [index, bar] of measures.entries()) {
    if (excluded.has(index) || !bar?.notes?.length || bar.notes_truncated) continue;
    const events = [];
    let valid = true;
    for (const note of bar.notes) {
      if (note.grace) continue;
      const onset = exact(note.attack_exact, note.onset), duration = exact(note.duration_exact, note.duration);
      if (!Number.isFinite(onset) || onset < 0 || !Number.isFinite(duration) || duration <= 0 ||
          !['1', '2'].includes(String(note.staff ?? '1'))) { valid = false; break; }
      events.push({ ...note, staff: String(note.staff ?? '1'), span: [onset, onset + duration] });
    }
    if (!valid || !events.length) continue;
    const written = Math.max(...events.map(({ span }) => span[1]));
    const nominal = nominalOf(bar);
    // A bar split in two (for example across a system break) is written as two short bars completing the metre.
    const split = [index - 1, index + 1].some((other) => {
      const neighbor = measures[other];
      return neighbor?.notes?.length && Math.abs(nominalOf(neighbor) - nominal) < EPSILON &&
        Math.abs(spanOf(neighbor) + written - nominal) < EPSILON;
    });
    const metric = Number.isFinite(nominal) && nominal > 0 && !bar.implicit && index > 0 && !split &&
      !(pickup && index === measures.length - 1);
    const end = metric ? Math.max(written, nominal) : written;
    for (const staff of ['1', '2']) {
      const own = events.filter((e) => e.staff === staff);
      if (!own.length) continue;
      const voices = new Set(own.map((e) => e.voice));
      const other = events.filter((e) => e.staff !== staff);
      const primary = other[0]?.voice;
      for (const gap of uncovered(own.map(({ span }) => span), 0, end)) {
        const crossing = other.some((e) => overlaps(e.span, gap) &&
          (voices.has(e.voice) || (!e.rest && e.voice !== primary)));
        if (crossing) continue;
        const short = gap[1] > written + EPSILON;
        findings.push({ index, cause: 'tiempo-sin-figura', staff,
          message: `El pentagrama ${staff === '1' ? 'superior' : 'inferior'} no tiene nota ni silencio escritos entre ` +
            `${quarters(gap[0])} y ${quarters(gap[1])} negras desde el comienzo del compás` +
            (short ? `, y el compás debería durar ${quarters(nominal)} negras según su métrica. ` : ', aunque el compás suma bien. ') +
            'Suele faltar una figura que el reconocimiento no detectó. ' +
            (short ? 'Coteja el original y añade la figura que falte; confirma un compás parcial solo si el original lo es.'
              : 'La práctica ocupa ese tiempo con un silencio provisional: coteja el original y añade la figura que falte.') });
      }
    }
  }
  return findings;
}

export function repeatedBarSuspicions(measures, excluded = new Set()) {
  const groups = new Map();
  for (const [index, bar] of measures.entries()) {
    if (excluded.has(index)) continue;
    const profile = describe(bar);
    if (!profile) continue;
    const { material, profiles, events } = profile;
    if (!groups.has(material)) groups.set(material, new Map());
    const readings = groups.get(material), signature = JSON.stringify(profiles);
    if (!readings.has(signature)) readings.set(signature, []);
    readings.get(signature).push({ index, profiles, events });
  }
  const findings = [];
  for (const readings of groups.values()) {
    if (readings.size !== 2) continue;
    const [common, uncommon] = [...readings.values()].sort((a, b) => b.length - a.length);
    if (common.length < 3 || uncommon.length !== 1) continue;
    const [{ index, profiles, events }] = uncommon;
    const reference = common[0];
    const changed = profiles.flatMap((staff, i) => JSON.stringify(staff) === JSON.stringify(reference.profiles[i]) ? [] : [i]);
    if (changed.length !== 1) continue;
    const [staff] = changed;
    const expected = reference.profiles[staff];
    const difference = profiles[staff].findIndex((note, i) => note.some((value, j) => value !== expected[i][j]));
    const actual = profiles[staff][difference], typical = expected[difference];
    const aspect = actual[0] !== typical[0] ? 'el ataque o la formación del acorde'
      : actual[1] !== typical[1] ? 'la duración' : 'el reparto de voces';
    const bar = measures[reference.index].oido ?? reference.index + 1;
    findings.push({ index, event: events[staff][difference], cause: 'pasaje-repetido',
      message: `Las mismas notas coinciden en ritmo y voces en ${common.length} compases (por ejemplo, el ${bar}), pero aquí difiere ${aspect}. Coteja el original: puede ser una variante escrita.` });
  }
  return findings;
}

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

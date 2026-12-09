import { createHash } from 'node:crypto';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const voices = ['rh', 'rh2', 'lh', 'lh2'];

function barFingerprints(draft, state) {
  if (!draft) return [];
  const song = { ...draft, ...state.edits };
  const first = song.pickup ? 0 : 1;
  const parts = voices.map((voice) => song[voice]?.trim().replace(/\|\s*$/, '').split('|').map((bar) => bar.trim()) ?? []);
  const clefs = [song.rhClef ?? 'treble', song.rhClef ?? 'treble', song.lhClef ?? 'bass', song.lhClef ?? 'bass'];
  let key = song.key, meter = song.time;
  return Array.from({ length: Math.max(...parts.map((part) => part.length)) }, (_, index) => {
    const bar = index + first;
    for (const change of song.changes ?? []) {
      if (change.bar !== bar) continue;
      key = change.key ?? key;
      meter = change.time ?? meter;
    }
    const figures = parts.map((part) => part[index]);
    const openingClefs = [...clefs];
    figures.forEach((figure, i) => {
      const changes = figure?.match(/\{(?:treble|bass)\}/g);
      if (changes?.length) clefs[i] = changes.at(-1).slice(1, -1);
    });
    const through = (kind) => (song[kind] ?? []).filter((mark) => mark.bar <= bar);
    return digest([figures, openingClefs, key, meter, song.pickup || 0, song.bpm, bar === first ? song.openingTempoText || '' : '',
      song.chords, through('tempoChanges'), through('tempoDirections'),
      (song.repeats ?? []).filter((mark) => mark.from <= bar && bar <= (mark.secondEndingEnd ?? mark.to)),
      through('dynamics'),
      ...['slurs', 'wedges'].map((kind) => (song[kind] ?? []).filter((mark) => mark.start.bar <= bar && bar <= mark.end.bar)),
      // Review both sides of a boundary when a written tie may run across it.
      parts.map((part) => [part[index - 1]?.includes('~') ? part[index - 1] : null,
        part[index]?.includes('~') ? part[index + 1] : null]),
      ...(song.crossStaffTies ?? []).filter(({ start, end }) => start.bar === bar || end.bar === bar)
        .map((tie) => [tie, ...[tie.start, tie.end].map(({ bar, lane }) => parts[voices.indexOf(lane)]?.[bar - first])])]);
  });
}

export function reviewCoverage(draft, state, report, fingerprints = barFingerprints(draft, state)) {
  const saved = state.coverage;
  const sameExport = report?.reused_musicxml && report.musicxml_sha256 && report.preview_part &&
    report.review_origin && saved?.source?.origin === report.review_origin &&
    saved.source.sha256 === report.musicxml_sha256 && saved.source.part === report.preview_part;
  if (saved?.attempt === state.folder || sameExport) {
    return fingerprints.flatMap((hash, index) => saved.byBar?.[index] === hash ? [index] : []);
  }
  if (saved?.version === digest([state.folder, state.edits ?? null])) {
    return saved.bars.filter((index) => Number.isInteger(index) && fingerprints[index]);
  }
  return [];
}

export function setReviewCoverage(draft, state, report, bar, verified) {
  const fingerprints = barFingerprints(draft, state);
  const bars = new Set(reviewCoverage(draft, state, report, fingerprints));
  if (verified) bars.add(bar);
  else if (bar !== undefined) bars.delete(bar);
  return { attempt: state.folder,
    ...(report?.musicxml_sha256 && report.preview_part &&
      { source: { origin: report.review_origin ?? state.folder, sha256: report.musicxml_sha256, part: report.preview_part } }),
    byBar: Object.fromEntries([...bars].map((index) => [index, fingerprints[index]])) };
}

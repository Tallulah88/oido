import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_SONGS, allSongs, songById, validateSong, songSections, songMaterial, registerLibrary, currentSong, songs, songHistory, songVariant, songPiece, songPracticeLabel } from '../public/js/songs.js';
import { compilePiece, pieceScript, pieceSVG, pacedBeat, writtenBeat, expressionWindows } from '../public/js/score.js';
import { barExtract, pieceQuestionScript, pieceClicks, songTiming, pieceFeedback, beatLabel } from '../public/js/piece-session.js';
import { scorePerformance, StudyFollower } from '../public/js/performance.js';
import { normalizeProgress } from '../public/js/model.js';

test('mixed chord values share one attack and keep independent releases without printing a synthetic rest', () => {
  const song = validateSong({ title: 'Acorde mixto', time: [2, 4], bpm: 60, rh: 'C4h', rh2: 'G4q rq%space' });
  const { compiled, hand } = songMaterial(song, {});
  assert.equal(hand, 'right');
  assert.deepEqual(compiled.perf.map((e) => [e.beat, e.notes]), [[0, [60, 67]]]);
  assert.deepEqual(pieceScript(compiled, 60).map(({ t, notes, dur }) => [t, notes, dur]), [
    [0, [60], 1.84], [0, [67], 0.92],
  ]);
  const svg = pieceSVG(compiled);
  assert.deepEqual([...svg.matchAll(/class="score-event"[^>]+data-notes="([^"]+)"/g)].map(([, notes]) => notes), ['60', '67']);
});

test('cross-staff tied notes are drawn and sustained, not expected as a second attack', () => {
  const raw = { title: 'Ligadura entre pentagramas', bpm: 60, time: [2, 4],
    rh: 'C4h | D4h | rh', lh: 'rh | C4h~ | C4h',
    crossStaffTies: [{ pitch: 'C4', start: { bar: 1, beat: 1, lane: 'rh' }, end: { bar: 2, beat: 1, lane: 'lh' } }],
  };
  const song = validateSong(raw);
  const { compiled, hand, accomp } = songMaterial(song, { songHand: 'left' });
  assert.equal(hand, 'both');
  assert.equal(accomp, null);
  assert.deepEqual(compiled.perf.map((e) => [e.beat, e.notes]), [[0, [60]], [2, [62]]]);
  const script = pieceScript(compiled, 60);
  assert.deepEqual(script.map((e) => [e.t, e.notes]), [[0, [60]], [2, [62]]]);
  assert.equal(script[0].dur, 6);
  assert.equal(pieceScript(barExtract(compiled, 0, 1), 60)[0].dur, 4);
  const isolated = barExtract(compiled, 1, 1, { restartTies: true });
  assert.deepEqual(isolated.perf.map((e) => e.notes), [[60, 62]]);
  assert.match(pieceSVG(isolated), /class="tie tie-cross-staff"/);
  assert.equal((pieceSVG(compiled, { maxBars: 1 }).match(/class="tie tie-cross-staff"/g) ?? []).length, 2);
  assert.equal((pieceSVG(compiled, { maxBars: 3 }).match(/class="tie tie-cross-staff"/g) ?? []).length, 1);
  assert.throws(() => validateSong({ ...raw, lh: 'rh | B3h~ | B3h' }), /Ligadura entre pentagramas sin extremos/);
});

const settings = (o = {}) => ({ songHand: 'both', songSection: 'all', songMode: 'study', songTempo: 100, songClick: true, songAccomp: true, ...o });
const tiny = { title: 'Prueba', key: 'C', time: [4, 4], bpm: 90, rh: 'C4q D4q E4q F4q | G4w', lh: 'C3w | G2w' };

test('import practice isolates the written staff regardless of clef or voice layer', () => {
  const imported = validateSong({ ...tiny, practiceGrouping: 'staff', rhClef: 'bass', lhClef: 'treble',
    rh2: 'E4w | F4w' });
  const upper = songMaterial(imported, settings({ songHand: 'right' }));
  const lower = songMaterial(imported, settings({ songHand: 'left' }));
  assert.deepEqual(upper.compiled.staves.map((s) => [s.practiceStaff, s.clef, s.layer]), [['upper', 'bass', 1], ['upper', 'bass', 2]]);
  assert.deepEqual(upper.compiled.perf[0].notes, [60, 64]);
  assert.deepEqual(lower.compiled.perf[0].notes, [48]);
  assert.equal(songPracticeLabel(imported, 'right'), 'pentagrama superior');
  assert.equal(songPracticeLabel(validateSong(tiny), 'right'), 'mano derecha');
});

test('song ornaments are engraved and demonstrated without adding required attacks or stretching the bar', () => {
  const song = validateSong({ ...tiny, time: [3, 4], bpm: 120, rh: 'C5q@mB4 B4q@pC5 A4q@gB4', lh: 'C3h.' });
  const compiled = compilePiece(songPiece(song));
  assert.deepEqual(compiled.perf.map((e) => e.notes), [[48, 72], [71], [69]]);
  const svg = pieceSVG(compiled, { labels: 'guide' });
  for (const kind of ['g', 'm', 'p']) assert.ok(svg.includes(`data-ornament="${kind}"`));
  assert.match(svg, /Si → La/);
  const demo = pieceQuestionScript({ compiled, bpm: 120, mode: 'study', song: true }, { model: true }).demonstration;
  const right = demo.notes.filter((e) => e.notes[0] >= 69);
  assert.deepEqual(right.map((e) => [e.attack, e.notes[0]]), [[0, 72], [0, 71], [0, 72], [1, 71], [1, 72], [1, 71], [2, 71], [2, 69]]);
  assert.ok(right.every((e) => e.dur > 0 && e.t + e.dur <= demo.barTimes[0] + 1.5));
  assert.equal(pieceScript(compiled, 120).length, 4);
  assert.throws(() => validateSong({ ...tiny, rh: '[A4 B4]w@mG4 | G4w' }), /una sola nota principal/);
});

test('every built-in song compiles, has unique ids and a level per id range', () => {
  assert.equal(new Set(BUILTIN_SONGS.map((s) => s.id)).size, BUILTIN_SONGS.length);
  for (const s of allSongs().filter((x) => x.builtin)) {
    assert.ok(s.bars >= 8, s.title);
    assert.equal(s.level, Math.floor(s.id / 10), `${s.title}: id ${s.id} is filed under level ${s.level}`);
    assert.ok(compilePiece(songPiece(s)).perf.length > 10, s.title);
  }
});

test('validateSong names the problem in Spanish', () => {
  assert.throws(() => validateSong({ ...tiny, title: '' }), /title/);
  assert.throws(() => validateSong({ ...tiny, level: 7 }), /level/);
  assert.throws(() => validateSong({ ...tiny, bpm: 500 }), /bpm/);
  assert.throws(() => validateSong({ ...tiny, rh: undefined, lh: undefined }), /al menos una mano/);
  assert.throws(() => validateSong({ ...tiny, rh: 'C4q D4q | G4w' }), /compás|Compás/);
  assert.throws(() => validateSong({ ...tiny, sections: [{ name: 'A', from: 1, to: 9 }] }), /entre 1 y 2/);
  const ok = validateSong({ ...tiny, sections: [{ name: 'A', from: 1, to: 1 }, { name: 'B', from: 2, to: 2 }] });
  assert.deepEqual(ok.sections, [{ name: 'A', from: 0, to: 0 }, { name: 'B', from: 1, to: 1 }]);
});

test('automatic sections: phrases of 4 bars, the pickup joins the first one, no 1-bar scrap at the end', () => {
  const saints = songById(13); // pickup + 15 bars
  const secs = songSections(saints);
  assert.equal(secs[0].id, 'all');
  assert.equal(secs[1].from, 0); assert.equal(secs[1].to, 4);
  assert.equal(secs.at(-1).to, saints.bars - 1);
  for (const s of secs.slice(1)) assert.ok(s.to - s.from >= 2, s.name);
  assert.equal(songSections(songById(2)).length, 1, 'an 8-bar song is practised whole');
});

test('songMaterial: one hand plays, the other accompanies at the chosen tempo and section', () => {
  const song = songById(10);
  const right = songMaterial(song, settings({ songHand: 'right', songMode: 'tempo', songTempo: 70, songSection: '1' }));
  assert.equal(right.hand, 'right');
  assert.equal(right.compiled.staves.length, 1);
  assert.equal(right.accomp.staves.length, 1);
  assert.equal(right.bpm, song.bpm * 70 / 100);
  assert.equal(right.compiled.bars, 4); assert.equal(right.compiled.firstBarNumber, 5);
  assert.equal(right.accomp.bars, 4);
  assert.equal(songMaterial(song, settings({ songHand: 'right', songAccomp: false })).accomp, null);
  const both = songMaterial(song, settings());
  assert.equal(both.compiled.staves.length, 2); assert.equal(both.accomp, null);
  // A one-hand song ignores the hand setting.
  assert.equal(songMaterial(songById(0), settings({ songHand: 'left' })).hand, 'right');
});

test('a take at tempo keeps the metronome and the other hand sounding after the answer window opens', () => {
  const q = songs.newQuestion({ settings: { ...settings({ songHand: 'right', songMode: 'tempo' }), song: 10 }, state: { level: 1 } });
  const s = pieceQuestionScript(q);
  assert.equal(s.continues, true);
  assert.ok(s.events.some((e) => e.t > s.responseAt + 1), 'accompaniment after the downbeat');
  const study = songs.newQuestion({ settings: { ...settings({ songHand: 'right' }), song: 10 }, state: { level: 1 } });
  assert.equal(study.mode, 'study'); assert.equal(study.accomp, null);
  assert.equal(pieceQuestionScript(study).events.length, 0, 'a study take never plays by itself');
});

test('a played pickup song is aligned and passes', () => {
  const m = songMaterial(songById(12), settings({ songMode: 'tempo' }));
  const beat = 60000 / m.bpm; // ms
  const played = m.compiled.perf.flatMap((e) => e.notes.map((n) => ({ t: 1000 + e.beat * beat, midi: n })));
  const r = scorePerformance(m.compiled.perf, played, { bpm: m.bpm, barBeats: m.compiled.barBeats, pickup: m.compiled.pickup });
  assert.equal(r.pass, true);
});

test('registerLibrary adds valid files with stable ids, reports the bad ones and replaces the previous library', () => {
  const a = registerLibrary([{ file: 'noche.json', song: { ...tiny, level: 2 } }, { file: 'mal.json', song: { title: 'x' } },
    { file: 'propia.json', song: { ...tiny, id: 5000 } }]);
  assert.equal(a.added.length, 2); assert.equal(a.errors.length, 1); assert.equal(a.errors[0].file, 'mal.json');
  assert.ok(a.added.includes(5000));
  const id = a.added.find((x) => x !== 5000);
  assert.ok(id >= 1000 && id < 1e6);
  assert.ok(songs.levels[2].items.includes(id));
  assert.equal(registerLibrary([{ file: 'noche.json', song: { ...tiny, level: 2 } }]).added[0], id, 'same file, same id');
  registerLibrary([]);
  assert.equal(songById(id), null);
  assert.ok(!songs.levels[2].items.includes(id));
  assert.equal(currentSong({ song: id }, 2).id, songs.levels[2].items[0], 'a removed file falls back to the level');
});

test('the progress model keeps song settings and library ids', () => {
  const s = normalizeProgress({ settings: { song: 123456, songMode: 'tempo', songTempo: 70, songHand: 'left', songSection: '3', songClick: false, songAccomp: false } }).settings;
  assert.deepEqual([s.song, s.songMode, s.songTempo, s.songHand, s.songSection, s.songClick, s.songAccomp], [123456, 'tempo', 70, 'left', '3', false, false]);
  const bad = normalizeProgress({ settings: { song: -1, songMode: 'x', songTempo: 73, songHand: 'feet', songSection: '<b>', songClick: 'yes' } }).settings;
  assert.deepEqual([bad.song, bad.songMode, bad.songTempo, bad.songHand, bad.songSection, bad.songClick], [0, 'study', 100, 'both', 'all', true]);
  const p = normalizeProgress({});
  p.exercises.songs.trials = [{ item: 123456, ok: 1, rt: null, assisted: false, scope: '', variant: 'both|all|100', kind: 'practice', at: 1, source: 'piece', errorPosition: null, level: 2 }];
  const v = normalizeProgress(JSON.parse(JSON.stringify(p)));
  assert.equal(v.exercises.songs.trials.length, 1, 'a library song absent right now is not dropped from the history');
});

test('a library song can carry a second voice per hand and key or metre changes by written bar number', () => {
  const song = validateSong({ ...tiny, rh: 'C5h D5h | E5h. | F5w', rh2: 'E4h F4h | G4h. | A4w', lh: 'C3w | C3h. | F2w',
    changes: [{ bar: 2, time: [3, 4] }, { bar: 3, key: 'F', time: [4, 4] }] });
  const c = compilePiece(songPiece(song));
  assert.deepEqual(c.barLens, [4, 3, 4]);
  assert.deepEqual(c.keyBars, ['C', 'C', 'F']);
  assert.deepEqual(c.perf.map((e) => e.notes.length), [3, 2, 3, 3]);
  const m = songMaterial(song, { songHand: 'right', songMode: 'study' });
  assert.deepEqual(m.compiled.perf.map((e) => e.notes.length), [2, 2, 2, 2]); // the right hand plays both of its voices
  assert.throws(() => validateSong({ ...tiny, rh: undefined, rh2: 'C4w | C4w' }), /rh2/);
  assert.throws(() => validateSong({ ...tiny, changes: [{ bar: 2 }] }), /no cambia nada/);
  assert.throws(() => validateSong({ ...tiny, changes: [{ bar: 2, time: [3, 4] }] }), /compás|Compás/);
});

test('library rejects invalid or truncated source fields instead of changing the written score', () => {
  assert.throws(() => validateSong({ ...tiny, title: '  ' }), /title/);
  assert.throws(() => validateSong({ ...tiny, rh: 'C4q '.repeat(5010) }), /20000 caracteres/);
  assert.throws(() => validateSong({ ...tiny, changes: [{ bar: 2, key: 'constructor' }] }), /Tonalidad/);
});

test('hand selection keeps original section ids, hides empty passages and restarts an incoming tie only in an excerpt', () => {
  const song = validateSong({ ...tiny, rh: 'C#4w~ | C#4w | rw', lh: 'C3w | G2w | E3w',
    sections: [{ name: 'Sostenido', from: 2, to: 2 }, { name: 'Bajo solo', from: 3, to: 3 }] });
  const m = songMaterial(song, settings({ songHand: 'right', songSection: '0' }));
  assert.deepEqual(m.sections.map((s) => s.id), ['all', '0']);
  assert.deepEqual(m.compiled.perf.map((e) => [e.beat, e.notes]), [[0, [61]]]);
  assert.deepEqual(m.model.perf[0].notes, [43, 61]);
  assert.match(pieceSVG(m.compiled), /data-ev="0"/);
  assert.deepEqual(songMaterial(song, settings({ songHand: 'right' })).compiled.perf.map((e) => e.beat), [0]);
  assert.equal(songMaterial(song, settings({ songHand: 'left', songSection: '1' })).section.id, '1');
  assert.deepEqual(songMaterial(validateSong({ ...tiny, rh: 'rw | rw' }), settings({ songHand: 'right' })).hands, ['left']);
});

test('separate hands and metronome use the same fermata clock as the original', () => {
  const song = validateSong({ ...tiny, rh: 'C4h^ D4h | E4w', lh: 'C3h G3h | F3w',
    sections: [{ name: 'Inicio', from: 1, to: 1 }] });
  const m = songMaterial(song, settings({ songHand: 'left', songSection: '0', songMode: 'tempo', songAccomp: false }));
  assert.equal(m.accomp, null);
  assert.equal(m.compiled.perf[1].afterHold, true);
  const [left, right] = [55, 62].map((n) => pieceScript(m.model, 60).find((e) => e.notes[0] === n).t);
  assert.equal(left, 3.5);
  assert.equal(right, left);
  assert.equal(pieceScript(m.compiled, 60)[1].t, left);
  const script = pieceQuestionScript({ ...m, visualOnly: true, click: false });
  assert.equal(script.entryAt, 4 * 60 / m.bpm);
  assert.ok(Math.abs(script.scoreEndAt - script.entryAt - 5.5 * 60 / m.bpm) < 1e-9);
});

test('study chords require held notes but never expire; an unfinished take counts only completed attacks', () => {
  const f = new StudyFollower([{ notes: [60, 64], bar: 0 }, { notes: [67], bar: 1 }], { holdChord: true });
  assert.equal(f.press(60).type, 'partial');
  f.release(60);
  assert.equal(f.press(64).type, 'partial');
  assert.equal(f.press(60).type, 'advance');
  assert.equal(f.firstTry, 0.5);
  assert.deepEqual(f.barsWithErrors(), []);
});

test('one- and two-attack song excerpts are attainable without claiming rhythm that was not measured', () => {
  const played = [{ t: 100, midi: 60 }, { t: 1100, midi: 62 }];
  const perf = [{ beat: 0, notes: [60], bar: 0 }, { beat: 1, notes: [62], bar: 0 }];
  const options = { bpm: 60, shortExcerpt: true };
  const single = scorePerformance(perf.slice(0, 1), played.slice(0, 1), options);
  assert.equal(single.pass, true);
  assert.equal(single.rhythmScore, null);
  assert.equal(single.bpmPlayed, null);
  assert.equal(scorePerformance(perf, played, options).pass, true);
  assert.equal(scorePerformance(perf, played, { ...options, bpm: 90 }).pass, false);
  assert.equal(scorePerformance(perf, played.slice(0, 1), options).pass, false);
});

test('fast alternating thirty-seconds sound as separate notes and score as separate attacks', () => {
  const c = compilePiece(songPiece({ ...tiny, lh: '', rh: 'C4t D4t E4t F4t C4h. C4e' }));
  const events = pieceScript(c, 240);
  assert.ok(events[0].dur < events[1].t);
  const played = events.map(({ t, notes }) => ({ t: t * 1000, midi: notes[0] }));
  assert.equal(scorePerformance(c.perf, played, { bpm: 240 }).pass, true);
});

test('low notes, fingering and the octave line remain within the SVG', () => {
  const c = compilePiece(songPiece({ ...tiny, rhClef: 'bass', lh: '', rh: '{8vb} A0w/5^' }));
  const svg = pieceSVG(c);
  const [, top, height] = svg.match(/viewBox="0 (-?\d+) \d+ (\d+)"/);
  const ys = [...svg.matchAll(/<text [^>]*\by="(-?[\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(Math.max(...ys) + 10 < Number(top) + Number(height));
});

test('a fast fractional pickup opens input after the final count-in click but before the first written note', () => {
  const compiled = compilePiece(songPiece({ ...tiny, bpm: 240, pickup: 0.75, rh: 'C4e. | D4w', lh: '' }));
  const script = pieceQuestionScript({ compiled, bpm: 240, mode: 'tempo', visualOnly: true }, { subdivide: true });
  assert.ok(script.events.at(-1).t < script.responseAt);
  assert.ok(script.responseAt < script.entryAt);
});

test('written tempo changes drive engraving, playback, click, excerpts and timing feedback together', () => {
  const song = validateSong({ ...tiny, bpm: 120, rh: 'C4q D4q E4q F4q | G4q A4q B4q C5q', lh: '',
    tempoChanges: [{ bar: 2, bpm: 240 }, { bar: 1, beat: 3, bpm: 60 }],
    sections: [{ name: 'Final', from: 2, to: 2 }] });
  const m = songMaterial(song, settings({ songMode: 'tempo', songTempo: 50 }));
  const c = m.compiled;
  const expected = [0, 1, 2, 4, 6, 6.5, 7, 7.5];
  assert.deepEqual(pieceScript(c, m.bpm).map((e) => e.t), expected);
  assert.deepEqual(pieceClicks(c, m.bpm).map((e) => e.t), expected);
  assert.deepEqual([...pieceSVG(c).matchAll(/class="tempo-mark"[^>]*>♩ = (\d+)/g)].map((m) => Number(m[1])), [120, 60, 240]);
  const pace = { toPaced: (b) => pacedBeat(c, b), toWritten: (p) => writtenBeat(c, p) };
  const played = c.perf.map((e, i) => ({ t: expected[i] * 1000, midi: e.notes[0] }));
  const opts = { bpm: m.bpm, barStarts: c.barStarts, pace };
  assert.equal(scorePerformance(c.perf, played, opts).pass, true);
  assert.equal(scorePerformance(c.perf, played, { ...opts, pace: undefined }).pass, false);
  const extra = scorePerformance(c.perf, [...played, { t: 6750, midi: 90 }], opts).extras[0];
  assert.deepEqual([extra.bar, extra.beat], [1, 2.5]);
  const excerpt = songMaterial(song, settings({ songSection: '0', songTempo: 50 }));
  assert.equal(excerpt.bpm, 120);
  assert.deepEqual(pieceScript(excerpt.compiled, excerpt.bpm).map((e) => e.t), [0, 0.5, 1, 1.5]);
});

test('invalid or ambiguous tempo markers are rejected rather than silently moved', () => {
  assert.throws(() => validateSong({ ...tiny, tempoChanges: [{ bar: 1, bpm: 130 }] }), /tempo inicial/);
  assert.throws(() => validateSong({ ...tiny, tempoChanges: [{ bar: 2, beat: 5, bpm: 130 }] }), /compás 2/);
  assert.throws(() => validateSong({ ...tiny, tempoChanges: [{ bar: 2, bpm: 130 }, { bar: 2, bpm: 140 }] }), /misma posición/);
});

const phrase = 'C4q D4q E4q F4q | G4q A4q B4q C5q | D5q E5q F5q G5q';
function expressiveTake(kind, intervals, change = () => {}) {
  const song = validateSong({ ...tiny, bpm: 60, rh: phrase, lh: '', expression: kind ? [{ kind, from: 2, to: 2 }] : [] });
  const { compiled: c } = songMaterial(song, settings());
  let t = 2000;
  const played = c.perf.map((e, i) => {
    if (i) t += 1000 * (intervals[i - 5] ?? 1);
    return { t, midi: e.notes[0] };
  });
  change(played);
  return scorePerformance(c.perf, played, { bpm: 60, barStarts: c.barStarts, shortExcerpt: true, expression: expressionWindows(c) });
}

test('a written ritardando accepts different readings without shifting the following phrase or hiding a wrong pitch', () => {
  for (const intervals of [[1.07, 1.15, 1.21, 1.3], [1, 1.15, 1.29, 1.43]]) {
    const r = expressiveTake('rit', intervals);
    assert.equal(r.pass, true);
    assert.equal(r.bpmPlayed, 60);
    assert.equal(r.rhythmScore, 1);
    const wrong = expressiveTake('rit', intervals, (played) => { played[6].midi += 1; });
    assert.equal(wrong.events[6].status, 'wrong');
    assert.ok(wrong.pitchScore < 1);
  }
  assert.ok(expressiveTake(null, [1.07, 1.15, 1.21, 1.3]).rhythmScore < 1, 'the same timing is not excused outside an explicit marking');
});

test('accelerando and rubato are distinct from a reversal, restart or missing attack', () => {
  assert.equal(expressiveTake('accel', [0.95, 0.9, 0.8, 0.72]).rhythmScore, 1);
  assert.equal(expressiveTake('rubato', [0.9, 1.1, 0.94, 1.25]).rhythmScore, 1);
  assert.ok(expressiveTake('rit', [0.7, 0.7, 0.7, 0.7]).rhythmScore < 0.85);
  const stop = expressiveTake('rubato', [0.95, 3.4, 0.95, 1.2]);
  assert.equal(stop.pass, false);
  assert.ok(stop.stops > 0 || stop.missed > 0);
  const omitted = expressiveTake('rubato', [0.9, 1.1, 0.94, 1.25], (played) => played.splice(6, 1));
  assert.equal(omitted.events[6].status, 'missed');
});

test('an excerpt retains the expressive passage, while the original PDF direction is not inferred from MIDI', () => {
  const song = validateSong({ ...tiny, rh: phrase, lh: '', expression: [{ kind: 'rall', from: 1, to: 2 }],
    sections: [{ name: 'Práctica', from: 2, to: 3 }] });
  const { compiled: c } = songMaterial(song, settings({ songSection: '0' }));
  assert.match(pieceSVG(c), /class="expression-mark"[^>]*>rall\./);
  assert.deepEqual(expressionWindows(c).map((x) => [x.start, x.end]), [[0, 4]]);
  assert.throws(() => validateSong({ ...tiny, rh: phrase, lh: '', expression: [{ kind: 'rit', from: 1, to: 2 }, { kind: 'rubato', from: 2, to: 3 }] }), /solaparse/);
});

test('one written ornament does not make the surrounding steady pulse mechanically strict', () => {
  const song = validateSong({ ...tiny, bpm: 60, rh: 'C4t D4t E4e. F4e G4q A4q B4e | ' + phrase, lh: '' });
  const { compiled: c } = songMaterial(song, settings());
  const wiggle = [0, 92, 92, 0, 0, -92, -92, 0];
  const played = c.perf.map((e, i) => ({ t: 1000 + e.beat * 1000 + (i < 3 ? 0 : wiggle[(i - 3) % wiggle.length]), midi: e.notes[0] }));
  const opts = { bpm: 60, shortExcerpt: true };
  assert.equal(scorePerformance(c.perf, played, opts).pass, true);
  const wrong = played.map((p, i) => i === 9 ? { ...p, midi: p.midi + 1 } : p);
  assert.equal(scorePerformance(c.perf, wrong, opts).events[9].status, 'wrong');
});

test('a fermata in one hand allows the other hand to move within the lengthened span', () => {
  const song = validateSong({ ...tiny, bpm: 60, rh: 'C4q D4q E4q F4q | G4w', lh: 'C3h^ E3h | F3w' });
  const { compiled: c } = songMaterial(song, settings());
  const opts = { bpm: 60, shortExcerpt: true, boundedHolds: true, ...songTiming(c, false) };
  for (const fractions of [[0, 1.3, 2.55, 3.55, 4.55], [0, 1.7, 3.45, 4.45, 5.45]]) {
    const played = c.perf.flatMap((e, i) => e.notes.map((midi) => ({ t: 1000 + fractions[i] * 1000, midi })));
    assert.equal(scorePerformance(c.perf, played, opts).rhythmScore, 1);
  }
});

test('guided songs use the model fermata clock; independent playing does not grade the release delay', () => {
  const song = validateSong({ ...tiny, bpm: 60, rh: 'C4q D4q E4q^ F4q | G4q A4q B4q C5q', lh: '' });
  const { compiled: c } = songMaterial(song, settings());
  const guided = songTiming(c, true), free = songTiming(c, false);
  assert.equal(guided.followClock, true);
  assert.equal(free.followClock, false);
  const pitches = [60, 62, 64, 65, 67, 69, 71, 72];
  const evaluate = (timing, pause) => scorePerformance(c.perf, pitches.map((midi, i) => ({
    midi, t: 1000 + 1000 * (i + (i >= 3 ? pause : 0)),
  })), { bpm: 60, shortExcerpt: true, boundedHolds: true, ...timing });
  assert.equal(evaluate(guided, 0.75).rhythmScore, 1);
  assert.equal(evaluate(free, 0.32).rhythmScore, 1);
  assert.ok(evaluate(guided, 0.32).rhythmScore < 1);
  assert.equal(evaluate(free, 3).pass, true);
  assert.equal(evaluate(free, -0.5).events[3].status, 'early');
  assert.equal(free.manualFinish, true);
  assert.equal(guided.manualFinish, false);
  for (const beat of [0, 2, 2.25, 3, 4, 8]) {
    assert.ok(Math.abs(guided.pace.toWritten(guided.pace.toPaced(beat)) - beat) < 1e-9);
  }
});

test('an unguided fermata does not excuse a stop while the other voice still has notes to play', () => {
  const { compiled: c } = songMaterial(validateSong({ ...tiny, bpm: 60,
    rh: 'C4q D4q E4q F4q | G4w', lh: 'C3h^ E3h | F3w' }), settings());
  const played = [[0, 48], [0, 60], [4, 62], [5, 52], [5, 64], [6, 65], [7, 53], [7, 67]]
    .map(([t, midi]) => ({ t: t * 1000, midi }));
  const r = scorePerformance(c.perf, played, { bpm: 60, shortExcerpt: true, boundedHolds: true, ...songTiming(c, false) });
  assert.equal(r.longFermatas, 1);
  assert.equal(r.pass, false);
});

test('touching fermatas allow distinct holds while simultaneous signs count only once', () => {
  const { compiled: c } = songMaterial(validateSong({ ...tiny, bpm: 60,
    rh: 'C4q D4q^ E4q^ F4q | G4w', lh: 'C3q D3q^ E3q^ F3q | G3w' }), settings());
  assert.deepEqual(c.holds.map(({ beat, end }) => [beat, end]), [[1, 2], [2, 3]]);
  const evaluate = (timing, attacks) => scorePerformance(c.perf,
    c.perf.flatMap((e, i) => e.notes.map((midi) => ({ t: attacks[i] * 1000, midi }))),
    { bpm: 60, shortExcerpt: true, boundedHolds: true, ...timing });
  assert.equal(evaluate(songTiming(c, false), [0, 1, 4, 9, 10]).pass, true);
  const guided = songTiming(c, true);
  assert.deepEqual(c.perf.map((e) => guided.pace.toPaced(e.beat)), [0, 1, 2.75, 4.5, 5.5]);
});

test('an opening tempo direction is engraved but does not invent a span or transfer to later excerpts', () => {
  const song = validateSong({ ...tiny, rh: phrase, lh: '', bpm: 60, openingTempoText: 'Tempo rubato <libre>',
    sections: [{ name: 'Final', from: 2, to: 3 }] });
  const whole = songMaterial(song, settings()).compiled;
  const end = songMaterial(song, settings({ songSection: '0' })).compiled;
  assert.match(pieceSVG(whole), /♩ = 60 · Tempo rubato &#60;libre&#62;/);
  assert.doesNotMatch(pieceSVG(end), /Tempo rubato/);
  assert.deepEqual(expressionWindows(whole), []);
  assert.equal(songTiming(whole, false).followClock, false);
  assert.equal(songTiming(whole, true).followClock, true);
  assert.equal(songTiming(end, false).followClock, false);
});

test('a take drifting from the audible guide is not perfect even when its own pulse is steady', () => {
  const c = songMaterial(validateSong({ ...tiny, bpm: 60, rh: phrase, lh: '' }), settings()).compiled;
  const pitches = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79];
  const attempts = [1000, 1070].map((interval) => pitches.map((midi, i) => ({ midi, t: 140 + i * interval })));
  const results = attempts.map((played) => scorePerformance(c.perf, played, {
    bpm: 60, shortExcerpt: true, boundedHolds: true, ...songTiming(c, true),
  }));
  assert.equal(results[0].rhythmScore, 1);
  assert.equal(results[1].pitchScore, 1);
  assert.equal(results[1].tempoOk, true);
  assert.ok(results[1].rhythmScore < 0.85);
});

test('qualitative tempo directions keep printed bars through excerpts without creating a numeric tempo map', () => {
  const song = validateSong({ ...tiny, rh: phrase, lh: '', bpm: 60,
    tempoDirections: [{ bar: 2, kind: 'moltoRit' }, { bar: 3, kind: 'aTempo' }],
    sections: [{ name: 'Final', from: 2, to: 3 }] });
  const c = songMaterial(song, settings({ songSection: '0', songHand: 'right' })).compiled;
  assert.match(pieceSVG(c), /data-direction-bar="2"[^>]*>molto rit\./);
  assert.match(pieceSVG(c), /data-direction-bar="3"[^>]*>A tempo/);
  assert.doesNotMatch(pieceSVG(c), /expression-span/);
  for (const guided of [false, true]) {
    const timing = songTiming(c, guided);
    assert.deepEqual(c.perf.map((e) => timing.pace.toPaced(e.beat)), c.perf.map((e) => e.beat));
    assert.equal(timing.manualFinish, !guided);
    assert.equal(timing.advisory, !guided);
    assert.equal(timing.followClock, guided);
  }
  assert.throws(() => validateSong({ ...tiny, tempoDirections: [{ bar: 3, kind: 'rit' }] }), /Indicación de tempo/);
  assert.throws(() => validateSong({ ...tiny, tempoDirections: [{ bar: 1, kind: 'rit' }, { bar: 1, kind: 'accel' }] }), /una indicación por compás/);
});

test('a later unmarked excerpt restores strict practice only after an explicit return to tempo', () => {
  const song = (reset) => validateSong({ ...tiny, rh: phrase, lh: '', openingTempoText: 'Rubato',
    tempoDirections: reset ? [{ bar: 2, kind: 'aTempo' }] : [],
    sections: [{ name: 'Último compás', from: 3, to: 3 }] });
  for (const reset of [false, true]) {
    const c = songMaterial(song(reset), settings({ songSection: '0' })).compiled;
    assert.doesNotMatch(pieceSVG(c), /Rubato|A tempo/);
    assert.equal(songTiming(c, false).advisory, !reset);
  }
});

test('unguided qualitative feedback distinguishes a wrong note from a pulse comparison', () => {
  const c = songMaterial(validateSong({ ...tiny, rh: phrase, lh: '', bpm: 60,
    tempoDirections: [{ bar: 2, kind: 'moltoRubato' }] }), settings()).compiled;
  const timing = songTiming(c, false);
  const played = c.perf.map((e, i) => ({ midi: i === 7 ? e.notes[0] + 1 : e.notes[0], t: e.beat * 1000 + (i === 2 ? 380 : 0) }));
  const result = scorePerformance(c.perf, played, { bpm: 60, shortExcerpt: true, ...timing });
  const fb = pieceFeedback(result, { compiled: c, bpm: 60, timing });
  assert.equal(fb.advisory, true);
  assert.equal(fb.focusBar, 1);
  assert.equal(fb.shown[0].kind, 'pitch');
  assert.match(fb.tempo, /No hubo suficientes ataques comparables/);
  assert.ok(fb.problems.every((p) => p.kind !== 'timing'));
});

test('subdivision feedback ignores a phrase-level tempo change but finds a displaced offbeat', () => {
  const c = songMaterial(validateSong({ ...tiny, bpm: 60, lh: '',
    rh: 'C4e D4e E4e F4e G4h | A4e B4e C5e D5e E5h',
    tempoDirections: [{ bar: 1, kind: 'rubato' }, { bar: 2, kind: 'aTempo' }] }), settings()).compiled;
  const timing = songTiming(c, false);
  const played = c.perf.map((e, i) => ({ midi: e.notes[0], t: e.bar === 0 ? e.beat * 1500 : 6000 + e.inBar * 1000 + (i === 6 ? 280 : 0) }));
  const result = scorePerformance(c.perf, played, { bpm: 60, shortExcerpt: true, ...timing });
  const fb = pieceFeedback(result, { compiled: c, bpm: 60, timing });
  assert.ok(fb.problems.some((p) => p.kind === 'timing' && p.bar === 1 && p.inBar === 0.5), fb.tempo);
  assert.ok(fb.problems.every((p) => p.bar !== 0));
});

test('timing feedback locates thirds of a beat as triplets rather than sixteenths', () => {
  assert.equal(beatLabel(1 + 1/3), 'pulso 2 (2.ª parte del tresillo)');
  assert.equal(beatLabel(1 + 2/3), 'pulso 2 (3.ª parte del tresillo)');
  assert.equal(beatLabel(1.25), 'pulso 2 (2.ª semicorchea)');
});

test('written arpeggios keep their direction through excerpts and are optional in study', () => {
  const song = validateSong({ ...tiny, bpm: 60, rh: 'C4w~ | C4w',
    lh: '[F3 A3 C4]w!up | [F3 Ab3]w!down', sections: [{ name: 'Final', from: 2, to: 2 }] });
  const c = songMaterial(song, settings()).compiled;
  assert.match(pieceSVG(c), /class="arpeggio" data-direction="up"/);
  const cut = songMaterial(song, settings({ songSection: '0', songHand: 'left' })).compiled;
  assert.match(pieceSVG(cut), /class="arpeggio" data-direction="down"/);
  const demo = (compiled) => pieceQuestionScript({ compiled, bpm: 60, mode: 'tempo', song: true, visualOnly: true }, { model: true }).events.slice(4);
  assert.deepEqual(demo(c).slice(0, 3).map((e) => e.notes[0]), [53, 57, 60]);
  assert.ok(demo(c)[2].dur > 6, 'the shared key keeps the melodic tie duration');
  assert.deepEqual(demo(cut).map((e) => e.notes[0]), [56, 53]);
  const follower = new StudyFollower(c.perf, { holdChord: true });
  assert.equal(follower.press(53).type, 'partial');
  follower.release(53);
  assert.equal(follower.press(57).type, 'partial');
  follower.release(57);
  assert.equal(follower.press(60).type, 'advance');
  assert.throws(() => validateSong({ ...tiny, rh: 'C4w!down', lh: '' }), /arpegio necesita un acorde/);
});

test('song demonstration uses the audio timeline, not the unrolled notation or count-in keys', () => {
  const c = songMaterial(validateSong({ ...tiny, bpm: 120,
    rh: 'C4h.~ C4q~ | C4w | rw', lh: 'rw | [F3 A3]w!down | rw' }), settings()).compiled;
  const { events, demonstration: demo } = pieceQuestionScript({ compiled: c, bpm: 120, mode: 'tempo', song: true }, { model: true });
  assert.deepEqual(demo.barTimes, [2, 4, 6]);
  assert.deepEqual(demo.notes.map(({ attack, tieProgress, ...note }) => note), events.slice(4));
  assert.deepEqual(demo.notes.flatMap((e) => e.notes), [60, 57, 53]);
  assert.equal(demo.notes[1].t, demo.barTimes[1]);
  assert.ok(demo.notes[2].t > demo.notes[1].t);
  assert.ok(demo.notes[0].t + demo.notes[0].dur > demo.notes[2].t);
  const svg = pieceSVG(c, { labels: 'guide' });
  assert.match(svg, /data-bar="2" data-notes="60"[\s\S]*?class="note-label guide-label"[^>]*>Do<\/text>/);
  assert.equal((svg.match(/class="note-label guide-label"/g) ?? []).length, 4);
});

test('free ending displays diamonds but accepts different inversions and doublings, not an unrelated chord', () => {
  const song = validateSong({ ...tiny, bpm: 60, rh: 'C4q D4q E4q F4q | C5w^',
    lh: 'C3w | [C3 E3 G3]w^', freeEnding: true,
    sections: [{ name: 'Inicio', from: 1, to: 1 }, { name: 'Cierre', from: 2, to: 2 }] });
  const c = songMaterial(song, settings()).compiled;
  assert.equal([...pieceSVG(c).matchAll(/class="free-ending"/g)].length, 2);
  const cut = (section, hand = 'both') => songMaterial(song, settings({ songSection: section, songHand: hand })).compiled;
  assert.doesNotMatch(pieceSVG(cut('0')), /class="free-ending"/);
  assert.equal(cut('1').perf[0].freeEnding.needed, 3);
  assert.equal(cut('1', 'right').perf[0].freeEnding.needed, 1);
  assert.equal(cut('1', 'left').perf[0].freeEnding.needed, 1);
  assert.equal(new StudyFollower(cut('1', 'left').perf).press(67).type, 'done');
  const ending = cut('1'), evaluate = (notes) => scorePerformance(ending.perf, notes.map((midi, i) => ({ midi, t: i * 10 })),
    { bpm: 60, shortExcerpt: true, boundedHolds: true, ...songTiming(ending, false) });
  for (const notes of [[52, 55, 60, 72], [43, 64, 72]]) assert.equal(evaluate(notes).pass, true);
  assert.equal(evaluate([52, 56, 60]).pitchScore, 0);
  const roll = (times, notes = [52, 55, 60]) => notes.map((midi, i) => ({ midi, t: times[i] }));
  const timing = { bpm: 60, shortExcerpt: true, boundedHolds: true, ...songTiming(ending, false) };
  for (const songHand of ['left', 'right']) for (const songAccomp of [true, false]) {
    const spec = songMaterial(song, settings({ songSection: '1', songHand, songAccomp }));
    assert.equal(Boolean(spec.accomp), songAccomp);
    const opts = { ...timing, ...songTiming(spec.compiled, songAccomp) };
    assert.equal(scorePerformance(spec.compiled.perf, [{ midi: 79, t: 0 }], opts).pass, true);
    assert.equal(scorePerformance(spec.compiled.perf, [{ midi: 78, t: 0 }], opts).pass, false);
  }
  assert.equal(scorePerformance(ending.perf, roll([0, 145, 340]), timing).pass, true);
  assert.equal(scorePerformance(ending.perf, roll([0, 145, 800]), timing).pass, false);
  assert.equal(scorePerformance(ending.perf, roll([0, 145, 340], [52, 56, 60]), timing).pass, false);
  const lead = c.perf.slice(0, -1).flatMap((e) => e.notes.map((midi) => ({ midi, t: e.beat * 1000 })));
  const played = (edge) => [...lead, ...edge.map((e) => ({ ...e, t: e.t + 4000 }))];
  const fullTiming = { ...timing, ...songTiming(c, false) };
  for (const guided of [true, false]) {
    const opts = { ...timing, ...songTiming(c, guided) };
    const result = scorePerformance(c.perf, played(roll([0, 145, 340])), opts);
    assert.equal(result.pass, true);
    assert.equal(result.events.at(-1).attackTime, 4000);
    assert.deepEqual(result.extras, []);
  }
  assert.equal(scorePerformance(c.perf, played(roll([0, 145, 340], [52, 56, 60])), fullTiming).pass, false);
  const wrong = scorePerformance(c.perf, played([
    ...roll([0, 145, 340]), { midi: 61, t: 390 },
  ]), fullTiming);
  assert.equal(wrong.pass, false);
  assert.deepEqual(wrong.events.at(-1).played, [52, 55, 60, 61]);
  const follower = new StudyFollower(ending.perf, { holdChord: true });
  for (const m of [43, 64]) {
    assert.equal(follower.press(m).type, 'partial');
    follower.release(m);
  }
  assert.equal(follower.press(72).type, 'done');
  assert.throws(() => validateSong({ ...tiny, freeEnding: true }), /acorde mayor o menor/);
});

test('only the listening example changes pace for a bounded direction and returns to tempo', () => {
  const c = songMaterial(validateSong({ ...tiny, rh: phrase, lh: '', bpm: 60,
    tempoDirections: [{ bar: 1, kind: 'accel' }, { bar: 2, kind: 'moltoRit' }, { bar: 3, kind: 'aTempo' }] }), settings()).compiled;
  const q = { compiled: c, bpm: 60, mode: 'tempo', song: true, visualOnly: true, click: true };
  const model = pieceQuestionScript(q, { model: true }).events.slice(4);
  const delta = (i) => model[i + 1].t - model[i].t;
  assert.ok(delta(2) < delta(1) && delta(6) > delta(5));
  assert.ok(Math.abs(delta(9) - 1) < 1e-9);
  assert.deepEqual(pieceQuestionScript(q).events.slice(4).map((e) => e.t), c.perf.map((e) => e.beat + 4));
});

test('an unguided song does not time out before a slightly slower but valid reading can finish', () => {
  const song = validateSong({ ...tiny, bpm: 60, rh: Array(8).fill('C4q D4q E4q F4q').join(' | '), lh: '' });
  const { compiled: c } = songMaterial(song, settings());
  const guided = songTiming(c, true), free = songTiming(c, false);
  const performed = Array.from({ length: 32 }, (_, i) => ({ midi: [60, 62, 64, 65][i % 4], t: i * 1110 }));
  assert.equal(scorePerformance(c.perf, performed, { bpm: 60, shortExcerpt: true, boundedHolds: true, ...free }).pass, true);
  const last = performed.at(-1).t / 1000;
  assert.ok(last > guided.endBeat + 1.5);
  assert.ok(last < free.endBeat);
});

test('unguided rhythm does not carry a small offset into later bars, but still checks the downbeat', () => {
  const { compiled: c } = songMaterial(validateSong({ ...tiny, bpm: 60,
    rh: Array(12).fill('C4q D4q E4q F4q').join(' | '), lh: '' }), settings());
  let time = 0;
  const played = Array.from({ length: 48 }, (_, i) => {
    if (i) time += i < 24 && i % 4 !== 0 ? 1080 : 1000;
    return { midi: [60, 62, 64, 65][i % 4], t: time };
  });
  const opts = { bpm: 60, shortExcerpt: true, boundedHolds: true, ...songTiming(c, false) };
  assert.equal(scorePerformance(c.perf, played, opts).rhythmScore, 1);
  const delayed = played.map((e, i) => i >= 24 ? { ...e, t: e.t + 360 } : e);
  const result = scorePerformance(c.perf, delayed, opts);
  assert.equal(result.events[24].status, 'late');
  assert.equal(result.events[28].status, 'ok');
  const stopped = played.map((e, i) => i >= 25 ? { ...e, t: e.t + 1800 } : e);
  const stoppedResult = scorePerformance(c.perf, stopped, opts);
  assert.equal(stoppedResult.stops, 1);
  assert.equal(stoppedResult.events[25].status, 'late');
  assert.equal(stoppedResult.events[28].status, 'ok');
});

test('unguided phase centering cannot hide a compressed subdivision within each bar', () => {
  const { compiled: c } = songMaterial(validateSong({ ...tiny, bpm: 60,
    rh: Array(4).fill('C4e D4e E4e F4e G4e A4e B4e C5e').join(' | '), lh: '' }), settings());
  const played = c.perf.map((e, i) => ({
    midi: e.notes[0], t: (e.beat + (i % 8 >= 2 && i % 8 < 6 ? 0.32 : 0)) * 1000,
  }));
  const result = scorePerformance(c.perf, played, { bpm: 60, shortExcerpt: true, boundedHolds: true, ...songTiming(c, false) });
  assert.equal(result.pitchScore, 1);
  assert.equal(result.events[2].status, 'late');
  assert.equal(result.events[6].status, 'early');
  assert.equal(result.pass, false);
});

test('only independent, comparable tempo takes of the whole score establish its target tempo', () => {
  const song = validateSong({title: 'Prueba', id: 7001, format: 3, bpm: 120, rh: '(E4)q C4q D4q F4q | C4w', lh: 'C3w | C3w',
    sections: [{name:'A', from:1, to:1}]});
  song.id = 7001; // IDs are assigned by the library, outside validateSong.
  const m = songMaterial(song, {songMode:'tempo', songHand:'both'});
  const score = { mode:'tempo', bpm:120, tempo:1.077, pass:true, evidence:1, click:true, accomp:false };
  const make = (props = {}) => ({item:song.id, variant:songVariant(m), at:1000, ok:1, assisted:false, score, ...props});
  const bad = [make({assisted:true}), make({ok:0}), make({score:{...score, pass:false}}), make({score:{...score, evidence:undefined}}),
    make({score:{...score, mode:'study'}}), make({score:{...score, click:false}}), make({score:{...score, accomp:true}}),
    ...['right|all|100', 'both|0|100','both|all|100|rep','both|all|100|opt','both|all|100|transpose:1'].map(variant=>make({variant}))];
  for (const t of bad) assert.equal(songHistory([t], m).best, null);
  const old = normalizeProgress({}); old.exercises.songs.trials = [...bad,make()];
  const saved = normalizeProgress(old).exercises.songs.trials;
  assert.equal(songHistory(saved, m).best, 120);
  assert.equal(songHistory(saved, m).historical, 1);
  assert.equal(saved.at(-1).score.tempo, 1.077);
  const solo = songMaterial(validateSong({title:'Solo',id:7002,rh:'C4w',bpm:120}),{songMode:'tempo',songHand:'both'});
  solo.song.id = 7002;
  assert.equal(songHistory([make({item:solo.song.id,variant:songVariant(solo)})], solo).best, 120);
});

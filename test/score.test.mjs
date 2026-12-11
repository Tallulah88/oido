import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePiece, parseToken, parsePitch, pieceSVG, pieceScript, tieChains, handPiece, keyAlter, barOfBeat, barLen, dynamicAt } from '../public/js/score.js';
import { scorePerformance, groupOnsets, StudyFollower } from '../public/js/performance.js';
import { barExtract, pieceClicks, pieceQuestionScript, tieProgressEvents } from '../public/js/piece-session.js';
import { songPiece, validateSong } from '../public/js/songs.js';
import { correctionToken, moveFigureToRest } from '../public/js/score-correction.js';
import { measureEditorVoices, readMeasureSequence } from '../lib/score-measure-edit.mjs';

test('standard short figures preserve exact timing through editing, engraving and playback', () => {
  for (const [token, base, level] of [['u', 1 / 16, 4], ['v', 1 / 32, 5], ['a', 1 / 64, 6],
    ['b', 1 / 128, 7], ['c', 1 / 256, 8]]) {
    assert.equal(parseToken(`r${token}`).dur, base);
    assert.equal(parseToken(`C4${token}.`).dur, base * 1.5);
    assert.equal(correctionToken('C4q/3', { pitches: ['C4'], duration: token, dotted: true }), `C4${token}./3`);
    const voice = Array(1 / base).fill(`C4${token} r${token} C4${token} r${token}`).join(' ');
    const piece = songPiece(validateSong({ title: 'Short figures', key: 'C', time: [4, 4], bpm: 60, rh: voice }));
    const c = compilePiece(piece);
    assert.equal(c.staves[0].events[1].beat, base);
    const svg = pieceSVG(c);
    assert.ok(svg.includes(String.fromCodePoint(0xe4e5 + level)));
    assert.equal(pieceScript(c, 60)[1].t - pieceScript(c, 60)[0].t, base * 2);
    const sequence = readMeasureSequence(voice);
    assert.equal(sequence[1].at, base * 48);
    assert.equal(sequence[0].ticks, base * 48);
  }
  assert.equal(parseToken('rd').dur, 8);
  assert.equal(parseToken('C4l').dur, 16);
  assert.equal(parseToken('rm').dur, 32);
});

test('moves a marked figure only into a rest of matching onset and duration', () => {
  const voice = 'C4q {bass} [D4 F4]q!up E4h';
  assert.deepEqual(moveFigureToRest(voice, 2, 'G3q rq G3h'), ['C4q {bass} rq E4h', 'G3q [D4 F4]q!up G3h']);
  assert.equal(moveFigureToRest(voice, 2, 'rh G3h'), null);
  assert.equal(moveFigureToRest(voice, 2, 'G3q rq^ G3h'), null);
});

test('figure corrections replace selected marks without discarding fingering or fermata', () => {
  const note = { pitches: ['C4'], duration: 'q' };
  assert.equal(correctionToken('C4q/2^@mB3%staccato', { ...note,
    marks: { ornament: 'p', auxiliary: 'D4', articulation: 'tenuto' } }), 'C4q/2^@pD4%tenuto');
  assert.equal(correctionToken('C4q/2^@mB3%staccato', { ...note, marks: {} }), 'C4q/2^');
  assert.equal(correctionToken('[C4 E4]q/13!down', { ...note, pitches: ['C4', 'E4'],
    marks: { arpeggio: 'plain' } }), '[C4 E4]q/13!');
  assert.throws(() => correctionToken('C4q', { ...note, marks: { ornament: 'p', auxiliary: 'C4' } }),
    /alturas distintas/);
});

// Expected values below are written by hand from the notation, not produced by the compiler or the scorer.
const ODE = { key: 'C', time: [4, 4], staves: [{ clef: 'treble', voice: 'E4q E4q F4q G4q | G4q F4q E4q D4q | C4q C4q D4q E4q | E4q. D4e D4h' }] };
const ODE_BEATS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13.5, 14];
const ODE_MIDI = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62];

test('simple repeat visits the same written bars and cuts ties at the jump but not on the final pass', () => {
  const song = validateSong({ title: 'Repetición', time: [2, 4], rh: 'C4h | D4h | E4h~ | E4h | F4h',
    repeats: [{ from: 2, to: 3, times: 3, explicitStart: true }] });
  const c = compilePiece(songPiece(song));
  const q = { compiled: c, bpm: 120, song: true, visualOnly: true, click: true };
  const { demonstration, endAt } = pieceQuestionScript(q, { model: true });
  assert.deepEqual(demonstration.barOrder, [0, 1, 2, 1, 2, 1, 2, 3, 4]);
  assert.deepEqual(demonstration.barTimes, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(demonstration.notes.map((e) => [e.t, e.notes[0], e.attack]),
    [[1, 60, 0], [2, 62, 1], [3, 64, 2], [4, 62, 1], [5, 64, 2], [6, 62, 1], [7, 64, 2], [9, 65, 3]]);
  const chain = tieChains(c)[0], progress = demonstration.tieProgress.filter((item) => item.ref === chain.segments[0].ref);
  assert.deepEqual(progress.map(({ at, state }) => [at, state]), [
    [3, 'sounding'], [4, 'complete'], [5, 'sounding'], [6, 'complete'], [7, 'sounding'], [8, 'complete'],
  ], 'the written source head resets on each repeat, but the skipped continuation is not played early');
  const continuation = demonstration.tieProgress.filter((item) => item.ref === chain.segments[1].ref);
  assert.deepEqual(continuation.map(({ at, state }) => [at, state]), [[8, 'sounding'], [9, 'complete']]);
  const durations = demonstration.notes.filter((e) => e.notes[0] === 64).map((e) => e.dur);
  assert.deepEqual(durations.slice(0, 2), [1, 1]);
  assert.equal(durations[2], 2, 'the final pass sustains the tie for its full written duration');
  assert.equal(endAt, 10);
  assert.equal(pieceQuestionScript(q).scoreEndAt, 6);
  assert.deepEqual(pieceQuestionScript({ ...q, mode: 'study' }).events, []);
  assert.equal(c.bars, 5);
  assert.match(pieceSVG(c), /class="repeat-start"/);
  assert.match(pieceSVG(c), /class="repeat-end"/);
  assert.deepEqual(barExtract(c, 1, 2).repeats, [{ from: 0, to: 1, end: 1, times: 3, explicitStart: true }]);
  assert.doesNotMatch(pieceSVG(barExtract(c, 2, 4)), /class="repeat-(?:start|end)"/);
  assert.throws(() => validateSong({ ...song, repeats: [...song.repeats, { from: 3, to: 4, times: 2, explicitStart: true }] }),
    /no solaparse/);
});

test('tie progress follows individual chord notes and written time, independently of phrase slurs', () => {
  const song = validateSong({ title: 'Ligadura parcial', key: 'C', time: [4, 4], bpm: 60,
    rh: '[C4~ E4]h [C4 G4]h', lh: 'C3w',
    slurs: [{ hand: 'right', voice: 1, side: 'above', start: { bar: 1, beat: 1 }, end: { bar: 1, beat: 3 } }] });
  const c = compilePiece(songPiece(song)), chains = tieChains(c);
  assert.equal(chains.length, 1);
  assert.deepEqual(chains[0].segments.map(({ ref, beat, dur }) => [ref, beat, dur]), [['0:0:0', 0, 2], ['0:1:0', 2, 2]]);
  const script = pieceScript(c, 60, { trackScore: true });
  assert.deepEqual(script.filter((e) => e.notes[0] === 60).map((e) => e.dur), [4]);
  assert.match(pieceSVG(c), /class="score-note tie-note tie-pending" data-note-ref="0:0:0"/);
  assert.match(pieceSVG(c), /class="score-note tie-note tie-pending" data-note-ref="0:1:0"/);
  assert.match(pieceSVG(c), /class="phrase-slur"/);
  assert.match(pieceSVG(c), /class="tie"/);
  const demo = pieceQuestionScript({ compiled: c, bpm: 60, song: true, mode: 'tempo' }, { model: true }).demonstration;
  assert.deepEqual(tieProgressEvents(demo.notes).map(({ at, ref, state }) => [at, ref, state]), [
    [4, '0:0:0', 'sounding'], [6, '0:0:0', 'complete'],
    [6, '0:1:0', 'sounding'], [8, '0:1:0', 'complete'],
  ]);
});

test('first and second endings follow the written branches without altering practice bars', () => {
  const song = validateSong({ title: 'Casillas', time: [2, 4], rh: 'C4h | D4h | E4h | F4h | G4h',
    repeats: [{ from: 1, to: 3, times: 2, explicitStart: true, firstEnding: 3, secondEndingEnd: 4 }] });
  const c = compilePiece(songPiece(song));
  const { demonstration } = pieceQuestionScript({ compiled: c, bpm: 120, song: true }, { model: true });
  assert.deepEqual(demonstration.barOrder, [0, 1, 2, 0, 1, 3, 4]);
  assert.deepEqual(demonstration.notes.map((e) => e.notes[0]), [60, 62, 64, 60, 62, 65, 67]);
  assert.match(pieceSVG(c), /Primera vez/);
  assert.match(pieceSVG(c), /Segunda vez/);
  assert.deepEqual(barExtract(c, 0, 2).repeats, []);
  assert.equal(c.bars, 5);
});

test('6/8 keeps its signature and dotted-quarter pulse even next to an equally long 3/4 bar', () => {
  const compiled = compilePiece({ key: 'C', time: [3, 4], bpm: 120, changes: [{ bar: 1, time: [6, 8] }],
    staves: [{ clef: 'treble', voice: 'C4h. | C4e D4e E4e F4e G4e A4e' }] });
  assert.deepEqual(compiled.barLens, [3, 3]);
  assert.deepEqual(pieceClicks(compiled, 120).map((event) => event.t), [0, 0.5, 1, 1.5, 2.25]);
  assert.equal((pieceSVG(compiled).match(/class="beam"/g) ?? []).length, 2);
  assert.ok(pieceSVG(compiled).includes('\uE088'), 'the 8 denominator is engraved at the meter change');
  const excerpt = barExtract(compiled, 1);
  assert.deepEqual(excerpt.time, [6, 8]);
  const model = pieceQuestionScript({ compiled: excerpt, bpm: 120, song: true }, { model: true });
  assert.deepEqual(model.events.slice(0, 2).map((event) => event.t), [0, 0.75]);
  assert.equal(model.demonstration.barTimes[0], 1.5);
});

test('explicit partial bars shorten the clock without changing the printed meter or padding a voice', () => {
  const song = validateSong({ title: 'Barra parcial', time: [4, 4], bpm: 60, rh: 'C4w | D4h. | E4w',
    partialBars: [{ bar: 2, beats: 3 }] });
  const c = compilePiece(songPiece(song));
  assert.deepEqual(c.barStarts, [0, 4, 7]);
  assert.deepEqual(c.timeBars, [[4, 4], [4, 4], [4, 4]]);
  assert.deepEqual(pieceScript(c, 60).map((e) => e.t), [0, 4, 7]);
  const excerpt = barExtract(c, 1);
  assert.equal(excerpt.totalBeats, 3);
  assert.equal(pieceClicks(excerpt, 60).length, 3);
  assert.match(pieceSVG(excerpt), /Compás parcial 2/);
  assert.throws(() => validateSong({ ...song, lh: 'C3w | C3h | C3w' }), /dura 2 pulsos, no 3/);
});

test('compound and cut-time passages count their own pulses and engrave a two-digit meter', () => {
  const twelve = 'C4e D4e E4e '.repeat(4).trim();
  const compiled = compilePiece({ key: 'C', time: [2, 2], bpm: 120,
    changes: [{ bar: 1, time: [12, 8] }, { bar: 2, time: [3, 8] }, { bar: 3, time: [9, 8] }],
    staves: [{ clef: 'treble', voice: `C4w | ${twelve} | C4q. | C4h. D4q.` }] });
  assert.deepEqual(compiled.barLens, [4, 6, 1.5, 4.5]);
  assert.deepEqual(pieceClicks(compiled, 120).map((e) => e.t), [0, 1, 2, 2.75, 3.5, 4.25, 5, 5.25, 5.5, 5.75, 6.5, 7.25]);
  const cut = barExtract(compiled, 1);
  const svg = pieceSVG(cut);
  assert.equal((svg.match(/class="beam"/g) ?? []).length, 4);
  assert.match(svg, /\uE081<\/text><text[^>]+>\uE082<\/text>/u);
  const played = pieceQuestionScript({ compiled: cut, bpm: 120, song: true }, { model: true });
  assert.equal(played.demonstration.barTimes[0], 3);
  assert.throws(() => compilePiece({ key: 'C', time: [7, 8], staves: [{ clef: 'treble', voice: 'C4h. C4e' }] }), /Compás no admitido/);
});

test('a section inherits written dynamics without inventing a printed mark or changing practice timing', () => {
  const song = validateSong({ title: 'Dinámicas', time: [2, 4], rh: 'C4h | D4q E4q', lh: 'C3h | C3h',
    dynamics: [{ bar: 1, kind: 'p' }, { bar: 2, beat: 2, kind: 'f', hand: 'right' }] });
  const full = compilePiece(songPiece(song));
  const section = barExtract(full, 1);
  const notes = pieceScript(section, 60);
  assert.deepEqual(notes.map((note) => note.t), [0, 0, 1]);
  assert.equal(notes[0].vel, notes[1].vel);
  assert.ok(notes[2].vel > notes[0].vel);
  assert.deepEqual(section.perf.map((event) => event.beat), [0, 1]);
  assert.match(pieceSVG(section), /data-dynamic="f"/);
  assert.doesNotMatch(pieceSVG(section), /data-dynamic="p"/);
  assert.throws(() => validateSong({ ...song, dynamics: [{ bar: 2, beat: 3, kind: 'p' }] }), /Dinámica no válida/);
});

test('a crescendo needs coherent end levels and preserves its right-hand ramp when practising an excerpt', () => {
  const song = validateSong({ title: 'Regulador', time: [2, 4], rh: 'C4q D4q | E4q F4q', lh: 'C3h | G3h',
    wedges: [{ hand: 'right', kind: 'crescendo', start: { bar: 1, beat: 1 }, end: { bar: 2, beat: 2 } }],
    dynamics: [{ bar: 1, kind: 'p' }, { bar: 2, beat: 2, kind: 'f', hand: 'right' }] });
  const c = compilePiece(songPiece(song));
  const p = dynamicAt(c, 'right', 0), f = dynamicAt(c, 'right', 3);
  assert.equal(dynamicAt(c, 'right', 1), p + (f - p) / 3);
  assert.equal(dynamicAt(c, 'left', 2), p);
  assert.equal((pieceSVG(c, { maxBars: 1 }).match(/class="dynamic-wedge"/g) ?? []).length, 2);
  const excerpt = barExtract(c, 1);
  assert.equal(dynamicAt(excerpt, 'right', 0), dynamicAt(c, 'right', 2));
  assert.match(pieceSVG(excerpt), /data-wedge="crescendo"/);
  const unknown = compilePiece(songPiece({ ...song, dynamics: [song.dynamics[0]] }));
  assert.equal(dynamicAt(unknown, 'right', 2), p);
  assert.match(pieceSVG(unknown), /data-wedge="crescendo"/);
  assert.deepEqual(c.perf, unknown.perf);
});

test('a phrase slur survives system and exercise cuts without changing ties, notes or timing', () => {
  const song = validateSong({ title: 'Frase', time: [2, 4], rh: 'C4q D4q~ | D4q E4q', lh: 'C3h | G3h',
    slurs: [{ hand: 'right', voice: 1, side: 'above', start: { bar: 1, beat: 1 }, end: { bar: 2, beat: 1 } }] });
  const piece = songPiece(song);
  const played = compilePiece(piece);
  const bare = compilePiece({ ...piece, slurs: [] });
  assert.deepEqual(pieceScript(played, 80), pieceScript(bare, 80));
  assert.deepEqual(played.perf.map((e) => e.notes), bare.perf.map((e) => e.notes));
  assert.equal((pieceSVG(played, { maxBars: 1 }).match(/class="phrase-slur"/g) ?? []).length, 2);
  const second = barExtract(played, 1, 1, { restartTies: true });
  assert.equal(second.slurs[0].start.open, true);
  assert.match(pieceSVG(second), /class="phrase-slur"/);
  assert.throws(() => validateSong({ ...song, slurs: [{ ...song.slurs[0], end: { bar: 2, beat: 1.5 } }] }),
    /dos notas de la misma voz/);
});

test('articulations engrave and shape the model without moving practice attacks', () => {
  const c = compilePiece({ key: 'C#', time: [4, 4], staves: [{ clef: 'treble', voice: 'C#4q%staccato D#4q%tenuto E#4q%accent F#4q' }] });
  const svg = pieceSVG(c);
  assert.equal((svg.match(/\uE262/g) ?? []).length, 7);
  for (const symbol of ['staccato', 'tenuto', 'accent']) assert.ok(svg.includes(`data-articulation="${symbol}"`));
  assert.deepEqual(c.perf.map((e) => e.beat), [0, 1, 2, 3]);
  const model = pieceScript(c, 60);
  assert.ok(model[0].dur < model[3].dur && model[1].dur > model[3].dur);
  assert.ok(model[2].vel > model[3].vel);
});

test('pitch spelling, key signatures and token syntax', () => {
  assert.deepEqual([parsePitch('C4').midi, parsePitch('F#4').midi, parsePitch('Bb3').midi, parsePitch('A0').midi], [60, 66, 58, 21]);
  assert.equal(parsePitch('Cb4').midi, 59); // spelled as C flat, sounds B3
  assert.throws(() => parsePitch('G9'));
  assert.equal(parseToken('Bb3h.').dur, 3);
  assert.equal(parseToken('rs').rest, true);
  assert.throws(() => parseToken('C4x'));
  assert.throws(() => parseToken('[C4 C4]q'));
  assert.equal(keyAlter(3, 'G'), 1); assert.equal(keyAlter(3, 'D'), 0);
  assert.equal(keyAlter(-2, 'E'), -1); assert.equal(keyAlter(-2, 'A'), 0);
});

test('a piece compiles to the attacks a pianist actually plays', () => {
  const c = compilePiece(ODE);
  assert.deepEqual(c.perf.map((e) => e.beat), ODE_BEATS);
  assert.deepEqual(c.perf.map((e) => e.notes[0]), ODE_MIDI);
  assert.deepEqual(c.perf.map((e) => e.bar), [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3]);
  assert.throws(() => compilePiece({ key: 'C', staves: [{ clef: 'treble', voice: 'C4q D4q E4q' }] }), /dura 3/);
  // A tie sustains: the second C is not a new attack.
  const tied = compilePiece({ key: 'C', time: [3, 4], staves: [{ clef: 'treble', voice: 'C4h D4q~ | D4q E4h' }] });
  assert.deepEqual(tied.perf.map((e) => [e.beat, e.notes[0]]), [[0, 60], [2, 62], [4, 64]]);
  assert.throws(() => compilePiece({ key: 'C', time: [2, 4], staves: [{ clef: 'treble', voice: 'C4q~ D4q' }] }), /Ligadura/);
});

test('grand staff merges simultaneous hands and keeps hands separable', () => {
  const piece = { key: 'G', time: [3, 4], staves: [
    { clef: 'treble', voice: 'B4q A4q G4q | F#4h. ' },
    { clef: 'bass', voice: '[G2 D3]h. | [D3 C4]h.' }] };
  const c = compilePiece(piece);
  assert.deepEqual(c.perf.map((e) => [e.beat, e.notes]), [[0, [43, 50, 71]], [1, [69]], [2, [67]], [3, [50, 60, 66]]]);
  assert.deepEqual(c.perf[0].hands.sort(), ['left', 'right']);
  const lh = compilePiece(handPiece(piece, 'left'));
  assert.deepEqual(lh.perf.map((e) => e.notes), [[43, 50], [50, 60]]);
  assert.equal(pieceScript(c, 60).filter((e) => e.t === 0).length, 3);
});

test('engraving prints only the accidentals the reader needs and every attack can be marked', () => {
  // G major: F# is in the key signature; the natural must be printed, and the sharp again after it in the same bar.
  const c = compilePiece({ key: 'G', staves: [{ clef: 'treble', voice: 'F#4q F4q F4q F#4q | F#4q Bb4q B4q Bb4q' }] });
  const svg = pieceSVG(c);
  assert.deepEqual(c.staves[0].events[0].notes.map((n) => n.show), [null]);
  assert.deepEqual(c.staves[0].events.map((e) => e.notes[0].show), [null, 0, null, 1, null, -1, 0, -1]);
  assert.equal((svg.match(/class="score-event/g) ?? []).length, 8);
  assert.equal((svg.match(/\uE262/g) ?? []).length, 1 + 1); // key signature + the restored sharp
  assert.match(svg, /role="img" aria-label="Sol mayor, compás 4\/4, 2 compases/);
  const marked = pieceSVG(c, { statuses: { 1: 'wrong' }, barMarks: { 1: 'focus' } });
  assert.match(marked, /class="score-event ev-wrong" data-ev="1"/);
  assert.match(marked, /bar-mark bar-focus/);
  // Eighths in one beat share a beam; a quarter has no flag.
  const beams = pieceSVG(compilePiece({ key: 'C', time: [2, 4], staves: [{ clef: 'treble', voice: 'C5e D5e E5q' }] }));
  assert.equal((beams.match(/class="beam"/g) ?? []).length, 1);
  assert.doesNotMatch(beams, /\uE240|\uE241/);
});

// Performances at 60 bpm (1000 ms per beat) with a constant 150 ms delay, as a USB/audio chain could add.
const LAT = 150;
const play = (beats, midis, warp = (b) => b * 1000) => beats.map((b, i) => ({ t: warp(b) + LAT, midi: midis[i] }));
const statuses = (r) => r.events.map((e) => e.status);

test('a clean performance passes regardless of constant latency', () => {
  const c = compilePiece(ODE);
  const r = scorePerformance(c.perf, play(ODE_BEATS, ODE_MIDI), { bpm: 60 });
  assert.ok(r.pass);
  assert.equal(r.pitchScore, 1); assert.equal(r.rhythmScore, 1); assert.equal(r.continuity, 1);
  assert.ok(Math.abs(r.tempoRatio - 1) < 0.01);
});

test('one wrong note is reported once and does not drag the rest of the bar', () => {
  const c = compilePiece(ODE), midis = [...ODE_MIDI];
  midis[5] = 64; // E instead of F in bar 2
  const r = scorePerformance(c.perf, play(ODE_BEATS, midis), { bpm: 60 });
  assert.deepEqual(statuses(r).map((s, i) => s === 'ok' ? '.' : `${i}:${s}`).filter((s) => s !== '.'), ['5:wrong']);
  assert.equal(r.worstBar, 1);
  assert.equal(r.rhythmScore, 1);
});

test('a missing attack and an extra attack are located without a cascade', () => {
  const c = compilePiece(ODE);
  const beats = ODE_BEATS.filter((_, i) => i !== 9), midis = ODE_MIDI.filter((_, i) => i !== 9);
  const missing = scorePerformance(c.perf, play(beats, midis), { bpm: 60 });
  assert.deepEqual(statuses(missing).map((s, i) => s === 'ok' ? null : `${i}:${s}`).filter(Boolean), ['9:missed']);
  const extra = scorePerformance(c.perf, play([...ODE_BEATS, 6.5], [...ODE_MIDI, 63]), { bpm: 60 });
  assert.ok(statuses(extra).every((s) => s === 'ok'));
  assert.equal(extra.extras.length, 1);
  assert.deepEqual([extra.extras[0].bar, extra.extras[0].beat], [1, 3.5]);
  assert.ok(extra.pitchScore < 1);
});

test('a stop is a continuity problem, not a chain of late notes', () => {
  const c = compilePiece(ODE);
  const r = scorePerformance(c.perf, play(ODE_BEATS, ODE_MIDI, (b) => (b >= 8 ? b + 2.5 : b) * 1000), { bpm: 60 });
  assert.equal(r.stops, 1);
  assert.ok(statuses(r).every((s) => s === 'ok'));
  assert.ok(r.continuity < 1);
  assert.equal(r.pass, false);
  const hesitation = scorePerformance(c.perf, play(ODE_BEATS, ODE_MIDI, (b) => (b >= 8 ? b + 0.7 : b) * 1000), { bpm: 60 });
  assert.equal(hesitation.stops, 0);
  assert.equal(hesitation.hesitations, 1);
});

test('tempo, a misplaced attack and rolled chords are told apart', () => {
  const c = compilePiece(ODE);
  const slow = scorePerformance(c.perf, play(ODE_BEATS, ODE_MIDI, (b) => b * 1333), { bpm: 60 });
  assert.ok(statuses(slow).every((s) => s === 'ok'));
  assert.equal(slow.tempoOk, false);
  assert.ok(Math.abs(slow.tempoRatio - 0.75) < 0.02);
  const late = scorePerformance(c.perf, play(ODE_BEATS.map((b, i) => (i === 6 ? b + 0.4 : b)), ODE_MIDI), { bpm: 60 });
  assert.deepEqual(statuses(late).map((s, i) => s === 'ok' ? null : `${i}:${s}`).filter(Boolean), ['6:late']);
  const chords = compilePiece({ key: 'C', staves: [{ clef: 'treble', voice: '[C4 E4 G4]q [D4 F4 A4]q [E4 G4 C5]h' }] });
  const rolled = [[0, 60], [40, 64], [150, 67], [1000, 62], [1010, 65], [1020, 69], [2000, 64], [2005, 67], [2010, 72]].map(([t, midi]) => ({ t, midi }));
  const rr = scorePerformance(chords.perf, rolled, { bpm: 60 });
  assert.deepEqual(statuses(rr), ['ok', 'ok', 'ok']);
  assert.equal(rr.extras.length, 0);
  const partial = scorePerformance(chords.perf, rolled.filter((n) => n.midi !== 65), { bpm: 60 });
  assert.equal(partial.events[1].status, 'partial');
});

test('rhythm reading ignores pitch and reports missing, extra and early attacks', () => {
  const rhythm = compilePiece({ key: 'C', staves: [{ clef: 'rhythm', voice: 'C5q C5e C5e rq C5q | C5h. C5q' }] });
  const expected = [0, 1, 1.5, 3, 4, 7];
  assert.deepEqual(rhythm.perf.map((e) => e.beat), expected);
  const any = (beats) => beats.map((b) => ({ t: b * 750 + 90, midi: 72 + (b * 2) % 5 }));
  const ok = scorePerformance(rhythm.perf, any(expected), { bpm: 80, wildcard: true });
  assert.ok(ok.pass);
  assert.equal(ok.pitchScore, null);
  const filled = scorePerformance(rhythm.perf, any([0, 1, 1.5, 2, 3, 4, 7]), { bpm: 80, wildcard: true }); // played on the rest
  assert.equal(filled.extras.length, 1);
  assert.deepEqual([filled.extras[0].bar, filled.extras[0].beat], [0, 3]);
  assert.ok(filled.events.every((e) => e.status === 'ok'));
  const short = scorePerformance(rhythm.perf, any([0, 1, 1.5, 3, 4, 6]), { bpm: 80, wildcard: true }); // dotted half cut short
  assert.equal(short.events[5].status, 'early');
  assert.equal(short.pass, false);
});

test('chord grouping and the free-tempo study follower', () => {
  assert.deepEqual(groupOnsets([{ t: 0, midi: 60 }, { t: 50, midi: 64 }, { t: 400, midi: 62 }]).map((g) => g.notes), [[60, 64], [62]]);
  const c = compilePiece({ key: 'C', staves: [{ clef: 'treble', voice: 'C4q [E4 G4]q F4h' }] });
  const f = new StudyFollower(c.perf);
  assert.equal(f.press(60).type, 'advance');
  assert.equal(f.press(65).type, 'wrong');
  assert.equal(f.press(64).type, 'partial');
  assert.equal(f.press(67).type, 'advance');
  assert.equal(f.press(65).type, 'done');
  assert.deepEqual(f.errors, [0, 1, 0]);
  assert.deepEqual(f.barsWithErrors(), [0]);
  assert.ok(Math.abs(f.firstTry - 2 / 3) < 1e-9);
});

test('a rolled chord completed late but with a wrong key in it is not graded correct', () => {
  const c = compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: '[C4 E4 G4]h [D4 F4 A4]h' }] });
  const r = scorePerformance(c.perf, [[0, 60], [20, 64], [25, 66], [150, 67], [2000, 62], [2010, 65], [2020, 69]].map(([t, midi]) => ({ t, midi })), { bpm: 60 });
  assert.equal(r.events[0].status, 'partial');
  assert.equal(r.events[1].status, 'ok');
  assert.ok(r.pitchScore < 1);
});

test('an extra key just before a barline is located on beat 1 of the next bar, never on beat 5', () => {
  const c = compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: 'C4q D4q E4q F4q | G4q A4q B4q C5q' }] });
  const played = [0, 1, 2, 3, 4, 5, 6, 7].map((b, i) => ({ t: b * 1000, midi: c.perf[i].notes[0] }));
  const r = scorePerformance(c.perf, [...played, { t: 3800, midi: 50 }], { bpm: 60, barBeats: 4 });
  assert.deepEqual(r.extras.map(({ bar, beat }) => ({ bar, beat })), [{ bar: 1, beat: 1 }]);
});

test('fast alternating sixteenths on two keys are separate attacks, not chords', () => {
  const c = compilePiece({ key: 'C', time: [2, 4], staves: [{ clef: 'rhythm', hand: 'any', voice: 'C4s C4s C4s C4s C4s C4s C4s C4s' }] });
  const s = 60000 / 160 / 4; // 94 ms at 160 bpm
  const played = c.perf.map((e, i) => ({ t: 300 + i * s + [-6, 4, -2, 7, -5, 3, 0, -4][i], midi: i % 2 ? 62 : 60 }));
  const r = scorePerformance(c.perf, played, { bpm: 160, barBeats: 2, wildcard: true });
  assert.equal(r.missed, 0);
  assert.ok(r.pass);
});

// Song notation: metre/key changes, triplets, 32nds, ties on one chord note, a second voice, clef changes and 8va/8vb.
const ADV = { key: 'D', time: [3, 4], pickup: 1, changes: [{ bar: 3, key: 'F', time: [4, 4] }], staves: [
  { clef: 'treble', hand: 'right', voice: 'A4q | D5e3 E5e3 F#5e3 G5h | [A4~ C#5]h. | A4q. Bb4t A4t G4s F4h | {8va} C6w' },
  { clef: 'treble', hand: 'right', layer: 2, voice: 'rq | rh. | rh. | D4w | rw' },
  { clef: 'bass', hand: 'left', voice: 'rq | D3h. | {treble} A4h. | {bass} D3w | {8vb} C2w' }] };

test('duplets retain written eighths, playback timing and their figure correction', () => {
  const voice = `${correctionToken('D4e2', { pitches: ['E4'], duration: 'e', tuplet: '2' })} F4e2 G4q.`;
  const compiled = compilePiece({ key: 'C', time: [6, 8], staves: [{ clef: 'treble', hand: 'right', voice }] });
  assert.deepEqual(compiled.perf.map((event) => event.beat), [0, 0.75, 1.5]);
  assert.deepEqual(compiled.staves[0].events.map(({ base, dotted }) => [base, dotted]),
    [[0.5, false], [0.5, false], [1, true]]);
  assert.match(pieceSVG(compiled), /class="tuplet"[^>]*>2<\/text>/);
  const events = readMeasureSequence(voice, 3);
  assert.deepEqual(events.slice(0, 2).map(({ at, ticks, duplet }) => [at, ticks, duplet]),
    [[0, 36, true], [36, 36, true]]);
  assert.deepEqual(measureEditorVoices({ operation: { sequences: [{ staff: 1, voice: '1', events }] } }),
    { '1:1': 'E4e2 F4e2 G4q.' });
});

test('song notation: tuplets, 32nds, metre and key changes, a second voice, clef and octave directives', () => {
  const t = parseToken('D5e3');
  assert.ok(Math.abs(t.dur - 1 / 3) < 1e-9);
  assert.equal(t.tuplet, 3);
  assert.equal(parseToken('C5t').dur, 0.125);
  const c = compilePiece(ADV);
  assert.deepEqual(c.barLens, [3, 3, 3, 4, 4]); // the pickup bar keeps the full 3/4 length, written from beat -2
  assert.deepEqual(c.barStarts, [-2, 1, 4, 7, 11]);
  assert.equal(c.totalBeats, 15);
  assert.deepEqual(c.keyBars, ['D', 'D', 'D', 'F', 'F']);
  assert.deepEqual([barOfBeat(c, 0), barOfBeat(c, 6.99), barOfBeat(c, 7), barOfBeat(c, 14.5)], [0, 2, 3, 4]);
  assert.equal(barLen(c, 3), 4);
  const onsets = c.perf.map((e) => [e.beat, ...e.notes]);
  // Triplet eighths on 1, 1⅓, 1⅔; the tied A4 is not struck again in bar 4 but the second voice's D4 is.
  assert.deepEqual(onsets.slice(1, 5).map(([b]) => Math.round(b * 3)), [3, 4, 5, 6]);
  assert.deepEqual(onsets.find(([b]) => b === 7).slice(1).sort(), [50, 62]);
  assert.deepEqual(onsets.filter(([b]) => b > 8 && b < 9).map(([b, n]) => [b, n]), [[8.5, 70], [8.625, 69], [8.75, 67]]);
  // Pitches are the sounding ones: 8va and 8vb only move the written notes.
  assert.deepEqual(onsets.at(-1).slice(1).sort(), [36, 84]);
  const right = c.staves[0].events.at(-1), left = c.staves[2].events;
  assert.equal(right.ott, 1);
  assert.equal(left.at(-1).ott, -1);
  assert.deepEqual(left.map((e) => e.clef), ['bass', 'bass', 'treble', 'bass', 'bass']);
  assert.equal(c.staves[1].layer, 2);
  assert.throws(() => compilePiece({ ...ADV, changes: [{ bar: 2, time: [4, 4] }] }), /dura 3 pulsos, no 4/);
  const svg = pieceSVG(c, { width: 620, maxBars: 3 });
  assert.equal((svg.match(/<svg/g) ?? []).length, 1);
  assert.ok(!/NaN|undefined/.test(svg));
  assert.ok(svg.includes('8va') && svg.includes('8vb'));
  assert.ok(svg.includes(String.fromCodePoint(0xe07a))); // the treble clef change in the left hand
});

test('engraving: high first-system marks stay inside the view, and a rest both voices share is printed once', () => {
  const high = compilePiece({ key: 'C', time: [4, 4], staves: [
    { clef: 'treble', hand: 'right', voice: '{8va} [B5 B6]e E5e F#5e E5e B5e E5e F#5e E5e' },
    { clef: 'bass', hand: 'left', voice: 'C3w' }] });
  const top = Number(pieceSVG(high).match(/viewBox="0 (-?[\d.]+) /)[1]);
  const y8va = Number(pieceSVG(high).match(/<g class="ottava"><text x="[\d.]+" y="(-?[\d.]+)"/)[1]);
  assert.ok(y8va - 15 >= top, `8va at ${y8va} must be inside a view starting at ${top}`);
  assert.match(pieceSVG(compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: 'C5w' }] })), /viewBox="0 0 /);
  const shared = compilePiece({ key: 'C', time: [4, 4], staves: [
    { clef: 'treble', hand: 'right', voice: 'C5e D5e E5h rq' },
    { clef: 'treble', hand: 'right', layer: 2, voice: 'C4h. rq' }] });
  assert.equal((pieceSVG(shared).match(/class="score-rest"/g) ?? []).length, 1);
});
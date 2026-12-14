import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compilePiece, pieceSVG, pieceScript, tieChains, KEYS, spelled } from '../public/js/score.js';
import { validateSong, songMaterial, songs, registerLibrary } from '../public/js/songs.js';
import { sameModeKeys, keyInterval, keyBySemitones, songTransport, transposeScore, pianoRange } from '../public/js/transpose.js';
import { practiceScope } from '../public/js/practice.js';
import { normalizeProgress } from '../public/js/model.js';
import { pieceQuestionScript } from '../public/js/piece-session.js';
import { validateEvents, schedule } from '../public/js/midi-events.js';
import { liveEvents } from '../lib/live-host.mjs';
import { SampleEngine } from '../public/js/audio.js';
import { scorePerformance, StudyFollower } from '../public/js/performance.js';

const load = (name) => validateSong(JSON.parse(fs.readFileSync(new URL(`../docs/ia/ejemplos/${name}.json`, import.meta.url))));
const notes = (c) => c.staves.flatMap((s) => s.events.flatMap((e) => e.notes));
const pitches = (c) => notes(c).map((n) => n.midi);
const names = (c) => notes(c).map((n) => `${n.step}${n.alter === -1 ? 'b' : n.alter === 1 ? '#' : ''}${n.octave}`);
const base = () => validateSong({ title: 'Control en si bemol', format: 2, key: 'Bb', time: [4, 4], bpm: 120,
  rh: 'Bb4q/1 C5q/2 D5q/3 Eb5q/4 | [F4 (A4) C5]h/1x5 Bb4q@gC5 A4q',
  lh: 'Bb2w | F2w', chords: 'Bb | F7/A Gsus4(add9)/D@3',
  sections: [{ name: 'Final', from: 2, to: 2 }] });

test('Bb major to C major is a written whole-tone transposition, without touching source or fingering', () => {
  const song = base(), source = songMaterial(song, {}).compiled, before = JSON.stringify(source);
  const m = songMaterial(song, { songTranspose: 2, songTransposeKey: 'C' }), c = m.compiled;
  assert.equal(c.key, 'C'); assert.equal(c.fifths, 0);
  assert.deepEqual(names(c).slice(0, 4), ['C5', 'D5', 'E5', 'F5']);
  assert.deepEqual(pitches(c), pitches(source).map((p) => p + 2));
  assert.deepEqual(notes(c).map((n) => n.finger), notes(source).map((n) => n.finger));
  assert.deepEqual(c.staves[0].events[5].ornament.note.midi, source.staves[0].events[5].ornament.note.midi + 2);
  assert.deepEqual(c.chords.map((ch) => [ch.root.step, ch.quality, ch.bass?.step]), [['C', '', undefined], ['G', '7', 'B'], ['A', 'sus4(add9)', 'E']]);
  assert.equal(JSON.stringify(source), before);
  assert.equal(songMaterial(song, { songTranspose: 0 }).compiled, source, 'restore uses the source, not a second lossy transformation');
});

test('tie progress keeps its written heads and durations after transposition', () => {
  const song = validateSong({ title: 'Cadena transpuesta', format: 2, key: 'Bb', time: [4, 4], bpm: 60,
    rh: 'Bb4h~ Bb4h', lh: 'Bb2w' });
  const source = songMaterial(song, {}).compiled;
  const shifted = songMaterial(song, { songTranspose: 2, songTransposeKey: 'C' }).compiled;
  const a = tieChains(source), b = tieChains(shifted);
  assert.equal(a.length, 1);
  assert.deepEqual(b.map((chain) => chain.segments.map((segment) => segment.ref)),
    a.map((chain) => chain.segments.map((segment) => segment.ref)));
  assert.deepEqual(b[0].segments.map((segment) => segment.midi), a[0].segments.map((segment) => segment.midi + 2));
  const eventA = pieceScript(source, 60, { trackScore: true }).find((event) => event.tieProgress);
  const eventB = pieceScript(shifted, 60, { trackScore: true }).find((event) => event.tieProgress);
  assert.equal(eventB.dur, eventA.dur);
  assert.deepEqual(eventB.tieProgress.segments.map(({ ref, start, end }) => [ref, start, end]),
    eventA.tieProgress.segments.map(({ ref, start, end }) => [ref, start, end]));
});

test('all supported major/minor keys preserve mode, exact pitches and harmonic degree', () => {
  for (const from of Object.keys(KEYS)) {
    const root = from.replace(/m$/, '');
    const c = compilePiece({ key: from, time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: `${root}4w` }] });
    for (const to of sameModeKeys(from)) {
      const semitones = keyInterval(from, to), out = transposeScore(c, { key: to, semitones });
      assert.equal(out.key.endsWith('m'), from.endsWith('m'));
      assert.equal(notes(out)[0].midi, notes(c)[0].midi + semitones, `${from} -> ${to}`);
      assert.equal(notes(out)[0].step, to[0], `${from} -> ${to}: tonic letter`);
      assert.equal(notes(out)[0].alter, to.includes('#') ? 1 : to.includes('b') ? -1 : 0);
      assert.doesNotThrow(() => pieceSVG(out), `${from} -> ${to}`);
    }
  }
  assert.throws(() => keyInterval('C', 'Cm'), /modo/);
  assert.equal(keyBySemitones('Am', 2), 'Bm');
  assert.equal(keyBySemitones('Bb', 2), 'C');
  assert.equal(keyBySemitones('Gb', 12), 'Gb');
});

test('modulations are transported with their local spelling, and theoretical signatures are respelled', () => {
  const c = compilePiece({ key: 'C', time: [4, 4], changes: [{ bar: 1, key: 'G' }, { bar: 2, key: 'F#m' }],
    staves: [{ clef: 'treble', hand: 'right', voice: 'C4q Eb4q F#4q B4q | G4q F#4q D#4q G4q | F#4w' }] });
  const t = transposeScore(c, { key: 'Db', semitones: 1 });
  assert.deepEqual(t.keyBars, ['Db', 'Ab', 'Gm']);
  assert.deepEqual(names(t), ['Db4', 'Fb4', 'G4', 'C5', 'Ab4', 'G4', 'E4', 'Ab4', 'G4']);
  assert.deepEqual(t.changes.map((ch) => ch.key), ['Ab', 'Gm']);
  assert.deepEqual(pitches(t), pitches(c).map((p) => p + 1));
  // An altered scale degree may need a double flat; neither the note name nor SVG may lose it.
  const double = transposeScore(compilePiece({ key: 'C', time: [4, 4], staves: [{ clef: 'treble', voice: 'Db4w' }] }), { key: 'Cb', semitones: -1 });
  assert.equal(spelled(notes(double)[0]), 'Re𝄫');
  assert.match(pieceSVG(double), new RegExp(String.fromCodePoint(0xe264)));
});

test('all v2 examples retain rhythm, voices, hands, form, pedal, dynamics and articulations after transport', () => {
  for (const name of ['02-escritura-formato-1', '03-repeticiones-y-saltos', '04-manos-voces-pentagramas', '05-expresion-swing-pedal']) {
    const s = load(name);
    for (const songHand of ['both', 'left', 'right']) for (const songRepeats of ['expand', 'written']) {
      const a = songMaterial(s, { songHand, songRepeats }), b = songMaterial(s, { songHand, songRepeats, songTranspose: 2 });
      const ca = a.compiled, cb = b.compiled;
      assert.deepEqual(pitches(cb), pitches(ca).map((m) => m + 2), name);
      for (const field of ['bars', 'barStarts', 'barLens', 'timeBars', 'holds', 'pedal', 'repeats', 'barNumbers', 'barPasses', 'slurs', 'wedges', 'dynamics', 'tempo', 'swing', 'expression']) {
        assert.deepEqual(cb[field], ca[field], `${name} ${field}`);
      }
      assert.deepEqual(cb.perf.map((e) => [e.beat, e.hands, e.refs]), ca.perf.map((e) => [e.beat, e.hands, e.refs]));
      assert.deepEqual(cb.staves.map((st) => st.events.map((e) => [e.dur, e.base, e.dotted, e.rest, e.fermata, e.articulation, e.drawStaff])),
        ca.staves.map((st) => st.events.map((e) => [e.dur, e.base, e.dotted, e.rest, e.fermata, e.articulation, e.drawStaff])));
      const pa = pieceScript(a.model, a.bpm, { trackScore: true, rollArpeggios: true }), pb = pieceScript(b.model, b.bpm, { trackScore: true, rollArpeggios: true });
      assert.deepEqual(pb, pa.map((e) => ({ ...e, notes: e.notes.map((m) => m + 2),
        ...(e.tieProgress ? { tieProgress: { ...e.tieProgress,
          segments: e.tieProgress.segments.map((segment) => ({ ...segment, midi: segment.midi + 2 })) } } : {}) })), `${name}: audio`);
    }
  }
});

test('ties across a key change and across staves retain sounding pitches and written spelling', () => {
  const s = validateSong({ title: 'Ligaduras', format: 2, key: 'C', time: [4, 4],
    changes: [{ bar: 2, key: 'G' }], rh: 'G4w~ | G4h rh | rw', lh: 'rw | rh G4h | G4w',
    crossStaffTies: [{ pitch: 'G4', start: { lane: 'rh', bar: 2, beat: 1 }, end: { lane: 'lh', bar: 2, beat: 3 } }] });
  const a = songMaterial(s, {}).compiled, b = songMaterial(s, { songTranspose: 1, songTransposeKey: 'Db' }).compiled;
  assert.deepEqual(pitches(b), pitches(a).map((m) => m + 1));
  assert.deepEqual(b.perf.map((e) => e.notes), a.perf.map((e) => e.notes.map((m) => m + 1)));
  assert.equal(b.crossStaffTies[0].pitch, 'Ab4');
  assert.equal(a.crossStaffTies[0].pitch, 'G4');
  assert.doesNotThrow(() => pieceSVG(b));
});

test('sections, accompaniment, study and tempo grading all receive the transported notes', () => {
  const s = base(), settings = { songTranspose: 2, songTransposeKey: 'C', songHand: 'right', songSection: '0' };
  const m = songMaterial(s, settings), a = songMaterial(s, { songHand: 'right', songSection: '0' });
  assert.equal(m.compiled.bars, 1);
  assert.deepEqual(pitches(m.accomp), pitches(a.accomp).map((p) => p + 2));
  const c = songMaterial(s, { songTranspose: 2 }).compiled;
  const played = c.perf.flatMap((e) => e.notes.map((midi) => ({ midi, t: 500 + e.beat * 500 })));
  const result = scorePerformance(c.perf, played, { bpm: 120, barBeats: 4 });
  assert.ok(result.events.every((e) => e.status === 'ok'));
  const follower = new StudyFollower(c.perf);
  assert.equal(follower.press(songMaterial(s, {}).compiled.perf[0].notes[0]).type, 'wrong');
  for (const event of c.perf) for (const note of event.notes) follower.press(note);
  assert.equal(follower.done, true);
});

test('range warnings include optional and ornamental notes, without changing octaves or dropping events', () => {
  const s = validateSong({ title: 'Extremos', format: 2, rh: '(C8)h B7h@gC8', lh: 'A0w' });
  const a = songMaterial(s, {}), b = songMaterial(s, { songTranspose: 1 });
  assert.deepEqual(a.outside, []);
  assert.equal(b.outside.length, 2);
  assert.equal(pitches(b.model).length, pitches(a.model).length);
  assert.deepEqual(pitches(b.model), pitches(a.model).map((p) => p + 1));
  assert.ok(pianoRange(songMaterial(s, { songTranspose: -1 }).model).some((n) => n.midi === 20));
});

test('the effective arrangement and transport are separate, persistent scopes', () => {
  const { added } = registerLibrary([{ file: 'control.json', song: base() }]);
  const settings = { song: added[0], songMode: 'study', songHand: 'both', songTranspose: 0 };
  const old = practiceScope('songs', settings, 1);
  assert.match(old,/^songs\|study\|both\|all/);
  assert.ok(old.includes(`|${added[0]}|`));
  const shifted = { ...settings, songTranspose: 2, songTransposeKey: 'C' };
  const scope = practiceScope('songs', shifted, 1);
  assert.notEqual(scope,old);
  assert.ok(scope.includes('|transpose:2:C|'));
  const normalized = normalizeProgress({ settings: shifted });
  assert.equal(normalized.settings.songTranspose, 2);
  assert.equal(practiceScope('songs', normalized.settings, 1), scope);
  assert.equal(practiceScope('songs', { ...shifted, songTranspose: 0, songTransposeKey: '' }, 1), old);
  assert.equal(songTransport(base(), { songTranspose: 2, songTransposeKey: 'Cm' }).key, 'C');
  assert.equal(songs.newQuestion({ settings: shifted, state: { level: 1 } }).variant.endsWith('|transpose:2:C'), true);
});

test('long repeated compound-metre songs produce complete valid scripts on every MIDI path', () => {
  const s = validateSong({ title: 'Repetición compuesta', format: 2, key: 'C', time: [6, 8], bpm: 70,
    rh: Array(30).fill('C4e D4e E4e F4e G4e A4e').join(' | '), lh: Array(30).fill('C3h.').join(' | '),
    repeats: [{ from: 3, to: 30, times: 3, explicitStart: true }] });
  for (const semitones of [0, 2, -3]) {
    const m = songMaterial(s, { songTranspose: semitones, songTempo: 50 });
    const r = pieceQuestionScript({ song: true, compiled: m.model, bpm: m.bpm, mode: 'tempo' }, { model: true });
    assert.equal(m.model.bars, 86);
    assert.ok(r.events.length > 512);
    assert.ok(r.endAt > 300);
    validateEvents(r.events);
    assert.ok(schedule(r.events).at(-1).ms > 300000);
    assert.ok(liveEvents(r.events).at(-1).atMs > 300000);
  }
});

test('sample voice stealing never silences future notes in a long model, and stop cancels the entire score', async () => {
  const sample = Object.create(SampleEngine.prototype), sources = [];
  const param = () => ({ value: 1, setTargetAtTime() {}, cancelScheduledValues() {} });
  Object.assign(sample, { buffers: new Map([[60, { duration: 4 }]]), voices: new Set(), tails: new Set(), master: {}, ctx: {
    currentTime: 0, state: 'running',
    createBufferSource() { const src = { connect() { return this; }, disconnect() {}, start(t) { this.startAt = t; }, stop(t) { this.stopAt = t; } }; sources.push(src); return src; },
    createGain() { return { gain: param(), connect() { return this; }, disconnect() {} }; },
  } });
  const events = Array.from({ length: 800 }, (_, i) => ({ t: i * .5, dur: .4, notes: [60] }));
  await sample.play(events);
  assert.equal(sources.length, 800);
  assert.ok(sources.every((s) => s.stopAt > s.startAt), 'no note can be stopped before it starts');
  assert.ok(sources[0].stopAt > .4, 'the first note is not stolen by note 97');
  sample.stopAll(false);
  assert.ok(sources.every((s) => s.stopAt <= .2), 'stop cancels every scheduled source');
  await assert.rejects(sample.play([{ t: NaN, dur: 1, notes: [60] }]), /evento de audio 1/);
  await assert.rejects(sample.play([{ t: 0, dur: 1, notes: [60] }, { t: 1, dur: 1, notes: [61] }]), /61.*cargada/);
  assert.equal(sources.length, 800, 'a missing sample cannot leave a partially scheduled score');
});

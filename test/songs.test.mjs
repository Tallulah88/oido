import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_SONGS, allSongs, songById, validateSong, songSections, songMaterial, registerLibrary, currentSong, songs, songPiece } from '../public/js/songs.js';
import { compilePiece } from '../public/js/score.js';
import { pieceQuestionScript } from '../public/js/piece-session.js';
import { scorePerformance } from '../public/js/performance.js';
import { normalizeProgress } from '../public/js/model.js';

const settings = (o = {}) => ({ songHand: 'both', songSection: 'all', songMode: 'study', songTempo: 100, songClick: true, songAccomp: true, ...o });
const tiny = { title: 'Prueba', key: 'C', time: [4, 4], bpm: 90, rh: 'C4q D4q E4q F4q | G4w', lh: 'C3w | G2w' };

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
  assert.equal(right.bpm, Math.round(song.bpm * 0.7));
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
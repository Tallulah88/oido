// Format 2 (repeats, endings and jumps; hands, voices and staves; optional notes; partial fingering; swing, tempo
// ramps, pedal and joint arpeggios; chord symbols) and the promise that format-1 files keep their meaning.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compilePiece, pieceScript, pieceSVG, performanceOrder, parseChordSymbol, parseToken } from '../public/js/score.js';
import { scorePerformance } from '../public/js/performance.js';
import { barExtract } from '../public/js/piece-session.js';
import { validateSong, songMaterial, songPlayback, songPiece, BUILTIN_SONGS } from '../public/js/songs.js';

const example = (name) => validateSong(JSON.parse(fs.readFileSync(new URL(`../docs/ia/ejemplos/${name}.json`, import.meta.url), 'utf8')));
const song = (extra) => validateSong({ title: 'Prueba', key: 'C', time: [4, 4], bpm: 60, ...extra });
const order = (c) => performanceOrder(c).map((o) => c.firstBarNumber + o.bar);

test('format-2 syntax is refused in a format-1 file with a message that says so, and an unknown format is refused', () => {
  for (const [extra, field] of [[{ rh: '(C4)w' }, /opcional/], [{ rh: '[C4 E4]w/1x' }, /digitación parcial/], [{ rh: 'C4w:lh' }, /format/],
    [{ rh: 'C4w', pedal: [{ start: { bar: 1, beat: 1 }, end: { bar: 1, beat: 5 } }] }, /«pedal» requiere "format": 2/],
    [{ rh: 'C4w', swing: {} }, /«swing» requiere/], [{ rh: 'C4w', markers: [{ bar: 1, kind: 'fine' }] }, /«markers» requiere/]]) {
    assert.throws(() => song({ lh: 'C3w', ...extra }), field);
  }
  assert.throws(() => song({ format: 4, rh: 'C4w' }), /«format» debe ser un entero de 1 a 3/);
});

test('format-1 songs keep their meaning: repeats are practised as written unless the student expands them', () => {
  for (const raw of BUILTIN_SONGS) {
    const s = validateSong(raw);
    assert.equal(songPlayback(s, {}).unfold, false, raw.title);
  }
  const v1 = song({ rh: 'C4w | D4w | E4w', lh: 'C3w | G2w | C3w', repeats: [{ from: 1, to: 2, times: 2, explicitStart: false }] });
  assert.equal(songPlayback(v1, {}).unfold, false);
  assert.equal(songPlayback(v1, { songRepeats: 'expand' }).unfold, true);
  assert.deepEqual(songMaterial(v1, {}).compiled.barNumbers, undefined);
  const v2 = validateSong({ ...v1, format: 2, repeats: v1.repeats.map((r) => ({ ...r, from: r.from + 1, to: r.to + 1 })) });
  assert.equal(songPlayback(v2, {}).unfold, true);
  assert.equal(songPlayback(v2, { songRepeats: 'written' }).unfold, false);
});

test('repeats with several endings, an open repeat and D.C. al Fine are played in the written order', () => {
  const form = example('03-repeticiones-y-saltos');
  const c = songMaterial(form, {}).compiled;
  assert.deepEqual(c.barNumbers, [1, 2, 3, 4, 1, 2, 3, 5, 6, 7, 8, 6, 7, 8, 6, 7, 9, 1, 2, 3, 5]);
  assert.deepEqual(order(songMaterial(form, { songRepeats: 'written' }).compiled), [1, 2, 3, 4, 1, 2, 3, 5, 6, 7, 8, 6, 7, 8, 6, 7, 9, 1, 2, 3, 5]);
  // With «withRepeats» the return plays the repeat again.
  const again = validateSong({ ...JSON.parse(fs.readFileSync(new URL('../docs/ia/ejemplos/03-repeticiones-y-saltos.json', import.meta.url))),
    jumps: [{ bar: 9, kind: 'dc', until: 'fine', withRepeats: true }] });
  assert.deepEqual(songMaterial(again, {}).compiled.barNumbers.slice(17), [1, 2, 3, 4, 1, 2, 3, 5]);
  // An excerpt keeps a repeat with its endings only when it contains all of it: a cut repeat cannot be played.
  const written = songMaterial(form, { songRepeats: 'written' }).compiled;
  const whole = barExtract(written, 0, 4);
  assert.deepEqual(whole.repeats[0].endings.map((e) => e.passes), [[1], [2]]);
  assert.deepEqual(barExtract(written, 2, 4).repeats, []);
  const open = validateSong({ format: 2, title: 'Vamp', time: [4, 4], rh: 'C4w | D4w | E4w', lh: 'C3w | G2w | C3w',
    repeats: [{ from: 2, to: 3, times: 3, explicitStart: true, open: true }] });
  assert.deepEqual(songMaterial(open, {}).compiled.barNumbers, [1, 2, 3, 2, 3, 2, 3]);
  assert.match(pieceSVG(songMaterial(open, { songRepeats: 'written' }).compiled), /ad lib\./);
});

test('a hand is not a staff: each hand practises its own notes wherever they are written', () => {
  const s = example('04-manos-voces-pentagramas');
  const notes = (hand) => songMaterial(s, { songHand: hand }).compiled.perf.map((e) => `${e.bar}:${e.notes.join('+')}`).join(' ');
  assert.equal(notes('right'), '0:76 0:74 0:72 1:60+64 1:59+62+67 2:72 2:67 2:64 2:60 3:67');
  assert.equal(notes('left'), '0:48 0:67 0:65 1:55 2:48 2:60 2:55 2:64 3:55');
  const both = songMaterial(s, { songHand: 'both' }).compiled;
  assert.deepEqual(both.perf.find((e) => e.bar === 1).hands.sort(), ['left', 'right']);
  // Notes moved with :up are drawn on the upper staff with a beam that crosses to the lower one.
  const svg = pieceSVG(both, { maxBars: 4 });
  assert.match(svg, /beam-cross-staff/);
  assert.match(svg, /m\.i\./);
});

test('optional notes are accepted but never required, unless the student chooses to require them', () => {
  const s = song({ format: 2, rh: 'C4q (E4)q [G4 (B4)]q C5q', lh: 'C3w' });
  const free = songMaterial(s, { songHand: 'right' }).compiled;
  assert.deepEqual(free.perf.map((e) => e.notes), [[60], [67], [72]]);
  assert.deepEqual(free.perf[1].optional, [71]);
  assert.deepEqual(free.perf[1].optionalBefore, [64]);
  const play = (pairs) => pairs.map(([b, midi]) => ({ t: 500 + b * 1000, midi }));
  for (const take of [[[0, 60], [2, 67], [3, 72]], [[0, 60], [1, 64], [2, 67], [2, 71], [3, 72]]]) {
    const r = scorePerformance(free.perf, play(take), { bpm: 60, barBeats: 4 });
    assert.ok(r.events.every((e) => e.status === 'ok'), JSON.stringify(r.events.map((e) => e.status)));
  }
  const required = songMaterial(s, { songHand: 'right', songOptional: 'required' }).compiled;
  assert.deepEqual(required.perf.map((e) => e.notes), [[60], [64], [67, 71], [72]]);
  assert.match(pieceSVG(free), /optional-note/);
});

test('partial chord fingering keeps the written fingers only', () => {
  const e = parseToken('[C4 E4 G4]h/1x5');
  assert.deepEqual(e.notes.map((n) => n.finger ?? null), [1, null, 5]);
  assert.throws(() => parseToken('[C4 E4 G4]h/xxx'), /no indica ningún dedo/);
  assert.throws(() => parseToken('[C4 E4 G4]h/1x'), /un dedo \(o x\) por nota/);
});

test('swing plays written even eighths long-short and leaves the notation unchanged', () => {
  const plain = { key: 'C', time: [4, 4], staves: [{ clef: 'treble', hand: 'right', voice: 'C4e D4e E4e F4e G4h' }] };
  const swung = compilePiece({ ...plain, format: 2, swing: { unit: 'e', ratio: 'triplet' } });
  const starts = pieceScript(swung, 60).map((e) => Math.round(e.t * 1000) / 1000);
  assert.deepEqual(starts, [0, 0.667, 1, 1.667, 2]);
  assert.deepEqual(pieceScript(compilePiece(plain), 60).map((e) => e.t), [0, 0.5, 1, 1.5, 2]);
  assert.equal(pieceSVG(swung).replace(/Swing \(corcheas\)/, ''), pieceSVG(compilePiece({ ...plain, format: 2 })).replace(/ · $/, ''));
});

test('a format-2 rit. is a real tempo curve that can hold the new tempo until «a tempo»', () => {
  const base = { format: 2, time: [4, 4], bpm: 60, rh: 'C4q C4q C4q C4q | C4q C4q C4q C4q | C4q C4q C4q C4q', lh: 'C3w | C3w | C3w' };
  const gaps = (s) => { const t = pieceScript(songMaterial(s, { songMode: 'tempo' }).compiled, 60).map((e) => e.t).filter((x, i, a) => a.indexOf(x) === i); return t.slice(1).map((x, i) => x - t[i]); };
  const steady = gaps(song(base));
  assert.ok(steady.every((g) => Math.abs(g - 1) < 1e-6));
  const rit = gaps(song({ ...base, expression: [{ kind: 'rit', from: 2, to: 2, target: 0.5 }] }));
  assert.ok(rit.slice(0, 4).every((g) => Math.abs(g - 1) < 1e-6), 'before the passage');
  assert.ok(rit[5] > rit[4] && rit[6] > rit[5], 'slows down inside');
  assert.ok(Math.abs(rit[9] - 1) < 1e-6, 'back to tempo after it');
  const held = gaps(song({ ...base, expression: [{ kind: 'rit', from: 2, to: 2, target: 0.5, hold: true }] }));
  assert.ok(Math.abs(held[9] - 2) < 0.01, `holds half tempo (${held[9]})`);
  assert.throws(() => song({ ...base, format: undefined, expression: [{ kind: 'rit', from: 2, to: 2, target: 0.5 }] }), /requiere "format": 2/);
});

test('the pedal sustains released keys until it rises; a joint arpeggio rolls across both staves', () => {
  const s = example('05-expresion-swing-pedal');
  const c = songMaterial(s, { songMode: 'tempo' }).compiled;
  const events = pieceScript(c, 60, { rollArpeggios: true });
  // Bar 3: the first chord (beats 1-2) is released at the pedal change; the second is held until the pedal rises
  // at the end of bar 4. The last note of bar 2, released as the pedal goes down, is not caught.
  const at = (t) => events.filter((e) => Math.abs(e.t - t) < 0.2 && e.notes[0] >= 60);
  assert.ok(at(c.barStarts[2]).every((e) => e.t + e.dur <= c.barStarts[2] + 2 + 1e-6), JSON.stringify(at(c.barStarts[2])));
  assert.ok(at(c.barStarts[2] + 2).every((e) => Math.abs(e.t + e.dur - c.barStarts[4]) < 1e-6));
  assert.ok(at(c.barStarts[1] + 3).every((e) => e.dur < 1));
  // Bar 4: one roll from the lowest bass note to the top of the right hand.
  const roll = events.filter((e) => e.t >= c.barStarts[3] - 1e-6 && e.t < c.barStarts[3] + 0.5).sort((a, b) => a.t - b.t).map((e) => e.notes[0]);
  assert.deepEqual(roll, [...roll].sort((a, b) => a - b));
  assert.equal(roll[0], 36);
  const svg = pieceSVG(c, { maxBars: 4 });
  assert.equal((svg.match(/arpeggio-joint/g) ?? []).length, 1);
  assert.ok((svg.match(/pedal-down/g) ?? []).length >= 3);
});

test('a tempo direction that opens a rit. passage is printed once, and long chord symbols never overprint', () => {
  const s = example('05-expresion-swing-pedal');
  const svg = pieceSVG(songMaterial(s, { songRepeats: 'written' }).compiled, { maxBars: 4 });
  assert.equal((svg.match(/>rit\.</g) ?? []).length, 1);
  const chords = [...svg.matchAll(/class="chord-symbol" x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]+)</g)].map((m) => ({ x: +m[1], y: +m[2], text: m[3] }));
  for (let i = 1; i < chords.length; i++) {
    if (chords[i].y === chords[i - 1].y) assert.ok(chords[i].x >= chords[i - 1].x + chords[i - 1].text.length * 9.6, `${chords[i - 1].text} / ${chords[i].text}`);
  }
});

test('chord symbols: extensions, alterations, suspensions and additions are accepted; nonsense is not', () => {
  for (const ok of ['C', 'Am7', 'F#m7b5', 'Gsus4(add9)', 'C7(b9,#11)', 'Am(maj7)', 'Bø7', 'Eb13sus4', 'F6/9', 'C6/9/E', 'G/B', '/B', 'Dm7(no5)', 'C7alt', 'CΔ7', 'C°7']) {
    assert.doesNotThrow(() => parseChordSymbol(ok), ok);
  }
  for (const bad of ['Cxyz', 'C7m', 'Cmm', 'C79', 'H7', 'C(add9', 'C9/6']) assert.throws(() => parseChordSymbol(bad), /Cifrado no válido/, bad);
});

test('every v2 piece used by the kit compiles to the same piece as its song model describes', () => {
  for (const name of ['03-repeticiones-y-saltos', '04-manos-voces-pentagramas', '05-expresion-swing-pedal']) {
    const s = example(name);
    assert.equal(songPiece(s).format, 2);
    assert.equal(compilePiece(songPiece(s)).bars, s.bars);
  }
});

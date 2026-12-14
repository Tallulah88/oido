import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { songMaterial, validateSong } from '../public/js/songs.js';
import { auditSong } from '../public/js/song-audit.js';
import { heldBeat, pacedBeat, writtenBeat, writtenHeldBeat, expressionWindows, pieceScript } from '../public/js/score.js';
import { barExtract, pieceQuestionScript, songTiming, hasListeningVariation } from '../public/js/piece-session.js';
import { validateEvents } from '../public/js/midi-events.js';

const base = { format: 3, title: 'Reloj', key: 'C', time: [4,4], bpm: 60, rh: 'C4q D4q E4q F4q | G4q F4q E4q D4q | C4w' };
const compile = (raw) => songMaterial(validateSong({ ...base, ...raw }), {}).compiled;
const close = (actual, expected, eps = 1e-8) => assert.ok(Math.abs(actual - expected) < eps, `${actual} vs ${expected}`);
function checkClock(c) {
  const edges = [...c.barStarts, ...c.tempo.changes.map((m) => m.beat), ...(c.tempo.ramps ?? []).flatMap((r) => [r.start, r.end]),
    ...c.holds.flatMap((h) => [h.beat,h.end]), c.totalBeats];
  const points = Array.from({ length: 701 }, (_, i) => c.totalBeats * i / 700);
  for (const x of edges) points.push(x - 1e-7, x, x + 1e-7);
  for (const [forward, reverse] of [[pacedBeat, writtenBeat], [heldBeat, writtenHeldBeat]]) {
    let last = -Infinity;
    for (const x of [...new Set(points)].sort((a,b) => a - b)) {
      const t = forward(c, x);
      assert.ok(t > last, `Clock went backwards at ${x}, ${last} to ${t}`);
      close(reverse(c,t), x, 1e-7);
      last = t;
    }
  }
  validateEvents(pieceScript(c, c.tempo.bpm));
  const script = pieceQuestionScript({ compiled:c, bpm:c.tempo.bpm, mode:'tempo', song:true }, { model:true, literal:true });
  validateEvents(script.events);
}

test('a change inside an accelerando uses the local tempo, with no change in elapsed time at the boundary', () => {
  const c = compile({ expression:[{ kind:'accel', from:1, to:2, target:2 }], tempoChanges:[{ bar:2, bpm:180 }] });
  [3.243720865, 3.457168085, 3.654789344, 3.838770335, 4.010873058].forEach((value,i) => close(pacedBeat(c,4+i),value));
  checkClock(c);
});

test('swing, partial beats and tuplets share the same physical time across hands and sections', () => {
  const swing = { unit:'e', ratio:'triplet' };
  const changed = compile({ swing, tempoChanges:[{ bar:1, beat:1.5, bpm:120 }] });
  close(pacedBeat(changed,0.5), 2/3);
  close(pacedBeat(changed,1), 5/6);
  checkClock(changed);
  const raw = { ...base, swing, rh: 'C4e3 D4e3 E4e3 F4q E4h', lh:'C3e D3e C3h.' };
  const m = songMaterial(validateSong(raw), { songHand:'left' });
  assert.match(auditSong(raw).warnings.map((w) => w.message).join(' '), /irregulares/);
  for (const c of [m.compiled,m.model,m.accomp]) {
    for (const x of [0,1/3,0.5,2/3,1]) close(pacedBeat(c,x),x);
    close(pacedBeat(c,1.5), 1 + 2/3);
    checkClock(c);
  }
  checkClock(compile({ swing, pickup:0.5, rh:'G4e | G4w' }));
});

test('cutting the score preserves physical time under a ramp, precise playback percentage, fermata and metronome change', () => {
  const c = compile({ rh: 'C4w | C4q D4q^ E4q F4q | C4w', expression:[{ kind:'rit', from:1, fromBeat:2.5, to:3, toBeat:1.5, target:0.6 }],
    tempoChanges:[{ bar:2,bpm:90 }], swing:{ unit:'s',ratio:0.61 } });
  const part = barExtract(c,1,1);
  checkClock(c); checkClock(part);
  for (const fn of [pacedBeat, heldBeat]) for (let i=0; i<=48; i++) {
    close((fn(c,4+i/12)-fn(c,4)) / c.tempo.bpm, fn(part,i/12) / part.tempo.bpm);
  }
  const [window] = expressionWindows(c);
  close(window.start, pacedBeat(c,1.5)); close(window.end, pacedBeat(c,8.5));
  const timing = songTiming(c,true);
  close(timing.pace.toWritten(timing.pace.toPaced(5.5)),5.5);
  assert.equal(songMaterial(validateSong({ ...base, bpm:73 }), { songTempo:70 }).bpm, 51.1);
});

test('a reset exactly at the end cancels hold, and a reset inside the curve is reported', () => {
  const expression = [{ kind:'rit', from:1, to:1, target:0.6, hold:true }];
  for (const edit of [{ tempoDirections:[{ bar:2,kind:'aTempo' }] }, { tempoChanges:[{bar:2,bpm:90}] }]) {
    const c = compile({ expression,...edit });
    close(pacedBeat(c,5)-pacedBeat(c,4), edit.tempoChanges ? 2/3 : 1);
  }
  assert.throws(() => compile({ expression,tempoDirections:[{ bar:1,beat:3,kind:'aTempo' }] }), /dentro de una rampa/);
  assert.throws(() => compile({ tempoDirections:[{ bar:2,beat:9,kind:'rit' }] }), /fuera del compás/);
});

test('a quantified rit. is applied once. Qualitative playback starts at the given beat and literal playback remains available', () => {
  const example = JSON.parse(fs.readFileSync(new URL('../docs/ia/ejemplos/05-expresion-swing-pedal.json', import.meta.url)));
  const c = songMaterial(validateSong(example),{}).compiled;
  checkClock(c);
  const play = (compiled, literal) => pieceQuestionScript({ compiled, bpm:compiled.tempo.bpm, song:true, mode:'tempo' },
    { model:true, literal }).demonstration;
  assert.equal(hasListeningVariation(c),false);
  assert.deepEqual(play(c,false).barTimes,play(c,true).barTimes);
  const text = compile({ tempoDirections:[{bar:1, beat:3, kind:'rit'},{bar:2,beat:2,kind:'aTempo'}] });
  const expressive = play(text,false), exact = play(text,true);
  assert.ok(hasListeningVariation(text));
  for (const i of [0,1,2]) close(expressive.notes[i].t,exact.notes[i].t);
  assert.ok(expressive.notes[3].t > exact.notes[3].t);
  close(expressive.notes[6].t-expressive.notes[5].t,1);
});

test('combined clocks stay invertible over extreme legal tempi, near-constant ramps, holds and repeats', () => {
  for (const target of [0.3,0.9999999999,1.0000000001,2]) for (const bpm of [30,107,260]) {
    const c = compile({ bpm, rh:'C4q^ E4q G4h | D4q F4h. | G4w', swing:{unit:'e',ratio:0.73},
      expression:[{kind:target>1?'accel':'rall',from:1,fromBeat:1.1,to:2,toBeat:4.7,target}],
      tempoChanges:[{ bar:1,beat:1.5,bpm:60 },{bar:2,beat:2.75,bpm:260}], repeats:[{from:1,to:2,times:2,explicitStart:true}] });
    checkClock(c);
  }
});

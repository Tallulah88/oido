import test from 'node:test';
import assert from 'node:assert/strict';
import { compilePiece, pieceSVG, pieceScript, tieChains } from '../public/js/score.js';
import { sameModeKeys, keyInterval, transposeScore } from '../public/js/transpose.js';
import { songMaterial, validateSong } from '../public/js/songs.js';
import { TieObservation, tiedOnset } from '../public/js/tie-observation.js';

const write = (voice) => compilePiece({ key:'C', time:[4,4], staves:[{ clef:'treble', voice }] });

test('an advancing tie cursor knows nothing about the key or damper until a matched onset', () => {
  const c = write('C4h~ C4h | C4w');
  const chains = tieChains(c), {id, segments} = chains[0], end = segments[1].ref;
  const o = new TieObservation(chains), t = { compiled:c, tieChains:chains, observation:o };
  assert.equal(o.advance(id, 'active'), 'neutral');
  o.release(60, true);
  assert.equal(o.advance(id, 'past'), 'neutral');
  assert.equal(o.advance(end, 'active'), 'neutral');
  assert.equal(tiedOnset(t,60,2).starts.length,0);
  assert.equal(tiedOnset(t,60,3.8).independent,true);
  assert.equal(tiedOnset(t,60,0.1).starts[0].id,id);
  o.start(id);
  assert.equal(o.advance(id,'active'),'sounding');
  o.release(60,false);
  o.release(60,true);
  assert.equal(o.advance(end,'active'),'released');
  o.start(id);
  o.release(60,true);
  assert.equal(o.advance(end,'active'),'pedal');
  o.liftPedal();
  assert.equal(o.state(end),'released');
  o.clear();
  assert.equal(o.state(end),'neutral');
});

test('a continuation into the next measure sets no accidental on its own and clarifies a return to the signature', () => {
  for (const [note,alter] of [['F#4',1],['F4',0]]) {
    const c = write(`F#4w~ | F#4q G4q ${note}q ${note}q`);
    pieceSVG(c);
    assert.deepEqual(c.staves[0].events.map((e) => e.notes[0].show),[1,null,null,alter,null]);
    assert.deepEqual(c.perf.map((p) => p.beat),[0,5,6,7]);
  }
});

test('simultaneous conflicting accidentals are independent of voice order and clarified on the next note', () => {
  for (const [a,b] of [['F4','F#4'],['F#4','F4']]) {
    const c = compilePiece({ key:'C', time:[4,4], staves:[
      { clef:'treble', hand:'right', voice:`${a}q F4q G4h` },
      { clef:'treble', hand:'right', layer:2, voice:`${b}q rq rh` }] });
    pieceSVG(c);
    for (const st of c.staves) assert.equal(st.events[0].notes[0].show,st.events[0].notes[0].alter);
    assert.equal(c.staves[0].events[1].notes[0].show,0);
  }
});

test('cross-staff chain before local continuation survives 450 modulations and transpositions without touching the source', () => {
  let checks = 0;
  for (const from of ['lh','rh']) for (const modulation of sameModeKeys('C')) {
    const to = from === 'lh' ? 'rh' : 'lh';
    const song = validateSong({ format:3, level:2, bpm:60, title:'Cruce', key:'C', time:[4,4],
      changes:[{bar:2,key:modulation}], [from]:'G4w | rw', [to]:'rw | G4h~ G4h',
      crossStaffTies:[{pitch:'G4',start:{lane:from,bar:1,beat:1},end:{lane:to,bar:2,beat:1}}] });
    const source = songMaterial(song,{}).compiled;
    const before = JSON.stringify(source.staves);
    for (const key of sameModeKeys('C')) {
      const semitones = keyInterval('C',key);
      const c = transposeScore(source, {key,semitones});
      const names = c.staves.flatMap((s) => s.events.flatMap((e) => e.notes.map((n) => [n.step,n.alter,n.octave,n.d].join('/'))));
      assert.equal(names.length,3);
      assert.equal(new Set(names).size,1);
      const played = pieceScript(c,60);
      assert.equal(played.length,1);
      assert.deepEqual(played[0].notes,[67+semitones]);
      assert.equal(played[0].dur,8);
      checks++;
    }
    assert.equal(JSON.stringify(source.staves),before);
  }
  assert.equal(checks,450);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { songMaterial,validateSong } from '../public/js/songs.js';
import { labelConflicts,studyBar,targetText } from '../public/js/study-guide.js';

const raw = {format:3,title:'Lectura',rh:'C4q (D4)q E4q F4q~ | F4h G4h',lh:'C3w | C3w'};
test('text navigation reflects printed voice, duration, tie and the optional policy', () => {
  const song = validateSong(raw);
  const c = songMaterial(song,{}).compiled;
  const text = studyBar(c,0,'es').join(' ');
  assert.match(text,/pentagrama 1, voz 1 · Do4 \(obligatoria\) · negra/);
  assert.match(text,/Re4 \(opcional\)/);
  assert.match(text,/pentagrama 2, voz 1 · Do3 \(obligatoria\) · redonda/);
  assert.match(studyBar(c,1,'es').join(' '),/Fa4 \(mantener sin repetir\) · blanca/);
  const required = songMaterial(song,{songOptional:'required'}).compiled;
  assert.match(studyBar(required,0,'en').join(' '),/D4 \(obligatoria\)/);
  assert.equal(targetText({compiled:c,follower:{current:c.perf[0]}},'es'),'');
  assert.match(targetText({compiled:c,guide:true,follower:{current:c.perf[0]}},'es'),/Do3 \+ Do4/);
});
test('suppress all members of a collision or a clipped chord, keeping separate rows and labels', () => {
  const box = (left,right,top=2,bottom=15) => ({left,right,top,bottom});
  const hidden = labelConflicts(box(0,200,0,50),[box(10,40),box(39,70),box(80,90),box(185,201),box(10,40,19,30)]);
  assert.deepEqual([...hidden].sort(),[0,1,3]);
});

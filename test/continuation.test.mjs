import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProgress, normalizeProgressBackup } from '../public/js/model.js';
import { bookmark, resolveContinuation } from '../public/js/continuation.js';
import { EXERCISES } from '../public/js/exercises.js';
import { registerLibrary, songById, songMaterial } from '../public/js/songs.js';

const raw = {title:'Visitas',id:8363,format:3,level:1,bpm:120,
  rh:'C4q D4q E4q F4q | G4q A4q B4q C5q | C4w',lh:'C3w | G2w | C3w',
  repeats:[{from:1,to:2,times:2,explicitStart:true}], sections:[{name:'Tema',from:1,to:2}]};
const row = {file:'tema.json',song:raw,id:raw.id,uuid:'fb96cce2-36b5-48a5-b80d-b18a29e65856',revision:'r1-'+'a'.repeat(64)};
function setup(interrupted = false) {
  registerLibrary([row]);
  const d = normalizeProgress({settings:{song:0,midiIn:'propio',profile:'main'}});
  const s = {...d.settings, song:raw.id, songSection:'0v2',songMode:'tempo',songTempo:80,
    songHand:'left',songTranspose:2,songClick:false,songAccomp:true,songGuide:true};
  const m = songMaterial(songById(s.song),s);
  d.continuation = bookmark('songs',m.song.level,s,m,interrupted);
  return normalizeProgressBackup(JSON.parse(JSON.stringify(d)));
}
const resolve = d => resolveContinuation(d.continuation,EXERCISES);
test('resume the actual visit with the original conditions after choosing another title', () => {
  const d = setup();
  assert.equal(d.settings.song,0);
  assert.equal(d.settings.midiIn,'propio');
  assert.ok(d.continuation);
  assert.equal(d.continuation.settings.midiIn,undefined);
  assert.equal(d.continuation.settings.profiles,undefined);
  registerLibrary([{...row,song:{...raw,title:'Título nuevo'}}]);
  const r = resolve(d);
  assert.match(r.label,/Título nuevo.*izquierda.*80 %/);
  const s = r.settings, m = songMaterial(songById(s.song),s);
  assert.deepEqual([s.songSection,s.songMode,m.hand,m.transport.key,m.transport.semitones,m.tempo,m.click,!!m.accomp,s.songRepeats],
    ['0v2','tempo','left','D',2,80,false,true,'expand']);
  assert.deepEqual(m.compiled.barPasses.map(p => p.nth),[2,2]);
  assert.equal(d.settings.song,0);
});
test('never resolve an unavailable, substituted, changed or out-of-range arrangement to a fallback', () => {
  const d = setup();
  registerLibrary([]); assert.match(resolve(d).error,/biblioteca/);
  registerLibrary([{...row,revision:'r1-'+'b'.repeat(64)}]); assert.match(resolve(d).error,/cambiado/);
  registerLibrary([{...row,uuid:row.uuid.replace('f','b')}]); assert.match(resolve(d).error,/cambiado/);
  registerLibrary([row]); d.continuation.settings.songSection = '0v3';
  assert.match(resolve(d).error,/selección/);
  const e = setup(); const s = e.continuation.settings;
  s.songTranspose = 86;
  e.continuation.variant = e.continuation.variant.replace('transpose:2:','transpose:86:');
  assert.match(resolve(e).error,/rango/);
});
test('interruption starts a fresh study take and never restores events or a score', () => {
  const d = setup(true); const r = resolve(d);
  assert.equal(r.settings.songMode,'study');
  assert.equal(d.continuation.settings.songMode,'tempo');
  assert.match(r.label,/principio/);
  assert.equal(d.exercises.songs.total,0);
  assert.equal(d.sessions.length,0);
});
test('strict optional field, no answer, device or invalid settings can enter the new session', () => {
  const d = setup();
  d.continuation.settings.midiIn = 'ajeno'; d.continuation.answer=66;
  const sanitized = normalizeProgress(d);
  assert.equal(sanitized.continuation.settings.midiIn,undefined);
  assert.equal(sanitized.continuation.answer,undefined);
  d.continuation.settings.songTempo = '80';
  assert.equal(normalizeProgress(d).continuation,undefined);
  assert.equal(normalizeProgress({}).continuation,undefined);
  const exercise = bookmark('reading',1,{...d.settings,readingClef:'bass',readingMode:'tempo',readingBpm:83});
  d.continuation = exercise;
  const r = resolve(normalizeProgress(d));
  assert.equal(r.settings.song,undefined); assert.equal(r.settings.readingBpm,83); assert.equal(r.level,1);
  assert.equal(r.settings.readingClef,'bass'); assert.equal(r.settings.midiIn,undefined);
  d.continuation.ex='__proto__'; assert.equal(normalizeProgress(d).continuation,undefined);
});
test('the built-in catalogue also survives a restart with its effective hand and guide', () => {
  const d = normalizeProgress({}); const m = songMaterial(songById(d.settings.song),d.settings);
  d.continuation = bookmark('songs',m.song.level,{...d.settings,songGuide:true},m);
  const r = resolve(normalizeProgressBackup(d));
  assert.ok(r.settings.songGuide); assert.match(r.label,/con guía/);
});

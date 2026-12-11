// Read-only local library audit: node tools/check-song-playback.mjs <song folder>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { validateSong, songMaterial, songHands } from '../public/js/songs.js';
import { sameModeKeys, keyInterval } from '../public/js/transpose.js';
import { pieceQuestionScript } from '../public/js/piece-session.js';
import { pieceSVG } from '../public/js/score.js';
import { validateEvents, schedule } from '../public/js/midi-events.js';
import { liveEvents } from '../lib/live-host.mjs';

if (process.argv.length !== 3) {
  console.error('Uso: node tools/check-song-playback.mjs <carpeta de canciones>');
  process.exitCode = 2;
} else {
  const folder = path.resolve(process.argv[2]);
  const files = fs.readdirSync(folder).filter((f) => f.endsWith('.json'));
  let total = 0, failed = 0;
  for (const file of files) {
    let label = file;
    try {
      const location = path.join(folder, file), before = fs.readFileSync(location, 'utf8');
      const song = validateSong(JSON.parse(before));
      const source = songMaterial(song, {}).model;
      const variants = [
        ...[...new Set(['both', ...songHands(song)])].flatMap((songHand) =>
          ['expand', 'written'].flatMap((songRepeats) => [0, 2, -2].map((songTranspose) => ({ songHand, songRepeats, songTranspose })))),
        ...sameModeKeys(song.key).map((songTransposeKey) =>
          ({ songTransposeKey, songTranspose: keyInterval(song.key, songTransposeKey) })),
      ];
      for (const settings of variants) {
        label = `${file} (${settings.songHand ?? 'both'}, ${settings.songRepeats ?? 'default'}, ${settings.songTranspose}:${settings.songTransposeKey ?? 'auto'})`;
        const m = songMaterial(song, { ...settings, songTempo: 50 });
        const script = pieceQuestionScript({ song: true, compiled: m.model, bpm: m.bpm, mode: 'tempo' }, { model: true });
        assert.ok(script.demonstration.notes.length, 'El modelo no contiene notas');
        validateEvents(script.events);
        assert.ok(schedule(script.events).length && liveEvents(script.events).length, 'Faltan eventos MIDI');
        assert.ok(!/\b(?:NaN|undefined)\b/.test(pieceSVG(m.model)), 'Dibujo inválido');
        const a = songMaterial(song, { ...settings, songTranspose: 0, songTransposeKey: '' }).model;
        assert.deepEqual(m.model.perf.map((e) => [e.beat, e.notes]),
          a.perf.map((e) => [e.beat, e.notes.map((n) => n + settings.songTranspose)]), 'Ataques o alturas incoherentes');
        total++;
      }
      assert.equal(songMaterial(song, {}).model, source, 'Restaurar no recupera el modelo original');
      assert.equal(fs.readFileSync(location, 'utf8'), before, 'El archivo original ha cambiado');
      console.log(`OK ${file}: ${variants.length} configuraciones`);
    } catch (error) {
      failed++;
      console.error(`ERROR ${label}: ${error.message}`);
    }
  }
  if (!files.length) { failed++; console.error('No se encontraron archivos JSON'); }
  console.log(`${files.length} archivos; ${total} configuraciones válidas; ${failed} fallos. Sin escritura de datos.`);
  process.exitCode = failed ? 1 : 0;
}

// Only plain data crosses the worker boundary. No MIDI device, audio engine, history or UI is accessible to the job.
import { scorePerformance, CAPTURE_LIMIT } from './performance.js';
import { pacedBeat, writtenBeat } from './score.js';
import { songTiming } from './piece-session.js';

export function assessmentSnapshot(take) {
  const { perf, barBeats, barLens, barStarts, totalBeats, tempo, holds, pickup, swing, swingCells, expression,
    tempoDirections, openingTempoText, uncertainTempoAtStart } = take.compiled;
  return { score: { perf, barBeats, barLens, barStarts, totalBeats, tempo, holds, pickup, swing, swingCells, expression,
    tempoDirections, openingTempoText, uncertainTempoAtStart },
    entryTime: !take.interrupted && ['web','host'].includes(take.entryClock?.basis) &&
      Number.isFinite(take.entryClock.at) ? take.entryClock.at : null,
    played: take.played.slice(), bpm: take.bpm, song: !!take.song, guided: !!take.timing?.guided, wildcard: !!take.wildcard };
}

export function assess(snapshot, budget) {
  const { score: c, played, song, bpm, guided, wildcard } = snapshot;
  if (played.length > CAPTURE_LIMIT) throw new Error('Demasiadas pulsaciones. Prueba una sección más corta.');
  const timing = song ? songTiming(c, guided) : null;
  const pace = timing?.pace ?? (c.tempo?.changes.length ? { toPaced: (beat) => pacedBeat(c, beat), toWritten: (beat) => writtenBeat(c, beat) } : undefined);
  return scorePerformance(c.perf, played, { bpm, barBeats: c.barBeats, wildcard, pickup: c.pickup,
    barStarts: c.barStarts, shortExcerpt: song, pace, expression: timing?.expression, boundedHolds: song, guided, entryTime: snapshot.entryTime, budget });
}

export function assessAsync(snapshot, { signal, token, timeout = 15000 } = {}) {
  const small = () => assess(snapshot, 64 * 64);
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    let worker, timer, settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      worker?.terminate();
      if (error) reject(error); else resolve(result);
    };
    const abort = () => finish(signal.reason);
    const fallback = () => {
      if (settled) return;
      try { finish(null, small()); }
      catch { finish(new Error('La corrección en segundo plano no está disponible. Prueba una sección más corta.')); }
    };
    try {
      worker = new Worker(new URL('./assessment-worker.js', import.meta.url), { type: 'module' });
      signal?.addEventListener('abort', abort, { once:true });
      timer = setTimeout(() => finish(new Error('La corrección tardó demasiado. Prueba una sección más corta.')), timeout);
      worker.onerror = (event) => { event.preventDefault(); fallback(); };
      worker.onmessageerror = fallback;
      worker.onmessage = ({ data }) => {
        if (data?.token !== token) return;
        if (!data.result) finish(new Error(data.error || 'No se pudo interpretar el resultado.'));
        else finish(null, data.result);
      };
      worker.postMessage({ snapshot, token });
    } catch { fallback(); }
  });
}

// Keep local feedback available even if a take cannot substantiate a complete piano performance.
// Tapping a rhythm is intentionally independent of the pitch and can be done on the virtual keyboard.
export function observationLimit(take,source) {
  if (!take.scored) return '';
  if (take.interrupted && take.mode==='tempo') return 'Hubo una pausa durante la interpretación. Los ataques sirven para practicar, pero la continuidad quedó sin comprobar.';
  if (!take.startedPlaying && !take.played?.length) return 'Sin ataques recibidos. Comprueba la entrada y vuelve a intentarlo.';
  if (!take.wildcard && source!=='midi') return source==='screen'
    ? 'Ensayo con el teclado en pantalla. Para evaluar la interpretación al piano, toca la pieza con la entrada MIDI.'
    : 'No se pudo atribuir toda la toma al piano. Vuelve a tocar usando solo la entrada MIDI.';
  return '';
}

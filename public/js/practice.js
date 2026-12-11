import { EXERCISES } from './exercises.js';
import { evidenceSummary, itemAccuracy, itemHistory } from './progress.js';
import { currentSong } from './songs.js';
import { songTransport } from './transpose.js';

export function practiceScope(id, settings, level = 0) {
  const s = settings;
  const transport = id === 'songs' ? songTransport(currentSong(s), s).scope : '';
  const detail = id === 'functional' ? [s.keyMode, s.keyMode === 'fixed' ? s.fixedKey : '*',
    s.keyMode === 'random' ? s.keyChangeEvery : '-', s.contextMode, s.range, s.exactOctave]
    : id === 'intervals' ? [s.intervalMode]
    : id === 'chords' ? [s.inversions, !!s.exactInversion]
    : id === 'progressions' ? [s.keyMode, s.keyMode === 'fixed' ? s.fixedKey : '*', s.keyMode === 'random' ? s.keyChangeEvery : '-', s.contextMode]
    : id === 'melodies' ? [level]
    : id === 'reading' ? [s.readingClef, ...(EXERCISES.reading.levels[level]?.piece && s.readingMode === 'study' ? ['study'] : [])]
    : id === 'rhythm' ? [s.rhythmMode, s.rhythmBpm]
    : id === 'songs' ? [s.songMode, s.songHand, ...(transport ? [transport.slice(1)] : [])]
    : [s.range, s.exactOctave, s.wash];
  return [id, ...detail, `level:${level}`].join('|');
}

/**
 * The scope whose window decides mastery. Study reads of pieces (free tempo, with retries) have their own scope: they
 * prepare the level, but only continuous reading at tempo can master it.
 */
export const masteryScope = (id, settings, level = 0) => practiceScope(id, id === 'reading' ? { ...settings, readingMode: 'tempo' } : settings, level);

export const practiceItems = (ex, settings, level) => ex.itemsFor?.(settings, level) ?? ex.levels[level].items;

export function dueItems(state, items, scope, now = Date.now()) {
  return items.filter((item) => {
    const history = itemHistory(state, item, scope);
    return history?.independentN && history.due && history.due <= now;
  });
}

/** Small blocks avoid switching tasks on every note or turning a recommendation into a compulsory curriculum. */
export function practicePlan(data, now = Date.now()) {
  const ids = ['functional', 'intervals', 'chords', 'progressions', 'melodies', 'reading', 'rhythm'];
  const candidate = (id, level) => {
    const state = data.exercises[id], items = practiceItems(EXERCISES[id], data.settings, level);
    const scope = practiceScope(id, data.settings, level);
    const due = dueItems(state, items, scope, now);
    const known = items.filter((it) => itemHistory(state, it, scope)?.independentN);
    const accuracy = known.length ? known.reduce((sum, it) => sum + itemAccuracy(state, it, scope), 0) / known.length : 1;
    const last = state.trials.findLast((trial) => trial.scope === scope)?.at ?? 0;
    return { id, level, scope, due: due.length, oldestDue: Math.min(...due.map((it) => itemHistory(state, it, scope).due)), known: known.length, accuracy, last };
  };
  const candidates = ids.map((id) => candidate(id, data.exercises[id].level));
  const earlier = ids.flatMap((id) => Array.from({ length: data.exercises[id].level }, (_, level) => candidate(id, level)));
  const review = [...candidates, ...earlier].filter((c) => c.due)
    .sort((a, b) => a.oldestDue - b.oldestDue || b.due - a.due || a.accuracy - b.accuracy)[0];
  const first = review?.id ?? 'functional';
  const weak = candidates.filter((c) => c.id !== first && c.known && c.accuracy < 0.8).sort((a, b) => a.accuracy - b.accuracy || a.last - b.last)[0];
  const second = weak?.id ?? (first === 'reading' ? 'intervals' : 'reading');
  const rotation = ['melodies', 'rhythm', 'intervals', 'chords', 'progressions', 'reading', 'functional'];
  const third = candidates.filter((c) => ![first, second].includes(c.id))
    .sort((a, b) => a.last - b.last || rotation.indexOf(a.id) - rotation.indexOf(b.id))[0].id;
  return [first, second, third].map((id, i) => {
    if (i === 0 && review) return { id, count: Math.min(6, review.due), review: true, level: review.level, scope: review.scope,
      reason: 'Recuperar lo aprendido antes de estudiar' };
    return { id, count: 6, review: false,
      reason: i === 1 && weak ? 'Trabajar una dificultad reciente' : id === 'melodies' ? 'Llevar el oído a frases musicales'
        : id === 'progressions' ? 'Oír la función de cada acorde y las cadencias'
        : id === 'reading' ? 'Conectar partitura y teclado' : id === 'rhythm' ? 'Conservar el pulso y las subdivisiones' : 'Recuperar una habilidad menos reciente' };
  });
}

export function practiceAdvice(state, scope) {
  const trials = (state.trials ?? []).filter((r) => !r.assisted && (scope === undefined || r.scope === scope)).slice(-40);
  if (trials.length < 12) return 'Aún faltan respuestas independientes para recomendar un cambio.';
  const last = trials.slice(-12), accuracy = last.reduce((n, r) => n + r.ok, 0) / last.length;
  if (accuracy < 0.6) return 'Esta dificultad está siendo alta: baja un nivel, escucha la explicación y vuelve a probar mañana. No hace falta practicar hasta acertar todo hoy.';
  const evidence = evidenceSummary(state, scope);
  if (accuracy >= 0.9 && !evidence.delayed.n) return 'Buen resultado inmediato. Comprueba mañana qué recuerdas antes de repetir la explicación.';
  return 'Alterna esta habilidad con frases al piano. Compara respuestas sin ayuda y comprobaciones en días distintos.';
}

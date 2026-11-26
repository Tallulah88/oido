import { EXERCISES } from './exercises.js';
import { evidenceSummary, itemAccuracy, itemHistory } from './progress.js';

export function practiceScope(id, settings, level = 0) {
  const s = settings;
  const detail = id === 'functional' ? [s.keyMode, s.keyMode === 'fixed' ? s.fixedKey : '*',
    s.keyMode === 'random' ? s.keyChangeEvery : '-', s.contextMode, s.range, s.exactOctave]
    : id === 'intervals' ? [s.intervalMode]
    : id === 'chords' ? [s.inversions, !!s.exactInversion]
    : id === 'melodies' ? [level]
    : id === 'reading' ? [s.readingClef]
    : id === 'rhythm' ? [s.rhythmMode, s.rhythmBpm]
    : [s.range, s.exactOctave, s.wash];
  return [id, ...detail, `level:${level}`].join('|');
}

export const practiceItems = (ex, settings, level) => ex.itemsFor?.(settings, level) ?? ex.levels[level].items;

/** Small blocks avoid switching tasks on every note or turning a recommendation into a compulsory curriculum. */
export function practicePlan(data, now = Date.now()) {
  const ids = ['functional', 'intervals', 'chords', 'melodies', 'reading', 'rhythm'].filter((id) => EXERCISES[id]);
  const candidates = ids.map((id) => {
    const state = data.exercises[id], items = practiceItems(EXERCISES[id], data.settings, state.level);
    const scope = practiceScope(id, data.settings, state.level);
    const due = items.filter((it) => itemHistory(state, it, scope)?.independentN && itemHistory(state, it, scope).due <= now);
    const known = items.filter((it) => itemHistory(state, it, scope)?.independentN);
    const accuracy = known.length ? known.reduce((sum, it) => sum + itemAccuracy(state, it, scope), 0) / known.length : 1;
    return { id, due: due.length, known: known.length, accuracy };
  });
  const review = [...candidates].filter((c) => c.due).sort((a, b) => b.due - a.due || a.accuracy - b.accuracy)[0];
  const first = review?.id ?? 'functional';
  const weak = candidates.filter((c) => c.id !== first && c.known).sort((a, b) => a.accuracy - b.accuracy)[0];
  const second = weak?.id ?? (first === 'reading' ? 'intervals' : EXERCISES.reading ? 'reading' : 'intervals');
  const day = new Date(now).getDate();
  const transfer = day % 2 ? ['melodies', 'rhythm'] : ['rhythm', 'melodies'];
  const third = [...transfer, 'chords', 'functional', 'intervals'].find((id) => EXERCISES[id] && ![first, second].includes(id));
  return [...new Set([first, second, third])].map((id, i) => ({ id, count: 6,
    review: i === 0 && !!review, reason: i === 0 && review ? 'Recuperar lo aprendido antes de estudiar'
      : i === 1 && weak ? 'Trabajar una dificultad reciente' : id === 'melodies' ? 'Llevar el oído a frases musicales'
      : id === 'reading' ? 'Conectar partitura y teclado' : id === 'rhythm' ? 'Conservar el pulso y las subdivisiones' : 'Variar la práctica' }));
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

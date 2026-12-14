// Store the last actual task, independently of the current selection on the home screen.
// No answer, held keys, machine profile or partial score is saved in this bookmark.
import { taskFor } from './workshop-catalog.js';
import { songById, songMaterial, songVariant, songPracticeLabel, BUILTIN_SONGS } from './songs.js';

const practice = ['keyMode','fixedKey','keyChangeEvery','contextMode','range','wash','exactOctave',
  'exactInversion','intervalMode','inversions','readingClef','readingMode','readingBpm','rhythmMode','rhythmBpm'];
const repertoire = ['song','songMode','songTempo','songHand','songSection','songClick','songAccomp',
  'songGuide','songRepeats','songOptional','songTranspose','songTransposeKey'];
const select = (ex, settings) => Object.fromEntries((ex === 'songs' ? repertoire : practice).map(k => [k,settings[k]]));

// Built-ins have no library manifest. Detect changes to those fixed scores too, ignoring editorial text.
const catalogue = new Map(BUILTIN_SONGS.map(({title,composer,notes,...music}) => {
  let n = 2166136261;
  for (const ch of JSON.stringify(music)) n = Math.imul(n ^ ch.codePointAt(0),16777619) >>> 0;
  return [music.id,'builtin-' + n.toString(16)];
}));
function identity(song) {
  return song.builtin ? catalogue.get(song.id) : song.uuid && song.revision && !song.unverified ? song.uuid + '|' + song.revision : null;
}

export function bookmark(ex, level, settings, material, interrupted = false) {
  const values = select(ex,settings);
  const entry = {v:1,ex,level,settings:values};
  if (ex !== 'songs') return entry;
  if (!material) return null;
  const {song,hand,mode,tempo,section,playback,transport,accomp,click} = material;
  const arrangement = identity(song);
  if (!arrangement || material.selectionUnavailable || material.outside.length) return null;
  Object.assign(values,{song:song.id,songHand:hand,songSection:section.id,songMode:mode,songTempo:tempo,
    songClick:click,songAccomp:!!accomp,songGuide:mode==='study' && !!settings.songGuide,
    songRepeats:playback.unfold ? 'expand' : 'written',songOptional:playback.optional,
    songTranspose:transport.semitones,songTransposeKey:transport.key});
  return {...entry,arrangement,variant:songVariant(material),interrupted};
}

export function normalizeContinuation(value, exercises, normalizeSettings) {
  if (value?.v !== 1 || typeof value.ex !== 'string' || !Object.hasOwn(exercises,value.ex) ||
      !Number.isInteger(value.level) || !exercises[value.ex].levels[value.level] ||
      !value.settings || typeof value.settings !== 'object' || Array.isArray(value.settings)) return null;
  const {ex,level} = value, selected = select(ex,value.settings);
  const settings = select(ex,normalizeSettings(selected));
  if (Object.keys(settings).some(k => settings[k] !== selected[k])) return null;
  const entry = {v:1,ex,level,settings};
  if (value.workshop !== undefined) {
    return taskFor(value.workshop,ex) ? {...entry,workshop:value.workshop} : null;
  }
  if (ex !== 'songs') return entry;
  const {arrangement,variant,interrupted} = value;
  if (typeof arrangement !== 'string' || !/^(?:builtin-[0-9a-f]{1,8}|[a-f0-9-]{36}\|r1-[a-f0-9]{64})$/.test(arrangement)
      || typeof variant !== 'string' || !variant || variant.length>240 || typeof interrupted !== 'boolean') return null;
  return {...entry,arrangement,variant,interrupted};
}

export function resolveContinuation(entry, exercises) {
  if (!entry || !Object.hasOwn(exercises,entry.ex)) return null;
  const {ex,level,settings} = entry;
  if (entry.workshop) {
    const task = taskFor(entry.workshop,ex);
    return task ? {ex,level,settings,workshop:entry.workshop,label:'Taller · '+task.label} : null;
  }
  if (ex !== 'songs') return {ex,level,settings,label:exercises[ex].title + ' · nivel ' + (level+1)};
  const song = songById(settings.song);
  const unavailable = reason => ({error:reason+' Elige la canción y el pasaje en la biblioteca para empezar otra toma.'});
  if (!song) return unavailable('El arreglo anterior ya no está en la biblioteca.');
  if (identity(song) !== entry.arrangement) return unavailable('El arreglo o su música ha cambiado.');
  try {
    const m = songMaterial(song,settings);
    if (m.selectionUnavailable || songVariant(m) !== entry.variant || m.transport.key !== settings.songTransposeKey ||
        !!m.accomp !== settings.songAccomp) return unavailable('No se puede reproducir la selección anterior.');
    if (m.outside.length) return unavailable('El transporte guardado sale del rango del piano.');
    const {interrupted} = entry;
    const mode = interrupted ? 'estudio desde el principio del pasaje' : m.mode === 'tempo' ? m.tempo+' %' : 'a mi ritmo';
    const details = [song.title,m.section.id === 'all' ? 'obra completa' : m.section.name,
      songPracticeLabel(song,m.hand),mode,settings.songGuide && 'con guía',m.transport.active && m.transport.key];
    return {ex,level:song.level,settings:interrupted ? {...settings,songMode:'study'} : settings,
      label:details.filter(Boolean).join(' · ')};
  } catch {
    return unavailable('No se ha podido preparar el arreglo anterior.');
  }
}

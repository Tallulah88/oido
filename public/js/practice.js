import { EXERCISES } from './exercises.js';
import { evidenceSummary, itemHistory, DELAYED_GAP } from './progress.js';
import { heldBeat } from './score.js';
import { latestSongExposure, spacedExposure } from './learning-evidence.js';
import { passageExercise, passageSuggestion } from './passages.js';
import { taskFor } from './workshop-catalog.js';
import { currentSong, songMaterial, songVariant, songById } from './songs.js';

export function practiceScope(id, settings, level = 0) {
  const s = settings;
  if (id === 'songs') {
    const m = songMaterial(currentSong(s), s);
    const interval = m.section.id === 'all' ? 'all' : `${m.section.from}-${m.section.to}`;
    const time = m.mode === 'tempo' ? [m.bpm, +m.click, +!!m.accomp] : [];
    return [id, m.mode, m.hand, ...time, interval, +m.playback.unfold, +(m.playback.hasOptional && m.playback.optional === 'required'),
      m.transport.scope.slice(1), m.song.id, m.song.revision ?? 'builtin', `level:${level}`].join('|');
  }
  if (id === 'reading' && EXERCISES.reading.levels[level]?.piece) {
    const clef = EXERCISES.reading.levels[level].items.includes(102) ? 'grand' : s.readingClef;
    return [id,clef,...(s.readingMode === 'study' ? ['study'] : ['tempo',s.readingBpm]), `level:${level}`].join('|');
  }
  const detail = id === 'functional' ? [s.keyMode, s.keyMode === 'fixed' ? s.fixedKey : '*',
    s.keyMode === 'random' ? s.keyChangeEvery : '-', s.contextMode, s.range, s.exactOctave]
    : id === 'intervals' ? [s.intervalMode]
    : id === 'chords' ? [s.inversions, !!s.exactInversion]
    : id === 'progressions' ? [s.keyMode, s.keyMode === 'fixed' ? s.fixedKey : '*', s.keyMode === 'random' ? s.keyChangeEvery : '-', s.contextMode]
    : id === 'apply' ? ['prepared']
    : id === 'melodies' ? [level]
    : id === 'reading' ? [s.readingClef]
    : id === 'rhythm' ? [s.rhythmMode, s.rhythmBpm]
    : [s.range, s.exactOctave, s.wash];
  return [id, ...detail, `level:${level}`].join('|');
}

/**
 * The scope whose window decides mastery. Study reads of pieces (free tempo, with retries) have their own scope: they
 * prepare the level, but only continuous reading at tempo can master it.
 */
export const masteryScope = (id, settings, level = 0) => practiceScope(id, id === 'reading' ? { ...settings, readingMode: 'tempo' } : settings, level);

/** Placement is a starting point only. The reading test has no tempo, while a rhythm
 * placement uses both the selected presentation mode and the actual click tempo. */
export function placementBasis(id,settings) {
  if (!['reading','rhythm'].includes(id)) return null;
  const first=EXERCISES[id].levels.findIndex(l=>l.piece);
  return practiceScope(id,{...settings,readingMode:'study'},first);
}

/** Keep the general history visible without recommending a harder level in another key,
 * register or mode. An old placement with no conditions remains historical only. */
export function comparablePath(state,id,settings) {
  const basis=placementBasis(id,settings);
  const prepared=new Set(state.prepared??[]);
  return {
    masteredLevels:EXERCISES[id].levels.flatMap((_,i)=>prepared.has(masteryScope(id,settings,i))?[i]:[]),
    placement:basis && state.placement?.basis===basis ? state.placement : null,
  };
}

export const practiceItems = (ex, settings, level) => ex.itemsFor?.(settings, level) ?? ex.levels[level].items;

export function dueItems(state, items, scope, now = Date.now()) {
  return items.filter((item) => {
    const history = itemHistory(state, item, scope);
    return history?.independentN && history.due && history.due <= now;
  });
}

export const GOALS = Object.freeze({balanced:'Variada',ear:'Oído y armonía',reading:'Lectura',rhythm:'Ritmo',
  repertoire:'Mi repertorio',listen:'Sin piano'});
const order = ['functional','reading','melodies','rhythm','intervals','chords','progressions'];
const interests = {
  ear:['functional','melodies','intervals','chords','progressions'],
  rhythm:['rhythm','melodies'],reading:['reading','rhythm'], repertoire:['reading','rhythm','chords'],
  balanced:order,listen:['functional','intervals','melodies','progressions'],
};
const purpose = {
  functional:'Oye la tónica e imagina la respuesta antes de tocar.',
  intervals:'Canta mentalmente la distancia y después búscala en el teclado.',
  chords:'Escucha primero el bajo y después el resto del acorde.',
  progressions:'Sigue el bajo hasta el reposo. No hace falta nombrar una función.',
  melodies:'Conserva la frase completa antes de buscar la primera nota.',
  rhythm:'Mantén el pulso también en los huecos.',
  reading:'Mira la nota siguiente mientras tocas la actual.',
  apply:'Une oído, partitura y teclado. Elige cómo quieres que termine la frase.',
};
const day=86400000;
export function planBudget(minutes) {
  const m = Number.isFinite(minutes) ? Math.min(25,Math.max(5,Math.floor(minutes))) : 12;
  const [offset,length,scale] = m<=12 ? [5,7,1] : [12,13,2];
  const unit=scale*(1+(m-offset)/length);
  const a=Math.round(unit), b=Math.round(2*unit);
  return [a*60,b*60,(m-a-b)*60];
}

// A wall-clock duration may include breaks or a sleeping PC. Only count explicit active durations.
export function estimatedSeconds(data, id, scope, fallback) {
  const xs=data.sessions.filter(s=>s.ex===id && s.scope===scope && s.n && s.activeSec>0)
    .slice(-5).map(s=>s.activeSec/s.n).sort((a,b)=>a-b);
  if (xs.length<3) return fallback;
  const mid=Math.floor(xs.length/2);
  return Math.max(8,Math.ceil((xs[mid]+xs[Math.floor((xs.length-1)/2)])/2));
}

// Read the current catalogue once, outside the scheduler. A missing arrangement cannot be silently replaced.
export function selectedRepertoire(data, now = Date.now()) {
  const {settings:s,exercises:{songs:state}}=data, song=songById(s.song);
  if (!song || song.level!==state.level || song.unverified) return null;
  const m=songMaterial(song,s);
  if (m.selectionUnavailable || m.outside.length || !m.compiled.perf.length) return null;
  const scope=practiceScope('songs',s,state.level);
  const duration=heldBeat(m.compiled,m.compiled.totalBeats)*60/m.bpm;
  const minimum=Math.ceil(20+duration*(m.mode==='tempo'?1.25:2.5));
  const seconds=Math.max(minimum,estimatedSeconds(data,'songs',scope,minimum));
  const trial=state.trials.findLast(t=>t.scope===scope && t.variant===songVariant(m) && t.item===song.id &&
    t.trace && !t.assisted && !t.legacy && t.score?.evidence===1);
  const key=trial && trial.trace.material+':'+trial.trace.contract;
  const suggestion=key && passageSuggestion(data.passages?.find(c=>c.key===key)?.takes??[]);
  const exercise=suggestion && passageExercise(m.compiled,suggestion);
  const label=song.title+(m.section.id==='all'?'':' · '+m.section.name);
  const selection={id:'songs',level:state.level,scope,title:label,seconds};
  if (!exercise) return selection;
  if (suggestion.cleanAt) {
    // Don't prime an arrival that just worked. Require a recorded exposure in
    // this exact context before scheduling the full, unprompted passage.
    const recent=data.ledger?.exposures?.[trial.trace.material];
    const latest=latestSongExposure(data.ledger,trial.trace);
    const lesson=itemHistory(state,song.id,scope)?.lessonAt;
    if (recent && recent.at>=suggestion.cleanAt && recent.family===trial.trace.family &&
        spacedExposure(latest,now,null,lesson)) selection.recall={key,index:suggestion.index};
  } else selection.link={key,index:suggestion.index,code:suggestion.code,count:suggestion.count,
    opportunities:suggestion.opportunities};
  return selection;
}

function priority(data,c,now) {
  const state=data.exercises[c.id];
  return dueItems(state,practiceItems(EXERCISES[c.id],data.settings,c.level),c.scope,now)
    .flatMap(item=>{
      const h=itemHistory(state,item,c.scope);
      const repair=!!h.repairDue;
      // Do not request a cold recall just after an explanation or a replay in another mode.
      const last=state.trials.findLast(t=>t.scope===c.scope && t.item===item && !t.assisted && !t.legacy);
      const seen=data.ledger?.exposures?.[last?.trace?.material]?.at??0;
      const at=Math.max(h.exposureAt??0,seen,h.lessonAt??0);
      if (!repair && now-at<DELAYED_GAP) return [];
      return [{...c,item,review:true,repair,at,overdue:(now-h.due)/(Math.max(1,h.interval??1)*day),
        reason:repair?'Vuelve a probar una respuesta que costó. Es una nueva práctica.':
          'Ya ha pasado el intervalo previsto. Prueba antes de oír la solución. El ejemplo puede cambiar.'}];
    });
}

// Count repeated, identifiable observations. A failed trial alone cannot reveal why something went wrong.
function recurring(rows) {
  const attempts=rows.filter(t=>t.trace?.session && !t.assisted && !t.trace.help && !t.legacy).slice(-10);
  if (attempts.length<6) return null;
  const groups=new Map();
  for (const t of attempts) {
    if (t.ok) continue;
    const cause=t.timing ? (['count','tempo','spacing'].includes(t.timing.issue) ? t.timing.issue : null) : (t.score?.missed ? 'missing' : t.score?.extras ? 'extra' :
      t.errorPosition!=null ? 'position-'+t.errorPosition : t.score ? null : 'response-'+t.item);
    if (!cause) continue;
    if (!groups.has(cause)) groups.set(cause,[]);
    groups.get(cause).push(t);
  }
  const incidents=[...groups.values()].filter(xs=>xs.length>=3 && new Set(xs.map(x=>x.trace.session)).size>=2)
    .sort((a,b)=>b.length-a.length)[0];
  if (!incidents) return null;
  const item=incidents[0].item;
  return {errors:incidents.length,seen:attempts.length,...(incidents.every(t=>t.item===item) && {focus:item})};
}

function workshop(task,reason,example=false) {
  const w=taskFor(task);
  const unit=w.type==='read'?75:w.type==='motif'?50:40;
  return {id:w.ex,workshop:task,title:w.label,example,reason,unit};
}
function practiceSong(song,link) {
  const {id,level,scope,title,seconds}=song;
  if (link) {
    const {count,opportunities}=song.link;
    return {id,level,scope,title:'Enlace · '+title,link:song.link,unit:120,
      reason:`Prueba otra vez esta entrada. Se repitió la misma incidencia en ${count} de ${opportunities} ocasiones en días distintos.`};
  }
  return {id,level,scope,title,unit:seconds,reason:'Toca la selección actual con la mano, el recorrido y el tempo que elegiste.'};
}

/**
 * Pure scheduler. No catalogue read, mutation, random draw or current date unless requested by the caller.
 * A block is a capacity, never a timer that cuts off a performance. A first look is optional, not placement.
 */
export function practicePlan(data, now = Date.now(), goal='balanced', minutes=12, {piano=true,song=null,swap=[]}={}) {
  if (!Object.hasOwn(GOALS,goal)) goal='balanced';
  const listen=goal==='listen' || !piano;
  const budgets=planBudget(minutes), blocks=[], chosen=new Set();
  const related=interests[listen?'listen':goal];
  const fresh=!Object.values(data.exercises).some(s=>s.total || s.trials.length) && !data.workshops?.rows.length;
  const candidate=(id,level=data.exercises[id].level)=>{
    const scope=practiceScope(id,data.settings,level);
    const rows=data.exercises[id].trials.filter(t=>t.scope===scope);
    const last=Math.max(rows.at(-1)?.at??0,data.workshops?.rows.findLast(r=>taskFor(r.task)?.ex===id)?.trace.at??0);
    const unit=estimatedSeconds(data,id,scope,id==='apply'?240:EXERCISES[id].levels[level].piece?75:25);
    return {id,level,scope,last,unit,issue:recurring(rows),reason:(last?'Para alternar. ':'Para explorar. ')+purpose[id]};
  };
  const relevant=related.map(id=>candidate(id));
  const earlier=related.flatMap(id=>Array.from({length:data.exercises[id].level},(_,n)=>candidate(id,n)));
  const reviews=[...relevant,...earlier].flatMap(c=>priority(data,c,now))
    .sort((a,b)=>Number(a.repair)-Number(b.repair) || b.overdue-a.overdue || a.at-b.at);
  const least=cs=>[...cs].sort((a,b)=>a.last-b.last);
  const rotate=least(relevant);
  const all=least((listen?interests.listen:order).map(id=>candidate(id)));
  const issues=relevant.filter(c=>c.issue).sort((a,b)=>b.issue.errors-a.issue.errors)
    .map(c=>({...c,focus:c.issue.focus,reason:`Se repitió un mismo tipo de error en ${c.issue.errors} de ${c.issue.seen} respuestas sin ayuda, en varias sesiones. ${purpose[c.id]}`}));
  const echo=workshop('echo','Escucha tres sonidos y devuélvelos sin prisa.',fresh);
  const pulse=workshop('pulse-0','Escucha cuatro pulsos y conserva otros cuatro al retirarse el clic.');
  const read=workshop('read-'+(data.settings.readingClef==='bass'?'bass':'treble')+'-step','Lee dos compases seguidos sin volver atrás.');
  const hear=workshop('silence','Compara una nota larga con otra seguida de un silencio.');
  const degree=workshop('produce-1','Busca la tónica o su quinta después de la cadencia.');
  const move=workshop('move','Escucha una frase y busca las mismas relaciones desde otra tónica.');
  const warm=listen?[echo,hear,degree]:[echo,pulse,read];
  const add=(slot,list)=>{
    const budget=budgets[slot];
    const candidates=list.filter(c=>c && !chosen.has(c.id) && c.unit<=budget);
    const unique=candidates.filter((c,i)=>candidates.findIndex(b=>b.id===c.id && b.workshop===c.workshop)===i);
    if (!unique.length) return;
    const selected=unique[(swap[slot]??0)%unique.length]??unique[0];
    const count=selected.review || selected.workshop || ['apply','songs'].includes(selected.id) ? 1 :
      Math.max(1,Math.min(12,Math.floor(budget/selected.unit)));
    blocks.push({...selected,slot,capacity:budget,review:!!selected.review,count,seconds:count*selected.unit,
      title:selected.title??EXERCISES[selected.id].title,alternatives:unique.length-1});
    chosen.add(selected.id);
  };
  const recall=!listen && song?.recall && ['balanced','repertoire'].includes(goal) && {
    ...practiceSong(song,false),recall:song.recall,title:'Sin ensayo previo · '+song.title,
    reason:'Toca el pasaje entero antes de consultar el modelo. Al final revisaremos cómo salió el enlace que practicaste.',
  };
  const chosenSong=song && goal==='repertoire' && practiceSong(song,false);
  if (chosenSong && !piano) chosenSong.reason='Explora la selección en pantalla. El ensayo no acreditará una interpretación al piano.';
  const bridge=!listen && song?.link && ['balanced','repertoire'].includes(goal) && practiceSong(song,true);
  const focus=goal!=='balanced' && goal!=='listen' && !listen;
  const main=goal==='rhythm'?'rhythm':goal==='reading'?'reading':goal==='ear'?'functional':null;
  const firstLook=fresh && (goal==='balanced'||listen);
  // A missing MIDI input changes the evidence a task can yield, not the student's goal.
  // Keep the first screen session short. A tapped pulse is valid, a screen reading is rehearsal.
  const screenGoal=!piano && ({reading:read,rhythm:pulse,ear:degree})[goal];
  const variations=listen ? [hear,degree,move,echo] : [move,read,pulse,degree,echo];
  if (firstLook) {
    const intro=screenGoal ? [echo,screenGoal,goal==='rhythm'?degree:hear]
      : chosenSong ? [echo,hear,chosenSong] : warm;
    for(let i=0;i<3;i++) add(i,[intro[i],...warm,...variations]);
    return blocks;
  }
  add(0,[...reviews,...rotate.filter(c=>c.id!==main && !c.issue && (goal!=='ear'||c.id!=='melodies')),...warm,...all]);
  add(1,[screenGoal,...(focus && main ? [candidate(main)] : []),bridge,...issues,...rotate,...all,...warm]);
  const application=!listen && (data.exercises.apply.total>0 || data.exercises.reading.level>=4 && data.exercises.melodies.total>=6) && candidate('apply');
  // Keep the last slot musical, but rotate the working skills even when a review and a recurring issue persist.
  const goalEnding=goal==='reading'?read:goal==='rhythm'?pulse:move;
  const unused=all.filter(c=>!chosen.has(c.id));
  const lastSlot=unused.filter(c=>c.last===unused[0].last).sort((a,b)=>Number(!['melodies','rhythm','progressions','reading'].includes(a.id))-Number(!['melodies','rhythm','progressions','reading'].includes(b.id)));
  add(2,[recall,chosenSong,bridge,application && goal==='repertoire' && application,
    !listen && goal==='balanced' && application && [...all].every(c=>c.last>application.last) && application,
    goal!=='balanced' && goalEnding,...lastSlot,...variations,...all]);
  return blocks;
}

/** Refit only at a boundary. Skip work that cannot fit, keep the exact order already presented. */
export function remainingPlan(plan,elapsed) {
  let left=Math.max(0,plan.total-plan.spent-Math.max(0,elapsed));
  const remaining=[];
  for(const block of plan.blocks.slice(plan.index+1)) {
    const count=Math.min(block.count,Math.floor(left/block.unit));
    if (count<1) continue;
    const seconds=count*block.unit;
    remaining.push({...block,count,seconds});
    left-=seconds;
  }
  return remaining;
}

export function practiceAdvice(state, scope) {
  const trials = (state.trials ?? []).filter((r) => !r.assisted && !r.legacy && (scope === undefined || r.scope === scope)).slice(-40);
  if (trials.length < 12) return 'Aún faltan respuestas independientes para recomendar un cambio.';
  const last = trials.slice(-12), accuracy = last.reduce((n, r) => n + r.ok, 0) / last.length;
  if (accuracy < 0.6) return 'Esta dificultad está siendo alta: baja un nivel, escucha la explicación y vuelve a probar mañana. No hace falta practicar hasta acertar todo hoy.';
  const evidence = evidenceSummary(state, scope);
  if (accuracy >= 0.9 && !evidence.delayed.n) return 'Buen resultado inmediato. Comprueba mañana qué recuerdas antes de repetir la explicación.';
  return 'Alterna esta habilidad con frases al piano. Compara respuestas sin ayuda y comprobaciones en días distintos.';
}

export function activeSeconds(timer,now) {
  return Math.max(0,Math.round((timer.elapsed+(timer.since===null?0:Math.max(0,now-timer.since)))/1000));
}
export function activity(timer,running,now) {
  if (timer.since!==null && !running) timer.elapsed+=Math.max(0,now-timer.since);
  if (!running) timer.since=null;
  else timer.since??=now;
}

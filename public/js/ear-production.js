// Produce a missing sound, then compare. Only the stated aspects of the answer are tested.
import { TONICS, tonalName, tonicName } from './exercises.js';
import { MAJOR, cadence, minorCadence, pc, noteName } from './theory.js';
import { toleranceBeats } from './performance.js';

export const PRODUCTION = Object.freeze({
  'produce-1':'Grados 1 y 5',
  'produce-2':'Añadir la tercera',
  'produce-3':'Añadir 2 y 4',
  'produce-4':'Los siete grados',
  'remember':'Recordar la tónica tras un silencio',
  'distractor':'Volver a la tónica tras dos notas',
  'parallel':'Mayor y menor con la misma tónica',
  'relative':'Do mayor y La menor',
  'minor':'Dos séptimas en La menor',
});
export const MELODY_LAB = Object.freeze({
  echo:'Eco en el mismo registro',
  groups:'Dos grupos con ritmo desigual',
  move:'Transportar de oído',
  moveRhythm:'Transportar con el ritmo',
});
const chord = (notes,t,dur=.56) => ({t,notes,dur,vel:.54});
const note = (n,t,dur=.5) => ({t,notes:[n],dur,vel:.7});
const pick = (xs,r) => xs[Math.floor(r()*xs.length)];
const scaleName = (key,n,degree,sys,octave=false) => tonalName(key,TONICS[key],n,sys,octave,degree);
const keyName = (key,sys) => tonicName(key,sys)+' mayor';
const modal = (t) => {
  const chords = minorCadence(t);
  chords[2] = [t-17,t-2,t+2,t+7]; // minor v, without introducing a raised leading tone
  return chords;
};
const degreeName = (key,sys,degree,offset) => scaleName(key,TONICS[key]+offset,degree,sys);
const sessionKeys = ['C','G','F','D','E♭','A'];
const promptRange = 'Puedes usar cualquier octava.';

export function degreeProduction(task,settings,rand=Math.random) {
  const sys = settings.notation ?? 'es';
  if (!Object.hasOwn(PRODUCTION,task)) throw new Error('Producción desconocida.');
  let key = settings.keyMode==='random' ? pick(Object.keys(TONICS),rand) : settings.fixedKey;
  if (!Object.hasOwn(TONICS,key)) key='C';
  let prompt, solution, degrees, offsets, mode='major', events, wait;
  if (task.startsWith('produce-')) {
    const size = [2,3,5,7][Number(task.at(-1))-1];
    const degree = pick([1,5,3,2,4,6,7].slice(0,size),rand);
    degrees=[degree]; offsets=[MAJOR[degree-1]];
    prompt=`Escucha la cadencia en ${keyName(key,sys)}. Imagina y toca el grado ${degree}. ${promptRange}`;
    solution=`El grado ${degree} de ${keyName(key,sys)} es ${degreeName(key,sys,degree,offsets[0])}.`;
  } else if (['remember','distractor'].includes(task)) {
    key=pick(sessionKeys,rand);
    const t=TONICS[key];
    degrees=[1]; offsets=[0];
    prompt='Guarda el centro tonal durante '+(task==='remember'?'dos pulsos de silencio':'las dos notas que siguen')+'. Cuando aparezca «Tu turno», toca la tónica. '+promptRange;
    solution=`El centro era ${keyName(key,sys)}. Canta la tónica y vuelve a oír los acordes.`;
    events=cadence(t).map((ns,i)=>chord(ns,i*.65,.64));
    if (task==='distractor') events.push(note(t+7,2.6,.48),note(t+2,3.25,.48));
    wait=3.9;
  } else if (task==='minor') {
    key='A';
    const raised=rand()>=.5;
    mode=raised?'minor-leading':'minor-modal';
    const t=TONICS[key];
    degrees=[7,1]; offsets=[raised?11:10,12];
    const chords=raised?minorCadence(t):modal(t);
    events=chords.slice(0,3).map((ns,i)=>chord(ns,i*.8,.77));
    const degree=raised?'7':'♭7';
    const v=raised?'Mi mayor':'Mi menor';
    prompt=`En La menor, oye i, iv y ${v}. Toca ${degree} y asciende a 1. Empieza en la octava que prefieras.`;
    solution=`${degree} → 1 · ${degreeName(key,sys,7,offsets[0])} → ${tonicName(key,sys)}. ${raised
      ? 'Aquí la dominante mayor eleva la séptima del menor natural. La sensible queda a un semitono de la tónica.'
      : 'Con la dominante menor, la séptima natural queda a un tono de la tónica. La numeración se refiere al mayor paralelo.'}`;
  } else {
    const lastMinor=rand()<.5, major=task==='parallel'?'A':'C';
    key=lastMinor?'A':major;
    mode=lastMinor?'minor':'major';
    const a=lastMinor?cadence(TONICS[major]):minorCadence(TONICS.A);
    const b=lastMinor?minorCadence(TONICS.A):cadence(TONICS[major]);
    events=[...a,...b].map((ns,i)=>chord(ns,i*.6+(i>=4?.55:0),.55));
    degrees=[3]; offsets=[lastMinor?3:4];
    prompt='Escucha dos cadencias. Imagina y toca la tercera de la tonalidad que queda al final. '+promptRange;
    solution=`Al final sonó ${lastMinor?'La menor':keyName(key,sys)}. Su tercera es ${degreeName(key,sys,3,offsets[0])} (${lastMinor?'♭3':'3'}). ${task==='parallel'?
      'La tónica se mantiene. Fíjate en el cambio de la tercera del acorde final.':'Comparten armadura. Escucha dónde reposa cada cadencia.'}`;
  }
  const targets=offsets.map(n=>TONICS[key]+n);
  events??=cadence(TONICS[key]).map((ns,i)=>chord(ns,i*.68,.66));
  return {task,key,mode,targets,degrees,events,wait:wait??0,prompt,solution,sys,register:false,
    model:targets.map((n,i)=>note(n,.65*i)), beats:null};
}

const motifs = [[3,2,1],[5,4,3],[3,5,3],[2,3,1],[1,2,3],[5,3,1]];
export function motiveProduction(task,settings,rand=Math.random,example=false) {
  if (!Object.hasOwn(MELODY_LAB,task)) throw new Error('Motivo desconocido.');
  const sys=settings.notation??'es', move=task==='move'||task==='moveRhythm', timed=task==='moveRhythm'||task==='groups';
  const from=example?'C':pick(['C','F','G','D'],rand);
  const key=example&&move?'F':move?pick(['C','F','G','D'].filter(k=>k!==from),rand):from;
  const degrees=example?[3,2,1]:timed?pick([[3,2,5,3],[1,3,2,1],[3,5,4,3],[5,4,3,1]],rand):pick(motifs,rand);
  const beats=example?[0,1,2]:timed?[0,.5,2,3]:[0,1,2];
  const bpm=example?72:Math.max(52,Math.min(96,settings.rhythmBpm??72)), unit=60/bpm;
  const melody=k=>degrees.map(d=>TONICS[k]+MAJOR[d-1]);
  const targets=melody(key);
  const line=(k,at)=>melody(k).map((n,i)=>note(n,at+beats[i]*unit,
    (i===degrees.length-1 ? example?2:1 : beats[i+1]-beats[i])*.9*unit));
  const events=[chord(cadence(TONICS[from])[0],0,unit*.85),...line(from,unit*1.5)];
  if (move) events.push(chord(cadence(TONICS[key])[0],(beats.at(-1)+4.5)*unit,unit*1.2));
  const destination=tonalName(key,TONICS[key],TONICS[key],sys,true,1);
  const prompt = move ? `Oye el motivo en ${keyName(from,sys)}. Tras el nuevo acorde, trasládalo a ${keyName(key,sys)} con tónica ${destination}.`
    : `Escucha el acorde y luego el motivo en ${keyName(from,sys)}. Devuélvelo en su registro.`;
  const names=targets.map((n,i)=>scaleName(key,n,degrees[i],sys,true));
  return {task,key,from,mode:'major',sys,degrees,beats:timed?beats:null,bpm,targets,events,wait:0,register:true,
    prompt:prompt+(timed ? ' Conserva los intervalos entre ataques y el tempo.':' El ritmo es libre.')+` Son ${targets.length} notas.`,
    solution:`Grados ${degrees.join('–')} · ${names.join(' → ')}.`,model:line(key,0)};
}

export function productionResult(task,played) {
  if (played.length !== task.targets.length) return {ok:null,facets:{},text:'Completa la frase una nota cada vez.'};
  const notes=played.map(e=>e.midi), targets=task.targets;
  const match=notes.every((n,i)=>pc(n)===pc(targets[i]));
  const register=notes.every((n,i)=>n===targets[i]);
  const same=(map)=>notes.slice(1).every((n,i)=>map(n-notes[i])===map(targets[i+1]-targets[i]));
  const contour=same(Math.sign), relations=same(n=>n);
  const unit=60000/task.bpm, beats=task.beats;
  const tol=beats && toleranceBeats(beats.map(beat=>({beat})),unit);
  const rhythm=!beats || played.slice(1).every((e,i)=>Math.abs((e.t-played[i].t)/unit-(beats[i+1]-beats[i]))<=tol+1e-8);
  const ok=match && relations && rhythm && (!task.register || register);
  const facets={pitch:Number(match),...(notes.length>1&&{contour:Number(contour),relations:Number(relations)}),
    ...(task.register&&{register:Number(register)}),...(beats&&{rhythm:Number(rhythm)})};
  const issue=match && !relations?'Las clases de nota coinciden, pero cambiaste de octava dentro de la frase.'
    : !match && relations && notes.length>1?'Conservaste las distancias. Busca el punto de partida en el nuevo centro.'
    : !match && notes.length===1 ? `Has tocado ${noteName(notes[0],task.sys,true)}.`
    : !match && contour?'Conservaste la dirección. Revisa el tamaño de los intervalos.'
    : !match?'Canta el contorno antes de volver al teclado.'
    : !register && task.register?'Conservaste las relaciones. Desplaza toda la frase a la octava indicada.'
    : !rhythm?'Las alturas encajan. Repite el ritmo en una tecla y después añade las notas.'
    : 'Lo has encontrado.';
  return {ok,facets,text:issue+' '+task.solution+(beats?' Se miden los ataques, sin valorar la duración de la última tecla.':'')};
}

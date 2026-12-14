// Separate bank for a first reading between three notes and four bars. Builds straight
// from constrained cells, without depending on the sequence of the graded generator.
import { compilePiece, pieceScript } from './score.js';
import { seeded } from './pieces.js';
import { scorePerformance, toleranceBeats, withinTempo } from './performance.js';
import { countIn, expectedNames, attackLocation } from './piece-session.js';

export const BRIDGE_GOALS = Object.freeze({step:'Grados conjuntos',repeat:'Una repetición',third:'Un salto de tercera',
  half:'Una blanca',rest:'Un silencio y su salida'});
export const BRIDGE_PARTS = Object.freeze({treble:'Sol · derecha',bass:'Fa · izquierda',grand:'Dos manos · bajo sostenido'});
const choose = (xs,r) => xs[Math.floor(r()*xs.length)];
const scale = 'CDEFG';
const fmt = x => Math.round(x*100)+' %';

export function shortReading(seed,part='treble',goal='step') {
  if (!Object.hasOwn(BRIDGE_PARTS,part) || !Object.hasOwn(BRIDGE_GOALS,goal)) throw new Error('Lectura desconocida.');
  const rand = seeded(seed), low = part==='bass', octave = low ? 3 : 4;
  const group = goal==='half' ? choose([0,2,4],rand) : goal==='rest' ? choose([1,2,3,5,6],rand)
    : goal==='step' ? 4 : choose([1,2,3,4,5,6],rand);
  const bars = [[],[]];
  let prev = Math.floor(rand()*scale.length);
  for (let b=0;b<8;b++) {
    const here = bars[Math.floor(b/4)];
    if (goal==='rest' && b===group) { here.push('rq'); continue; }
    const distance = b===group && goal==='third' ? 2 : b===group && goal==='repeat' ? 0 : 1;
    const index = b===0 ? prev : choose([...new Set([prev-distance,prev+distance])].filter(i=>i>=0 && i<5),rand);
    const long = goal==='half' && b===group;
    here.push(`${scale[index]}${octave}${long?'h':'q'}`);
    prev=index;
    if (long) b++;
  }
  const voice = bars.map(b=>b.join(' ')).join(' | ');
  const staves = [{clef:low?'bass':'treble',hand:low?'left':'right',voice}];
  if (part==='grand') staves.push({clef:'bass',hand:'left',voice:'C3w~ | C3w'});
  const compiled = compilePiece({time:[4,4],key:'C',staves});
  const focus = goal==='rest' ? group+1 : goal==='half' && group<6 ? group+2 : group;
  const index = compiled.perf.findIndex(p=>p.beat===focus);
  if (index<0 || compiled.bars!==2 || compiled.perf.length<7 || compiled.perf.length>8) {
    throw new Error('La lectura no cumple el diseño del ejercicio.');
  }
  return {compiled,part,goal,voice,index,group,seed};
}

export function readingPrompt({part,goal}) {
  const cue = part==='grand' ? 'Mantén el bajo con la izquierda. Solo puedo comprobar el ataque inicial.' :
    'Mantén la mano en una posición de cinco teclas.';
  const hint = {step:'Mira la dirección del siguiente paso.',repeat:'Busca dónde se repite una tecla.',
    third:'Localiza el único salto de tercera.',half:'Cuenta los dos pulsos de la blanca.',
    rest:'Sigue contando durante el silencio y vuelve a entrar sin parar.'};
  return cue+' '+hint[goal]+' Tras cuatro pulsos de entrada, toca hasta el final.';
}

export function readingResult(draw,played,bpm,sys='es') {
  if (!played.length) return {ok:null,facets:{},text:'No recibí pulsaciones. Comprueba la entrada y repite cuando quieras. No se ha anotado un fallo.'};
  const {compiled:c,index,goal,group} = draw;
  const result = scorePerformance(c.perf,played,{bpm,barStarts:c.barStarts,shortExcerpt:true});
  const landing = result.events[index], prior = result.events[index-1];
  const span = goal==='rest' || goal==='half';
  const between = result.extras.some(e=>prior && e.t>prior.attackTime && e.t<landing.attackTime);
  const onTarget = landing.status==='ok' && (!prior || prior.status==='ok') && !between;
  const first = result.events.find(e=>e.status!=='ok') ?? landing;
  const event = c.perf[onTarget ? first.i : index];
  const where = attackLocation(c,event.bar,event.inBar), notes=expectedNames(c,event,sys).join(' + ');
  const ok = result.pass && onTarget;
  const action = ok ? 'Prueba otra frase sin modelo. Anticipa la entrada del segundo compás.'
    : !onTarget && span ? 'Cuenta en voz alta hasta la reentrada. Busca '+notes+' en el '+where+'.'
    : !onTarget || first.status!=='ok' ? 'Vuelve al apoyo anterior y prepara '+notes+' en el '+where+'.'
    : result.extras.length ? 'Se oyen ataques de más. Reduce el movimiento y sigue contando.'
    : 'Prueba un pulso más lento sin detenerte entre los dos compases.';
  return {ok,facets:{pitch:result.pitchScore,rhythm:result.rhythmScore,link:Number(onTarget)},
    text:'Alturas '+fmt(result.pitchScore)+' · ritmo '+fmt(result.rhythmScore)+' · '+(onTarget ? 'llegada resuelta' : 'revisa la llegada')+'. '+action+
      (['rest','half'].includes(goal) ? ' Las pulsaciones no demuestran cuánto duró el sonido.' : '')};
}

export function pulseModel(gap,bpm) {
  if (![0,1,2].includes(gap) || !(bpm>=40 && bpm<=160)) throw new Error('Pulso fuera del ejercicio.');
  const beats = [[0,1,2,3],[0,1,3],[0,3]][gap];
  const message = ['toca 1, 2, 3, 4','toca 1 y 2, cuenta el 3 en silencio y vuelve en el 4',
    'toca el 1, cuenta 2 y 3 en silencio y vuelve en el 4'][gap];
  return {gap,bpm,beats,events:countIn(4,bpm),prompt:'Escucha cuatro pulsos. Cuando cese el clic, '+message+' en una sola tecla.'};
}

// Judge the intervals the player supplied. A browser's estimate of sounding time is
// informative only, and a single interval cannot establish regularity.
export function pulseResult(model,taps,anchor) {
  const {beats,bpm,gap} = model, unit = 60000/bpm;
  if (!taps.length || !taps.every((e,i)=> Number.isFinite(e.t) && (!i || e.t>taps[i-1].t))) {
    return {ok:null,facets:{},text:'No hay una serie medible. Vuelve a escuchar los cuatro pulsos.'};
  }
  if (new Set(taps.map(e=>e.midi)).size>1) return {ok:null,facets:{},text:'Usa la misma tecla durante toda la respuesta para que pueda distinguir los golpes.'};
  if (taps.length!==beats.length) return {ok:false,facets:{count:0},
    text:`Se han recibido ${taps.length} ataques. Aquí se pedían ${beats.length}. Cuenta el compás completo y repite sin añadir golpes.${gap ? ' Mantén el pulso dentro del hueco.' : ''}`};
  const tolerance = toleranceBeats(beats.map(beat=>({beat})),unit);
  const deltas = beats.slice(1).map((b,i) => (taps[i+1].t-taps[i].t)/unit-(b-beats[i]));
  const perBeat = deltas.map((d,i)=>1+d/(beats[i+1]-beats[i]));
  const ratio = (beats.at(-1)-beats[0])*unit/(taps.at(-1).t-taps[0].t);
  const pace = withinTempo(ratio);
  const drift = deltas.at(-1);
  const landing = Math.abs(drift)<=tolerance+1e-8;
  const regular = deltas.length>1 ? Math.max(...perBeat)-Math.min(...perBeat)<=tolerance+1e-8 : null;
  const phase = Number.isFinite(anchor) ? (taps[0].t-anchor)/unit : null;
  const signed = n => (n>0?'+':'')+(Math.round(n*100)/100).toLocaleString('es');
  const ok = pace && regular!==false && deltas.every(d=>Math.abs(d)<=tolerance+1e-8);
  const info = [`Velocidad media ${Math.round(bpm*ratio)} pulsos/min${pace?'':ratio>1?' · algo rápida':' · algo lenta'}`,
    regular===null ? 'Un solo intervalo no basta para valorar la regularidad' : regular ? 'Separación regular' : 'Los intervalos cambian',
    gap ? `Reentrada ${signed(drift)} pulsos respecto al último ataque${landing?'':drift>0?' · tardía':' · anticipada'}` : '',
    phase===null ? 'Entrada sin referencia de fase' : `Primera entrada estimada ${signed(phase)} pulsos frente al clic. No puntúa`];
  return {ok,facets:{pace:Number(pace),...(regular!==null && {steady:Number(regular)}),...(gap>0 && {return:Number(landing)})},
    text:info.filter(Boolean).join('. ')+'. '+(ok ? 'Repite sin mirar la pantalla.' : 'Marca el pulso por dentro, también en los huecos.')};
}

export function gapPair(gapFirst,bpm) {
  const held = 'C4h D4h', rest = 'C4q rq D4h';
  const voices = gapFirst ? [rest,held] : [held,rest];
  const scores = voices.map(voice=>compilePiece({time:[4,4],key:'C',staves:[{clef:'treble',hand:'right',voice}]}));
  const events = scores.flatMap((c,i)=>pieceScript(c,bpm).map(e=>({...e,t:e.t+i*5*60/bpm})));
  return {scores,events,correct:gapFirst?0:1};
}

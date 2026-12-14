import { materialKeys, prepareCheck } from './learning-evidence.js';
import { hasRead, freshMotif, independentWorkshop, taskFor } from './workshop-catalog.js';
import { shortReading, readingPrompt, readingResult, pulseModel, pulseResult, gapPair } from './short-reading.js';
import { degreeProduction, motiveProduction, productionResult } from './ear-production.js';
import { pieceScript } from './score.js';
import { countIn } from './piece-session.js';

function draw(task,settings,rand,example) {
  const descriptor = taskFor(task);
  if (!descriptor) throw new Error('No se reconoce este taller.');
  const {type,part,goal,gap,ex,label} = descriptor;
  const base = {task,type,ex,label};
  const sys = settings.notation, bpm=settings.rhythmBpm;
  if (type==='read') {
    const exercise=shortReading(1+Math.floor(rand()*2**31),part,goal);
    const tempo=settings.readingBpm;
    return {...base,bpm:tempo,beats:8,compiled:exercise.compiled,draw:exercise,
      events:countIn(4,tempo),model:pieceScript(exercise.compiled,tempo),
      prompt:readingPrompt(exercise),result:notes=>readingResult(exercise,notes,tempo,sys)};
  }
  if (type==='pulse') {
    const model=pulseModel(gap,bpm);
    return {...base,bpm,beats:4,events:model.events,prompt:model.prompt,
      result:(notes,anchor)=>pulseResult(model,notes,anchor)};
  }
  if (type==='contrast') {
    const pair = gapPair(rand()<.5,bpm);
    return {...base,bpm,events:pair.events,pair,
      prompt:'Se oyen A y B con los mismos ataques. ¿En cuál se corta la primera nota y hay un silencio de negra?',
      result:choice=>({ok:choice===pair.correct,facets:{silence:Number(choice===pair.correct)},
        text:`El hueco está en ${pair.correct===0?'A':'B'}. En una versión hay una blanca. En la otra, una negra seguida de un silencio. Las dos llegan a la siguiente nota en el mismo pulso.`})};
  }
  const ear=type==='degree'?degreeProduction(task,settings,rand):motiveProduction(task,settings,rand,example);
  return {...base,ear,prompt:ear.prompt,events:ear.events,model:ear.model,wait:ear.wait,bpm:ear.beats?ear.bpm:0,
    result:notes=>productionResult(ear,notes)};
}

export async function makeWorkshop(task,data,settings,session,{rand=Math.random,now=Date.now(),provider=globalThis.crypto,example=false}={}) {
  let q,keys,seen,scope;
  for (let attempt=0;attempt<32;attempt++) {
    q = draw(task,settings,rand,example);
    const ear = q.ear;
    scope = [q.ex,'workshop-1',task,ear?.mode,ear?.key,ear?.from,q.bpm,ear?.register?'register':'',example?'example':''].join('|');
    const material = q.compiled ? {piece:true,compiled:q.compiled,mode:'tempo',visualOnly:true,bpm:q.bpm}
      : {item:0,targets:ear?.targets,degrees:ear?.degrees,variant:task,mode:ear?.mode,bpm:q.bpm,
          onsets:ear?.beats,chords:q.events.map(e=>[e.t,e.dur,e.notes])};
    keys=await materialKeys('workshop.'+q.ex,material,scope,true,provider);
    seen = q.type==='read' && hasRead(data,keys);
    if (!seen) break;
  }
  // These two new banks have their own bounded registries. No inference about pre-v7 exercises.
  const canVary=q.type==='read' ? !seen : q.type==='motif' && freshMotif(data,keys);
  const bank = canVary ? {...data.ledger,complete:true} : data.ledger;
  const state={trials:(data.workshops?.rows??[]).filter(r=>r.task===task && independentWorkshop(r)).map(r=>({...r,item:0}))};
  const trace=prepareCheck({ledger:bank,state,keys,session,item:0,id:provider.randomUUID(),now,scope,
    mode:seen || example?'prepared':'practice',canVary});
  return {...q,scope,trace,seen,example};
}

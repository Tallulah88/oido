import { WORKSHOPS,taskFor,recordWorkshop,workshopSummary,workshopHelp,independentWorkshop } from './workshop-catalog.js';
import { closeCheck } from './learning-evidence.js';
import { pieceSVG } from './score.js';

const titles={reading:'Leer dos compases',rhythm:'Pulso interior y silencios',functional:'Producir y recordar',melodies:'Eco y transporte'};

// Only static catalogue entries are interpolated. Results and generated labels use textContent.
export function workshopCard(ex) {
  const title=titles[ex];
  if (!title) return '';
  const choices = Object.entries(WORKSHOPS).filter(([,t])=>t.ex===ex);
  return `<details class="workshop-pick"><summary>${title}</summary>
    <label>Práctica breve <select data-workshop-select="${ex}">${choices.map(([id,t])=>`<option value="${id}">${t.label}</option>`).join('')}</select></label>
    <p class="small muted" data-workshop-summary="${ex}"></p>
    <button data-workshop="${ex}">Abrir taller</button>
  </details>`;
}
export function attachWorkshopCards(root,data,start) {
  for (const select of root.querySelectorAll('[data-workshop-select]')) {
    const id=select.dataset.workshopSelect;
    const update=()=>{
      const note=workshopSummary(data,select.value);
      root.querySelector(`[data-workshop-summary="${id}"]`).textContent=note;
    };
    select.onchange=update;
    if (taskFor(data.continuation?.workshop,id)) select.value=data.continuation.workshop;
    update();
    root.querySelector(`[data-workshop="${id}"]`).onclick=()=>start(id,select.value);
  }
}

export function workshopView(q) {
  const choice=q.type==='contrast';
  return `<div class="short-workshop">
    <h2 id="ws-heading"></h2>
    <p id="ws-kind" class="muted small"></p>
    <p id="ws-prompt"></p>
    <div id="ws-score" hidden></div>
    <div class="workshop-actions">
      <button class="primary" id="ws-begin">${q.beats?'Dar la entrada':choice?'Escuchar A y B':'Escuchar la referencia'}</button>
      <button id="ws-model" hidden>Oír la solución · con ayuda</button>
      <button id="ws-finish" hidden>Terminar la toma</button>
      <button id="ws-interrupt" hidden>Pausar</button>
    </div>
    <p id="ov-check" role="status" tabindex="-1"></p>
    <div class="workshop-actions" id="ws-choice" hidden>
      <button data-answer="0">En A</button><button data-answer="1">En B</button>
    </div>
    ${choice?'':'<div class="lesson-keyboard" id="ov-kb"></div>'}
    <p class="small muted" id="ws-explanation"></p>
    <div class="workshop-actions">
      <button id="ws-again" hidden>Ensayar sin registrar</button>
      <button id="ws-next" class="primary" hidden>Otro ejemplo</button>
      <button id="ws-continue" hidden>Continuar el plan</button>
      <button id="ws-stop">Terminar</button>
    </div>
  </div>`;
}

export function runWorkshop({q,root,lesson,data,line,current,save,play,cancel,next,stop,advance,onRecord,onActivity=()=>{}}) {
  const find=id=>root.querySelector('#'+id);
  const say=text=>{find('ov-check').textContent=text;};
  const begin=find('ws-begin'), model=find('ws-model'), more=find('ws-next'), replay=find('ws-again');
  const finish=find('ws-finish'), pause=find('ws-interrupt'), choice=find('ws-choice');
  const hint=find('ws-kind'), score=find('ws-score');
  const timed=!!q.beats, single=!!q.ear;
  let notes=[],phase='ready',serial=0,source=null,anchor,timeout,started=false,closed=false,rehearsal=false;
  find('ws-heading').textContent=q.label;
  find('ws-prompt').textContent=q.prompt;
  if (q.compiled) {
    score.hidden=false;
    score.innerHTML=pieceSVG(q.compiled,{width:630,maxBars:2});
  }
  if (advance) {
    more.classList.remove('primary');
    find('ws-continue').classList.add('primary');
  }
  const taskName=()=>{
    if (rehearsal) return 'Ensayo libre · sin registrar';
    if (q.trace.help) return q.type==='read'?'Lectura preparada · con ayuda':'Taller · con ayuda';
    if (q.type==='read') return q.seen?'Frase practicada':'Primera lectura de esta frase en el taller';
    return q.example?'Ejemplo guiado':'Taller · sin ayuda';
  };
  const labels=()=>{hint.textContent=taskName()+(q.bpm?' · '+q.bpm+' pulsos/min':'');};
  const mark=why=>{ if (!closed) workshopHelp(data,q,why); labels(); };
  const lock=()=>{
    serial++; clearTimeout(timeout); line.cancel(); lesson.readyAt=Infinity;
    notes=[]; source=null; anchor=null; choice.hidden=true;
    finish.hidden=true; pause.hidden=true;
  };
  const renderButtons=()=>{
    begin.hidden=phase==='done'||phase==='playing';
    model.hidden=!q.model||phase==='playing';
    pause.hidden=!['playing','respond'].includes(phase);
    finish.hidden=phase!=='respond'||!timed;
    more.hidden=phase!=='done'; replay.hidden=phase!=='done'||q.type==='contrast';
    find('ws-continue').hidden=!advance || phase!=='done';
    if (started && phase!=='done') begin.textContent=closed?'Otra vez':'Repetir · con ayuda';
    model.textContent=closed?'Oír la solución':'Oír la solución · con ayuda';
    labels();
  };
  const result=answer=>{
    if (!current() || phase!=='respond') return;
    const evaluation=q.result(answer,anchor);
    const origin=q.type==='contrast'?'choice':source;
    lock(); cancel();
    if (evaluation.ok===null) {
      phase='ready'; mark('interruption'); renderButtons();
      say(evaluation.text); return;
    }
    const first=!closed;
    if (first) {
      closed=true;
      if (recordWorkshop(data,q,evaluation,origin)) onRecord(q);
      save();
    }
    phase='done'; renderButtons();
    say((evaluation.ok?'✓ ':'')+evaluation.text);
    const independent=independentWorkshop({task:q.task,source:origin,trace:q.trace});
    const message=!first ? 'Ensayo sin otra anotación.' : q.trace.help ? 'Respuesta con ayuda.'
      : !independent ? (q.type==='read'?'Ensayo de lectura. Para comprobarla al piano usa solo la entrada MIDI.':'Ensayo con entradas distintas.')
      : q.trace.kind==='delayed' ? 'Primera respuesta sin ayuda tras 20 h o más.'
      : q.trace.kind==='transfer' ? 'Primera respuesta sin ayuda ante un patrón nuevo en el taller.'
      : 'Primera respuesta sin ayuda.';
    find('ws-explanation').textContent=message+
      (origin==='screen'?' Entrada de pantalla o teclado de ordenador.':'')+' El taller no sube de nivel.';
    if (q.pair) {
      score.hidden=false;
      score.innerHTML=q.pair.scores.map((c,i)=>`<div>${i?'B':'A'}${pieceSVG(c,{width:320,maxBars:1})}</div>`).join('');
    }
    if (q.example && q.task==='moveRhythm') more.textContent='Probar otro transporte';
    find('ov-check').focus();
  };
  const pauseTask=()=>{
    if (!current() || phase==='done' || phase==='ready') return;
    onActivity(false);
    lock(); mark('interruption'); phase='ready'; renderButtons();
    say('Tarea en pausa. Vuelve a dar la entrada para empezar desde el principio. No se ha anotado un fallo.');
  };
  async function listen(solution=false) {
    if (!current() || phase==='playing') return;
    onActivity(true);
    if (!closed && (solution || started)) mark(solution?'model':'replay');
    const before=phase;
    lock(); cancel(); const token=serial;
    started=true; phase='playing'; renderButtons();
    find('ws-explanation').textContent='';
    say(solution?'Escucha la solución.':timed?'Escucha cuatro pulsos…':q.pair?'Escucha A y después B.':'Escucha e imagina la respuesta.');
    const unit=60/q.bpm;
    try {
      const playback=await play(solution?q.model:q.events,solution?0:timed?3.5*unit:q.wait??0,timed?4*unit:null);
      if (!current() || token!==serial) return;
      if (!playback) throw new Error('Se interrumpió el sonido.');
      if (solution) {
        phase=closed?'done':'ready'; renderButtons();
        say(closed?'Puedes ensayar o pasar a otro ejemplo.':'Pulsa de nuevo para responder con ayuda.');
        return;
      }
      phase='respond';
      lesson.readyAt=performance.now();
      if (timed) {
        // A fallback timer is sufficient to stop listening, never to diagnose phase.
        anchor=playback.entry?.at;
        const start=anchor??lesson.readyAt+(4*unit-playback.elapsed())*1000;
        timeout=setTimeout(()=>result(notes),Math.max(100,start-performance.now()+(q.beats+1)*unit*1000));
      }
      if (q.pair) choice.hidden=false;
      say(q.pair?'¿En cuál oíste el hueco?':'Tu turno'+(single?' · '+q.ear.targets.length+(q.ear.targets.length===1?' nota':' notas'):''));
      renderButtons();
    } catch (e) {
      if (!current() || token!==serial) return;
      lock(); phase=before==='done'?'done':'ready'; mark('interruption'); renderButtons();
      say('No se pudo completar el sonido. '+e.message);
    }
  }
  lesson.input=(midi,t,from)=>{
    if (phase!=='respond' || q.pair || !Number.isFinite(t) || t<lesson.readyAt || t>performance.now()+100) return;
    source=source===null||source===from?from:'unknown';
    if (single) {
      line.press(midi,t,group=>{
        if (!current() || phase!=='respond') return;
        if (group.ambiguous) {
          notes=[]; mark('interruption'); say('No pude distinguir el orden. Vuelve a empezar la respuesta de una en una.'); return;
        }
        notes.push({midi:group.note,t:group.time});
        if (notes.length===q.ear.targets.length) result(notes);
      });
    } else if (notes.length>=64) {
      pauseTask(); cancel(); say('Demasiados ataques para esta tarea. Revisa la entrada y repite.');
    } else notes.push({midi,t});
  };
  lesson.interrupt=pauseTask;
  lesson.close=()=>{
    lock();
    if (!closed) { closeCheck(data.ledger,q.trace,'interrupted'); save(); }
  };
  lesson.replay=()=>{ if (phase!=='done') listen(); else if (q.model) listen(true); };
  lesson.proceed=()=>{
    if (phase==='ready') listen();
    else if (phase==='done') (advance??next)();
    else if (phase==='respond'&&timed) result(notes);
  };
  begin.onclick=()=>listen();
  model.onclick=()=>listen(true);
  finish.onclick=()=>result(notes);
  pause.onclick=()=>{pauseTask();cancel();};
  for (const button of choice.querySelectorAll('button')) button.onclick=()=>result(Number(button.dataset.answer));
  replay.onclick=()=>{ rehearsal=true; listen(); };
  more.onclick=()=>{onActivity(true);next();};
  find('ws-stop').onclick=stop;
  find('ws-continue').onclick=advance;
  renderButtons();
}

/** Workshop counts are bounded and independent of regular exercise totals. */
export function workshopHistory(data,ex,escape) {
  const rows=(data.workshops?.rows??[]).filter(r=>taskFor(r.task,ex));
  if (!rows.length) return '';
  const tasks=[...new Set(rows.map(r=>r.task).reverse())];
  const render=task=>{
    const {label}=taskFor(task);
    return `<li><div><strong>${escape(label)}</strong><p class="small muted">${escape(workshopSummary(data,task))}</p></div>
      <button type="button" class="small" data-revisit="${task}" aria-label="Practicar de nuevo · ${escape(label)}">Practicar</button></li>`;
  };
  return `<section class="workshop-history" aria-labelledby="workshop-history-title">
    <h3 id="workshop-history-title">Talleres recientes</h3>
    <p class="small muted">${rows.length} ${rows.length===1?'respuesta conservada':'respuestas conservadas'} · hasta 144 entre todos los talleres. Se registran aparte de los ejercicios de nivel.</p>
    <ul>${tasks.slice(0,3).map(render).join('')}</ul>
    ${tasks.length>3 ? `<details><summary>Ver los demás talleres (${tasks.length-3})</summary><ul>${tasks.slice(3).map(render).join('')}</ul></details>` : ''}
  </section>`;
}

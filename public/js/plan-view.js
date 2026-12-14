import { GOALS, practicePlan, selectedRepertoire } from './practice.js';

const label=b=>(b.review?'Repaso de ':'')+b.title+(b.review?', nivel '+(b.level+1):'');
const describe=b=>label(b)+(b.count>1?' × '+b.count:'');
const time=s=>s<60?s+' s':Math.ceil(s/60)+' min';

// Transient choice for this visit to Oído. Nothing in the student's saved settings is overwritten.
export function planView(root, getData, connected, play, escape) {
  let goal='balanced', minutes=12, swap=[];
  function prepare() {
    const data=getData(), piano=connected(), now=Date.now(), song=selectedRepertoire(data,now);
    return {piano,song,blocks:practicePlan(data,now,goal,minutes,{piano,song,swap}),total:minutes*60};
  }
  function draw() {
    const {blocks,song,piano}=prepare();
    const whyOpen=root.querySelector('details')?.open;
    const focus=root.contains(document.activeElement)?document.activeElement:null;
    const oldFocus=focus?.id || (focus?.dataset.swap && 'change-'+focus.dataset.swap);
    const estimated=blocks.reduce((sum,b)=>sum+b.seconds,0);
    const option=(value,caption,selected)=>`<option value="${value}"${value===selected?' selected':''}>${caption}</option>`;
    const notes=[];
    if (goal==='repertoire') {
      if (!song) notes.push('Elige una canción disponible para incluirla en el plan.');
      else if (!blocks.some(b=>b.id==='songs')) notes.push('La selección no cabe en este plan. Prueba una sección más corta o pulsa «Hoy solo tocar».');
    }
    if (!piano && goal!=='listen') {
      const instrument=blocks.some(b=>b.id==='reading'||b.id==='songs');
      notes.push(instrument?'Sin entrada MIDI. Puedes ensayar en pantalla. La interpretación al piano quedará sin comprobar.'
        :'Sin entrada MIDI. Puedes escuchar y responder en pantalla.');
    }
    const note=notes.join(' ');
    const sample=blocks.length && blocks.every(b=>b.workshop) && blocks.some(b=>b.example);
    root.innerHTML=`<div class="plan-controls">
      <label>Tiempo disponible <select id="plan-time">${[5,12,25].map(n=>option(n,n+' min',minutes)).join('')}</select></label>
      <label>Objetivo <select id="plan-goal">${Object.entries(GOALS).map(([v,s])=>option(v,s,goal)).join('')}</select></label>
      ${song?'<button type="button" class="small" id="plan-play">Hoy solo tocar</button>':''}
    </div>
    <p class="plan-overview" aria-live="polite">${sample?'Primera sesión breve · ':''}${blocks.map(b=>escape(describe(b))).join(' → ')}</p>
    ${note?`<p class="muted small">${note}</p>`:''}
    <details class="small muted" ${whyOpen?'open':''}><summary>¿Por qué esta práctica? · unos ${time(estimated)}</summary>
      <ol>${blocks.map(b=>`<li><strong>${escape(label(b))}</strong> · ${time(b.seconds)}<br>${escape(b.reason)}
      ${b.alternatives?`<button type="button" class="small" id="change-${b.slot}" data-swap="${b.slot}" aria-label="Cambiar ${escape(label(b))}">Cambiar</button>`:''}</li>`).join('')}</ol>
      <p>${getData().settings.pedalControls?'El pedal central inicia el plan. ':''}Son tiempos orientativos. Puedes terminar cuando quieras. Se ajustan los bloques entre actividades, sin cortar una interpretación.</p>
    </details>`;
    const find=id=>root.querySelector('#'+id);
    find('plan-time').onchange=e=>{minutes=Number(e.target.value);swap=[];draw();};
    find('plan-goal').onchange=e=>{goal=e.target.value;swap=[];draw();};
    for (const b of root.querySelectorAll('[data-swap]')) b.onclick=()=>{
      const i=+b.dataset.swap;
      swap[i]=(swap[i]??0)+1;
      draw();
    };
    if (song) {
      find('plan-play').title=song.title;
      find('plan-play').onclick=()=>play(song.scope);
    }
    if (oldFocus) (find(oldFocus)??find('plan-goal')).focus({preventScroll:true});
  }
  return {draw,prepare};
}

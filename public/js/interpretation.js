// Voluntary listening decisions, never outputs of the note-on evaluator.
export const intentions = {
  arrival:'Dar dirección a la frase y dejar reposar el final',
  melody:'Destacar la melodía sobre el acompañamiento',
};
export const reflections = {
  own:'Lo elegí yo',hint:'Necesité una pista',return:'Quiero volver',
};
const pitches = {
  C:['Do','Sol'],G:['Sol','Re'],Dm:['Re','La'],F:['Fa','Do'],
};
export function normalizeReflections(rows) {
  const clean=new Map();
  for (const r of Array.isArray(rows)?rows.slice(-32):[]) {
    if (typeof r?.id!=='string' || !/^[a-zA-Z0-9_-]{1,48}$/.test(r.id) || !Number.isSafeInteger(r.at) || r.at<1 ||
        !Number.isInteger(r.item) || r.item<0 || r.item>3 || !Object.hasOwn(reflections,r.note) ||
        typeof r.note!=='string' || (r.goal!=='' && (typeof r.goal!=='string'|| !Object.hasOwn(intentions,r.goal)))) continue;
    clean.set(r.id,{id:r.id,item:r.item,at:r.at,goal:r.goal,note:r.note});
  }
  return [...clean.values()];
}
export function reflect(data,q,note,at=Date.now()) {
  if (!q.apply || !q.recorded || !q.trace || !Object.hasOwn(reflections,note)) return;
  const others=(data.reflections??[]).filter(r=>r.id!==q.trace.id);
  data.reflections=normalizeReflections([...others,{id:q.trace.id,item:q.item,at,goal:q.goal??'',note}]);
}
export function interpretationPrompt(goal) {
  const intention=intentions[goal];
  return intention ? intention+'. Toca a tempo y escucha el resultado. La expresión la valoras tú.' : null;
}

export function interpretationControls(el,q,t,data,save,move) {
  if (!q.apply) return;
  if (t.purpose==='left' || t.purpose==='right') {
    const label=document.createElement('label');
    label.className='interpretation-goal';
    label.textContent='Cuando juntes las manos, ¿qué quieres escuchar? ';
    const select=document.createElement('select');
    select.append(new Option('Decidirlo al tocar',''));
    for (const [k,v] of Object.entries(intentions)) select.append(new Option(v,k));
    select.value=q.goal??'';
    select.onchange=()=>{ q.goal=select.value; };
    label.append(select);
    el.querySelector('.report-actions').before(label);
    return;
  }
  if (t.purpose!=='both' || !q.recorded) return;
  const panel=document.createElement('details');
  const [tonic,fifth]=pitches[q.material.p.key];
  const listen=q.goal==='arrival'?'¿Dónde percibiste el reposo?':q.goal==='melody'?'¿Se oyó la melodía por encima del acompañamiento?':'¿Qué voz querías destacar al tocar?';
  panel.className='interpretation-notes';
  panel.innerHTML=`<summary>Escuchar y transformar la frase</summary>
    <p>${listen}</p>
    <div role="group" aria-label="Observación personal opcional" class="report-actions"></div>
    <p class="muted small" role="status">Tu observación es opcional y no cambia la calificación.</p>
    <p><b>Inventa dos finales.</b> Repite el último motivo y termina una vez en ${fifth} sobre V. Prueba después ${tonic} sobre ${q.material.p.key==='Dm'?'i':'I'}. ¿Cuál invita a seguir? Puedes tocar libremente, sin evaluación.</p>
    <button type="button" class="move-example">Transportar una frase de Do a Fa</button>`;
  const group=panel.querySelector('[role=group]');
  const current=data.reflections?.find(r=>r.id===q.trace?.id);
  for (const [key,label] of Object.entries(reflections)) {
    const button=document.createElement('button');
    button.type='button'; button.textContent=label;
    button.setAttribute('aria-pressed',String(current?.note===key));
    button.onclick=()=>{
      reflect(data,q,key); save();
      for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed',String(b===button));
      panel.querySelector('[role=status]').textContent='Observación guardada · '+label+'. La calificación no cambia.';
    };
    group.append(button);
  }
  panel.querySelector('.move-example').onclick=move;
  el.querySelector('.report-actions').after(panel);
}

// Optional single-learner comparison. User-declared, pre-recorded conditions. No song, MIDI or progress I/O.
const labels=['app','self','control'];
const pairNames={a:'b',b:'a'};
const token=s=>typeof s==='string' && /^[a-zA-Z0-9._-]{1,48}$/.test(s);
const counts=(n,min)=>Number.isSafeInteger(n) && n>=min;
function qualifies(h) {
  return counts(h?.opportunities,3) && counts(h?.incidents,2) && counts(h?.days,2) &&
    counts(h?.sessions,2) && h.incidents<=h.opportunities && h.days<=h.sessions && h.sessions<=h.incidents;
}
function prediction(row) {
  const t=row.first;
  const usable=row.frozen===true && t?.complete===true && t.independent===true && t.technical===false &&
    Array.isArray(t.observed) && Array.isArray(t.incidents) && t.observed.every(token) &&
    t.incidents.every(x=>t.observed.includes(x));
  const result={id:row.id};
  for (const who of labels) {
    const target=who==='app' && !qualifies(row.history)?null:row[who];
    const state=!token(target)?'abstain':!usable || !t.observed.includes(target)?'missing'
      :t.incidents.includes(target)?'hit':'miss';
    const outside=usable && state!=='missing' ? new Set(t.incidents.filter(x=>x!==target)).size : null;
    result[who]={state,outside};
  }
  return result;
}
const finite=x=>Number.isFinite(x) && x>=0;
const rating=x=>Number.isInteger(x) && x>=1 && x<=5?x:null;
function invalid(t,hours) {
  if (!t || typeof t.ok!=='boolean') return 'ausencia';
  if (t.technical!==false || t.complete!==true) return 'toma técnica o incompleta';
  if (t.independent!==true) return 'ayuda';
  if (t.first!==true || t.otherSession!==true || (hours===20 ? t.daysSince!==1 : !counts(t.daysSince,7))) return 'sin primera toma en otra sesión y fecha';
  if (!finite(t.gapHours) || t.gapHours<hours || t.unexposed!==true) return 'demora o exposición';
  return null;
}
function compare(a,b) { return a===b?'tie':a?'guided':'free'; }
function pair(row,used) {
  const result={id:row.id,reasons:[],primary:null,week:null,transfer:null};
  const {assigned,first,a,b}=row;
  const reason=x=>result.reasons.push(x);
  if (!['a','b'].includes(assigned) || !['a','b'].includes(first) || row.oneDraw!==true ||
      row.comparable!==true || row.frozen!==true) reason('diseño sin confirmar');
  for (const [k,v] of [['a',a],['b',b]]) {
    if (!token(v?.link) || used.has(v.link)) reason(k+' · enlace repetido o sin identificar');
    if (token(v?.link)) used.add(v.link);
    if (!qualifies(v?.history)) reason(k+' · antecedente insuficiente');
    if (!finite(v?.activeSec) || !v.activeSec || typeof v.immediate!=='boolean' || typeof v.baseline!=='boolean') reason(k+' · práctica incompleta');
    const why=invalid(v?.next,20);
    if (why) reason(k+' · '+why);
  }
  if (a?.activeSec>0 && b?.activeSec>0 && Math.max(a.activeSec,b.activeSec)/Math.min(a.activeSec,b.activeSec)>1.1) reason('tiempos desiguales');
  if (result.reasons.length) return result;
  const sides=[row[assigned],row[pairNames[assigned]]];
  result.first=assigned===first?'guided':'free';
  result.primary=compare(...sides.map(x=>x.next.ok));
  result.immediate=compare(...sides.map(x=>x.immediate));
  result.values=sides.map(x=>({ok:x.next.ok,retention:x.priorIndependent===true?x.next.ok:null,
    enjoyment:rating(x.enjoyment),activeSec:x.activeSec,setupSec:finite(x.setupSec)?x.setupSec:null}));
  if (sides.every(x=>!invalid(x.week,168))) result.week=compare(...sides.map(x=>x.week.ok));
  if (sides.every(x=>x.transfer?.novel===true && x.transfer.independent===true && x.transfer.technical===false &&
      x.transfer.complete===true && typeof x.transfer.ok==='boolean')) result.transfer=compare(...sides.map(x=>x.transfer.ok));
  return result;
}

export function studyReport(input) {
  if (input?.format!=='oido-study-1' || !Array.isArray(input.predictions) || !Array.isArray(input.pairs)) {
    throw new Error('Se necesita un registro oido-study-1 con predicciones y parejas.');
  }
  for(const rows of [input.predictions,input.pairs]) {
    const ids=new Set();
    for(const row of rows) {
      if (!token(row?.id) || ids.has(row.id)) throw new Error('Identificador de fila ausente, inválido o repetido.');
      ids.add(row.id);
    }
  }
  const predictions=input.predictions.map(prediction);
  const accuracy={};
  for(const who of labels) {
    const totals=accuracy[who]={hit:0,miss:0,abstain:0,missing:0,outside:0,observed:0};
    for (const p of predictions) {
      const row=p[who];
      totals[row.state]++;
      if (row.outside!==null) {totals.outside+=row.outside; totals.observed++;}
    }
    totals.attempts=totals.hit+totals.miss;
  }
  const used=new Set();
  const pairs=input.pairs.map(row=>pair(row,used));
  const results={};
  for (const field of ['primary','immediate','transfer','week']) {
    const r=results[field]={n:0,guided:0,free:0,tie:0};
    for (const row of pairs) if (row[field]) { r.n++;r[row[field]]++; }
  }
  return {predictions,accuracy,pairs,results};
}

const verdict=k=>({guided:'sugerida',free:'libre',tie:'empate',hit:'acierto',miss:'fallo',
  missing:'sin observar',abstain:'abstención'}[k]??'sin dato');
export function formatStudy(report) {
  const lines=['Predicción · primera toma independiente · Oído / alumno / control'];
  for(const row of report.predictions) lines.push([row.id,...labels.map(w=>verdict(row[w].state))].join(' · '));
  for (const [i,k] of labels.entries()) {
    const t=report.accuracy[k];
    lines.push([['Oído','Alumno','Control'][i],t.attempts?t.hit+'/'+t.attempts+' aciertos':'sin predicciones observables',
      t.abstain+' abstenciones',t.missing+' sin observar',t.observed?t.outside+' incidencias fuera de la propuesta en '+t.observed+' tomas':'sin tomas comparables'].join(' · '));
  }
  lines.push('Resolución diferida · primero se muestra la estrategia sugerida y luego el estudio libre');
  const bit=x=>x==null?'—':x?'sí':'no';
  for(const row of report.pairs) {
    if (!row.primary) {lines.push(row.id+' · excluida · '+row.reasons.join(', '));continue;}
    const vals=row.values.map(v=>`resuelto ${bit(v.ok)}, retención ${bit(v.retention)}, práctica ${v.activeSec} s, ajuste ${v.setupSec??'—'} s, disfrute ${v.enjoyment??'—'}`);
    lines.push([row.id,verdict(row.primary),'primero '+verdict(row.first),...vals,'transferencia '+verdict(row.transfer),'semana '+verdict(row.week)].join(' · '));
  }
  for (const [field,title] of Object.entries({primary:'Al día siguiente',immediate:'Inmediata',transfer:'Otra frase',week:'A los siete días'})) {
    const x=report.results[field];
    lines.push(`${title} · ${x.n}/${report.pairs.length} parejas válidas`+
      (x.n?` · sugerida ${x.guided} · libre ${x.free} · empate ${x.tie}`:' · sin datos'));
  }
  lines.push('Resultados descriptivos de una persona. Revisa las exclusiones y la carga de práctica antes de decidir.');
  return lines.join('\n');
}

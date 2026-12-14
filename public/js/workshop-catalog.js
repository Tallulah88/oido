// Compact, stable task ids. Workshop observations never enter the graded level's history.
import { BRIDGE_GOALS, BRIDGE_PARTS } from './short-reading.js';
import { MELODY_LAB, PRODUCTION } from './ear-production.js';
import { normalizeTrace, expose, closeCheck, HELP } from './learning-evidence.js';

export const WORKSHOPS = Object.freeze(Object.fromEntries([
  ...Object.entries(BRIDGE_PARTS).flatMap(([part,hand])=>Object.entries(BRIDGE_GOALS).map(([goal,label]) =>
    [`read-${part}-${goal}`,{ex:'reading',type:'read',part,goal,label:hand+' · '+label}])),
  ...['Cuatro pulsos sin clic','Reentrar tras un pulso','Reentrar tras dos pulsos'].map((label,gap) =>
    ['pulse-'+gap,{ex:'rhythm',type:'pulse',label,gap}]),
  ['silence',{ex:'rhythm',type:'contrast',label:'Escuchar la diferencia entre blanca y silencio'}],
  ...Object.entries(PRODUCTION).map(([key,label])=>[key,{ex:'functional',type:'degree',label}]),
  ...Object.entries(MELODY_LAB).map(([key,label])=>[key,{ex:'melodies',type:'motif',label}]),
]));
export const taskFor = (id,ex) => typeof id === 'string' && Object.hasOwn(WORKSHOPS,id) &&
  (!ex || WORKSHOPS[id].ex===ex) ? WORKSHOPS[id] : null;
const LIMIT=144, MAX_READINGS=512, MAX_MOTIFS=128;
const digest = s=>typeof s==='string' && /^[a-f0-9]{32}$/.test(s);
const measurements = new Set(['pitch','rhythm','link','count','pace','steady','return','contour','relations','register','silence']);
const clamp = (x,limit) => Number.isSafeInteger(x) && x>=0 && x<=limit ? x : 0;
const origin = source => ['midi','screen','choice'].includes(source) ? source : 'unknown';
const facetsOf = values => Object.fromEntries(Object.entries(values??{}).filter(([k,v]) =>
  measurements.has(k) && Number.isFinite(v) && v>=0 && v<=1).map(([k,v])=>[k,Math.round(v*1000)/1000]));

export function normalizeWorkshops(raw) {
  if (raw?.v!==1) return null;
  const rows=[], readings=Array.isArray(raw.readings)?raw.readings:[];
  const known=[...new Set(readings.filter(digest))].slice(-MAX_READINGS);
  const closed=raw.closed!==false || !Array.isArray(raw.readings) || known.length!==readings.length;
  const families=Array.isArray(raw.motifs)?raw.motifs:[];
  const motifs=[...new Set(families.filter(digest))].slice(-MAX_MOTIFS);
  const motifsClosed=raw.motifsClosed!==false || !Array.isArray(raw.motifs) || motifs.length!==families.length;
  for (const row of Array.isArray(raw.rows)?raw.rows.slice(-LIMIT):[]) {
    const trace=normalizeTrace(row?.trace);
    if (!trace || !taskFor(row.task) || typeof row.ok!=='boolean' || rows.some(r=>r.trace.id===trace.id)) continue;
    rows.push({task:row.task,ok:row.ok,assisted:!!(trace.help || row.assisted),source:origin(row.source),
      seconds:clamp(row.seconds,3600),bpm:clamp(row.bpm,160),facets:facetsOf(row.facets),trace});
  }
  return {v:1,rows,readings:known,closed:closed || rows.some(r=>taskFor(r.task).type==='read' && !known.includes(r.trace.family)),
    motifs,motifsClosed:motifsClosed || rows.some(r=>taskFor(r.task).type==='motif' && !motifs.includes(r.trace.family))};
}

export const hasRead = (data,keys) => !!(data.workshops?.closed || data.workshops?.readings.includes(keys.family) ||
  data.ledger.exposures[keys.material] || data.ledger.families.includes(keys.family));

// The motif bank starts with this workshop, even for students who used the older curriculum.
// A closed bank, a known family, or an earlier exposure prevents a novelty claim.
export const freshMotif = (data,keys) => (!data.workshops || (data.workshops.motifsClosed===false &&
  !data.workshops.motifs.includes(keys.family))) && !data.ledger.families.includes(keys.family);

// Picking a pitch on the screen is a valid ear response. It cannot establish piano sight reading.
export function independentWorkshop(row) {
  const type=taskFor(row.task)?.type;
  return !row.assisted && !row.trace.help && (type==='read' ? row.source==='midi'
    : type==='contrast' ? row.source==='choice' : row.source==='midi' || row.source==='screen');
}

export function openWorkshop(data,question) {
  const {trace,task,scope} = question;
  const bank = data.workshops ??= {v:1,rows:[],readings:[],closed:false,motifs:[],motifsClosed:false};
  if (taskFor(task).type==='read' && !bank.readings.includes(trace.family)) {
    if (bank.readings.length>=MAX_READINGS) bank.closed=true;
    else bank.readings.push(trace.family);
  }
  if (taskFor(task).type==='motif' && !bank.motifs.includes(trace.family)) {
    if (bank.motifs.length>=MAX_MOTIFS) bank.motifsClosed=true;
    else bank.motifs.push(trace.family);
  }
  expose(data.ledger,trace,0,scope,trace.at);
}

export function recordWorkshop(data,question,result,source,now=Date.now()) {
  const {trace,task,bpm} = question, bank=data.workshops;
  if (!bank || !trace || typeof result.ok!=='boolean' || bank.rows.some(r=>r.trace.id===trace.id)) return false;
  const check=data.ledger.checks.find(c=>c.id===trace.id);
  if (!check || check.state!=='open') return false;
  const assisted=!!trace.help;
  closeCheck(data.ledger,trace,assisted?'help':result.ok?'ok':'error');
  bank.rows.push({task,trace:{...trace},ok:result.ok,assisted,source:origin(source),
    seconds:clamp(Math.round((now-trace.at)/1000),3600),bpm:bpm??0,facets:facetsOf(result.facets)});
  if (bank.rows.length>LIMIT) bank.rows.shift();
  return true;
}

export function workshopHelp(data,q,kind) {
  const check = data.ledger.checks.find(c=>c.id===q.trace?.id);
  if (check?.state==='open') q.trace.help |= HELP[kind]??HELP.replay;
}

// A bounded activity summary. Separate channels, show denominators and compare only
// the last observed contract for delayed checks and new families. No level is awarded.
export function workshopStats(data,task) {
  const rows=(data.workshops?.rows??[]).filter(r=>r.task===task).slice(-8);
  const clean=rows.filter(independentWorkshop);
  const last=clean.at(-1), compared=clean.filter(r=>r.trace.contract===last?.trace.contract);
  const counts=entries=>({n:entries.length,ok:entries.filter(r=>r.ok).length});
  const byKind=kind=>counts(compared.filter(r=>r.trace.kind===kind));
  const sources={};
  for (const source of ['midi','screen','choice']) {
    const group=clean.filter(r=>r.source===source);
    if (group.length) sources[source]=counts(group);
  }
  const help=rows.filter(r=>r.assisted || r.trace.help).length;
  return {n:rows.length,help,independent:clean.length,rehearsal:rows.length-help-clean.length,
    ok:counts(clean).ok,sources,days:new Set(compared.map(r=>r.trace.day)).size,
    delayed:byKind('delayed'),transfer:byKind('transfer'),bpm:last?.bpm};
}

export function workshopSummary(data,task) {
  const s=workshopStats(data,task);
  if (!s.n) return 'Puedes explorar el taller sin cambiar de nivel.';
  const words={midi:'al piano',screen:'en pantalla',choice:'de oído'};
  const parts=[s.n===1?'Última respuesta':'Últimas '+s.n+' respuestas'];
  const fraction=x=>x.ok+'/'+x.n;
  for (const [source,group] of Object.entries(s.sources)) parts.push(fraction(group)+' sin ayuda '+words[source]);
  if (s.help) parts.push(s.help+' con ayuda');
  if (s.rehearsal) parts.push(s.rehearsal+' de ensayo sin entrada verificable'+(taskFor(task).type==='read'?' al piano':''));
  if (!s.independent) parts.push('Por comprobar sin ayuda');
  const checks=[];
  if (s.delayed.n) checks.push(fraction(s.delayed)+' tras 20 h o más');
  if (s.transfer.n) checks.push(fraction(s.transfer)+' con un patrón nuevo');
  if (checks.length) parts.push('En las últimas condiciones'+(s.bpm?' ('+s.bpm+' pulsos/min)':'')+', '+checks.join(' y '));
  return parts.join(' · ')+'.';
}

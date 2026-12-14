// Local file review only. Never receives the store, a server connection or a write handle.
// The user's complete file remains the archive. A derivative can only be downloaded separately.
import { normalizeProgressBackup, PROGRESS_LIMIT, PROGRESS_VERSION } from './model.js';
import { unpackProgress, progressText } from './progress-format.js';

const size = text=>new TextEncoder().encode(text).length;
const quietDays = 90, reserve=64;
const fits = bytes=>bytes<=PROGRESS_LIMIT-reserve;
const time = value=>Number.isSafeInteger(value)&&value>0&&value<1e14;

function candidates(data,now) {
  const oldest=[];
  for (const [id,state] of Object.entries(data.exercises)) {
    const held=new Set([...state.trials,...state.recent,...data.sessions.filter(s=>s.ex===id)].map(r=>r.scope));
    for (const s of state.prepared) held.add(s);
    const currentLevels=new Set([state.level]);
    if (data.continuation?.ex===id) currentLevels.add(data.continuation.level);
    for (const [scope,context] of Object.entries(state.contexts)) {
      const match=/\|level:(\d+)$/.exec(scope);
      if (!match || held.has(scope) || currentLevels.has(Number(match[1])) || !time(context.lastAt)) continue;
      const stats=Object.values(context.items);
      if (stats.some(s=>s.repairDue)) continue;
      const lastAt=Math.max(context.lastAt,...stats.map(s=>Math.max(s.exposureAt,s.lessonAt??0)));
      if (lastAt>now-quietDays*86400000) continue;
      oldest.push({id,scope,lastAt,items:stats.length,answers:stats.reduce((n,s)=>n+s.n,0),
        reviews:stats.filter(s=>s.reviewDue>0).length});
    }
  }
  return oldest.sort((a,b)=>a.lastAt-b.lastAt || a.id.localeCompare(b.id) || a.scope.localeCompare(b.scope));
}

function measure(data) {
  const text=progressText(data), bytes=size(text);
  // A file must fit both before and after the restore reader supplies any defaults.
  const normalized=normalizeProgressBackup(JSON.parse(text));
  return {text,bytes,disk:size(progressText(normalized))};
}

/** Only a proposal, computed from an independently opened file. No in-memory history is edited. */
export function reviewLargeFile(raw,now=Date.now()) {
  const reference=normalizeProgressBackup(raw);
  if (raw.version!==PROGRESS_VERSION || !time(now)) return null;
  const data=structuredClone(unpackProgress(raw));
  // This is a new document. Only the server can issue a revision for a publication.
  delete data._revision;
  let storage=measure(data);
  const changes={variants:0,contexts:[],reviews:0};
  if (fits(storage.bytes) && fits(storage.disk)) return {...storage,...changes};
  const before=Math.max(storage.bytes,storage.disk);
  // V7 uses material fingerprints. Old variant strings are unused, often repeated in
  // both aggregate and per-context stats. Only drop them in this explicit alternative.
  const retire=(rawItems,valid)=>{
    for (const k of Object.keys(valid)) {
      const arr=rawItems?.[k]?.variants;
      if (!Array.isArray(arr) || !arr.length || !arr.every(x=>typeof x==='string')) continue;
      changes.variants+=arr.length;
      rawItems[k].variants=[];
    }
  };
  for (const [id,state] of Object.entries(reference.exercises)) {
    const out=data.exercises[id];
    retire(out?.items,state.items);
    for (const [key,ctx] of Object.entries(state.contexts)) retire(out?.contexts?.[key]?.items,ctx.items);
  }
  if (changes.variants) storage=measure(data);
  if (!fits(storage.bytes) || !fits(storage.disk)) {
    const queue=candidates(reference,now);
    // Estimate once per context, verify the entire new file below. Work is bounded by the
    // normalised number of exercises/contexts, never one full re-serialization per item.
    let estimate=Math.max(storage.bytes,storage.disk);
    for (const {id,scope,lastAt,items,answers,reviews} of queue) {
      const list=data.exercises[id]?.contexts;
      if (!list || !Object.hasOwn(list,scope)) continue;
      estimate-=size(JSON.stringify(list[scope]))+size(JSON.stringify(scope))+1;
      delete list[scope];
      changes.contexts.push({id,scope,lastAt,items,answers,reviews});
      changes.reviews+=reviews;
      if (estimate<=PROGRESS_LIMIT*.95) break;
    }
    if (changes.contexts.length) storage=measure(data);
  }
  if (!fits(storage.bytes) || !fits(storage.disk) || Math.max(storage.bytes,storage.disk)>=before) return null;
  return {...storage,...changes};
}

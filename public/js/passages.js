// A link is the arrival at attack i from i-1, in one exact material/contract (including
// the ordered visits of the selected section). Never compare another tempo, cut or hand.
import { RETRIEVAL_GAP } from './learning-evidence.js';

const MAX_CONTEXTS = 6, MAX_TAKES = 8, MAX_BYTES = 96*1024;
const keyOf = (trace) => `${trace.material}:${trace.contract}`;
const keyPattern = /^[a-f0-9]{32}:[a-f0-9]{32}$/;
const token = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(s);
const validIndex = i => Number.isInteger(i) && i >= 1 && i <= 32768;
const codes = new Set(['pitch','miss','pause','time','?']);
const size = value => JSON.stringify(value).length; // validated ASCII only

function cleanTake(t) {
  if (!token(t?.id) || !token(t.session) || !Number.isSafeInteger(t.at) || t.at < 1 ||
      typeof t.day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(t.day)) return null;
  const base = {id:t.id,session:t.session,at:t.at,day:t.day};
  const incomplete = {...base,incomplete:true};
  if (t.incomplete || !validIndex(t.from) || !validIndex(t.to) || t.to < t.from ||
      !Array.isArray(t.issues) || t.issues.length>175) return incomplete;
  const issues = [];
  let previous = t.from - 1;
  for (const pair of t.issues) {
    if (!Array.isArray(pair) || !validIndex(pair[0]) || pair[0] <= previous || pair[0] > t.to || !codes.has(pair[1])) return incomplete;
    previous = pair[0];
    issues.push([previous,pair[1]]);
  }
  const clean = {...base,from:t.from,to:t.to,delayed:t.delayed === true,issues};
  // Keep the entire take or none of its outcomes. Truncating exceptions would fabricate successes.
  return size(clean)<=1900 ? clean : incomplete;
}

export function normalizePassages(raw) {
  if (!Array.isArray(raw)) return [];
  const contexts = new Map();
  for (const c of raw.slice(-MAX_CONTEXTS)) {
    if (typeof c?.key !== 'string' || !keyPattern.test(c.key) || !Array.isArray(c.takes)) continue;
    const takes = new Map();
    for (const row of c.takes.slice(-MAX_TAKES)) {
      const t = cleanTake(row);
      if (t) takes.set(t.id,t);
    }
    contexts.set(c.key,{key:c.key,takes:[...takes.values()].sort((a,b) => a.at-b.at)});
  }
  const list = [...contexts.values()];
  while (size(list)>MAX_BYTES) list.shift();
  return list;
}

function uncertainArrivals(events, extras) {
  const unknown = new Set();
  for (const e of extras) {
    if (!Number.isFinite(e.t)) continue;
    const i = events.findIndex(p => Number.isFinite(p.attackTime) && p.attackTime >= e.t);
    const nearest = i < 0 ? events.length-1 : i;
    unknown.add(nearest); unknown.add(nearest-1);
  }
  return unknown;
}

export function passageTake(result, trace, spaced = trace.kind === 'delayed') {
  const events = result.events;
  const from = events.findIndex(e => Number.isFinite(e.attackTime)) + 1;
  const to = events.findLastIndex(e => Number.isFinite(e.attackTime));
  if (!from || to < from) return null;
  const uncertain = uncertainArrivals(events,result.extras);
  const issues = [];
  let lost = 0;
  for (let i=from; i<=to; i++) {
    const e = events[i];
    let code;
    if (uncertain.has(i)) code = '?';
    else if (e.status === 'missed') {
      const same = other => other?.expected?.join(',') === e.expected.join(',');
      code = same(events[i-1]) || same(events[i+1]) ? '?' : 'miss';
    } else if (e.status === 'wrong' || e.status === 'partial') code = 'pitch';
    else if (e.recovered) code = '?';
    else if (e.status === 'early' || e.status === 'late') {
      code = !Number.isFinite(e.intervalDev) || Math.abs(e.intervalDev) <= result.tolerance ? '?'
        : e.intervalDev >= 1 ? 'pause' : 'time';
    }
    // A lost place creates a chain of ambiguous matches. Require two clear landings to resume.
    if (lost) {
      lost = code ? 2 : lost-1;
      issues.push([i,'?']);
    } else if (code) {
      issues.push([i,code]);
      if (code === 'pitch' || code === 'miss' || code === '?' && !e.recovered) lost = 2;
    }
  }
  return cleanTake({...trace,from,to,issues,delayed:spaced && trace.gap >= RETRIEVAL_GAP});
}

/** One bounded record per independent, uninterrupted attempt. No MIDI, timestamps of notes or filenames. */
export function observePassage(data, q, take, result) {
  if (!q.song || q.recorded || q.assisted || !q.trace || q.trace.help || !take.scored || take.mode !== 'tempo' ||
      take.timing?.advisory || take.interrupted || take.inputLost || q.material?.song?.unverified) return null;
  const row = passageTake(result, q.trace, q.linkSpaced);
  if (!row) return null;
  const key = keyOf(q.trace);
  if (!keyPattern.test(key)) return null;
  const prior = data.passages ?? [];
  const takes = prior.find(c => c.key === key)?.takes ?? [];
  if (takes.some(t => t.id === row.id)) return null;
  data.passages = normalizePassages([...prior.filter(c => c.key !== key),{key,takes:[...takes,row]}]);
  if (row.incomplete) return {incomplete:true};
  const recent = data.passages.at(-1).takes;
  // The study plan can revisit an old difficulty. The report must describe this take.
  const suggestion = passageSuggestion(recent, new Map(row.issues));
  if (suggestion && suggestion.index < result.events.length) return suggestion;
  const incident = row.issues.find(([,code]) => code !== '?');
  return incident ? {index:incident[0],code:incident[1],recurring:false} : null;
}

export function passageSuggestion(takes, current = null) {
  const rows = takes.filter(t => !t.incomplete).map(t => ({...t,issues:new Map(t.issues)}));
  const indices = new Set(rows.flatMap(t => [...t.issues.keys()]));
  const candidates = [];
  for (const index of indices) {
    const seen = rows.filter(t => t.from<=index && index<=t.to && t.issues.get(index) !== '?');
    if (seen.length<3) continue;
    const lastError = seen.findLastIndex(t => t.issues.has(index));
    if (lastError < 0) continue;
    const returns = seen.slice(lastError+1);
    const last = seen[lastError];
    if (returns.length >= 2 && returns.some(t => t.delayed && t.day !== last.day && t.session !== last.session)) continue;
    for (const code of ['pause','miss','pitch','time']) {
      if (current && current.get(index)!==code) continue;
      const incidents = seen.filter(t => t.issues.get(index) === code);
      const sessions = new Set(incidents.map(t => t.session)).size;
      if (sessions<2 || new Set(incidents.map(t => t.day)).size<2) continue;
      const count = incidents.length, opportunities = seen.length;
      // A clean return needs a later check without a rehearsal in front of it.
      // Other still-failing arrivals take precedence over a future check.
      candidates.push({index, code, count, opportunities, sessions, recurring:true, at:incidents.at(-1).at,
        ...(returns.length && {cleanAt:returns.at(-1).at}),
        rank:(count+1)/(opportunities+2)});
    }
  }
  return candidates.sort((a,b) => Number(!!a.cleanAt)-Number(!!b.cleanAt) || b.rank-a.rank || b.sessions-a.sessions || b.at-a.at || a.index-b.index)[0] ?? null;
}

export function passageExercise(compiled, suggestion) {
  const i = suggestion?.index, arrival = compiled.perf[i], prior = compiled.perf[i-1];
  if (!arrival || !prior) return null;
  const from = compiled.perf[Math.max(0,i-2)].bar, to = compiled.perf[Math.min(i+1,compiled.perf.length-1)].bar;
  const rhythm = suggestion.code === 'time' || suggestion.code === 'pause';
  const drill = rhythm ? 'Toca el ritmo de los dos ataques en una sola tecla, sin cortar el pulso.'
    : arrival.notes.length >= 3 ? 'Busca las notas extremas y después apoya las interiores junto a ellas.'
    : prior.bar !== arrival.bar ? 'Mira la primera nota del compás siguiente mientras preparas la última del anterior.'
    : 'Nombra la nota de llegada, imagina cómo sonará y toca el enlace con su apoyo anterior.';
  return {from,to,arrival,prior,rhythm,drill};
}

// Only disclose the location after the take. An absent, truncated or ambiguous
// observation must never be treated as a successful return.
export function linkOutcome(data, q) {
  const target = q.linkCheck;
  if (!target || target.key !== keyOf(q.trace)) return null;
  if (q.assisted || q.trace.help) return 'help';
  const row = data.passages?.find(c => c.key === target.key)?.takes.find(t => t.id === q.trace.id);
  if (!row?.delayed || row.incomplete || row.from > target.index || row.to < target.index) return 'unknown';
  const issue = row.issues.find(([i]) => i === target.index);
  return !issue ? 'clear' : issue[1] === '?' ? 'unknown' : 'error';
}

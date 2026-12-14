// An opportunity opens before the response is known. A later hint must not rewrite a closed observation.
// SHA-256 fingerprints encode no raw score, note stream, paths or user identifiers.
const dayMs = 86400000;
export const RETRIEVAL_GAP = 20 * 3600000;
const MAX_EXPOSURES = 1024, MAX_FAMILIES = 4096, MAX_CHECKS = 256;
export const HELP = Object.freeze({ replay:1, solution:2, guide:4, hint:8, model:16, interruption:32 });
export const localDay = (t) => {
  const d = new Date(t);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
};

async function fingerprint(value, provider) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = new Uint8Array(await provider.subtle.digest('SHA-256',bytes));
  return [...digest.subarray(0,16)].map((n) => n.toString(16).padStart(2,'0')).join('');
}
function notation(c, family, rhythm) {
  const base = c.perf[0]?.notes[0] ?? 0;
  const unit = family ? c.staves.flatMap((s) => s.events).find((e) => e.dur>0)?.dur || 1 : 1;
  const ratio = (value) => Math.round(value/unit*1000000);
  return [family ? null : [c.key,c.time,c.pickup], c.staves.map((staff) => [
    family ? null : staff.clef, staff.layer, staff.hand, staff.events.map((e) =>
      [ratio(e.beat),ratio(e.dur),!!e.rest,e.notes.map((n) => [
        ...(rhythm ? [] : family ? [n.midi-base] : [n.midi,n.d,n.alter]),!!n.tieIn,!!n.tieOut,!!n.optional
      ])])
  ])];
}

/** Sound/writing and the conditions of an assessment are different identifiers. */
export async function materialKeys(id, q, scope, withContext = false, provider = globalThis.crypto) {
  const m = q.song && q.material;
  const generated = q.piece && !m;
  // The same bass sequence may have been drawn for several different selection items.
  const stimulus = id === 'progressions' ? null : q.item;
  const exact = m ? [m.song.uuid ?? m.song.id,m.song.revision,m.section.from,m.section.to,m.playback.unfold,m.transport.scope,
    m.song.uuid ? null : notation(m.model,false,false)]
    : generated ? notation(q.compiled,false,!!q.wildcard)
    : [stimulus,q.variant,q.tonic,q.anchor,q.targets ?? q.target,q.mode,q.clef,q.onsets,q.chords];
  const anchor = q.targets?.[0] ?? q.target ?? 0;
  // Two rhythm notations with the same attacks require the same taps. Keep the written
  // material for exact replays but never award a new transfer on that pattern alone.
  const family = generated && q.wildcard ? ['taps',q.compiled.time,q.compiled.perf.map(e=>Math.round(e.beat*1e6))]
    : m ? [m.song.uuid ?? m.song.id,m.song.revision] : generated ? notation(q.compiled,true,false)
    : [stimulus,q.onsets,q.targets?.map((p) => p-anchor),q.degrees];
  const condition = [1,id,scope,!!withContext,q.mode,q.clef,q.mode === 'study' ? null : q.bpm,!!q.visualOnly,
    !!q.wildcard,!!q.apply,!!q.click,!!q.accomp,...(q.apply ? ['motif',q.material?.motif] : [])];
  const [material, group, contract] = await Promise.all([fingerprint([id,exact],provider), fingerprint([id,family],provider),
    fingerprint(condition,provider)]);
  return { material, family:group, contract };
}

export const emptyLedger = (complete = true) => ({ rule:1, complete, exposures:{}, families:[], checks:[] });
const isDigest = (v) => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);
const validToken = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(v);
const stamp = (v) => Number.isSafeInteger(v) && v>0 && v<1e14;
const date = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const positive = (v,max=1e8) => Number.isInteger(v) ? Math.min(max,Math.max(0,v)) : 0;
const isKind = (v) => ['initial','practice','delayed','transfer','prepared','placement'].includes(v);

export function normalizeTrace(t) {
  if (t?.rule !== 1 || !validToken(t.id) || !validToken(t.session) || !stamp(t.at) || !date(t.day) ||
      !isDigest(t.material) || !isDigest(t.family) || !isDigest(t.contract) || !isKind(t.kind)) return null;
  return { rule:1,id:t.id,at:t.at,day:t.day,session:t.session,material:t.material,family:t.family,contract:t.contract,
    kind:t.kind,n:positive(t.n),help:positive(t.help,63),reviewDue:!!t.reviewDue,
    gap:Number.isFinite(t.gap) && t.gap>=0 ? Math.min(t.gap,1e14) : null };
}

export function normalizeLedger(raw, fresh = false) {
  if (raw?.rule !== 1) return emptyLedger(fresh);
  const out = emptyLedger(raw.complete === true);
  const exposures = Object.entries(raw.exposures ?? {});
  for (const [k,v] of exposures.slice(-MAX_EXPOSURES)) {
    if (!isDigest(k) || !stamp(v?.at) || !date(v.day) || !validToken(v.session) || !isDigest(v.family)) {
      out.complete = false; continue;
    }
    out.exposures[k] = {at:v.at,day:v.day,session:v.session,family:v.family,n:positive(v.n)};
  }
  const families = Array.isArray(raw.families) ? raw.families : [];
  out.families = [...new Set(families.filter(isDigest))].slice(-MAX_FAMILIES);
  if (!Array.isArray(raw.families) || out.families.length !== families.length || exposures.length > MAX_EXPOSURES ||
      Object.values(out.exposures).some((r) => !out.families.includes(r.family))) out.complete = false;
  const checks = Array.isArray(raw.checks) ? raw.checks : [];
  for (const c of checks.slice(-MAX_CHECKS)) {
    if (!validToken(c?.id) || !isKind(c.kind) || !date(c.day) || !stamp(c.at) || typeof c.scope !== 'string' ||
        c.scope.length > 200 || !Number.isInteger(c.item) || !['open','help','ok','error','interrupted','placement'].includes(c.state)) continue;
    out.checks.push({ id:c.id,kind:c.kind,at:c.at,day:c.day,scope:c.scope,item:c.item,state:c.state });
  }
  return out;
}

// The plan and the actual check must use the same exposure window. A preview
// of another section or transposition is still a reminder of this arrangement.
export function latestSongExposure(ledger, keys) {
  let latest;
  if (!keys?.family) return undefined;
  for (const e of Object.values(ledger?.exposures ?? {})) {
    if (e.family === keys.family && (!latest || e.at > latest.at)) latest = e;
  }
  return latest;
}

export function spacedExposure(source, now, session, lessonAt = 0) {
  if (!source || session === source.session) return false;
  const last = Math.max(source.at, lessonAt);
  return now - last >= RETRIEVAL_GAP && source.day !== localDay(now) && localDay(last) !== localDay(now);
}

export function dueMaterial(ledger, trace, session, now) {
  const latest = ledger?.exposures?.[trace?.material];
  return spacedExposure(latest,now,session);
}

export function prepareCheck({ledger,state,keys,item,scope,session,id,now=Date.now(),mode,canVary=false,lessonAt=0,reviewDue=0}) {
  const prior = ledger.exposures[keys.material];
  const practiced = (state.trials ?? []).filter((t) => t.trace?.contract === keys.contract && t.item === item &&
    t.trace?.session !== session && !t.assisted && t.ok && !t.legacy);
  const same = practiced.findLast((t) => t.trace.material === keys.material);
  // Overlapping sections or a model of the same arrangement can only make the estimate more conservative.
  const song = scope.startsWith('songs|');
  const source = song ? latestSongExposure(ledger, keys) : prior;
  const last = Math.max(source?.at ?? 0,lessonAt);
  const independentGap = (!song || prior?.family === keys.family) && spacedExposure(source,now,session,lessonAt);
  const novel = !prior && ledger.complete && !ledger.families.includes(keys.family);
  const kind = mode === 'placement' ? 'placement' : mode === 'prepared' ? 'prepared'
    : same && prior && independentGap ? 'delayed'
    : canVary && novel && practiced.some((t) => t.trace.day !== localDay(now)) ? 'transfer'
    : novel && !practiced.length ? 'initial' : 'practice';
  return { rule:1, id, session, at:now, day:localDay(now), ...keys, kind, n:(prior?.n ?? 0)+1,
    // The local arrival may have been right even when another bar failed.
    // app.js takes this transient flag out before persisting the ordinary trace.
    ...(song && {linkSpaced:!!prior && independentGap}),
    help:0, reviewDue:!!reviewDue && reviewDue<=now, gap:source ? Math.max(0,now-last) : null };
}

export function expose(ledger, trace, item, scope, at=Date.now(), {lesson=false}={}) {
  if (!trace) return;
  const previous = ledger.exposures[trace.material];
  const now = Math.max(at,previous?.at ?? 0);
  delete ledger.exposures[trace.material];
  ledger.exposures[trace.material] = {at:now, day:localDay(now), session:trace.session, family:trace.family,n:(previous?.n ?? 0)+1};
  const keys = Object.keys(ledger.exposures);
  if (keys.length>MAX_EXPOSURES) { delete ledger.exposures[keys[0]]; ledger.complete = false; }
  if (!ledger.families.includes(trace.family)) ledger.families.push(trace.family);
  if (ledger.families.length>MAX_FAMILIES) { ledger.families.shift(); ledger.complete = false; }
  if (!lesson && !ledger.checks.some((c) => c.id === trace.id)) {
    ledger.checks.push({id:trace.id,kind:trace.kind,at:trace.at,day:trace.day,scope,item,state:'open'});
    if (ledger.checks.length>MAX_CHECKS) ledger.checks.shift();
  }
}

export function closeCheck(ledger, trace, state) {
  const c = ledger?.checks.find((entry) => entry.id === trace?.id);
  if (c?.state === 'open') c.state = state;
}

/** Open and interrupted opportunities are not errors. Show how many yielded an unassisted response. */
export function recoverySummary(ledger, trials, scope, item) {
  const rows = ledger.checks.filter((c) => c.scope === scope && (item === undefined || c.item === item) && c.kind === 'delayed');
  const observed = rows.filter((c) => ['ok','error'].includes(c.state));
  const hits = observed.filter((c) => c.state === 'ok');
  const days = new Map();
  for (const c of observed) if (!days.has(c.day)) days.set(c.day,c);
  const recent = [...days.values()].slice(-3);
  const successes = recent.filter((c) => c.state === 'ok');
  return { opportunities:rows.length, responses:observed.length, correct:hits.length,
    recent:recent.length, passed:successes.length, consistent:recent.length===3 && successes.length>=2 &&
      successes.some((c) => trials.some((r) => r.trace?.id === c.id && r.trace.gap >= 7*dayMs)) };
}

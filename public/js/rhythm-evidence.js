// Evidence for generated, monophonic 4/4 rhythm phrases. MIDI note-on times say nothing about physical key duration.
const goals = {
  restQuarter: { item:6, label:'Silencio de negra y reentrada' },
  restEighth: { item:7, label:'Silencio de corchea y reentrada' },
  tie: { item:8, label:'Ligadura sin reataque' },
  syncopation: { item:8, label:'Síncopa' },
  sixteenths: { item:9, label:'Subdivisión en semicorcheas' },
};
const EPS = 1e-6;
export const rhythmGoals = (items) => Object.keys(goals).filter((key) => items.includes(goals[key].item));

export function rhythmOpportunities(c) {
  if (c.staves.length !== 1 || c.staves[0].clef !== 'rhythm' || c.barBeats !== 4) return [];
  const events = c.staves[0].events;
  const result = [];
  const add = (kind, e, beat = e.beat, end = beat) => result.push({ kind, bar:e.bar, beat, end, inBar:beat - c.barStarts[e.bar] });
  for (const [i,e] of events.entries()) {
    if (e.rest) {
      if ([0.5,1].includes(e.dur) && c.perf.some((p) => Math.abs(p.beat - e.beat - e.dur) < EPS)) {
        add(e.dur === 1 ? 'restQuarter' : 'restEighth',e,e.beat,e.beat+e.dur);
      }
      continue;
    }
    if (e.notes.some((n) => n.tieIn)) { add('tie',e); continue; }
    if (e.dur === 0.25 && events[i+1]?.dur === 0.25 && !events[i+1].rest) add('sixteenths', e,e.beat,e.beat+0.25);
    if (Number.isInteger(e.inBar)) continue;
    const support = c.barStarts[e.bar] + Math.ceil(e.inBar);
    let end = e.beat + e.dur;
    for (let j=i+1; j<events.length && events[j].notes.some((n) => n.tieIn); j++) end = events[j].beat + events[j].dur;
    if (support < end - EPS) add('syncopation',e,support);
  }
  return result;
}

function observe(op, result) {
  const anchors = result.events;
  const right = anchors.find((e) => e.beat >= op.end - EPS);
  const left = anchors.findLast((e) => e.beat < op.beat - EPS);
  if (op.kind === 'sixteenths') {
    const start = anchors.find((e) => Math.abs(e.beat-op.beat)<EPS);
    if (!start || !right || right.status === 'missed' && !anchors.slice(right.i+1).some((e) => e.status === 'ok')) return 'unknown';
    return start.status === 'ok' && right.status === 'ok' &&
      !result.extras.some((g) => g.t > start.attackTime && g.t < right.attackTime) ? 'ok' : 'wrong';
  }
  const rest = op.kind.startsWith('rest');
  if (rest && right?.status === 'missed' && left?.status === 'ok' && anchors.slice(right.i+1).some((e) => e.status === 'ok')) return 'wrong';
  if (!left || !right || !Number.isFinite(left.attackTime) || !Number.isFinite(right.attackTime)) return 'unknown';
  if (rest && ['early','late'].includes(right.status) && left.status === 'ok') return 'wrong';
  if (left.status !== 'ok' || right.status !== 'ok') return 'unknown';
  const unit = (right.attackTime - left.attackTime) / (right.beat - left.beat);
  if (!(unit > 0) || unit > 2 * 60000 / (result.bpmPlayed || 80)) return 'unknown';
  const when = (point) => left.attackTime + unit * (point - left.beat);
  const radius = Math.min(result.tolerance, (op.beat - left.beat) * 0.45, (right.beat - op.beat) * 0.45) * unit;
  const start = when(op.beat);
  const candidates = result.extras.filter((g) => g.t >= start - radius &&
    (rest ? g.t < when(op.end) - radius : g.t <= start + radius));
  if (candidates.length > 1) return 'unknown';
  if (candidates.length) return 'wrong';
  // A second signal extremely close to a real attack may be a duplicated port. Do not claim a success.
  if (result.extras.some((g) => g.t > left.attackTime && g.t < right.attackTime)) return 'unknown';
  return 'ok';
}

// One outcome per feature and phrase. The same strong beat may demonstrate both a syncopation and a tie.
export function rhythmEvidence(c, result, item) {
  const pattern = c.perf.map((p) => Math.round(p.beat * 4).toString(36)).join('.');
  const summary = { pattern }, findings = [];
  for (const op of rhythmOpportunities(c)) {
    const counts = summary[op.kind] ??= { ok:0, wrong:0, unknown:0 };
    const outcome = observe(op, result);
    counts[outcome]++;
    if (outcome !== 'ok') findings.push({ ...op, outcome });
  }
  findings.sort((a,b) => a.beat - b.beat || Number(b.kind === 'tie') - Number(a.kind === 'tie'));
  const first = findings.find((f) => f.outcome === 'wrong') ?? findings[0];
  const details = [];
  for (const [key,goal] of Object.entries(goals)) {
    const counts = summary[key];
    if (!counts) {
      if (goal.item === item) details.push(`${goal.label} · no aparece en esta frase, sin comprobar`);
      continue;
    }
    const { ok,wrong,unknown } = counts;
    details.push(`${goal.label} · ${ok} de ${ok+wrong+unknown}${unknown ? ` (${unknown} sin comprobar)` : ''}`);
  }
  if (!first) return { summary, details };
  const where = `compás ${first.bar + 1}, pulso ${(first.inBar + 1).toLocaleString('es')}`;
  const action = first.outcome === 'unknown' ? `No pude comprobarlo en el ${where}. Repite desde el pulso anterior hasta el siguiente.`
    : first.kind === 'tie' ? `Une sin volver a atacar en el ${where}. Cuenta ese pulso en voz alta.`
    : first.kind === 'syncopation' ? `Entra en la parte débil y cuenta sin otro golpe el apoyo del ${where}.`
    : first.kind === 'sixteenths' ? `Divide el pulso en cuatro partes regulares en el ${where}. Di «1 e y a» antes de tocar.`
    : `En el ${where}, cuenta el silencio sin tocar y entra justo al terminarlo.`;
  return { summary, details, first, action };
}

export function normalizeRhythmEvidence(v) {
  if (typeof v?.pattern !== 'string' || !/^[0-9a-z.]{1,128}$/.test(v.pattern)) return null;
  const out = { pattern:v.pattern };
  for (const key of Object.keys(goals)) {
    const group = v[key];
    if (group && ['ok','wrong','unknown'].every((k) => Number.isInteger(group[k]) && group[k] >= 0 && group[k] <= 64)) {
      out[key] = { ok:group.ok, wrong:group.wrong, unknown:group.unknown };
    }
  }
  return out;
}

export function rhythmReadiness(trials, required) {
  return required.map((kind) => {
    const recent = [];
    for (const t of trials) {
      const evidence = t.score?.features;
      const counts = evidence?.[kind];
      if (!counts || t.assisted || !evidence.pattern || t.score.mode !== 'tempo') continue;
      if (counts.wrong) recent.push(null);
      else if (counts.ok && !counts.unknown) recent.push(evidence.pattern);
    }
    const last = recent.slice(-4), passed = last.filter(Boolean), patterns = new Set(passed).size;
    return { kind, ...goals[kind], observed:last.length, successes:passed.length, patterns,
      ready:passed.length >= 3 && patterns >= 2 };
  });
}

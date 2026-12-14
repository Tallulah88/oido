import { barLabel, spelled } from './score.js';
import { attackLocation, expectedNames } from './piece-session.js';

const figures = new Map([[4,'redonda'],[2,'blanca'],[1,'negra'],[.5,'corchea'],[.25,'semicorchea'],[.125,'fusa'],[.0625,'semifusa']]);
function duration(event) {
  const name = figures.get(event.base);
  const dots = event.dotted ? ' con puntillo' : '';
  const beats = Math.round(event.dur*1000)/1000;
  if (!name || Math.abs(event.base*(event.dotted ? 1.5 : 1)-event.dur) > 1e-6) {
    return (name ? name + dots + ' · ' : '') + beats.toLocaleString('es') + ' negras';
  }
  return name + dots;
}

function pitchText(c,note,sys) {
  const name = spelled(note,sys) + note.octave;
  const kind = note.tieIn ? 'mantener sin repetir' : note.optional && c.optionalNotes !== 'required'
    ? 'opcional' : 'obligatoria';
  const detail = [kind, note.tieOut && 'ligada', note.finger && 'dedo ' + note.finger].filter(Boolean);
  return name + ' (' + detail.join(', ') + ')';
}

/** A text equivalent of the written bar, kept separate from recognition and assessment. */
export function studyBar(c,bar,sys) {
  const lines = [];
  for (const staff of c.staves) {
    for (const e of staff.events) {
      if (e.bar !== bar) continue;
      const voice = 'pentagrama ' + (staff.draw+1) + ', voz ' + (staff.layer || 1);
      const notes = e.rest ? 'silencio' : e.notes.map(n => pitchText(c,n,sys)).join(' + ');
      lines.push({beat:e.beat,text:[attackLocation(c,bar,e.inBar),voice,notes,duration(e),
        e.fermata && 'calderón',e.arpeggio && 'arpegio',e.ornament && 'adorno'].filter(Boolean).join(' · ')});
    }
  }
  return lines.sort((a,b) => a.beat-b.beat).map(l => l.text);
}

export function targetText(take,sys) {
  const e = take.follower?.current;
  if (!e || !take.guide || take.done) return '';
  const c = take.compiled, names = expectedNames(c,e,sys);
  const optional = new Map();
  for (const [s,i] of e.refs) for (const n of c.staves[s].events[i].notes) {
    if (!n.tieIn && n.optional && !e.notes.includes(n.midi) && c.optionalNotes !== 'required') {
      optional.set(n.midi,spelled(n,sys)+n.octave);
    }
  }
  const main = e.freeEnding ? 'cierre libre con ' : 'toca ';
  return ['Guía',attackLocation(c,e.bar,e.inBar),main+names.join(' + '),
    optional.size && 'opcional ' + [...optional.values()].join(' + ')].filter(Boolean).join(' · ');
}

// Eliminate the whole conflicting pair to avoid a misleading partial chord. Actual rendered
// boxes account for the local font, the current highlight and display scale.
export function labelConflicts(bounds,boxes) {
  const hidden = new Set(), active = [];
  for (const [i,r] of boxes.entries()) {
    if (r.left < bounds.left || r.right > bounds.right || r.top < bounds.top || r.bottom > bounds.bottom) hidden.add(i);
  }
  for (const [i,r] of Array.from(boxes.entries()).sort((a,b) => a[1].top-b[1].top)) {
    for (let j=active.length-1; j>=0; j--) {
      const k = active[j], other = boxes[k];
      if (other.bottom <= r.top) { active.splice(j,1); continue; }
      if (r.left < other.right+2 && r.right+2 > other.left) { hidden.add(i); hidden.add(k); }
    }
    active.push(i);
  }
  return hidden;
}

export function layoutGuides(box) {
  const svg = box.querySelector('svg');
  if (!svg || !svg.getClientRects().length) return;
  const labels = [...svg.querySelectorAll('.guide-label')];
  if (!labels.length) return;
  for (const label of labels) label.style.removeProperty('display');
  const bounds = svg.getBoundingClientRect();
  const hidden = labelConflicts(bounds,labels.map(l => l.getBoundingClientRect()));
  for (const i of hidden) labels[i].style.display = 'none';
  svg.dataset.guidesSuppressed = String(hidden.size);
}

export function attachStudyGuide(box, onReveal, notation, reflow) {
  const details = document.getElementById('p-reader'), select = document.getElementById('reader-bar');
  const list = document.getElementById('reader-notes'), goal = document.getElementById('p-target-notes');
  let take = null;
  let frame = 0;
  const layout = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { if (take?.guide) layoutGuides(box); });
  };
  let lastWidth = 0;
  new ResizeObserver(() => {
    const width = box.clientWidth;
    if (take?.guide && width > 0 && lastWidth !== width) reflow(take);
    lastWidth = width;
    layout();
  }).observe(box);
  document.fonts.addEventListener('loadingdone',layout);
  const refresh = () => {
    if (!take || !details.open || details.hidden) return;
    if (take.scored && !take.done) onReveal();
    list.replaceChildren(...studyBar(take.compiled,Number(select.value),notation()).map(text => {
      const li = document.createElement('li'); li.textContent = text; return li;
    }));
  };
  details.ontoggle = () => {
    if (!take || !details.open) return;
    const c = take.compiled;
    select.replaceChildren(...Array.from({length:c.bars},(_,bar) => new Option('Compás ' + barLabel(c,bar),String(bar))));
    select.value = String(take.follower?.current?.bar ?? 0);
    refresh();
  };
  select.onchange = refresh;
  document.getElementById('reader-current').onclick = () => {
    select.value = String(take?.follower?.current?.bar ?? 0);
    refresh();
  };
  return {
    connect(t) {
      if (take !== t || t?.done) {
        details.open = false;
        list.replaceChildren(); select.replaceChildren();
        goal.hidden = true; goal.textContent = '';
      }
      take = t;
      details.hidden = !t || t.done || t.mode !== 'study' || t.wildcard || t.hideScore;
      if (!details.hidden) details.querySelector('summary').textContent =
        'Leer las notas por compás' + (t.scored ? ' · cuenta como ayuda' : '');
      if (t?.guide) {
        lastWidth = box.clientWidth;
        const svg = box.querySelector('svg');
        if (svg) svg.style.minWidth = Math.round(svg.viewBox.baseVal.width*.95) + 'px';
        layout();
      }
    },
    update(t) {
      if (t !== take || !t?.guide) return;
      const text = targetText(t,notation());
      if (text !== goal.textContent) goal.textContent = text;
      goal.hidden = !text;
      const event = box.querySelector('.ev-cursor');
      if (event && box.scrollWidth>box.clientWidth+1) {
        const r = event.getBoundingClientRect(), left = r.left-box.getBoundingClientRect().left;
        if (left<10 || left+Math.min(r.width,box.clientWidth-20)>box.clientWidth-10) box.scrollLeft += left-18;
      }
    },
  };
}

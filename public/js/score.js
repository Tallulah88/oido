// Multi-bar scores: a compact text notation, a compiler to timed performance events and an SVG engraver.
// Pitch tokens are spelled absolutely (F#4 is F sharp even in G major); the engraver decides which accidentals to print.
//   C4q  quarter · F#4e eighth · Bb3h. dotted half · [C4 E4 G4]h chord · rq rest · E4q~ tie into the next event · | bar

const STEPS = 'CDEFGAB';
const STEP_PC = [0, 2, 4, 5, 7, 9, 11];
const STEP_NAMES = { es: ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'], en: [...STEPS] };
/** Name as written (B♭ stays B♭ even though it is the A♯ key). */
export const spelled = (n, sys = 'es') => STEP_NAMES[sys][STEPS.indexOf(n.step)] + ({ 1: '♯', [-1]: '♭', 2: '𝄪', 0: '' }[n.alter]);
export const DUR = { w: 4, h: 2, q: 1, e: 0.5, s: 0.25 };
export const KEYS = { C: 0, G: 1, D: 2, A: 3, E: 4, F: -1, Bb: -2, Eb: -3, Ab: -4,
  Am: 0, Em: 1, Bm: 2, 'F#m': 3, 'C#m': 4, Dm: -1, Gm: -2, Cm: -3, Fm: -4 };
const KEY_NAMES = { C: 'Do mayor', G: 'Sol mayor', D: 'Re mayor', A: 'La mayor', E: 'Mi mayor', F: 'Fa mayor', Bb: 'Si♭ mayor',
  Eb: 'Mi♭ mayor', Ab: 'La♭ mayor', Am: 'La menor', Em: 'Mi menor', Bm: 'Si menor', 'F#m': 'Fa♯ menor', 'C#m': 'Do♯ menor',
  Dm: 'Re menor', Gm: 'Sol menor', Cm: 'Do menor', Fm: 'Fa menor' };
export const keyName = (key) => KEY_NAMES[key] ?? key;
const SHARPS = 'FCGDAEB', FLATS = 'BEADGCF';
export function keyAlter(fifths, step) {
  if (fifths > 0) return SHARPS.indexOf(step) < fifths ? 1 : 0;
  if (fifths < 0) return FLATS.indexOf(step) < -fifths ? -1 : 0;
  return 0;
}

export function parsePitch(text) {
  const m = /^([A-G])(#|b|x)?(-?\d)$/.exec(text);
  if (!m) throw new Error(`Altura no válida: ${text}`);
  const step = STEPS.indexOf(m[1]), alter = { '#': 1, b: -1, x: 2 }[m[2]] ?? 0, octave = Number(m[3]);
  const midi = 12 * (octave + 1) + STEP_PC[step] + alter;
  if (midi < 21 || midi > 108) throw new Error(`Fuera del teclado: ${text}`);
  return { step: m[1], alter, octave, midi, d: 7 * octave + step };
}

const TOKEN = /^(?:\[([^\]]+)\]|([A-G](?:#|b|x)?-?\d)|(r))(w|h|q|e|s)(\.?)(~?)$/;
export function parseToken(token) {
  const m = TOKEN.exec(token);
  if (!m) throw new Error(`Símbolo no válido: ${token}`);
  const dur = DUR[m[4]] * (m[5] ? 1.5 : 1);
  if (m[3]) {
    if (m[6]) throw new Error('Un silencio no se liga');
    return { rest: true, dur, notes: [] };
  }
  const notes = (m[1] ? m[1].trim().split(/\s+/) : [m[2]]).map(parsePitch).sort((a, b) => a.d - b.d);
  if (new Set(notes.map((n) => n.midi)).size !== notes.length) throw new Error(`Nota repetida en un acorde: ${token}`);
  return { rest: false, dur, notes: notes.map((n) => ({ ...n, tieOut: !!m[6], tieIn: false })) };
}

/**
 * Validate and time a piece. Beats are quarter notes. Performance events merge the attacks of all staves; tied
 * continuations are sustained, not played again, so they never become expected attacks.
 */
export function compilePiece(piece) {
  const fifths = KEYS[piece.key];
  if (fifths === undefined) throw new Error(`Tonalidad no admitida: ${piece.key}`);
  const [num, den] = piece.time ?? [4, 4];
  if (![2, 3, 4].includes(num) || den !== 4) throw new Error('Compás no admitido');
  const barBeats = num;
  let bars = -1;
  const staves = piece.staves.map((st, si) => {
    if (!['treble', 'bass', 'rhythm'].includes(st.clef)) throw new Error('Clave no válida');
    const text = st.voice.trim().replace(/\|\s*$/, '');
    const measures = text.split('|');
    if (bars >= 0 && measures.length !== bars) throw new Error('Los pentagramas tienen distinto número de compases');
    bars = measures.length;
    const events = [];
    measures.forEach((m, bar) => {
      let inBar = 0;
      for (const tok of m.trim().match(/\[[^\]]*\]\S*|\S+/g) ?? []) {
        const e = parseToken(tok);
        events.push({ ...e, staff: si, bar, inBar, beat: bar * barBeats + inBar, index: events.length });
        inBar += e.dur;
      }
      if (Math.abs(inBar - barBeats) > 1e-9) throw new Error(`El compás ${bar + 1} (pentagrama ${si + 1}) dura ${inBar} pulsos, no ${barBeats}`);
    });
    events.forEach((e, i) => {
      for (const n of e.notes) {
        if (!n.tieOut) continue;
        const next = events[i + 1]?.notes.find((x) => x.midi === n.midi);
        if (!next) throw new Error(`Ligadura sin nota de destino en el compás ${e.bar + 1}`);
        next.tieIn = true;
      }
    });
    return { clef: st.clef, hand: st.hand ?? (st.clef === 'bass' ? 'left' : 'right'), events };
  });
  const byBeat = new Map();
  for (const st of staves) for (const e of st.events) {
    const attacks = e.notes.filter((n) => !n.tieIn);
    if (!attacks.length) continue;
    const key = Math.round(e.beat * 1000);
    const p = byBeat.get(key) ?? { beat: e.beat, bar: e.bar, inBar: e.inBar, notes: [], refs: [], dur: Infinity, hands: [] };
    for (const n of attacks) if (!p.notes.includes(n.midi)) p.notes.push(n.midi);
    p.refs.push([e.staff, e.index]); p.dur = Math.min(p.dur, e.dur);
    if (!p.hands.includes(st.hand)) p.hands.push(st.hand);
    byBeat.set(key, p);
  }
  const perf = [...byBeat.values()].sort((a, b) => a.beat - b.beat).map((p, i) => ({ ...p, i, notes: p.notes.sort((a, b) => a - b) }));
  for (const p of perf) for (const [s, e] of p.refs) staves[s].events[e].perf = p.i;
  return { ...piece, fifths, barBeats, bars, totalBeats: bars * barBeats, staves, perf };
}

/** Keep only one hand (practising hands separately) while preserving bars, key and spelling. */
export function handPiece(piece, hand) {
  const staves = piece.staves.filter((st) => (st.hand ?? (st.clef === 'bass' ? 'left' : 'right')) === hand);
  if (!staves.length) throw new Error('La pieza no tiene esa mano');
  return { ...piece, staves };
}

export function pieceScript(compiled, bpm, { velocity = 0.72, from = 0, to = Infinity } = {}) {
  const beat = 60 / bpm, events = [];
  for (const st of compiled.staves) for (const e of st.events) {
    if (e.rest || e.beat < from || e.beat >= to) continue;
    const notes = e.notes.filter((n) => !n.tieIn);
    if (!notes.length) continue;
    // A tied note sounds for the sum of its tied durations.
    const durFor = (n) => {
      let d = e.dur, i = e.index, cur = n;
      while (cur.tieOut && st.events[i + 1]) { i++; d += st.events[i].dur; cur = st.events[i].notes.find((x) => x.midi === n.midi) ?? { tieOut: false }; }
      return d;
    };
    for (const n of notes) events.push({ t: (e.beat - from) * beat, notes: [n.midi], dur: Math.max(0.12, durFor(n) * beat * 0.92), vel: velocity });
  }
  return events.sort((a, b) => a.t - b.t);
}

// ───────────────────────────── engraving ─────────────────────────────
const SP = 16; // staff space
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const glyph = (code, x, y, extra = '') => `<text class="music-glyph" x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="64"${extra}>${String.fromCodePoint(code)}</text>`;
const line = (x1, y1, x2, y2, w = 1.3) => `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="currentColor" stroke-width="${w}"/>`;
const HEAD_W = 18.9;
const ACC = { 1: 0xe262, [-1]: 0xe260, 0: 0xe261, 2: 0xe263 };
const BOTTOM_REF = { treble: 30, bass: 18 };
const SHARP_POS = { treble: [38, 35, 39, 36, 33, 37, 34], bass: [24, 21, 25, 22, 19, 23, 20] };
const FLAT_POS = { treble: [34, 37, 33, 36, 32, 35, 31], bass: [20, 23, 19, 22, 18, 21, 17] };
const slotWidth = (dur) => 14 + 30 * Math.sqrt(dur);

/** Which accidentals are printed: key signature, then accidentals earlier in the same bar (per staff and octave). */
function markAccidentals(compiled) {
  for (const st of compiled.staves) {
    let bar = -1, state = new Map();
    for (const e of st.events) {
      if (e.bar !== bar) { bar = e.bar; state = new Map(); }
      for (const n of e.notes) {
        const k = `${n.step}${n.octave}`;
        const current = state.has(k) ? state.get(k) : keyAlter(compiled.fifths, n.step);
        n.show = !n.tieIn && n.alter !== current ? n.alter : null;
        if (st.clef === 'rhythm') n.show = null;
        state.set(k, n.alter);
      }
    }
  }
}

function layout(compiled, width, maxBars) {
  const bars = Array.from({ length: compiled.bars }, (_, b) => {
    const slots = new Map();
    for (const st of compiled.staves) for (const e of st.events) {
      if (e.bar !== b) continue;
      const key = Math.round(e.inBar * 1000);
      const s = slots.get(key) ?? { inBar: e.inBar, dur: Infinity, acc: 0 };
      s.dur = Math.min(s.dur, e.dur);
      s.acc = Math.max(s.acc, e.notes.filter((n) => n.show !== null).length);
      slots.set(key, s);
    }
    const list = [...slots.values()].sort((a, b) => a.inBar - b.inBar);
    for (const s of list) s.w = slotWidth(s.dur) + (s.acc ? 12 + 8 * Math.min(2, s.acc) : 0);
    return { slots: list, w: 18 + list.reduce((a, s) => a + s.w, 0) };
  });
  const rhythm = compiled.staves.every((st) => st.clef === 'rhythm');
  const keyW = rhythm ? 0 : Math.abs(compiled.fifths) * 15 + (compiled.fifths ? 10 : 0);
  const header = (first) => (rhythm ? 14 : 52) + keyW + (first ? 40 : 6);
  const systems = [];
  // Greedy fit first, then rebalance so a lone bar is not left on the last line (8 bars → 4 + 4, not 3 + 3 + 2).
  const fit = (limit) => {
    const out = []; let b = 0;
    while (b < bars.length) {
      const avail = width - 14 - header(!out.length), group = [b]; let sum = bars[b].w; b++;
      while (b < bars.length && group.length < limit && sum + bars[b].w <= avail) { sum += bars[b].w; group.push(b); b++; }
      out.push(group);
    }
    return out;
  };
  let groups = fit(maxBars);
  const even = Math.ceil(bars.length / groups.length);
  if (even < maxBars) { const balanced = fit(even); if (balanced.length === groups.length) groups = balanced; }
  for (const group of groups) {
    const first = !systems.length, avail = width - 14 - header(first);
    const sys = { first, bars: group, sum: group.reduce((a, i) => a + bars[i].w, 0) };
    const lastSystem = group.at(-1) === bars.length - 1;
    sys.header = header(first);
    sys.scale = Math.min(lastSystem ? 1.6 : 4, avail / sys.sum);
    let x = 10 + sys.header;
    for (const i of sys.bars) {
      const bar = bars[i]; bar.x = x; bar.system = systems.length;
      let sx = x + 14 * sys.scale;
      for (const s of bar.slots) { s.x = sx + (s.acc ? (12 + 8 * Math.min(2, s.acc)) * sys.scale : 0); sx += s.w * sys.scale; }
      x += bar.w * sys.scale; bar.end = x;
    }
    sys.end = x;
    systems.push(sys);
  }
  return { bars, systems, rhythm };
}

/**
 * Engrave a compiled piece. statuses: {perfIndex: 'ok'|'wrong'|'missed'|'timing'|'extra'|'cursor'}.
 * Each attack group carries data-ev so the practice screen can mark it without re-engraving.
 */
export function pieceSVG(compiled, { width = 920, maxBars = 4, labels = false, sys = 'es', statuses = {}, barMarks = {}, title = '' } = {}) {
  markAccidentals(compiled);
  const { bars, systems, rhythm } = layout(compiled, width, maxBars);
  const grand = compiled.staves.length === 2;
  const staffGap = labels ? 92 : 76;
  const sysH = rhythm ? 140 : grand ? 64 + staffGap + 64 + 100 : 64 + 108;
  const top = rhythm ? 34 : 46;
  let out = '';
  const xOf = (e) => bars[e.bar].slots.find((s) => Math.abs(s.inBar - e.inBar) < 1e-6).x;
  const staffTop = (sysIndex, si) => sysIndex * sysH + top + (si === 1 ? 64 + staffGap : 0);
  const yOf = (clef, n, t) => clef === 'rhythm' ? t + 32 : t + 64 - 8 * (n.d - BOTTOM_REF[clef]);

  systems.forEach((s, k) => {
    const x0 = 10, x1 = s.end;
    compiled.staves.forEach((st, si) => {
      const t = staffTop(k, si);
      if (st.clef === 'rhythm') out += line(x0, t + 32, x1, t + 32);
      else for (let i = 0; i < 5; i++) out += line(x0, t + i * SP, x1, t + i * SP);
      let hx = x0 + 6;
      if (st.clef !== 'rhythm') {
        out += glyph(st.clef === 'treble' ? 0xe050 : 0xe062, hx + 2, t + (st.clef === 'treble' ? 48 : 16));
        hx += 46;
        const fifths = compiled.fifths, pos = (fifths > 0 ? SHARP_POS : FLAT_POS)[st.clef];
        for (let i = 0; i < Math.abs(fifths); i++) out += glyph(fifths > 0 ? 0xe262 : 0xe260, hx + i * 15, t + 64 - 8 * (pos[i] - BOTTOM_REF[st.clef]));
        hx += Math.abs(fifths) * 15 + (fifths ? 10 : 0);
      }
      if (s.first) {
        const mid = st.clef === 'rhythm' ? t + 32 : t + 32;
        out += glyph(0xe080 + compiled.barBeats, hx + 4, mid - 16) + glyph(0xe084, hx + 4, mid + 16);
      }
    });
    const yTop = staffTop(k, 0) + (rhythm ? 16 : 0), yBot = staffTop(k, compiled.staves.length - 1) + (rhythm ? 48 : 64);
    if (grand) {
      out += line(x0, yTop, x0, yBot, 1.6);
      const h = yBot - yTop;
      out += `<text class="music-glyph" font-size="64" transform="translate(${x0 - 2} ${yBot}) scale(1 ${(h / 64).toFixed(3)})" text-anchor="end">${String.fromCodePoint(0xe000)}</text>`;
    }
    if (!s.first) out += `<text class="bar-number" x="${x0 + 4}" y="${yTop - 14}" font-size="14">${s.bars[0] + 1}</text>`;
    for (const b of s.bars) {
      const last = b === compiled.bars - 1;
      const mark = barMarks[b];
      if (mark) out += `<rect class="bar-mark bar-${mark}" x="${bars[b].x.toFixed(1)}" y="${yTop - 22}" width="${(bars[b].end - bars[b].x).toFixed(1)}" height="${yBot - yTop + 44}" rx="6"/>`;
      if (last) out += line(bars[b].end - 7, yTop, bars[b].end - 7, yBot, 1.3) + line(bars[b].end - 2.5, yTop, bars[b].end - 2.5, yBot, 4.5);
      else out += line(bars[b].end, yTop, bars[b].end, yBot, 1.3);
    }
  });

  for (const [si, st] of compiled.staves.entries()) {
    const groups = beamGroups(st.events, compiled.barBeats);
    const stemDir = new Map();
    for (const g of groups) {
      const dir = st.clef === 'rhythm' ? -1 : directionFor(g.flatMap((e) => e.notes), st.clef);
      for (const e of g) stemDir.set(e, dir);
    }
    const tipOf = new Map();
    for (const g of groups) {
      if (g.length < 2) continue;
      const k = bars[g[0].bar].system, t = staffTop(k, si), dir = stemDir.get(g[0]);
      const pts = g.map((e) => {
        const ys = e.notes.map((n) => yOf(st.clef, n, t));
        return { x: xOf(e) + (dir < 0 ? HEAD_W - 0.6 : 0.6), anchor: dir < 0 ? Math.min(...ys) : Math.max(...ys), e };
      });
      const dx = pts.at(-1).x - pts[0].x || 1;
      const slope = Math.max(-0.18, Math.min(0.18, (pts.at(-1).anchor - pts[0].anchor) / dx)) * 0.6;
      const len = 3.3 * SP;
      const y0 = dir < 0 ? Math.min(...pts.map((p) => p.anchor - len - slope * (p.x - pts[0].x)))
        : Math.max(...pts.map((p) => p.anchor + len - slope * (p.x - pts[0].x)));
      const yAt = (x) => y0 + slope * (x - pts[0].x);
      for (const p of pts) tipOf.set(p.e, yAt(p.x));
      const beam = (xa, xb, offset) => {
        const ya = yAt(xa) - dir * offset, yb = yAt(xb) - dir * offset, th = -dir * 7.5;
        return `<path d="M${xa.toFixed(1)} ${ya.toFixed(1)}L${xb.toFixed(1)} ${yb.toFixed(1)}L${xb.toFixed(1)} ${(yb + th).toFixed(1)}L${xa.toFixed(1)} ${(ya + th).toFixed(1)}Z" fill="currentColor"/>`;
      };
      out += `<g class="beam">${beam(pts[0].x - (dir < 0 ? 0.7 : 0), pts.at(-1).x + (dir > 0 ? 0.7 : 0), 0)}`;
      for (let i = 0; i < pts.length; i++) {
        if (pts[i].e.dur > 0.25 + 1e-9) continue;
        const nextS = pts[i + 1] && pts[i + 1].e.dur <= 0.25 + 1e-9, prevS = pts[i - 1] && pts[i - 1].e.dur <= 0.25 + 1e-9;
        if (nextS) out += beam(pts[i].x, pts[i + 1].x, 12);
        else if (!prevS) out += beam(i ? pts[i].x - 13 : pts[i].x, i ? pts[i].x : pts[i].x + 13, 12);
      }
      out += '</g>';
    }
    for (const e of st.events) {
      const k = bars[e.bar].system, t = staffTop(k, si), x = xOf(e);
      if (e.rest) { out += restGlyph(e, x, t, st.clef); continue; }
      const dir = stemDir.get(e) ?? -1, ys = e.notes.map((n) => yOf(st.clef, n, t));
      const cls = ['score-event', ...(e.perf !== undefined && statuses[e.perf] ? [`ev-${statuses[e.perf]}`] : [])].join(' ');
      out += `<g class="${cls}"${e.perf !== undefined ? ` data-ev="${e.perf}"` : ''} data-bar="${e.bar + 1}" data-notes="${e.notes.map((n) => n.midi).join(' ')}">`;
      if (st.clef !== 'rhythm') {
        for (const [i, n] of e.notes.entries()) {
          const y = ys[i];
          for (let ly = t + 64 + SP; ly <= y + 0.1; ly += SP) out += line(x - 6, ly, x + HEAD_W + 6, ly, 1.6);
          for (let ly = t - SP; ly >= y - 0.1; ly -= SP) out += line(x - 6, ly, x + HEAD_W + 6, ly, 1.6);
        }
      }
      // Seconds inside a chord sit on the other side of the stem.
      const shift = e.notes.map(() => 0);
      for (let i = 1; i < e.notes.length; i++) if (e.notes[i].d - e.notes[i - 1].d === 1 && !shift[i - 1]) shift[i] = dir < 0 ? HEAD_W - 1 : -(HEAD_W - 1);
      let column = 0, lastAccD = Infinity;
      for (let i = e.notes.length - 1; i >= 0; i--) {
        const n = e.notes[i];
        if (n.show === null || n.show === undefined) continue;
        column = lastAccD - n.d < 6 ? column + 1 : 0; lastAccD = n.d;
        out += glyph(ACC[n.show], x - 19 - column * 14, ys[i]);
      }
      const head = e.dur >= 4 ? 0xe0a2 : e.dur >= 2 ? 0xe0a3 : 0xe0a4;
      e.notes.forEach((n, i) => { out += glyph(head, x + shift[i], ys[i]); });
      if ([0.75, 1.5, 3].includes(e.dur)) {
        for (const y of ys) out += `<circle cx="${(x + HEAD_W + 7 + Math.max(0, ...shift)).toFixed(1)}" cy="${(Math.round((y - t) / 8) % 2 === 0 ? y - 8 : y).toFixed(1)}" r="2.8" fill="currentColor"/>`;
      }
      if (e.dur < 4) {
        const sx = x + (dir < 0 ? HEAD_W - 0.6 : 0.6);
        const from = dir < 0 ? Math.max(...ys) : Math.min(...ys);
        const far = dir < 0 ? Math.min(...ys) : Math.max(...ys);
        const tip = tipOf.get(e) ?? (dir < 0 ? far - 3.4 * SP : far + 3.4 * SP);
        out += line(sx, from, sx, tip, 1.6);
        if (!tipOf.has(e) && e.dur < 1) out += glyph(e.dur <= 0.25 + 1e-9 ? (dir < 0 ? 0xe242 : 0xe243) : (dir < 0 ? 0xe240 : 0xe241), sx - 0.8, tip);
      }
      for (const [i, n] of e.notes.entries()) {
        if (!n.tieOut) continue;
        const next = st.events[e.index + 1], nb = bars[next.bar];
        const tx = nb.system === bars[e.bar].system ? xOf(next) - 2 : systems[bars[e.bar].system].end - 4;
        const side = dir < 0 ? 1 : -1, y = ys[i] + side * 9, fx = x + HEAD_W + 3;
        out += `<path class="tie" d="M${fx.toFixed(1)} ${y.toFixed(1)}Q${((fx + tx) / 2).toFixed(1)} ${(y + side * 12).toFixed(1)} ${tx.toFixed(1)} ${y.toFixed(1)}Q${((fx + tx) / 2).toFixed(1)} ${(y + side * 8).toFixed(1)} ${fx.toFixed(1)} ${y.toFixed(1)}Z" fill="currentColor"/>`;
        if (nb.system !== bars[e.bar].system) {
          const nt = staffTop(nb.system, si), ny = yOf(st.clef, n, nt) + side * 9, nx = xOf(next);
          out += `<path class="tie" d="M${(nx - 26).toFixed(1)} ${ny.toFixed(1)}Q${(nx - 13).toFixed(1)} ${(ny + side * 10).toFixed(1)} ${(nx - 2).toFixed(1)} ${ny.toFixed(1)}Q${(nx - 13).toFixed(1)} ${(ny + side * 7).toFixed(1)} ${(nx - 26).toFixed(1)} ${ny.toFixed(1)}Z" fill="currentColor"/>`;
        }
      }
      if (labels && st.clef !== 'rhythm') {
        const ly = t + 64 + (grand && si === 0 ? 40 : 44);
        out += `<text class="note-label" x="${(x + HEAD_W / 2).toFixed(1)}" y="${ly}" text-anchor="middle" font-size="14">${e.notes.filter((n) => !n.tieIn).map((n) => escape(spelled(n, sys))).reverse().join('/')}</text>`;
      }
      if (labels && st.clef === 'rhythm') out += `<text class="note-label" x="${(x + HEAD_W / 2).toFixed(1)}" y="${t + 74}" text-anchor="middle" font-size="14">${countLabel(e.inBar)}</text>`;
      out += '</g>';
    }
  }
  const height = systems.length * sysH + (rhythm ? 0 : 8);
  const description = describePiece(compiled, title);
  return `<svg class="score piece" role="img" aria-label="${escape(description)}" viewBox="0 0 ${width} ${height}"><title>${escape(description)}</title>${out}</svg>`;
}

export function countLabel(inBar) {
  const beat = Math.floor(inBar + 1e-9), frac = Math.round((inBar - beat) * 4);
  return frac === 0 ? String(beat + 1) : frac === 2 ? 'y' : frac === 1 ? 'e' : 'a';
}

export function describePiece(c, title = '') {
  const hands = c.staves.map((st) => st.clef === 'rhythm' ? 'ritmo en una línea' : `${st.clef === 'treble' ? 'clave de sol' : 'clave de fa'}`).join(' y ');
  const rhythm = c.staves.every((st) => st.clef === 'rhythm');
  return `${title ? `${title}. ` : ''}${rhythm ? '' : `${keyName(c.key)}, `}compás ${c.barBeats}/4, ${c.bars} ${c.bars > 1 ? 'compases' : 'compás'}, ${hands}, ${c.perf.length} ataques.`;
}

function directionFor(notes, clef) {
  const mid = clef === 'treble' ? 34 : 22;
  const hi = Math.max(...notes.map((n) => n.d)), lo = Math.min(...notes.map((n) => n.d));
  return hi - mid > mid - lo ? 1 : -1; // 1 = stem down
}

function beamGroups(events, barBeats) {
  const groups = [];
  let g = [];
  const flush = () => { if (g.length) groups.push(g); g = []; };
  for (const e of events) {
    const beamable = !e.rest && e.dur < 1 - 1e-9;
    const beat = Math.floor(e.inBar + 1e-9);
    if (!beamable) { flush(); groups.push([e]); continue; }
    if (g.length && (g[0].bar !== e.bar || Math.floor(g[0].inBar + 1e-9) !== beat)) flush();
    g.push(e);
    if (e.inBar + e.dur >= beat + 1 - 1e-9 || e.inBar + e.dur >= barBeats - 1e-9) flush();
  }
  flush();
  return groups.flatMap((grp) => grp.length > 1 ? [grp] : grp.map((e) => [e]));
}

function restGlyph(e, x, t, clef) {
  const mid = clef === 'rhythm' ? t + 32 : t + 32;
  const d = e.dur, dot = [0.75, 1.5, 3].includes(d), base = dot ? d / 1.5 : d;
  const [code, y] = base >= 4 ? [0xe4e3, mid - 16] : base >= 2 ? [0xe4e4, mid] : base >= 1 ? [0xe4e5, mid] : base >= 0.5 ? [0xe4e6, mid] : [0xe4e7, mid];
  const fullBar = e.inBar === 0 && base >= 4;
  return `<g class="score-rest" data-bar="${e.bar + 1}">${glyph(code, x + (fullBar ? 4 : 2), y)}${dot ? `<circle cx="${x + 24}" cy="${mid - 8}" r="2.8" fill="currentColor"/>` : ''}</g>`;
}

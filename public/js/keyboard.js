// SVG piano keyboard: shows played notes live, feedback marks, and works as a clickable fallback input.
import { isBlack, noteName } from './theory.js';

const WHITE_W = 24, WHITE_H = 120, BLACK_W = 14, BLACK_H = 76;
const NS = 'http://www.w3.org/2000/svg';

export class Keyboard {
  constructor(el, { low = 36, high = 96, onPress = () => {}, onRelease = () => {} } = {}) {
    this.el = el; this.onPress = onPress; this.onRelease = onRelease;
    this.keys = new Map();
    this.setRange(low, high);
  }

  setRange(low, high) {
    while (isBlack(low)) low--;
    while (isBlack(high)) high++;
    this.low = low; this.high = high;
    const whites = [];
    for (let n = low; n <= high; n++) if (!isBlack(n)) whites.push(n);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${whites.length * WHITE_W} ${WHITE_H + 2}`);
    svg.setAttribute('class', 'kb');
    svg.setAttribute('role', 'group'); svg.setAttribute('aria-label', 'Teclado de piano virtual');
    svg.setAttribute('preserveAspectRatio', 'xMidYMax meet');
    this.keys.clear();
    const mk = (n, x, black) => {
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', `key ${black ? 'black' : 'white'}`);
      g.dataset.note = n;
      g.setAttribute('role', 'button'); g.setAttribute('aria-label', `Tocar ${noteName(n, 'es', true)}`);
      g.setAttribute('tabindex', n === low ? '0' : '-1');
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', x); r.setAttribute('y', 0);
      r.setAttribute('width', black ? BLACK_W : WHITE_W - 1); r.setAttribute('height', black ? BLACK_H : WHITE_H);
      r.setAttribute('rx', black ? 2 : 3);
      g.appendChild(r);
      const attack = document.createElementNS(NS, 'path');
      const front = (black ? BLACK_H : WHITE_H) - 4;
      attack.setAttribute('d', `M${x + 4} ${front}H${x + (black ? BLACK_W : WHITE_W - 1) - 4}`);
      attack.setAttribute('class', 'model-attack');
      g.appendChild(attack);
      if (!black && n % 12 === 0) {
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('x', x + (WHITE_W - 1) / 2); t.setAttribute('y', WHITE_H - 8);
        t.textContent = noteName(n, 'es', true);
        g.appendChild(t);
      }
      const lbl = document.createElementNS(NS, 'text');
      lbl.setAttribute('class', 'lbl');
      lbl.setAttribute('x', x + (black ? BLACK_W : WHITE_W - 1) / 2); lbl.setAttribute('y', black ? BLACK_H - 10 : WHITE_H - 26);
      g.appendChild(lbl);
      g.addEventListener('pointerdown', (e) => { e.preventDefault(); this.onPress(n); g.setPointerCapture?.(e.pointerId); });
      g.addEventListener('pointerup', () => this.onRelease(n));
      g.addEventListener('pointercancel', () => this.onRelease(n));
      g.addEventListener('lostpointercapture', () => this.onRelease(n));
      let keyHeld = false;
      g.addEventListener('keydown', (e) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
          e.preventDefault(); e.stopPropagation();
          const next = e.key === 'Home' ? low : e.key === 'End' ? high : Math.max(low, Math.min(high, n + (e.key === 'ArrowLeft' ? -1 : 1)));
          g.setAttribute('tabindex', '-1'); this.keys.get(next).setAttribute('tabindex', '0'); this.keys.get(next).focus();
        } else if (e.key === 'Enter' || e.code === 'Space') {
          e.preventDefault(); e.stopPropagation();
          if (!keyHeld && !e.repeat) { keyHeld = true; this.onPress(n); }
        }
      });
      g.addEventListener('keyup', (e) => {
        if (e.key === 'Enter' || e.code === 'Space') {
          e.preventDefault(); e.stopPropagation();
          if (keyHeld) { keyHeld = false; this.onRelease(n); }
        }
      });
      g.addEventListener('blur', () => { if (keyHeld) { keyHeld = false; this.onRelease(n); } });
      this.keys.set(n, g);
      return g;
    };
    const blacks = [];
    whites.forEach((n, i) => {
      svg.appendChild(mk(n, i * WHITE_W, false));
      if (n + 1 <= high && isBlack(n + 1)) blacks.push([n + 1, (i + 1) * WHITE_W - BLACK_W / 2 - 0.5]);
    });
    for (const [n, x] of blacks) svg.appendChild(mk(n, x, true));
    this.el.replaceChildren(svg);
  }

  down(n) { this.keys.get(n)?.classList.add('down'); }
  up(n) { this.keys.get(n)?.classList.remove('down'); }
  model(n, sounding) { this.keys.get(n)?.classList.toggle('model', sounding); }

  modelAttack(n, reducedMotion) {
    const marker = this.keys.get(n)?.querySelector('.model-attack');
    if (!marker) return;
    for (const pulse of marker.getAnimations()) pulse.cancel();
    const frames = reducedMotion ? [{ opacity: 1 }, { opacity: 1 }]
      : [{ opacity: 1 }, { opacity: 1, offset: 0.45 }, { opacity: 0 }];
    marker.animate(frames, 150);
  }

  clearModelAttacks() {
    for (const marker of this.el.querySelectorAll('.model-attack')) {
      for (const pulse of marker.getAnimations()) pulse.cancel();
    }
  }

  /** cls: 'ok' | 'bad' | 'target' | 'hint' */
  mark(n, cls, label = '') {
    const k = this.keys.get(n); if (!k) return;
    k.classList.add(cls);
    if (label) k.querySelector('.lbl').textContent = label;
  }
  clearMarks() {
    for (const k of this.keys.values()) {
      k.classList.remove('ok', 'bad', 'target', 'hint');
      k.querySelector('.lbl').textContent = '';
    }
  }
}

/** Computer-keyboard fallback: two rows like a DAW (Z..M = Do3..Si3, Q..U = Do4..Si4). */
const ROW_LOW = 'zsxdcvgbhnjm';
const ROW_HIGH = 'q2w3er5t6y7u';
export function computerKeyToMidi(key) {
  const k = key.toLowerCase();
  if (k.length !== 1) return null;
  let i = ROW_LOW.indexOf(k); if (i >= 0) return 48 + i;
  i = ROW_HIGH.indexOf(k); if (i >= 0) return 60 + i;
  if (k === 'i') return 72;
  return null;
}

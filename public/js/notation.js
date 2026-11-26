import { noteName } from './theory.js';

const NATURALS = [0, 2, 4, 5, 7, 9, 11];
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export const naturalMidi = (index) => 12 * (Math.floor(index / 7) + 1) + NATURALS[((index % 7) + 7) % 7];
export function naturalIndex(note) {
  const letter = NATURALS.indexOf(note % 12);
  if (!Number.isInteger(note) || letter < 0 || note < 0 || note > 127) throw new Error('La partitura requiere una nota natural MIDI válida');
  return 7 * (Math.floor(note / 12) - 1) + letter;
}
export function staffY(note, clef) {
  if (!['treble', 'bass'].includes(clef)) throw new Error('Clave no válida');
  return 112 - 8 * (naturalIndex(note) - (clef === 'treble' ? 30 : 18));
}
export function ledgerLines(note, clef) {
  const y = staffY(note, clef), lines = [];
  for (let line = 128; line <= y; line += 16) lines.push(line);
  for (let line = 32; line >= y; line -= 16) lines.push(line);
  return lines;
}
export function staffPosition(note, clef) {
  const y = staffY(note, clef);
  if (y >= 48 && y <= 112) return (y % 16 === 0 ? `línea ${1 + (112 - y) / 16}` : `espacio ${1 + (104 - y) / 16}`) + ' desde abajo';
  const side = y > 112 ? 'debajo' : 'encima';
  const steps = y > 112 ? (y - 112) / 8 : (48 - y) / 8;
  return `${y % 16 === 0 ? `Línea adicional ${steps / 2}` : `Espacio ${Math.ceil(steps / 2)}`} ${side} del pentagrama`;
}
const line = (x1, y1, x2, y2, width = 1.2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="currentColor" stroke-width="${width}"/>`;
const glyph = (code, x, y) => `<text class="music-glyph" x="${x}" y="${y}" font-size="64">${String.fromCodePoint(code)}</text>`;
const head = (x, y, open = false) => `<ellipse cx="${x}" cy="${y}" rx="9" ry="6.2" transform="rotate(-20 ${x} ${y})" fill="${open ? 'none' : 'currentColor'}" stroke="currentColor" stroke-width="2"/>`;

/** Deliberately limited engraving: natural pitches, and one bar of the supported rhythm cells. */
export function scoreSVG(q, { labels = false, sys = 'es' } = {}) {
  const rhythm = Array.isArray(q.cells);
  const width = rhythm ? 520 : Math.max(270, 120 + q.targets.length * 100);
  let content = '';
  if (rhythm) {
    content += line(24, 80, width - 16, 80) + glyph(0xe084, 35, 72) + glyph(0xe084, 35, 104);
    const beam = new Set();
    for (let i = 0; i < q.cells.length - 1; i++) {
      const a = q.cells[i], b = q.cells[i + 1];
      if (!a.rest && !b.rest && a.dur === 0.5 && b.dur === 0.5 && Math.floor(a.at) === Math.floor(b.at)) {
        const x1 = 110 + a.at * 90 + 8, x2 = 110 + b.at * 90 + 8;
        content += `<path d="M${x1} 24H${x2}V31H${x1}Z" fill="currentColor"/>`;
        beam.add(i); beam.add(i + 1);
      }
    }
    q.cells.forEach((cell, i) => {
      const x = 110 + cell.at * 90;
      content += `<g class="score-event" data-at="${cell.at}" data-duration="${cell.dur}" data-rest="${!!cell.rest}">`;
      if (cell.rest) content += glyph(0xe4e5, x - 7, 80);
      else {
        content += head(x, 80, cell.dur === 2) + line(x + 8, 80, x + 8, 24, 1.6);
        if (cell.dur === 1.5) content += `<circle cx="${x + 20}" cy="75" r="2.6" fill="currentColor"/>`;
        if (cell.dur === 0.5 && !beam.has(i)) content += glyph(0xe240, x + 8, 24);
      }
      if (labels) content += `<text x="${x}" y="135" text-anchor="middle" font-size="13">${cell.rest ? 'silencio' : Number.isInteger(cell.at) ? cell.at + 1 : 'y'}</text>`;
      content += '</g>';
    });
    content += line(width - 16, 63, width - 16, 97);
  } else {
    for (let y = 48; y <= 112; y += 16) content += line(20, y, width - 16, y);
    content += glyph(q.clef === 'treble' ? 0xe050 : 0xe062, 30, q.clef === 'treble' ? 96 : 64);
    q.targets.forEach((note, i) => {
      const x = 125 + i * 100, y = staffY(note, q.clef), up = y > 80;
      content += `<g class="score-event" data-note="${note}" data-y="${y}">`;
      for (const ly of ledgerLines(note, q.clef)) content += line(x - 15, ly, x + 15, ly, 1.5);
      content += head(x, y) + line(x + (up ? 8 : -8), y, x + (up ? 8 : -8), y + (up ? -50 : 50), 1.6);
      if (labels) content += `<text x="${x}" y="169" text-anchor="middle" font-size="13">${escape(noteName(note, sys, true))}</text>`;
      content += '</g>';
    });
  }
  const description = rhythm ? `Un compás de cuatro pulsos: ${q.cells.map((c) => `${c.rest ? 'silencio' : 'nota'} de ${c.dur} pulsos`).join(', ')}`
    : `Clave de ${q.clef === 'treble' ? 'sol' : 'fa'}: ${q.targets.map((n) => labels ? noteName(n, sys, true) : staffPosition(n, q.clef)).join('; ')}`;
  return `<svg class="score" role="img" aria-label="${escape(description)}" viewBox="0 0 ${width} 188"><title>${escape(description)}</title>${content}</svg>`;
}

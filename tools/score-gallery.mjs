// Engraving gallery for visual review: node tools/score-gallery.mjs → test/out/gallery.html
import { readingPiece, rhythmPiece } from '../public/js/pieces.js';
import { pieceSVG, compilePiece } from '../public/js/score.js';
import fs from 'node:fs';
let html = `<!doctype html><meta charset=utf-8><link rel=stylesheet href="../../public/css/app.css"><style>html,body{height:auto;display:block;overflow:visible}body{background:#fff;color:#111;font-family:sans-serif;width:960px;padding:0 10px}.score{max-height:none!important}h4{margin:8px 0 0}svg{display:block}</style><body>`;
const add = (t, c, o = {}) => { html += `<h4>${t}</h4>` + pieceSVG(c, { maxBars: 4, ...o }); };
for (const [lv, it, s] of [[4, 100, 3], [4, 101, 5], [5, 100, 7], [5, 101, 11], [5, 100, 12], [6, 102, 4], [6, 102, 9], [7, 102, 3], [7, 102, 8]]) {
  const { piece, compiled } = readingPiece(lv, it, s); add(`L${lv} ${it} ${piece.key} ${piece.time.join('/')}`, compiled);
}
for (const it of [6, 7, 8, 9, 10]) add('R' + it, rhythmPiece(it, 4).compiled, { labels: true });
add('statuses', readingPiece(5, 100, 7).compiled, { statuses: { 0: 'ok', 1: 'ok', 2: 'wrong', 3: 'missed', 4: 'cursor' }, barMarks: { 2: 'focus' } });
// Song-only notation: triplets, 32nds, a tie on one chord note, 8va/8vb, clef change, key and metre change, two voices.
const advanced = compilePiece({ key: 'D', time: [3, 4], changes: [{ bar: 3, key: 'F', time: [4, 4] }, { bar: 5, key: 'C' }], staves: [
  { clef: 'treble', hand: 'right', voice: 'F#5q E5e3 D5e3 C#5e3 D5q | {8va} A5e B5e A5s G5s F#5s E5s D5q | {loco} [D5~ F#5]h. | D5q. C5t Bb4t A4s G4q F4q^ | E4h F4h | C5q3 D5q3 E5q3 F5h' },
  { clef: 'treble', hand: 'right', layer: 2, voice: 'rh. | rh. | A4q B4q A4q | rw | C4q D4q C4h | C4h G4h' },
  { clef: 'bass', hand: 'left', voice: 'D3h. | D3h. | {treble} D4h A4q | {bass} Bb2w | {8vb} C2w | {loco} C3e. D3s E3e3 F3e3 G3e3 C3h' },
] });
add('advanced (song notation)', advanced, { labels: true });
add('advanced, narrow', advanced, { width: 620, maxBars: 3 });
fs.mkdirSync('test/out', { recursive: true });
fs.writeFileSync('test/out/gallery.html', html);

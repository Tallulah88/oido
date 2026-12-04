// Engraving gallery for visual review: node tools/score-gallery.mjs → test/out/gallery.html
import { readingPiece, rhythmPiece } from '../public/js/pieces.js';
import { pieceSVG } from '../public/js/score.js';
import fs from 'node:fs';
let html = `<!doctype html><meta charset=utf-8><link rel=stylesheet href="../../public/css/app.css"><style>body{background:#fff;color:#111;font-family:sans-serif;width:960px;padding:0 10px}.score{max-height:none!important}h4{margin:8px 0 0}svg{display:block}</style><body>`;
const add = (t, c, o = {}) => { html += `<h4>${t}</h4>` + pieceSVG(c, { maxBars: 4, ...o }); };
for (const [lv, it, s] of [[4, 100, 3], [4, 101, 5], [5, 100, 7], [5, 101, 11], [5, 100, 12], [6, 102, 4], [6, 102, 9], [7, 102, 3], [7, 102, 8]]) {
  const { piece, compiled } = readingPiece(lv, it, s); add(`L${lv} ${it} ${piece.key} ${piece.time.join('/')}`, compiled);
}
for (const it of [6, 7, 8, 9, 10]) add('R' + it, rhythmPiece(it, 4).compiled, { labels: true });
add('statuses', readingPiece(5, 100, 7).compiled, { statuses: { 0: 'ok', 1: 'ok', 2: 'wrong', 3: 'missed', 4: 'cursor' }, barMarks: { 2: 'focus' } });
fs.mkdirSync('test/out', { recursive: true });
fs.writeFileSync('test/out/gallery.html', html);

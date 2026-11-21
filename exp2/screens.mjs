// Renders one PNG per mark (board + that mark) for the vision methods.
// Run: node exp2/screens.mjs  ->  exp2/out/png/<markId>.png
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import { boardSvg } from '../public/exp2/lib/render.js';

const { boards, marks } = JSON.parse(readFileSync('public/exp2/data/dataset.json', 'utf8'));
const byId = Object.fromEntries(boards.map(b => [b.id, b]));
mkdirSync('exp2/out/png', { recursive: true });
const only = process.argv[2];
for (const m of marks) {
  if (only && !m.id.startsWith(only)) continue;
  const svg = boardSvg(byId[m.board], [m], { showIds: true });
  const png = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: 'Helvetica' } }).render().asPng();
  writeFileSync('exp2/out/png/' + m.id + '.png', png);
}
if (process.argv[3] === 'sheet') {
  for (const b of boards) {
    if (only && !b.id.startsWith(only)) continue;
    const svg = boardSvg(b, marks.filter(m => m.board === b.id), { showIds: true });
    writeFileSync('exp2/out/png/' + b.id + '-all.png', new Resvg(svg, { font: { loadSystemFonts: true } }).render().asPng());
  }
}
console.log('ok');

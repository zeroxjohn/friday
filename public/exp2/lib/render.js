// SVG rendering of a board and its marks. Used by the bench (rasterized to PNG
// for the vision methods) and by the page.
import { getStroke } from '../../vendor/perfect-freehand.mjs';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function strokePath(points, size = 7) {
  const o = getStroke(points, { size, thinning: 0.55, smoothing: 0.5, streamline: 0.45, simulatePressure: false });
  if (!o.length) return '';
  let d = 'M' + o[0][0].toFixed(1) + ' ' + o[0][1].toFixed(1);
  for (let i = 1; i < o.length; i++) d += 'L' + o[i][0].toFixed(1) + ' ' + o[i][1].toFixed(1);
  return d + 'Z';
}

const HAND = "'Bradley Hand', 'Marker Felt', 'Comic Sans MS', cursive";
const MONO = "Menlo, 'SF Mono', Consolas, monospace";
const SANS = "Helvetica, Arial, sans-serif";

function shapeSvg(s, showIds) {
  let out = '';
  if (s.type === 'connector') {
    const [a, b] = s.points;
    return '<line x1="' + a[0] + '" y1="' + a[1] + '" x2="' + b[0] + '" y2="' + b[1] + '" stroke="#868e96" stroke-width="2" marker-end="url(#ah)"/>';
  }
  const style = {
    box: ['#e7f5ff', '#1c7ed6', 10],
    frame: ['#ffffff', '#495057', 6],
    element: ['#f1f3f5', '#adb5bd', 4],
    image: ['#d3f9d8', '#2f9e44', 4],
    button: ['#4263eb', '#364fc7', 8],
    code: ['#212529', '#495057', 6],
  }[s.type] || ['#fff', '#333', 4];
  out += '<rect x="' + s.x + '" y="' + s.y + '" width="' + s.w + '" height="' + s.h + '" rx="' + style[2] + '" fill="' + style[0] + '" stroke="' + style[1] + '" stroke-width="2"/>';
  if (s.type === 'frame') {
    out += '<text x="' + s.x + '" y="' + (s.y - 10) + '" font-family="' + SANS + '" font-size="18" font-weight="bold" fill="#212529">' + esc(s.label) + '</text>';
  } else if (s.type === 'code') {
    out += '<rect x="' + s.x + '" y="' + s.y + '" width="' + s.w + '" height="26" rx="6" fill="#343a40"/>';
    out += '<text x="' + (s.x + 10) + '" y="' + (s.y + 18) + '" font-family="' + MONO + '" font-size="13" fill="#ced4da">' + esc(s.label) + '</text>';
    (s.code || []).forEach((line, i) => {
      out += '<text x="' + (s.x + 10) + '" y="' + (s.y + 46 + i * 18) + '" font-family="' + MONO + '" font-size="12" fill="#a5d8ff" xml:space="preserve">' + esc(line) + '</text>';
    });
  } else {
    const fill = s.type === 'button' ? '#fff' : '#212529';
    const fs = s.type === 'box' ? 16 : 13;
    out += '<text x="' + (s.x + s.w / 2) + '" y="' + (s.y + s.h / 2 + fs / 3) + '" text-anchor="middle" font-family="' + SANS + '" font-size="' + fs + '" fill="' + fill + '">' + esc(s.label) + '</text>';
  }
  if (showIds) {
    out += '<text x="' + (s.x + s.w - 4) + '" y="' + (s.y + s.h - 4) + '" text-anchor="end" font-family="' + MONO + '" font-size="11" fill="' + (s.type === 'code' || s.type === 'button' ? '#ced4da' : '#868e96') + '">' + s.id + '</text>';
  }
  return out;
}

export function noteSvg(n) {
  const words = n.text.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > Math.floor(n.w / 9)) { lines.push(cur.trim()); cur = w; } else cur += ' ' + w;
  }
  if (cur.trim()) lines.push(cur.trim());
  let out = '<rect x="' + n.x + '" y="' + n.y + '" width="' + n.w + '" height="' + n.h + '" rx="3" fill="#ffdeeb" stroke="#f06595" stroke-width="1.5"/>';
  lines.forEach((l, i) => {
    out += '<text x="' + (n.x + 8) + '" y="' + (n.y + 22 + i * 19) + '" font-family="' + HAND + '" font-size="16" fill="#c2255c">' + esc(l) + '</text>';
  });
  return out;
}

export function markSvg(mark, color = '#e03131') {
  if (mark.note) return noteSvg(mark.note);
  return mark.strokes.map(st => '<path d="' + strokePath(st) + '" fill="' + color + '"/>').join('');
}

export function boardSvg(board, marks = [], { showIds = true, width = board.w, height = board.h } = {}) {
  const shapes = board.shapes;
  const body = shapes.filter(s => s.type === 'connector').map(s => shapeSvg(s, showIds)).join('')
    + shapes.filter(s => s.type === 'frame').map(s => shapeSvg(s, showIds)).join('')
    + shapes.filter(s => s.type !== 'frame' && s.type !== 'connector').map(s => shapeSvg(s, showIds)).join('')
    + marks.map(m => markSvg(m)).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + board.w + ' ' + board.h + '" width="' + width + '" height="' + height + '">'
    + '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#868e96"/></marker></defs>'
    + '<rect width="100%" height="100%" fill="#f8f9fa"/>' + body + '</svg>';
}

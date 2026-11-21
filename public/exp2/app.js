import { boardSvg, markSvg, strokePath } from './lib/render.js';
import { analyzeMark, ruleRead } from './lib/geometry.js';

const get = p => fetch(p).then(r => (r.ok ? r.json() : null));
const [data, results, scores, audit] = await Promise.all([get('./data/dataset.json'), get('./data/results.json'), get('./data/scores.json'), get('./data/audit.json')]);
const disputed = audit?.disputed || {};
const boards = Object.fromEntries(data.boards.map(b => [b.id, b]));
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---------- 1. draw ----------
const state = { board: data.boards[0].id, tool: 'ink', strokes: [], note: null, live: null, lastUp: 0 };
const pick = $('boardPick');
for (const b of data.boards) pick.add(new Option(b.id + ' · ' + b.kind, b.id));
pick.onchange = () => { state.board = pick.value; clearMark(); drawBoard(); };
document.querySelectorAll('[data-tool]').forEach(btn => btn.onclick = () => {
  state.tool = btn.dataset.tool;
  document.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('on', x === btn));
});
$('clear').onclick = () => { clearMark(); paint(); };
$('showIds').onchange = drawBoard;

const stage = $('stage');
function drawBoard() {
  const b = boards[state.board];
  stage.innerHTML = boardSvg(b, [], { showIds: $('showIds').checked, width: b.w, height: b.h })
    + '<svg class="ink" viewBox="0 0 ' + b.w + ' ' + b.h + '" xmlns="http://www.w3.org/2000/svg"><g id="inkLayer"></g></svg>';
  const ink = stage.querySelector('svg.ink');
  ink.addEventListener('pointerdown', down);
  ink.addEventListener('pointermove', move);
  ink.addEventListener('pointerup', up);
  ink.addEventListener('pointercancel', up);
  paint();
}
function toBoard(e) {
  const svg = stage.querySelector('svg.ink');
  const pt = svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  const p = pt.matrixTransform(svg.getScreenCTM().inverse());
  return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, e.pressure && e.pointerType === 'pen' ? Math.round(e.pressure * 100) / 100 : 0.5];
}
function clearMark() { state.strokes = []; state.note = null; state.live = null; }
function down(e) {
  e.preventDefault();
  if (state.tool === 'note') {
    const p = toBoard(e);
    const text = prompt('Note text', 'make this async');
    if (!text) return;
    clearMark();
    const w = Math.max(120, Math.min(200, text.length * 9 + 20));
    state.note = { x: Math.round(p[0]), y: Math.round(p[1]), w, h: text.length * 9 + 20 > 200 ? 62 : 40, text };
    paint();
    return;
  }
  if (state.note || performance.now() - state.lastUp > 1500) clearMark();
  e.target.setPointerCapture(e.pointerId);
  state.live = [toBoard(e)];
  paint();
}
function move(e) {
  if (!state.live) return;
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of evs) state.live.push(toBoard(ev));
  schedule();
}
function up() {
  if (!state.live) return;
  if (state.live.length > 2) state.strokes.push(state.live);
  state.live = null;
  state.lastUp = performance.now();
  paint();
}
let raf = 0;
function schedule() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); }); }

function currentMark() {
  if (state.note) return { note: state.note };
  const strokes = [...state.strokes, ...(state.live && state.live.length > 2 ? [state.live] : [])];
  return strokes.length ? { strokes } : null;
}
function paint() {
  const layer = stage.querySelector('#inkLayer');
  if (!layer) return;
  const m = currentMark();
  layer.innerHTML = m ? markSvg(m) : '';
  renderReadout(m);
}
const label = (b, id) => { const s = b.shapes.find(x => x.id === id); return s ? id + ' "' + s.label + '"' : id; };
function renderReadout(m) {
  const out = $('readout');
  if (!m) { out.innerHTML = '<p class="muted">Draw on the board to see the readout.</p>'; return; }
  const b = boards[state.board];
  const t0 = performance.now();
  const a = analyzeMark(m, b.shapes);
  const r = ruleRead(m, b.shapes);
  const ms = (performance.now() - t0).toFixed(1);
  const cols = ['distance', 'inkInside', 'enclosed', 'sizeRatio', 'crossCenterInside', 'checkCornerInside', 'headDistance', 'tailDistance'].filter(k => a.shapes.some(s => s[k] !== undefined));
  const short = { distance: 'dist', inkInside: 'ink in', enclosed: 'enclosed', sizeRatio: 'size', crossCenterInside: 'X centre in', checkCornerInside: 'check corner in', headDistance: 'head dist', tailDistance: 'tail dist' };
  const fmt = v => v === undefined ? '' : v === true ? 'yes' : v === false ? '' : v;
  out.innerHTML = '<h3>Code-only reading</h3><div class="big"><b>' + esc(r.intent) + '</b> → ' + (r.targets.map(id => esc(label(b, id))).join(' + ') || '<span class="muted">no target</span>') + '</div>'
    + '<h3>Ink</h3><p>gesture: <b>' + esc(a.ink.gesture) + '</b>' + (a.ink.turning !== undefined ? ', turning ' + a.ink.turning + '°' : '') + (a.ink.gapRatio !== undefined ? ', gap ' + a.ink.gapRatio : '') + (a.ink.strokes ? ', ' + a.ink.strokes + ' stroke(s)' : '') + '</p>'
    + '<h3>Shapes near the mark</h3><table><tr><th>shape</th>' + cols.map(c => '<th>' + short[c] + '</th>').join('') + '</tr>'
    + a.shapes.slice(0, 10).map(s => '<tr><td>' + esc(label(b, s.id)) + '</td>' + cols.map(c => '<td>' + fmt(s[c]) + '</td>').join('') + '</tr>').join('') + '</table>'
    + '<p class="muted">Computed in ' + ms + ' ms in this browser. The code-only reader is a baseline: the LLM methods (c) and (d) get these facts and decide themselves.</p>';
}
drawBoard();

// ---------- 2. scores ----------
const M = scores.methods;
const keys = Object.keys(M).sort((a, b) => (M[a].model + M[a].method).localeCompare(M[b].model + M[b].method));
const llmKeys = keys.filter(k => M[k].model !== 'none');
const best = llmKeys.reduce((bk, k) => (!bk || M[k].all.target > M[bk].all.target || (M[k].all.target === M[bk].all.target && M[k].all.both > M[bk].all.both) ? k : bk), null);
if (best) {
  const s = M[best], pass = s.all.target >= 95;
  $('verdict').innerHTML = '<div class="verdict ' + (pass ? 'pass' : 'fail') + '"><b>' + (pass ? 'PASS' : 'FAIL') + '</b> against the 95% target-accuracy bar, on synthetic marks (see Method for what this does and does not prove). Best LLM method: <b>' + esc(s.model + ' · ' + s.name) + '</b>, target ' + s.all.target + '%, intent ' + s.all.intent + '%, both ' + s.all.both + '% on ' + s.all.n + ' marks.</div>';
}
const fmtMs = ms => (ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms >= 1 ? ms + ' ms' : '<1 ms');
const pctCell = v => (v === null || v === undefined ? '-' : v);
let html = '<table class="scores"><tr><th>Model</th><th>Method</th><th>Target %</th><th>Intent %</th><th>Both %</th><th>Target %, without the 7 disputed</th><th>Clean marks, target %</th><th>Ambiguous marks, target %</th><th>$ per mark</th><th>p50 latency</th><th>p90 latency</th></tr>';
for (const k of keys) {
  const s = M[k];
  html += '<tr class="' + (k === best ? 'best' : '') + '"><td>' + esc(s.model) + '</td><td>' + esc(s.name) + '</td><td>' + pctCell(s.all.target) + '</td><td>' + pctCell(s.all.intent) + '</td><td>' + pctCell(s.all.both) + '</td><td>' + pctCell(s.undisputed.target) + '</td><td>' + pctCell(s.clean.target) + ' <span class="muted">(n=' + s.clean.n + ')</span></td><td>' + pctCell(s.ambiguous.target) + ' <span class="muted">(n=' + s.ambiguous.n + ')</span></td><td>' + (s.cost_usd_per_mark ? '$' + s.cost_usd_per_mark.toFixed(4) : '0') + '</td><td>' + fmtMs(s.latency_ms_p50) + '</td><td>' + fmtMs(s.latency_ms_p90) + '</td></tr>';
}
html += '</table>';
const types = Object.keys(M.rules.byType);
for (const [title, f] of [['Target % by mark type', 'target'], ['Intent % by mark type', 'intent']]) {
  html += '<h3>' + title + '</h3><table class="scores"><tr><th>Model</th><th>Method</th>' + types.map(t => '<th>' + t + ' <span class="muted">(' + M.rules.byType[t].n + ')</span></th>').join('') + '</tr>';
  for (const k of keys) {
    if (k === 'rules:holdout') continue;
    html += '<tr><td>' + esc(M[k].model) + '</td><td>' + esc(M[k].name) + '</td>' + types.map(t => '<td>' + pctCell(M[k].byType[t]?.[f]) + '</td>').join('') + '</tr>';
  }
  html += '</table>';
}
$('scoreTables').innerHTML = html;

// ---------- 3. dataset ----------
const models = [...new Set(llmKeys.map(k => M[k].model))];
for (const m of models) $('modelPick').add(new Option(m, m));
for (const t of types) $('typePick').add(new Option(t, t));
const sameSet = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...b].sort());
function renderCards() {
  const model = $('modelPick').value, type = $('typePick').value, onlyMiss = $('onlyMiss').checked;
  const methodKeys = ['a', 'b', 'c', 'd'].map(x => model + ':' + x).filter(k => M[k]).concat(['rules']);
  const rows = data.marks.filter(m => (!type || m.type === type)).filter(m => {
    if (!onlyMiss) return true;
    return methodKeys.some(k => { const r = results[m.id]?.[k]; return !r || !sameSet(r.targets, m.truth.targets) || r.intent !== m.truth.intent; });
  });
  $('count').textContent = rows.length + ' marks';
  $('cards').innerHTML = rows.map(m => {
    const b = boards[m.board];
    const ans = methodKeys.map(k => {
      const r = results[m.id]?.[k];
      if (!r) return '<span>' + k.split(':').pop() + '</span><span class="muted">no result</span>';
      const tOk = sameSet(r.targets, m.truth.targets), iOk = r.intent === m.truth.intent;
      return '<span>' + esc(k === 'rules' ? 'code' : k.split(':').pop()) + '</span><span><span class="' + (tOk ? 'ok' : 'bad') + '">' + esc((r.targets || []).join('+') || '∅') + '</span> · <span class="' + (iOk ? 'ok' : 'bad') + '">' + esc(r.intent || '∅') + '</span></span>';
    }).join('');
    return '<div class="card">' + boardSvg(b, [m], { showIds: true, width: 300, height: 200 })
      + '<div class="hd"><b>' + m.id + '</b><span><span class="tag">' + esc(m.recipe) + '</span> ' + (m.ambiguous ? '<span class="tag amb">ambiguous</span>' : '') + (disputed[m.id] ? ' <span class="tag amb" title="' + esc(disputed[m.id]) + '">disputed label</span>' : '') + '</span></div>'
      + (m.why ? '<div class="muted">' + esc(m.why) + '</div>' : '')
      + '<div class="ans"><span>truth</span><span><b>' + esc(m.truth.targets.join('+')) + ' · ' + esc(m.truth.intent) + '</b></span>' + ans + '</div></div>';
  }).join('');
}
['modelPick', 'typePick', 'onlyMiss'].forEach(id => $(id).onchange = renderCards);
renderCards();

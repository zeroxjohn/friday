// Runs the four reading methods on every dataset mark through the local claude CLI.
// No API key is read or stored: the CLI uses the machine's own Claude login.
// Run: node exp2/run.mjs [model=sonnet] [methods=a,b,c,d] [concurrency=6]
// Raw answers go to exp2/out/raw/<model>/<method>/<markId>.json (resumable).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { analyzeMark } from '../public/exp2/lib/geometry.js';

const MODEL = process.argv[2] || 'sonnet';
const METHODS = (process.argv[3] || 'a,b,c,d').split(',');
const CONC = Number(process.argv[4] || 6);
const CLAUDE = process.env.CLAUDE_BIN || homedir() + '/.local/bin/claude';

const { boards, marks } = JSON.parse(readFileSync('public/exp2/data/dataset.json', 'utf8'));
const byId = Object.fromEntries(boards.map(b => [b.id, b]));

export const SYSTEM = [
  'You read human marks on a whiteboard. The board holds shapes (boxes, UI frames with child elements, code cards, connector lines).',
  'A human added exactly one mark: freehand red ink (one or more strokes) or a pink sticky note.',
  'Decide which shape or shapes the mark targets, and what the human means.',
  'Intents:',
  '- select: the human chooses, approves, keeps, or points at the shape.',
  '- reject: the human removes, drops, or crosses out the shape.',
  '- annotate: the human comments on the shape or asks for a change to it.',
  '- connect: the human links two shapes; the targets are those two shapes.',
  'Targets are shape ids. Usually there is one target. Give more than one only if the mark clearly targets several shapes (connect always has two).',
  'A child element inside a frame is a separate shape from its frame. Connector lines are never targets.',
  'Reply with only JSON, no prose: {"targets":["id"],"intent":"select|reject|annotate|connect"}',
].join('\n');

function sceneJson(board) {
  return board.shapes.map(s => {
    if (s.type === 'connector') return { id: s.id, type: 'connector', from: s.from, to: s.to };
    const o = { id: s.id, type: s.type, label: s.label, x: s.x, y: s.y, w: s.w, h: s.h };
    if (s.parent) o.parent = s.parent;
    if (s.code) o.code = s.code;
    return o;
  });
}
function markJson(m) {
  if (m.note) return { type: 'note', ...m.note };
  return { type: 'ink', strokes: m.strokes.map(st => st.filter((_, i) => i % 2 === 0 || i === st.length - 1).map(p => [Math.round(p[0]), Math.round(p[1])])) };
}

export function buildContent(method, m) {
  const board = byId[m.board];
  const content = [];
  const useJson = method !== 'b', useImg = method === 'b' || method === 'd', useGeo = method === 'c' || method === 'd';
  if (useImg) {
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: readFileSync('exp2/out/png/' + m.id + '.png').toString('base64') } });
  }
  let text = '';
  if (useImg) text += 'The image is the board (1200x800). The red ink or the pink note is the human mark. The small grey tag in the bottom-right corner of each shape is its id.\n';
  if (useJson) text += 'Board shapes (JSON, coordinates in px, origin top-left):\n' + JSON.stringify(sceneJson(board)) + '\n\nThe mark (JSON):\n' + JSON.stringify(markJson(m)) + '\n';
  if (useGeo) text += '\nGeometry facts computed by code for this mark (ink.gesture is a code guess at the gesture; per shape: distance in px from the mark, inkInside = share of ink points inside the shape, sizeRatio = mark bbox area / shape area, enclosed = share of the shape inside a loop, crossCenterInside, checkCornerInside, headDistance / tailDistance for arrows):\n' + JSON.stringify(analyzeMark(m, board.shapes)) + '\n';
  text += '\nWhich shape(s) does the mark target, and what is the intent? Reply with only the JSON.';
  content.push({ type: 'text', text });
  return content;
}

function callClaude(content) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const p = spawn(CLAUDE, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', MODEL,
      '--system-prompt', SYSTEM, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'],
      { stdio: ['pipe', 'pipe', 'pipe'], cwd: '/tmp' });
    let out = '', err = '';
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (err += d));
    p.on('close', code => {
      const wall = Date.now() - t0;
      const result = out.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).find(x => x && x.type === 'result');
      if (!result || result.is_error) return reject(new Error('claude failed (' + code + '): ' + (result?.result || err || out).slice(0, 300)));
      resolve({ wall, result });
    });
    p.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
  });
}

function parseAnswer(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { const j = JSON.parse(m[0]); return { targets: (j.targets || []).map(String), intent: String(j.intent || '') }; } catch { return null; }
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const jobs = [];
  for (const method of METHODS) for (const m of marks.filter(x => !process.env.ONLY || x.id.startsWith(process.env.ONLY))) {
    const f = 'exp2/out/raw/' + MODEL + '/' + method + '/' + m.id + '.json';
    if (!existsSync(f)) jobs.push({ method, m, f });
  }
  console.log(jobs.length, 'calls to make on', MODEL);
  let done = 0, failed = 0;
  async function worker() {
    while (jobs.length) {
      const { method, m, f } = jobs.shift();
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const { wall, result } = await callClaude(buildContent(method, m));
          mkdirSync(f.replace(/\/[^/]+$/, ''), { recursive: true });
          writeFileSync(f, JSON.stringify({
            mark: m.id, method, model: MODEL, answer: parseAnswer(result.result || ''), text: result.result,
            wall_ms: wall, api_ms: result.duration_api_ms, cost_usd: result.total_cost_usd,
            models: Object.keys(result.modelUsage || {}), usage: result.usage && { input: result.usage.input_tokens, cache_write: result.usage.cache_creation_input_tokens, cache_read: result.usage.cache_read_input_tokens, output: result.usage.output_tokens },
          }));
          break;
        } catch (e) {
          if (attempt === 3) { failed++; console.error('FAIL', method, m.id, e.message); }
          else await new Promise(r => setTimeout(r, 2000 * attempt));
        }
      }
      if (++done % 20 === 0) console.log(done, 'done');
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  console.log('finished', done, 'failed', failed);
}

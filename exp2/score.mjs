// Scores every method and writes the data the page shows.
// Run: node exp2/score.mjs  ->  public/exp2/data/results.json, public/exp2/data/scores.json, exp2/out/scores.md
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { ruleRead } from '../public/exp2/lib/geometry.js';

const load = f => JSON.parse(readFileSync(f, 'utf8'));
const data = load('public/exp2/data/dataset.json');
const holdout = existsSync('public/exp2/data/holdout.json') ? load('public/exp2/data/holdout.json') : null;
const audit = existsSync('public/exp2/data/audit.json') ? load('public/exp2/data/audit.json').disputed : {};
const sameSet = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...b].sort());
const METHOD_NAMES = {
  a: 'a. shape JSON only',
  b: 'b. screenshot only',
  c: 'c. shape JSON + geometry facts',
  d: 'd. JSON + geometry + screenshot',
  rules: 'code only (no LLM, rules)',
};

function rulesOn(ds) {
  const byId = Object.fromEntries(ds.boards.map(b => [b.id, b]));
  return ds.marks.map(m => {
    const t0 = performance.now();
    const answer = ruleRead(m, byId[m.board].shapes);
    return { mark: m.id, answer, wall_ms: performance.now() - t0, cost_usd: 0 };
  });
}

const runs = {};
runs['rules'] = rulesOn(data);
if (existsSync('exp2/out/raw')) {
  for (const model of readdirSync('exp2/out/raw')) for (const method of readdirSync('exp2/out/raw/' + model)) {
    runs[model + ':' + method] = data.marks.map(m => {
      const f = 'exp2/out/raw/' + model + '/' + method + '/' + m.id + '.json';
      return existsSync(f) ? load(f) : null;
    }).filter(Boolean);
  }
}

const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);
const quant = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
function summarize(rows, ds) {
  const truth = Object.fromEntries(ds.marks.map(m => [m.id, m]));
  const agg = (filter) => {
    const r = rows.filter(x => filter(truth[x.mark]));
    const t = r.filter(x => sameSet(x.answer?.targets, truth[x.mark].truth.targets)).length;
    const i = r.filter(x => x.answer?.intent === truth[x.mark].truth.intent).length;
    const both = r.filter(x => sameSet(x.answer?.targets, truth[x.mark].truth.targets) && x.answer?.intent === truth[x.mark].truth.intent).length;
    return { n: r.length, target: pct(t, r.length), intent: pct(i, r.length), both: pct(both, r.length) };
  };
  const types = [...new Set(ds.marks.map(m => m.type))].sort();
  return {
    all: agg(() => true),
    clean: agg(m => !m.ambiguous),
    undisputed: agg(m => !audit[m.id] || ds !== data),
    ambiguous: agg(m => m.ambiguous),
    byType: Object.fromEntries(types.map(t => [t, agg(m => m.type === t)])),
    cost_usd_total: Math.round(rows.reduce((s, x) => s + (x.cost_usd || 0), 0) * 10000) / 10000,
    cost_usd_per_mark: rows.length ? Math.round((rows.reduce((s, x) => s + (x.cost_usd || 0), 0) / rows.length) * 100000) / 100000 : null,
    latency_ms_p50: Math.round(quant(rows.map(x => x.wall_ms), 0.5)),
    latency_ms_p90: Math.round(quant(rows.map(x => x.wall_ms), 0.9)),
    api_ms_p50: rows[0]?.api_ms !== undefined ? Math.round(quant(rows.map(x => x.api_ms), 0.5)) : null,
    tokens_in_avg: rows[0]?.usage ? Math.round(rows.reduce((s, x) => s + x.usage.input + x.usage.cache_write + x.usage.cache_read, 0) / rows.length) : null,
    tokens_out_avg: rows[0]?.usage ? Math.round(rows.reduce((s, x) => s + x.usage.output, 0) / rows.length) : null,
    unparsed: rows.filter(x => !x.answer).length,
  };
}

const scores = { generated: new Date().toISOString(), n_marks: data.marks.length, methods: {} };
for (const [key, rows] of Object.entries(runs)) {
  const [model, method] = key.includes(':') ? key.split(':') : ['none', key];
  scores.methods[key] = { model, method, name: METHOD_NAMES[method], ...summarize(rows, data) };
}
if (holdout) scores.methods['rules:holdout'] = { model: 'none', method: 'rules-holdout', name: METHOD_NAMES.rules + ', held-out set (seed 777)', ...summarize(rulesOn(holdout), holdout) };

const results = {};
for (const [key, rows] of Object.entries(runs)) for (const x of rows) {
  (results[x.mark] ||= {})[key] = { targets: x.answer?.targets ?? null, intent: x.answer?.intent ?? null, ms: Math.round(x.wall_ms), usd: x.cost_usd };
}
writeFileSync('public/exp2/data/results.json', JSON.stringify(results));
writeFileSync('public/exp2/data/scores.json', JSON.stringify(scores, null, 1));

const order = Object.keys(scores.methods).sort();
let md = '| Model | Method | Target % | Intent % | Both % | Target % without disputed | Clean target % | Ambiguous target % | $/mark | p50 ms | p90 ms |\n|---|---|---|---|---|---|---|---|---|---|---|\n';
for (const k of order) {
  const s = scores.methods[k];
  md += '| ' + s.model + ' | ' + s.name + ' | ' + s.all.target + ' | ' + s.all.intent + ' | ' + s.all.both + ' | ' + s.undisputed.target + ' (n=' + s.undisputed.n + ') | ' + s.clean.target + ' | ' + s.ambiguous.target + ' | ' + s.cost_usd_per_mark + ' | ' + s.latency_ms_p50 + ' | ' + s.latency_ms_p90 + ' |\n';
}
const types = Object.keys(scores.methods.rules.byType);
md += '\nTarget % by mark type (n per type: ' + types.map(t => t + ' ' + scores.methods.rules.byType[t].n).join(', ') + ')\n\n| Model | Method | ' + types.join(' | ') + ' |\n|---|---|' + types.map(() => '---').join('|') + '|\n';
for (const k of order) {
  const s = scores.methods[k];
  md += '| ' + s.model + ' | ' + s.method + ' | ' + types.map(t => s.byType[t]?.target ?? '-').join(' | ') + ' |\n';
}
md += '\nIntent % by mark type\n\n| Model | Method | ' + types.join(' | ') + ' |\n|---|---|' + types.map(() => '---').join('|') + '|\n';
for (const k of order) {
  const s = scores.methods[k];
  md += '| ' + s.model + ' | ' + s.method + ' | ' + types.map(t => s.byType[t]?.intent ?? '-').join(' | ') + ' |\n';
}
writeFileSync('exp2/out/scores.md', md);
console.log(md);

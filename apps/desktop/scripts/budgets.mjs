// Budgets: every stage of the check has a number, and a stage that goes over its number fails, the same way a failing
// test does. CI runs one stage group per job; a release workflow can run the same command.
//   node scripts/budgets.mjs                    build, size, typecheck, lint, test (what CI runs), then a table
//   node scripts/budgets.mjs build size         only the named stages, in that order
//   node scripts/budgets.mjs test:2/3           one Vitest shard (CI runs the tests in shards); each shard has the test budget
//   node scripts/budgets.mjs zoom startup       local only (Electron, a display and the network): the zoom/pan benchmark
//                                               (scripts/perf-embeds.mjs) and cold start (scripts/perf.mjs)
//   node scripts/budgets.mjs build messy        local only, informational: zoom and pan on a messy board, light and dark
// The numbers are in budgets.json. A stage fails when its command fails or a measured number is over its budget.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const budgets = JSON.parse(readFileSync(join(root, 'budgets.json'), 'utf8'))
const bin = (name) => join(root, 'node_modules/.bin', name)
const rows = []
const check = (stage, what, value, budget, unit) => rows.push({ stage, what, value, budget, unit, ok: value <= budget })
const note = (stage, what, value, unit) => rows.push({ stage, what, value, unit, ok: true }) // shown in the table, never fails

function run(stage, cmd, args, opts = {}) {
  const t0 = performance.now()
  const r = spawnSync(cmd, args, { cwd: root, stdio: opts.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', maxBuffer: 64 << 20 })
  const ms = Math.round(performance.now() - t0)
  if (r.status !== 0) rows.push({ stage, what: [cmd, ...args].map((a) => relative(root, a) || a).join(' ') + ' exited ' + (r.status ?? r.signal), ok: false })
  if (budgets.ms[stage] != null) check(stage, 'time', ms, budgets.ms[stage], 'ms')
  return r.stdout
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

function size() {
  const dir = join(root, 'dist/renderer')
  const html = readFileSync(join(dir, 'index.html'), 'utf8')
  const refs = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map((m) => m[1])
  // cold-entry JS: the entry scripts and every chunk they import statically (an import() loads later, on use)
  const seen = new Set()
  const visit = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    const src = readFileSync(join(dir, file), 'utf8')
    for (const m of src.matchAll(/(?:^|[;\s}])(?:import|export)\s*(?:[\w*{}\s,$]+from\s*)?["']\.\/([^"']+\.js)["']/g)) visit(join(dirname(file), m[1]))
  }
  refs.filter((f) => f.endsWith('.js')).forEach(visit)
  // A built file names other assets by their hashed file names (index-BP1eIHtT.js), and Brotli's result moves by up to
  // 300 B when only those hashes change. So every hash is replaced by a fixed string of the same length before a file
  // is measured: the number follows the code, and a change to one chunk cannot move the size of another.
  const hashed = readdirSync(join(dir, 'assets')).map((f) => /^(.+-)[A-Za-z0-9_-]{8}(\.[a-z0-9]+)$/.exec(f)).filter(Boolean)
  const stable = (file) => {
    let text = readFileSync(join(dir, file), 'latin1')
    for (const [name, head, ext] of hashed) text = text.replaceAll(name, head + '00000000' + ext)
    return brotliCompressSync(Buffer.from(text, 'latin1')).length
  }
  const sum = (files) => files.reduce((s, f) => s + stable(f), 0)
  check('size', 'renderer cold-entry JS (brotli)', sum([...seen]), budgets.bytes.entryJs, 'B')
  check('size', 'renderer first-view CSS (brotli)', sum(refs.filter((f) => f.endsWith('.css'))), budgets.bytes.entryCss, 'B')
  const assets = readdirSync(join(dir, 'assets')).filter((f) => f.endsWith('.js'))
  check('size', 'renderer JS, all chunks (brotli)', sum(assets.map((f) => 'assets/' + f)), budgets.bytes.rendererJs, 'B')
  // main process: everything in dist/ that main loads at start (not the page, the agent host or the MCP shim)
  const own = new Set(['agent-host.mjs', 'board-mcp.mjs'])
  const main = []
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== 'renderer') walk(p) } else if (/\.(mjs|js|cjs)$/.test(f) && !own.has(f)) main.push(p) } }
  walk(join(root, 'dist'))
  check('size', 'main process JS (raw, parsed at start)', main.reduce((s, f) => s + statSync(f).size, 0), budgets.bytes.mainJs, 'B')
  check('size', 'board-mcp shim (raw)', statSync(join(root, 'dist/board-mcp.mjs')).size, budgets.bytes.boardMcp, 'B')
}

function zoom() {
  const out = join(mkdtempSync(join(tmpdir(), 'friday-budgets-')), 'embeds.json')
  run('zoom', process.execPath, [join(root, 'scripts/perf-embeds.mjs'), '--kinds', 'zoom,pan', '--runs', '3', '--out', out], { capture: true })
  const { runs } = JSON.parse(readFileSync(out, 'utf8'))
  for (const kind of ['zoom', 'pan']) {
    check('zoom', kind + ' frame p95 (median of 3)', median(runs.map((r) => r[kind].p95)), budgets.frames[kind + 'P95'], 'ms')
    check('zoom', kind + ' worst frame (median of 3)', median(runs.map((r) => r[kind].max)), budgets.frames[kind + 'Max'], 'ms')
    // Every process on a machine can stop for 40-80 ms at once, and the worst frame goes with it. These two rows say how much
    // of the worst frame was that; neither one is checked (docs/budgets.md).
    note('zoom', kind + ' worst frame outside system stalls', median(runs.map((r) => r[kind].maxApp)), 'ms')
    note('zoom', kind + ' system stalls in 3 runs', runs.reduce((s, r) => s + r[kind].systemStalls, 0), 'n')
  }
}

// Informational: no number here has a budget. Only a run that crashes fails (docs/budgets.md).
function messy() {
  const dir = mkdtempSync(join(tmpdir(), 'friday-budgets-'))
  for (const theme of ['light', 'dark']) {
    const out = join(dir, theme + '.json')
    run('messy', process.execPath, [join(root, 'scripts/perf-embeds.mjs'), '--scene', 'messy', '--theme', theme, '--kinds', 'zoom,pan', '--runs', '3', '--out', out], { capture: true })
    if (!existsSync(out)) return
    const { runs } = JSON.parse(readFileSync(out, 'utf8'))
    for (const kind of ['zoom', 'pan']) {
      const of = (key) => runs.map((r) => r[kind][key])
      const row = (what, value, unit) => note('messy', theme + ' ' + kind + ' ' + what, value, unit)
      row('frame p50', median(of('p50')), 'ms')
      row('frame p95', median(of('p95')), 'ms')
      row('worst frame outside stalls', median(of('maxApp')), 'ms')
      row('system stalls in 3 runs', of('systemStalls').reduce((s, n) => s + n, 0), 'n')
      row('main thread per frame', median(of('mainMsPerFrame')), 'ms')
      row('GPU process CPU per burst', median(of('gpuCpuMs')), 'ms')
    }
    const loads = runs.flatMap((r) => [...r.zoom.load, ...r.pan.load])
    note('messy', theme + ' load average, highest seen', Math.max(...loads), 'n')
  }
}

function startup() {
  // the startup run is a dev page (?perf=1): build it in, which leaves a dist that `size` would not measure as shipped
  run('startup', process.execPath, [join(root, 'scripts/build.mjs'), '--dev-tools'])
  const text = run('startup', process.execPath, [join(root, 'scripts/perf.mjs'), '7'], { capture: true }) ?? ''
  const line = text.split('\n').find((l) => l.startsWith('JSON '))
  if (!line) return rows.push({ stage: 'startup', what: 'scripts/perf.mjs printed no JSON line', ok: false })
  const { starts } = JSON.parse(line.slice(5))
  check('startup', 'first frame from spawn (median of 7)', median(starts.map((s) => s.firstFrame)), budgets.startup.firstFrame, 'ms')
}

const stages = {
  build: () => run('build', process.execPath, [join(root, 'scripts/build.mjs'), '--check']),
  size,
  typecheck: () => run('typecheck', 'bun', ['check', '--no-script', '-p', 'tsconfig.json']),
  lint: () => run('lint', bin('oxlint'), ['-c', '../../.oxlintrc.json', 'src', 'scripts', 'test']),
  test: (shard) => run('test', bin('vitest'), ['run', ...(shard ? ['--shard=' + shard] : [])]),
  zoom,
  messy,
  startup,
}
const names = process.argv.slice(2)
const unknown = names.filter((n) => !stages[n.split(':')[0]])
if (unknown.length) {
  console.error('unknown stage: ' + unknown.join(', ') + ' (stages: ' + Object.keys(stages).join(', ') + ')')
  process.exit(2)
}
for (const name of names.length ? names : ['build', 'size', 'typecheck', 'lint', 'test']) {
  console.log('\n== ' + name)
  const [stage, arg] = name.split(':')
  stages[stage](arg)
}

const fmt = (n, unit) => (unit === 'n' ? String(n) : unit === 'B' ? (n / 1000).toFixed(1) + ' kB' : unit === 'ms' && n >= 1000 ? (n / 1000).toFixed(2) + ' s' : n + ' ' + unit)
console.log('\nstage      result                                        value       budget')
for (const r of rows) console.log(r.stage.padEnd(10), (r.ok ? 'ok   ' : 'OVER ') + r.what.padEnd(40), r.unit ? fmt(r.value, r.unit).padStart(11) + '  ' + (r.budget == null ? '-' : fmt(r.budget, r.unit)).padStart(11) : '')
const failed = rows.filter((r) => !r.ok)
if (failed.length) {
  console.error('\n' + failed.length + ' budget check(s) failed: ' + failed.map((r) => r.stage + ' ' + r.what).join('; '))
  process.exit(1)
}

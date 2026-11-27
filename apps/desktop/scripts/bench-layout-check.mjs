// checkLayout (renderer/boards/seeds/layoutCheck.ts) against the version at a base commit: the same output on seeded
// random boards, and the time each takes.
//   node scripts/bench-layout-check.mjs [--base origin/main] [--sizes 50,100,250,500,1000] [--runs 3] [--seeds 20]
//     [--patch 100,500] [--old-cap 120]
// Each board has frames with titles, boxes with bound labels, free notes, bound arrows (straight, elbow and rounded,
// some with labels), unbound lines, and some crowding, so every rule has something to find. For every size it checks
// --seeds boards for equal output (deep-equal and the same JSON), then times checkLayout, median of --runs. --patch
// times board_apply_patch as FRID-79 did: a patch of 100 puts on a board of that many elements, through BoardTools and
// a real BoardStore, and compares the layout part of its result. An old run slower than --old-cap seconds is not run
// again (its time is then one run). The base's layoutCheck.ts and arrowCheck.ts come from git; everything else is the
// working tree, so a difference can only come from those two files.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d }
const base = arg('base', 'origin/main')
const sizes = arg('sizes', '50,100,250,500,1000').split(',').filter(Boolean).map(Number)
const runs = Number(arg('runs', 3))
const seeds = Number(arg('seeds', 20))
const patchSizes = arg('patch', '100,500').split(',').filter(Boolean).map(Number)
const oldCap = Number(arg('old-cap', 120)) * 1000

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SWAP = ['src/renderer/boards/seeds/layoutCheck.ts', 'src/renderer/boards/seeds/arrowCheck.ts']
const git = (...a) => execFileSync('git', a, { cwd: app, encoding: 'utf8', maxBuffer: 1 << 26 })
const baseSource = new Map(SWAP.map((f) => [resolve(app, f), git('show', base + ':' + git('ls-files', '--full-name', f).trim())]))
const baseSha = git('rev-parse', '--short', base).trim()

// one bundle per side from the same entry; the old one reads the two swapped files from git
const outDir = join(app, 'node_modules/.cache/bench-layout-check')
mkdirSync(outDir, { recursive: true })
const entry = `
export { checkLayout } from './src/renderer/boards/seeds/layoutCheck'
export { normalizeElement } from './src/main/coordinator/elements'
export { BoardStore } from './src/main/boards/store'
export { CoordinatorStore } from './src/main/coordinator/store'
export { BoardTools } from './src/main/coordinator/boardTools'
`
async function bundle(side) {
  const outfile = join(outDir, side + '.mjs')
  const swap = { name: 'base', setup(b) { b.onLoad({ filter: /(layoutCheck|arrowCheck)\.ts$/ }, (a) => (baseSource.has(a.path) ? { contents: baseSource.get(a.path), loader: 'ts' } : undefined)) } }
  await build({
    stdin: { contents: entry, resolveDir: app, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external',
    outfile, logLevel: 'error', plugins: side === 'old' ? [swap] : [],
  })
  return import(pathToFileURL(outfile).href + '?' + Date.now())
}
const OLD = await bundle('old'), NEW = await bundle('new')

// a seeded board
function rng(seed) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const WORDS = ['API', 'Queue', 'Worker', 'Cache', 'Auth service', 'Postgres', 'Billing\nledger', 'Search index', 'Notifications', 'Gateway', 'Scheduler', 'Blob store', 'Rate limiter', 'Feature flags', 'Webhooks', 'Analytics\npipeline']
const TYPES = ['rectangle', 'rectangle', 'rectangle', 'ellipse', 'diamond', 'file', 'image']

function makeBoard(n, seed) {
  const rand = rng(seed)
  const R = (a, b) => a + rand() * (b - a)
  const pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const els = [], boxes = []
  let k = 0
  const id = (p) => p + k++
  const text = (x, y, s, extra = {}) => ({ id: id('t'), type: 'text', x, y, text: s, fontSize: pick([28, 24, 20, 20, 14]), fontFamily: rand() < 0.04 ? 'code' : pick(['hand', 'normal']), textAlign: 'left', groupIds: [], ...extra })
  const perRow = Math.max(2, Math.ceil(Math.sqrt(n / 14)))
  for (let sec = 0; els.length < n; sec++) {
    // a section: a frame with a title, 2 to 6 labelled boxes and arrows between them; some are crowded
    const messy = rand() < 0.35, jit = messy ? 70 : 6
    const fx = (sec % perRow) * 1500, fy = Math.floor(sec / perRow) * 1100
    if (rand() < 0.75) {
      els.push({ id: id('f'), type: 'rectangle', x: fx, y: fy, width: 1300 + R(-40, 40), height: 900 + R(-40, 40), groupIds: [] })
      if (rand() < 0.8) els.push(text(fx + 30 + R(-jit, jit), fy + 24 + R(-jit / 2, jit), 'Section ' + sec, { fontSize: 28 }))
    }
    const mine = []
    const count = 2 + Math.floor(rand() * 5)
    for (let i = 0; i < count; i++) {
      const w = R(160, 260), h = R(80, 140)
      const x = fx + 70 + (i % 3) * 400 + R(-jit, jit), y = fy + 120 + Math.floor(i / 3) * 360 + R(-jit, jit)
      const box = { id: id('b'), type: pick(TYPES), x, y, width: w, height: h, groupIds: rand() < 0.85 ? ['g' + k] : [] }
      els.push(box)
      if (rand() < 0.9) {
        const s = pick(WORDS), fs = pick([20, 20, 24, 28])
        const lh = s.split('\n').length * fs * 1.25
        els.push({ id: id('l'), type: 'text', x: x + 10, y: y + h / 2 - lh / 2, width: w - 20, height: lh, text: s, fontSize: fs, fontFamily: 'normal', textAlign: 'center', containerId: box.id, groupIds: box.groupIds })
      }
      mine.push(box)
    }
    if (rand() < 0.15) els.push({ id: id('b'), type: 'rectangle', x: mine[0].x + R(10, 40), y: mine[0].y + R(10, 30), width: mine[0].width / 3, height: mine[0].height / 3, groupIds: [] })
    boxes.push(...mine)
    const arrows = Math.floor(R(1, mine.length + 2))
    for (let i = 0; i < arrows; i++) {
      const a = pick(mine), b = rand() < 0.75 ? pick(mine) : pick(boxes)
      if (a === b) continue
      const s = [a.x + a.width, a.y + a.height / 2], e = [b.x, b.y + b.height / 2]
      const bends = rand() < 0.45 ? (rand() < 0.5 ? [[(s[0] + e[0]) / 2, s[1]], [(s[0] + e[0]) / 2, e[1]]] : [[e[0] + R(-80, 80), s[1] + R(-120, 120)]]) : []
      els.push({
        id: id('a'), type: 'arrow', x: s[0], y: s[1], points: [s, ...bends, e].map(([x, y]) => [x - s[0], y - s[1]]), rounded: bends.length > 0 && rand() < 0.4,
        startArrowhead: rand() < 0.2 ? 'arrow' : null, endArrowhead: rand() < 0.9 ? 'arrow' : null, groupIds: [],
        ...(rand() < 0.95 ? { startBinding: { elementId: a.id, fixedPoint: [1, 0.5], mode: 'orbit' }, endBinding: { elementId: b.id, fixedPoint: [0, 0.5], mode: 'orbit' } } : {}),
      })
      if (rand() < 0.35) els.push(text((s[0] + e[0]) / 2 + R(-30, 10), (s[1] + e[1]) / 2 - R(10, 50), pick(['calls', 'reads', 'writes', 'emits events', 'polls'])))
    }
    if (rand() < 0.3) els.push({ id: id('n'), type: 'line', x: fx + R(0, 1200), y: fy + R(0, 900), points: [[0, 0], [R(-300, 300), R(-300, 300)]], groupIds: [] })
    if (rand() < 0.4) els.push(text(fx + R(-200, 1400), fy + R(-100, 1000), pick(['Note: retries are idempotent', 'TODO', 'v2', 'owned by payments'])))
  }
  const board = els.slice(0, n)
  const live = new Map(board.map((e) => [e.id, e.type]))
  return board.map((e) => NEW.normalizeElement(e, null, live))
}
const measure = (text, size) => {
  const lines = text.split('\n')
  return { width: Math.ceil(Math.max(...lines.map((l) => l.length)) * size * 0.55), height: Math.ceil(lines.length * size * 1.25) }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const ms = (v) => (v >= 1000 ? (v / 1000).toFixed(2) + ' s' : v.toFixed(v < 10 ? 2 : 1) + ' ms')
const same = (a, b) => isDeepStrictEqual(a, b) && JSON.stringify(a) === JSON.stringify(b)
let failed = 0
const seen = {}
const tally = (vs) => { for (const v of vs) seen[v.rule] = (seen[v.rule] ?? 0) + 1 }
const fail = (what, a, b) => {
  failed++
  console.error('DIFFERENT: ' + what + '\n  old: ' + JSON.stringify(a).slice(0, 600) + '\n  new: ' + JSON.stringify(b).slice(0, 600))
}
async function time(f, cap = Infinity) {
  const times = [], outs = []
  for (let i = 0; i < runs; i++) {
    const t = performance.now()
    outs.push(await f(i))
    times.push(performance.now() - t)
    if (times[0] > cap) break
  }
  return { outs, med: median(times), n: times.length, note: times.length < runs ? ' (1 run)' : '' }
}

console.log(`checkLayout: ${base} (${baseSha}) against the working tree, node ${process.version}, median of ${runs}`)
console.log('| elements | problems | old | new | speedup | boards equal |')
console.log('|---:|---:|---:|---:|---:|---:|')
for (const n of sizes) {
  // equal output on many boards; fewer on large ones, where the old check is slow
  const count = n >= 1000 ? Math.min(seeds, 2) : n >= 500 ? Math.min(seeds, 4) : n >= 250 ? Math.min(seeds, 10) : seeds
  let equal = 0
  for (let s = 1; s < count; s++) {
    const board = makeBoard(n, n * 1000 + s)
    const a = OLD.checkLayout(board, measure), b = NEW.checkLayout(board, measure)
    tally(b)
    if (same(a, b)) equal++
    else fail(`checkLayout n=${n} seed=${s}`, a, b)
  }
  const board = makeBoard(n, n * 1000)
  const o = await time(() => OLD.checkLayout(board, measure), oldCap)
  const w = await time(() => NEW.checkLayout(board, measure))
  tally(w.outs[0])
  if (same(o.outs[0], w.outs[0])) equal++
  else fail(`checkLayout n=${n} timed board`, o.outs[0], w.outs[0])
  console.log(`| ${n} | ${w.outs[0].length} | ${ms(o.med)}${o.note} | ${ms(w.med)} | ${(o.med / w.med).toFixed(0)}x | ${equal}/${count} |`)
}

// odd boards and rules: the check's pruning must not change what these report either
{
  const board = () => makeBoard(120, 99)
  const edit = (f) => { const b = board(); f(b); return b }
  const nth = (b, type, i = 0) => b.filter((e) => e.type === type)[i]
  const cases = {
    'an arrow point is NaN': [edit((b) => { nth(b, 'arrow', 2).points[1] = [NaN, 4] }), undefined],
    'a box is infinitely wide': [edit((b) => { nth(b, 'rectangle', 3).width = Infinity }), undefined],
    'a text x is NaN': [edit((b) => { nth(b, 'text', 5).x = NaN }), undefined],
    'an arrow has one point': [edit((b) => { nth(b, 'arrow', 1).points = [[0, 0]] }), undefined],
    'measure returns NaN': [board(), undefined, () => ({ width: NaN, height: 10 })],
    'every rule 0': [board(), { gap: 0, inset: 0, line: 0, label: 0, clear: 0, cover: 0, heads: 0 }],
    'negative rules': [board(), { gap: -10, inset: -5, line: -3, label: -20, clear: -1, cover: -8, heads: -2 }],
    'label wider than gap': [board(), { gap: 30, inset: 24, line: 6, label: 90, clear: 24, cover: 8, heads: 20 }],
    'wide rules': [board(), { gap: 300, inset: 50, line: 40, label: 200, clear: 150, cover: 60, heads: 100 }],
    'NaN rules': [board(), { gap: NaN, inset: 24, line: 6, label: NaN, clear: NaN, cover: 8, heads: 20 }],
  }
  let equal = 0
  for (const [what, [b, rules, m = measure]] of Object.entries(cases)) {
    const a = OLD.checkLayout(b, m, rules), c = NEW.checkLayout(b, m, rules)
    tally(c)
    if (same(a, c)) equal++
    else fail('checkLayout, ' + what, a, c)
  }
  console.log(`
odd boards and rules: ${equal}/${Object.keys(cases).length} equal`)
}

// board_apply_patch as an agent calls it: a board of n elements, then patches that each put 100 of them again (moved)
if (patchSizes.length) console.log('\nboard_apply_patch with 100 puts (FRID-79)\n| board | old | new | speedup | layout results equal |\n|---:|---:|---:|---:|---:|')
for (const n of patchSizes) {
  const elements = makeBoard(n, 7000 + n)
  const order = rng(n)
  const puts = new Set(elements.map((e) => [order(), e.id]).sort((a, b) => a[0] - b[0]).slice(0, 100).map((p) => p[1]))
  const side = async (M, cap) => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-bench-layout-'))
    const boards = new M.BoardStore(join(dir, 'friday.db'))
    const coord = new M.CoordinatorStore(() => boards.db)
    const b = boards.create({ title: 'Bench', elements })
    const tools = new M.BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
    const ctx = { boardId: b.id, runId: null, toolCallId: null, messageId: null }
    let rev = 1
    const r = await time(async (i) => {
      const put = elements.filter((e) => puts.has(e.id)).map((e) => ({ id: e.id, x: Number(e.x) + i + 1 }))
      const res = JSON.parse((await tools.run('board_apply_patch', { baseRev: rev, put }, ctx)).text)
      rev = res.rev ?? rev
      return res.layout
    }, cap)
    boards.db.close()
    rmSync(dir, { recursive: true, force: true })
    return r
  }
  const o = await side(OLD, oldCap), w = await side(NEW)
  const k = Math.min(o.outs.length, w.outs.length)
  const eq = same(o.outs.slice(0, k), w.outs.slice(0, k)) && o.outs.every((x) => x !== undefined)
  tally(w.outs.flatMap((l) => l?.problems ?? []))
  if (!eq) fail(`board_apply_patch n=${n}`, o.outs, w.outs)
  console.log(`| ${n} | ${ms(o.med)}${o.note} | ${ms(w.med)} | ${(o.med / w.med).toFixed(0)}x | ${eq ? 'yes' : 'NO'} (${k} patches) |`)
}

console.log('\nproblems found per rule, on the boards compared: ' + Object.entries(seen).sort((a, b) => b[1] - a[1]).map(([r, k]) => r + ' ' + k).join(', '))
if (failed) { console.error(`\n${failed} differences`); process.exit(1) }
console.log('\nevery output equal')

// Startup A/B: the build in dist/ against an older dist/ (the compile cache is on before the bundle is parsed, or not).
//   node scripts/perf-boot.mjs [runs] --old <dist dir of the build to compare against>
// To make the old dist: check out the old commit, node scripts/build.mjs, cp -R dist /tmp/old-dist.
// Each variant runs from its own folder (package.json, a copy of its dist/, node_modules linked), with its own TMPDIR, because
// the V8 compile cache lives in <tmpdir>/node-compile-cache: a new TMPDIR is a cold cache. Old and new launches alternate, so
// machine noise hits both. One unmeasured launch of each build first (the OS pages Electron in). Cold: <runs> launches, each with an empty cache. Warm: one priming launch, then <runs> launches.
// Prints median and p95 (ms from process spawn) of 'main loaded', 'app ready', 'window shown' and firstFrame.
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const oldAt = argv.indexOf('--old')
if (oldAt < 0 || !argv[oldAt + 1]) {
  console.error('usage: node scripts/perf-boot.mjs [runs] --old <dist dir>')
  process.exit(2)
}
const oldDist = resolve(argv[oldAt + 1])
const runs = Number(argv.find((a, i) => i !== oldAt && i !== oldAt + 1 && /^\d+$/.test(a))) || 7

const work = await mkdtemp(join(tmpdir(), 'friday-perf-boot-'))
const variants = {}
for (const [name, dist] of [['old', oldDist], ['new', join(root, 'dist')]]) {
  const dir = join(work, name)
  await mkdir(dir)
  await cp(join(root, 'package.json'), join(dir, 'package.json'))
  await cp(dist, join(dir, 'dist'), { recursive: true })
  await symlink(join(root, 'node_modules'), join(dir, 'node_modules'))
  variants[name] = { dir, warmTmp: await mkdtemp(join(work, name + '-tmp-')) }
}

function launch(dir, tmp) {
  return new Promise((resolveRun, reject) => {
    let report
    const t0 = Date.now()
    const child = spawn(electron, ['.'], { cwd: dir, env: { ...process.env, TMPDIR: tmp, FRIDAY_PERF: '1', FRIDAY_PERF_T0: String(t0), FRIDAY_PERF_SCENE: 'startup' } })
    let buf = ''
    child.stdout.on('data', (d) => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (line.startsWith('FRIDAY_PERF ') && !report) report = JSON.parse(line.slice(12))
      }
    })
    const timer = setTimeout(() => { child.kill(); reject(new Error('timeout')) }, 120000)
    child.on('exit', () => {
      clearTimeout(timer)
      if (!report) return reject(new Error('no FRIDAY_PERF report'))
      resolveRun({ mainLoaded: report.marks['main loaded'], appReady: report.marks['app ready'], shown: report.marks['window shown'], firstFrame: report.marks.firstFrame })
    })
  })
}

const pct = (xs, p) => { const a = [...xs].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.ceil(p * a.length) - 1)] }
const rows = { cold: { old: [], new: [] }, warm: { old: [], new: [] } }
try {
  for (const name of ['old', 'new']) await launch(variants[name].dir, await mkdtemp(join(work, name + '-os-')))
  for (let i = 0; i < runs; i++) {
    for (const name of ['old', 'new']) {
      const tmp = await mkdtemp(join(work, name + '-cold-'))
      rows.cold[name].push(await launch(variants[name].dir, tmp))
    }
  }
  for (const name of ['old', 'new']) await launch(variants[name].dir, variants[name].warmTmp)
  for (let i = 0; i < runs; i++) {
    for (const name of ['old', 'new']) rows.warm[name].push(await launch(variants[name].dir, variants[name].warmTmp))
  }
} finally {
  await rm(work, { recursive: true, force: true })
}

const summary = []
for (const phase of ['cold', 'warm']) {
  for (const name of ['old', 'new']) {
    const r = rows[phase][name]
    const row = { phase, build: name, n: r.length }
    for (const k of ['mainLoaded', 'appReady', 'shown', 'firstFrame']) {
      row[k + ' p50'] = pct(r.map((x) => x[k]), 0.5)
      row[k + ' p95'] = pct(r.map((x) => x[k]), 0.95)
    }
    summary.push(row)
  }
}
console.table(summary)
console.log('JSON ' + JSON.stringify({ runs, rows, summary }))

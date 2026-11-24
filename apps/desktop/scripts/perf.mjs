// friday desktop performance harness.
//   node scripts/perf.mjs [runs]
// Cold start: spawn time -> first canvas frame, median of N launches. Memory: all Electron
// processes' working set after 5 s idle. Frame time: a generated 2,000-element board, panned and
// drawn on through real pointer events, measured inside the page (src/renderer/perf.ts).
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const runs = Number(process.argv[2]) || 7

function launch(scene) {
  return new Promise((resolve, reject) => {
    const reports = []
    const t0 = Date.now()
    const child = spawn(electron, ['.'], { cwd: root, env: { ...process.env, FRIDAY_PERF: '1', FRIDAY_PERF_T0: String(t0), FRIDAY_PERF_SCENE: scene } })
    let buf = ''
    child.stdout.on('data', (d) => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        if (line.startsWith('FRIDAY_PERF ')) reports.push(JSON.parse(line.slice(12)))
      }
    })
    const timer = setTimeout(() => { child.kill(); reject(new Error('timeout')) }, 120000)
    child.on('exit', () => { clearTimeout(timer); resolve(reports) })
  })
}

const median = (xs) => { const a = [...xs].sort((p, q) => p - q); return a[Math.floor(a.length / 2)] }
const mb = (kb) => +(kb / 1024).toFixed(1)
const total = (metrics) => metrics.reduce((s, m) => s + m.workingSetKB, 0)

const starts = []
for (let i = 0; i < runs; i++) {
  const [r] = await launch('startup')
  starts.push({ firstFrame: r.marks.firstFrame, shown: r.marks['window shown'], appReady: r.marks['app ready'], mainLoaded: r.marks['main loaded'], memMB: mb(total(r.metrics)), procs: r.metrics.map((m) => m.type + ':' + mb(m.workingSetKB)).join(' ') })
}
console.log('cold start runs (ms from spawn):')
console.table(starts)
console.log('median first frame:', median(starts.map((s) => s.firstFrame)), 'ms')
console.log('median idle memory (empty board):', median(starts.map((s) => s.memMB)), 'MB')

const reports = await launch('2000')
const idle = reports.find((r) => r.phase === 'idle-2k')
const done = reports.find((r) => r.phase === 'done')
console.log('\n2,000-element board, idle memory:', mb(total(idle.metrics)), 'MB', idle.metrics.map((m) => m.type + ':' + mb(m.workingSetKB)).join(' '))
console.log('load:', done.loadMs, 'ms  viewport:', JSON.stringify(done.viewport))
for (const k of ['panAllVisible', 'pan100', 'drawAllVisible', 'draw100']) {
  const r = done[k]
  console.log(k.padEnd(15), 'drawn', String(r.drawn).padStart(5), ' render ms p50', r.render.p50, 'p95', r.render.p95, 'max', r.render.max, ' frame interval ms p50', r.frameInterval.p50, 'p95', r.frameInterval.p95, 'max', r.frameInterval.max)
}
for (const k of ['hoverSelect', 'hoverArrow']) {
  const r = done[k]
  if (r) console.log(k.padEnd(15), 'pointermove handler ms p50', r.p50, 'p95', r.p95, 'max', r.max, ' (n', r.n + ')')
}

const [boards] = await launch('boards')
console.log('\nboards (two 2,000-element boards):')
console.log('create (IPC + SQLite insert) ms', boards.createMs.join(', '))
console.log('open IPC + SQLite read      ms p50', boards.ipcOpen.p50, 'p95', boards.ipcOpen.p95, 'max', boards.ipcOpen.max)
console.log('first open to first frame   ms', boards.openFirst)
console.log('switch to first frame       ms p50', boards.switchToFirstFrame.p50, 'p95', boards.switchToFirstFrame.p95, 'max', boards.switchToFirstFrame.max, ' (n', boards.switchToFirstFrame.n + ')')
console.log('save one changed element    ms', boards.saveOneMs, '  save 2,000 moved elements ms', boards.saveAllMs)
console.log('\nJSON ' + JSON.stringify({ starts, idle2k: { memMB: mb(total(idle.metrics)) }, done, boards }))

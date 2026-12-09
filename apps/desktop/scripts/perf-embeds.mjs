// Zoom and pan frame times on a board with live embeds, against the same board without them.
//   node scripts/build.mjs && node scripts/perf-embeds.mjs [--scene plain|embeds|graph|images|messy] [--theme light|dark] [--size max|WxH]
//     [--kinds zoom,pan,panfast] [--runs n] [--app <dir>] [--trace <file.json>] [--out <file.json>]
// The board is 300 shapes; "embeds" adds two web pages, one YouTube video, a notebook and a graph, all on screen; "graph"
// adds the graph alone (for a build that has no web or notebook elements); "images" drops six 1600 x 1000 photos among the
// shapes (use --theme dark to draw them the way dark mode does). "messy" is its own board (perf-messy-board.mjs). Input is a pinch (ctrl+wheel) and a two-finger
// pan (wheel), in bursts with pauses, as a trackpad sends them. Needs the network (the pages).
// Reports per burst kind: frame interval p50/p95/max (rAF), frames over 25 ms, long animation frames (>50 ms) and their
// style+layout time, React commits per frame, guest capturePage calls and renderer->main IPC messages; also the board frames
// drawn, the app page's main-thread time per drawn frame and the GPU process's CPU time.
// Every process on the machine can stop for 40-80 ms at once (a bare Node process with one 4 ms timer does, about every 11 s
// on the machine this was measured on), and the page's frames stop with it. A timer in this script's own process, which is
// not the app, records when it was not run for STALL ms or more. A frame over 25 ms during one of those is a system stall:
// `max` is still every frame, `maxApp` leaves the system stalls out, and `systemStalls` and `systemMax` count them. --trace also writes
// a Chrome trace (every process, Perfetto format: open it in ui.perfetto.dev) of one zoom and one pan burst. Layout and
// style recalc counts come from each renderer's Performance metrics: the app page, and the guests (web pages) together.
import { _electron as electron } from 'playwright-core'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { crc32, deflateSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadavg, tmpdir } from 'node:os'
import { messyEnv, seedMessyBoard } from './perf-messy-board.mjs'

const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d }
const scene = arg('scene', 'embeds')
const theme = arg('theme', 'light')
const appDir = arg('app', join(dirname(fileURLToPath(import.meta.url)), '..'))
const tracePath = arg('trace', null)
const runs = Number(arg('runs', 1))
const kinds = arg('kinds', 'zoom,pan,panfast').split(',')
const root = await mkdtemp(join(tmpdir(), 'friday-perf-embeds-'))
const messy = scene === 'messy' ? await messyEnv(root) : null
const env = { ...process.env, ...messy?.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile') }
delete env.ELECTRON_RUN_AS_NODE

const PAGES = ['https://en.wikipedia.org/wiki/Neural_network', 'https://developer.mozilla.org/en-US/docs/Web/CSS/transform']
const VIDEO = 'https://www.youtube.com/watch?v=aircAruvnKk'
const GRAPH = {
  title: 'Gradient descent on $L(x)$', x: [-3, 3], y: [-0.5, 5],
  params: [{ name: 'lr', label: '\\eta', min: 0.01, max: 1.1, value: 0.2 }],
  plots: [{ kind: 'function', id: 'L', y: 'x^2/2 + sin(2x)/4 + 0.6', label: 'L(x)' }],
  points: [{ id: 's', x: -2.5, on: 'L', draggable: true, label: 'x_0', color: 'blue' }],
  descents: [{ f: 'x^2/2 + sin(2x)/4 + 0.6', from: 's', rate: 'lr', steps: 12 }],
}

// React commit counter: a devtools hook stub, present before React loads
function hook() {
  // names: every component that rendered; origins: the ones that rendered while their parent component did not (where an update starts)
  // a component rendered in this commit when its props or its hooks are new objects since the last commit (a subtree that
  // bailed out keeps its old fibers, flags and all)
  const s = window.__perfReact = { commits: 0, walk: false, names: {}, origins: {} }
  const seen = new WeakMap()
  const rendered = (f) => {
    const k = seen.has(f) ? f : f.alternate && seen.has(f.alternate) ? f.alternate : f
    const was = seen.get(k)
    seen.set(k, [f.memoizedProps, f.memoizedState])
    return !!was && (was[0] !== f.memoizedProps || was[1] !== f.memoizedState)
  }
  const visit = (f, up) => {
    for (; f; f = f.sibling) {
      let r = up
      if (typeof f.type === 'function') {
        r = rendered(f)
        const n = f.type.displayName || f.type.name || '?'
        if (r) s.names[n] = (s.names[n] || 0) + 1
        if (r && !up) s.origins[n] = (s.origins[n] || 0) + 1
      }
      visit(f.child, r)
    }
  }
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject() { return 1 }, checkDCE() {},
    onCommitFiberRoot(_id, root) { s.commits++; if (s.walk) visit(root.current.child, false) }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {} }
}

const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: appDir, env })
const page = await app.firstWindow()
await app.context().addInitScript('(' + hook.toString() + ')()')
// --size max: the window fills the screen's work area, as most people use it; otherwise 1440x900
const size = arg('size', '1440x900')
await app.evaluate(({ BrowserWindow, screen }, size) => {
  const w = BrowserWindow.getAllWindows()[0]
  w.unmaximize()
  if (size === 'max') w.setBounds(screen.getPrimaryDisplay().workArea)
  else { const [x, y] = size.split('x').map(Number); w.setSize(x, y); w.center() }
  w.setIgnoreMouseEvents(true)
}, size)
await page.reload()
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready(), null, { timeout: 30000 })
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new'))
await page.waitForTimeout(600)

// main: count capturePage on guests and every renderer->main message, by channel
await app.evaluate(({ ipcMain, webContents, app: a }) => {
  const c = globalThis.__perfMain = { capture: 0, ipc: {} }
  const emit = ipcMain.emit.bind(ipcMain)
  ipcMain.emit = (ch, ...rest) => { c.ipc[ch] = (c.ipc[ch] || 0) + 1; return emit(ch, ...rest) }
  const hs = ipcMain._invokeHandlers
  if (hs) for (const [ch, fn] of hs) hs.set(ch, (...x) => { c.ipc[ch] = (c.ipc[ch] || 0) + 1; return fn(...x) })
  const wrap = (wc) => { if (wc.getType() !== 'webview' || wc.__perf) return; wc.__perf = 1; const cp = wc.capturePage.bind(wc); wc.capturePage = (...x) => { c.capture++; return cp(...x) } }
  webContents.getAllWebContents().forEach(wrap)
  a.on('web-contents-created', (_e, wc) => wc.once('did-attach', () => wrap(wc)))
})

// images: six photo-sized PNGs dropped on the empty board, then read in (the importer stores each and makes a render copy)
function photo(w, h, seed) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * (w * 3 + 1) + 1 + x * 3
    raw[i] = (x * 255 / w + seed * 40) % 256; raw[i + 1] = (y * 255 / h + seed * 70) % 256; raw[i + 2] = 128 + 100 * Math.sin((x + y) / 90 + seed)
  }
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]).toString('base64')
}
if (scene === 'images') {
  const files = Array.from({ length: 6 }, (_, i) => photo(1600, 1000, i))
  await page.evaluate(({ files }) => {
    const host = document.querySelector('.canvas-host'), r = host.getBoundingClientRect()
    files.forEach((b64, i) => {
      const bin = atob(b64), b = new Uint8Array(bin.length)
      for (let j = 0; j < bin.length; j++) b[j] = bin.charCodeAt(j)
      const dt = new DataTransfer()
      dt.items.add(new File([b], 'photo-' + i + '.png'))
      const at = { clientX: r.x + 300 + (i % 3) * 420, clientY: r.y + 260 + Math.floor(i / 3) * 300, dataTransfer: dt, bubbles: true, cancelable: true }
      host.dispatchEvent(new DragEvent('dragover', at))
      host.dispatchEvent(new DragEvent('drop', at))
    })
  }, { files })
  await page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.length === 6 && window.__friday.scene.elements.every((e) => e.status === 'saved' && window.__fridayImages.ready(e.fileId)), null, { timeout: 120000 })
}

const nb = scene === 'embeds' ? await page.evaluate(async () => {
  const d = await window.fridayDesktop.notebook.create({ boardId: window.__fridayBoards.activeId() })
  let after = d.cells[0].id
  await window.fridayDesktop.notebook.patch({ notebookId: d.notebookId, patch: { op: 'edit', cellId: after, source: 'import math\nxs = [math.sin(i / 5) for i in range(100)]\nprint(sum(xs))' } })
  for (const src of ['# Notes\nA **markdown** cell with a list:\n- one\n- two', 'def f(x):\n    return x * x + 1\n\n[f(i) for i in range(10)]']) {
    const md = src.startsWith('#')
    const r = await window.fridayDesktop.notebook.patch({ notebookId: d.notebookId, patch: { op: 'add', cell: { cell_type: md ? 'markdown' : 'code', source: src }, after } })
    after = r.cells[r.cells.length - 1].id
  }
  return { notebookId: d.notebookId, path: d.path, title: d.title }
}) : null

let board
if (messy) board = await seedMessyBoard(page, { base: messy.base, photos: Array.from({ length: 6 }, (_, i) => photo(1600, 1000, i)), graph: GRAPH })
// the board: 300 shapes around the embeds, in one insert (one undo step)
else await page.evaluate(({ scene, PAGES, VIDEO, GRAPH, nb }) => {
  const e = window.__friday
  let s = 11
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  const base = (type, x, y, w, h) => ({ id: 'p' + Math.round(rnd() * 1e9), type, x, y, width: w, height: h, angle: 0, seed: Math.round(rnd() * 1e9), version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false })
  const els = []
  const types = ['rectangle', 'ellipse', 'diamond', 'rectangle', 'text', 'arrow']
  for (let i = 0; i < 300; i++) {
    const t = types[i % types.length]
    const x = -800 + (i % 20) * 190 + rnd() * 30, y = -700 + Math.floor(i / 20) * 170 + rnd() * 30
    const el = base(t, x, y, 90 + rnd() * 60, 50 + rnd() * 50)
    if (t === 'text') Object.assign(el, { text: 'Step ' + i + '\nretries: 3', fontSize: 20, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25, width: 130, height: 50 })
    if (t === 'arrow') Object.assign(el, { points: [[0, 0], [el.width, el.height]], startArrowhead: null, endArrowhead: 'arrow' })
    if (t === 'rectangle' && i % 3 === 0) Object.assign(el, { backgroundColor: '#a5d8ff', fillStyle: 'hachure' })
    els.push(el)
  }
  if (scene === 'embeds') {
    els.push({ ...base('web', 0, 0, 800, 640), kind: 'page', url: PAGES[0], title: null })
    els.push({ ...base('web', 860, 0, 800, 640), kind: 'page', url: PAGES[1], title: null })
    els.push({ ...base('web', 0, 700, 640, 400), kind: 'youtube', url: VIDEO, title: null })
    els.push({ ...base('notebook', 700, 700, 560, 420), ...nb })
  }
  if (scene === 'embeds' || scene === 'graph') els.push({ ...base('graph', 1320, 700, 480, 432), spec: GRAPH })
  e.cursorWorld = [830, 560]
  e.insertElements(els)
  e.setSelection([])
  // the embeds fill the view, the shapes go past every edge
  const r = document.querySelector('.canvas-overlay').getBoundingClientRect()
  e.zoomAt(Math.min(r.width / 2000, r.height / 1250))
  e.centerOn(830, 560)
}, { scene, PAGES, VIDEO, GRAPH, nb })
if (theme === 'dark') await page.evaluate(() => window.__friday.setTheme('dark'))
if (scene === 'embeds') {
  await page.waitForFunction(() => document.querySelectorAll('webview').length === 3, null, { timeout: 20000 })
  await page.waitForTimeout(9000)
} else await page.waitForTimeout(2500)

// Input goes through the browser's real input path (CDP Input.dispatchMouseEvent: hit testing over the guests, the
// compositor, then the page), paced like a trackpad (one event per PACE_MS). The page records every frame and, for each
// wheel event, the time from the event to the next frame.
const PACE_MS = 8
const STALL = 16 // ms
// the times this process was not run for STALL ms or more, as [from, to] in epoch ms (what the page's performance.timeOrigin + time is)
const stalls = []
let tick = performance.timeOrigin + performance.now()
setInterval(() => { const n = performance.timeOrigin + performance.now(); if (n - tick >= STALL) stalls.push([tick, n]); tick = n }, 4).unref()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function bursts(kind) {
  const box = await page.evaluate(() => { const r = document.querySelector('.canvas-overlay').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  await page.mouse.move(box.x, box.y)
  await page.evaluate(() => {
    const e = window.__friday
    const rec = window.__perfRec = { drawn: 0, intervals: [], lat: [], loaf: [], longtasks: 0, on: true, v0: { ...e.viewport }, commits0: window.__perfReact?.commits ?? 0, t0: performance.now(), pending: [], slow: [] }
    rec.o1 = new PerformanceObserver((l) => rec.loaf.push(...l.getEntries()))
    rec.o2 = new PerformanceObserver((l) => { rec.longtasks += l.getEntries().length })
    try { rec.o1.observe({ type: 'long-animation-frame' }) } catch {}
    try { rec.o2.observe({ type: 'longtask' }) } catch {}
    rec.wheel = (ev) => rec.pending.push(ev.timeStamp)
    window.addEventListener('wheel', rec.wheel, { capture: true, passive: true })
    rec.offFrame = e.onFrame(() => { rec.drawn++ })
    let last = 0
    const loop = (t) => {
      if (last) { rec.intervals.push(t - last); if (t - last > 25) rec.slow.push([performance.timeOrigin + last, performance.timeOrigin + t]) }
      last = t
      for (const ts of rec.pending) rec.lat.push(t - ts)
      rec.stills = Math.max(rec.stills ?? 0, document.querySelectorAll('.embed[data-still]').length)
      rec.held = Math.max(rec.held ?? 0, document.querySelectorAll('.embed[data-held]').length)
      rec.pending = []
      if (rec.on) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
  const send = async (n, dx, dy) => {
    for (let i = 0; i < n; i++) { const t = Date.now(); await page.mouse.wheel(dx, dy); await sleep(Math.max(0, PACE_MS - (Date.now() - t))) }
  }
  if (kind === 'zoom') {
    await page.keyboard.down('Control')
    for (let rep = 0; rep < 3; rep++) { await send(30, 0, -3); await sleep(350); await send(30, 0, 3); await sleep(350) }
    await page.keyboard.up('Control')
  } else if (kind === 'pan') {
    for (let rep = 0; rep < 3; rep++) { await send(45, 6, 4); await sleep(300); await send(45, -6, -4); await sleep(300) }
  } else if (kind === 'panfast') {
    for (let rep = 0; rep < 2; rep++) { await send(30, 40, 0); await sleep(400); await send(30, -40, 0); await sleep(400) }
  }
  const r = await page.evaluate(async () => {
    const rec = window.__perfRec, e = window.__friday
    const ms = performance.now() - rec.t0
    await new Promise((r) => setTimeout(r, 300))
    rec.on = false
    rec.o1.disconnect(); rec.o2.disconnect(); rec.offFrame()
    window.removeEventListener('wheel', rec.wheel, { capture: true })
    e.viewport = rec.v0; e.invalidate()
    const st = (xs) => { const a = [...xs].sort((p, q) => p - q); const q = (p) => a.length ? +a[Math.min(a.length - 1, Math.floor(p * a.length))].toFixed(1) : null; return { p50: q(0.5), p95: q(0.95), max: q(1) } }
    const long = rec.loaf.filter((l) => l.duration > 50)
    const culprits = {}
    for (const l of long) for (const sc of l.scripts ?? []) { const k = (sc.invoker || '?') + ' ' + (sc.sourceFunctionName || ''); culprits[k] = (culprits[k] || 0) + Math.round(sc.duration) }
    const f = st(rec.intervals), lat = st(rec.lat)
    return {
      slow: rec.slow, maxUnder25: Math.max(0, ...rec.intervals.filter((x) => x <= 25)),
      drawn: rec.drawn, frames: rec.intervals.length, ms: Math.round(ms), p50: f.p50, p95: f.p95, max: f.max, over25: rec.intervals.filter((x) => x > 25).length,
      stillPages: rec.stills, heldPages: rec.held, latP50: lat.p50, latP95: lat.p95, latMax: lat.max, events: rec.lat.length,
      loaf50: long.length, loafMs: Math.round(long.reduce((s, l) => s + l.duration, 0)),
      styleLayoutMs: Math.round(rec.loaf.reduce((s, l) => s + (l.styleAndLayoutStart ? l.startTime + l.duration - l.styleAndLayoutStart : 0), 0)),
      longtasks: rec.longtasks, commitsPerFrame: +(((window.__perfReact?.commits ?? 0) - rec.commits0) / rec.intervals.length).toFixed(2),
      culprits: Object.entries(culprits).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([k, v]) => k + ' ' + v + 'ms').join(' | '),
    }
  })
  // a slow frame is a system stall when this process was not run for STALL ms or more inside it
  const system = r.slow.map(([a, b]) => ({ ms: b - a, system: stalls.some(([from, to]) => Math.min(b, to) - Math.max(a, from) >= STALL) }))
  r.maxApp = +Math.max(r.maxUnder25, ...system.filter((x) => !x.system).map((x) => x.ms)).toFixed(1)
  r.systemStalls = system.filter((x) => x.system).length
  r.systemMax = +Math.max(0, ...system.filter((x) => x.system).map((x) => x.ms)).toFixed(1)
  delete r.slow; delete r.maxUnder25
  return r
}

const cdp = await app.context().newCDPSession(page)
await cdp.send('Performance.enable')
await app.evaluate(({ webContents }) => {
  for (const wc of webContents.getAllWebContents()) {
    if (wc.getType() !== 'webview') continue
    try { wc.debugger.attach('1.3'); void wc.debugger.sendCommand('Performance.enable') } catch {}
  }
})
const KEYS = ['LayoutCount', 'RecalcStyleCount', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration']
const pick = (ms) => Object.fromEntries(ms.filter((m) => KEYS.includes(m.name)).map((m) => [m.name, m.value]))
const metrics = async () => ({
  app: pick((await cdp.send('Performance.getMetrics')).metrics),
  guests: await app.evaluate(async ({ webContents }, KEYS) => {
    const sum = {}
    for (const wc of webContents.getAllWebContents()) {
      if (wc.getType() !== 'webview' || !wc.debugger.isAttached()) continue
      const { metrics } = await wc.debugger.sendCommand('Performance.getMetrics')
      for (const m of metrics) if (KEYS.includes(m.name)) sum[m.name] = (sum[m.name] || 0) + m.value
    }
    return sum
  }, KEYS),
})
const delta = (a, b) => {
  const d = (x, y) => ({ layouts: (y.LayoutCount ?? 0) - (x.LayoutCount ?? 0), styles: (y.RecalcStyleCount ?? 0) - (x.RecalcStyleCount ?? 0),
    layoutMs: Math.round(((y.LayoutDuration ?? 0) - (x.LayoutDuration ?? 0)) * 1000), styleMs: Math.round(((y.RecalcStyleDuration ?? 0) - (x.RecalcStyleDuration ?? 0)) * 1000),
    scriptMs: Math.round(((y.ScriptDuration ?? 0) - (x.ScriptDuration ?? 0)) * 1000), taskMs: Math.round(((y.TaskDuration ?? 0) - (x.TaskDuration ?? 0)) * 1000) })
  return { app: d(a.app, b.app), guests: d(a.guests, b.guests) }
}
const mainCounts = () => app.evaluate(() => { const c = globalThis.__perfMain; const r = { capture: c.capture, ipc: { ...c.ipc } }; c.capture = 0; c.ipc = {}; return r })
// CPU time the GPU process has used since it started, in ms
const gpuCpu = () => app.evaluate(({ app }) => app.getAppMetrics().filter((p) => p.type === 'GPU').reduce((s, p) => s + (p.cpu.cumulativeCPUUsage ?? 0) * 1000, 0))
const results = { scene, board, theme, app: appDir, size, display: await app.evaluate(({ screen }) => { const d = screen.getPrimaryDisplay(); return d.size.width + 'x' + d.size.height + '@' + d.scaleFactor }), runs: [] }
await mainCounts()
for (let run = 0; run < runs; run++) {
  const row = {}
  for (const kind of kinds) {
    const load = loadavg()[0]
    const m0 = await metrics()
    const g0 = await gpuCpu()
    row[kind] = await bursts(kind)
    const g1 = await gpuCpu()
    const md = delta(m0, await metrics())
    row[kind].mainMsPerFrame = +(md.app.taskMs / Math.max(1, row[kind].drawn)).toFixed(1)
    row[kind].gpuCpuMs = Math.round(g1 - g0)
    row[kind].load = [+load.toFixed(2), +loadavg()[0].toFixed(2)]
    row[kind].app = md.app
    row[kind].guests = md.guests
    const m = await mainCounts()
    row[kind].capturePage = m.capture
    row[kind].ipc = Object.values(m.ipc).reduce((s, n) => s + n, 0)
    row[kind].ipcTop = Object.entries(m.ipc).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([k, n]) => k + ':' + n).join(' ')
    await page.waitForTimeout(500)
  }
  results.runs.push(row)
}

// which components render during a pan and a zoom (a separate pass: walking the tree costs time)
await page.evaluate(() => { window.__perfReact.walk = true; window.__perfReact.names = {}; window.__perfReact.origins = {} })
await bursts('pan')
const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 12)
results.rendersPan = await page.evaluate(() => { const r = window.__perfReact; const out = { names: r.names, origins: r.origins }; r.names = {}; r.origins = {}; return out }).then((o) => ({ names: top(o.names), origins: top(o.origins) }))
await bursts('zoom')
results.rendersZoom = await page.evaluate(() => { const r = window.__perfReact; r.walk = false; return { names: r.names, origins: r.origins } }).then((o) => ({ names: top(o.names), origins: top(o.origins) }))

// compositor layers in the app page
try {
  const layers = new Promise((res) => cdp.on('LayerTree.layerTreeDidChange', (p) => p.layers && res(p.layers)))
  await cdp.send('LayerTree.enable')
  await page.evaluate(() => { window.__friday.scrollBy(1, 0) })
  const ls = await Promise.race([layers, new Promise((res) => setTimeout(() => res(null), 3000))])
  results.layers = ls ? { count: ls.length, drawsContent: ls.filter((l) => l.drawsContent).length, mb: +(ls.reduce((s, l) => s + (l.drawsContent ? l.width * l.height * 4 : 0), 0) / 1e6).toFixed(1) } : null
  await cdp.send('LayerTree.disable')
} catch (err) { results.layers = 'n/a: ' + err.message }

if (tracePath) {
  results.traces = []
  for (const kind of kinds.filter((k) => k !== 'panfast')) {
    const file = tracePath.replace(/(\.\w+)?$/, '-' + kind + '$1')
    await app.evaluate(({ contentTracing }) => contentTracing.startRecording({ included_categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'blink', 'cc', 'viz', 'gpu', 'benchmark', 'input', 'latencyInfo'] }))
    await bursts(kind)
    await app.evaluate(({ contentTracing }, p) => contentTracing.stopRecording(p), file)
    results.traces.push(file)
  }
}

await app.close()
messy?.close()
console.log(JSON.stringify(results, null, 1))
const out = arg('out', null)
if (out) await writeFile(out, JSON.stringify(results, null, 1))

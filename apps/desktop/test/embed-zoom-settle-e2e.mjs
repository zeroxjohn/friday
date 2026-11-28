// A live view never jumps when a zoom settles (John, 2026-11-28: "can you see the tweaking"). While the board zooms, each
// view is its last render CSS-scaled by k = zoom / rz; SETTLE_MS after the zoom stops, React renders it again at the new
// zoom (rz) and the transform's scale goes back to 1. The two must land in the same painted frame: when the new render
// was painted before its transform was written, the notebook card showed for a frame or more at k times its size (about
// 1.9x after a pinch from 21% to 40%), then snapped back.
//
// The probe samples every frame at the point the browser is about to paint it (a ResizeObserver callback runs after the
// frame's rAF callbacks and layout, before paint) and compares the notebook card's box with its view's box: they are the
// same box, so any ratio other than 1 is a painted jump. Pinches with real ctrl+wheel input, in and out, across John's
// zooms (21% <-> 40%) and across the card's live/static line (30% <-> 70%). No kernel: the notebook service is stubbed.
// node scripts/build.mjs && node test/embed-zoom-settle-e2e.mjs
// SETTLE_FRAMES=<dir> also saves the composited frames (CDP screencast) for a before/after crop.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-zoom-settle-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const framesDir = process.env.SETTLE_FRAMES

const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
await app.evaluate(({ ipcMain }, dir) => {
  const cells = Array.from({ length: 6 }, (_, i) => ({
    id: 'c' + i, cell_type: 'code', execution_count: i + 1, metadata: {},
    source: '# step ' + i + ': build the bigram counts\nwords = open("names.txt", "r").read().splitlines()\nchars = sorted(list(set("".join(words))))',
    outputs: [{ output_type: 'stream', name: 'stdout', text: 'output of cell ' + i }],
  }))
  const make = (boardId, id) => ({ notebookId: id, boardId, title: 'Self-practice (Makemore Part 1)', path: dir + '/' + id + '.ipynb', rev: 1, cells })
  const docs = new Map()
  ipcMain.removeHandler('friday:notebook:create')
  ipcMain.removeHandler('friday:notebook:open')
  ipcMain.handle('friday:notebook:create', (_e, a) => { const d = make(a.boardId, 'nb' + Date.now().toString(36)); docs.set(d.notebookId, d); return d })
  ipcMain.handle('friday:notebook:open', (_e, a) => { const id = typeof a === 'string' ? a : a.notebookId; return docs.get(id) ?? make('', id) })
}, profile)
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const ed = (fn, arg) => page.evaluate(fn, arg)
const r3 = (v) => Math.round(v * 1000) / 1000

try {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
  await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
  await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
  await page.mouse.move(10, 10)
  await page.keyboard.press('n')
  await page.mouse.click(300, 200)
  await page.waitForSelector('.nb-card .nb-out-text', { timeout: 15_000 })
  await ed(() => { const f = window.__friday; f.focusEmbed(null); f.setSelection([]) })
  await page.keyboard.press('Escape')

  // the card in the middle of the view at a zoom, settled
  const at = async (zoom) => {
    await ed((zoom) => {
      const f = window.__friday, e = f.scene.elements.find((x) => x.type === 'notebook'), { w, h } = f.viewSize()
      f.load(f.scene.elements, { zoom, scrollX: w / 2 / zoom - (e.x + e.width / 2), scrollY: h / 2 / zoom - (e.y + e.height / 2) })
    }, zoom)
    await page.waitForTimeout(600)
  }
  // one pinch, as a trackpad sends it: ctrl+wheel steps a frame apart, about the middle of the view
  const pinch = async (from, to) => {
    const { w, h } = await ed(() => window.__friday.viewSize())
    await page.mouse.move(w / 2 + 40, h / 2 + 40)
    const steps = 18, total = -Math.log(to / from) / 0.01
    await page.keyboard.down('Control')
    for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, total / steps); await page.waitForTimeout(16) }
    await page.keyboard.up('Control')
  }

  // every painted frame: the card's box against its view's box (the same box, so the ratio is 1 when nothing jumps)
  await ed(() => {
    const s = { on: true, samples: [], tasks: [] }
    const tick = document.createElement('div')
    tick.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none'
    document.body.append(tick)
    const f = window.__friday, id = f.scene.elements.find((x) => x.type === 'notebook').id
    const ro = new ResizeObserver(() => {
      const node = document.querySelector('.embed[data-embed="' + id + '"]'), card = node?.querySelector('.nb-card')
      if (!card) return
      const n = node.getBoundingClientRect(), c = card.getBoundingClientRect()
      s.samples.push({ t: performance.timeOrigin + performance.now(), z: f.viewport.zoom, ratio: c.width / n.width, dx: c.left - n.left, dy: c.top - n.top, dw: c.width - n.width })
    })
    ro.observe(tick)
    // and the DOM as each task leaves it (a MutationObserver runs at the end of the task that changed it): a task that
    // ends with the card and its view apart lets the browser paint them apart, whether or not this run caught that frame
    const mo = new MutationObserver(() => {
      const node = document.querySelector('.embed[data-embed="' + id + '"]'), card = node?.querySelector('.nb-card')
      if (!card) return
      const n = node.getBoundingClientRect(), c = card.getBoundingClientRect()
      s.tasks.push({ ratio: c.width / n.width })
    })
    mo.observe(document.querySelector('.board-embeds'), { subtree: true, attributes: true, attributeFilter: ['style'], childList: true })
    let i = 0
    const frame = () => { if (!s.on) return; tick.style.width = (1 + (++i % 2)) + 'px'; requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
    s.stop = () => { s.on = false; ro.disconnect(); mo.disconnect(); tick.remove() }
    window.__settleProbe = s
  })

  let cdp = null
  const shots = []
  if (framesDir) {
    await mkdir(framesDir, { recursive: true })
    cdp = await page.context().newCDPSession(page)
    cdp.on('Page.screencastFrame', (f) => { shots.push({ t: f.metadata.timestamp, data: f.data }); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}) })
    await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  }

  const ranges = [[0.21, 0.4], [0.3, 0.7]]
  const rounds = Number(process.env.ROUNDS || 4)
  const per = [], jumps = []
  for (const [a, b] of ranges) {
    await at(a)
    for (let r = 0; r < rounds; r++) {
      for (const [from, to] of [[a, b], [b, a]]) {
        const [n0, m0] = await ed(() => [window.__settleProbe.samples.length, window.__settleProbe.tasks.length])
        await pinch(from, to)
        await page.waitForTimeout(600)
        const [s, tasks] = await ed(([n0, m0]) => [window.__settleProbe.samples.slice(n0), window.__settleProbe.tasks.slice(m0)], [n0, m0])
        const apart = tasks.filter((x) => Math.abs(x.ratio - 1) > 0.01).length
        for (const x of s) if (Math.abs(x.ratio - 1) > 0.01) jumps.push(x.t)
        const bad = s.filter((x) => Math.abs(x.ratio - 1) > 0.01 || Math.abs(x.dx) > 1 || Math.abs(x.dy) > 1)
        const worst = s.reduce((m, x) => (Math.abs(x.ratio - 1) > Math.abs(m.ratio - 1) ? x : m), { ratio: 1, dw: 0 })
        per.push({ from, to, frames: s.length, jumped: bad.length, worstRatio: r3(worst.ratio), worstPx: Math.round(worst.dw), tasks: tasks.length, apart })
      }
    }
  }
  await ed(() => window.__settleProbe.stop())
  if (cdp) {
    await cdp.send('Page.stopScreencast')
    for (const [i, s] of shots.entries()) await writeFile(join(framesDir, 'f' + String(i).padStart(4, '0') + '-' + s.t.toFixed(3) + '.png'), Buffer.from(s.data, 'base64'))
    console.log('saved ' + shots.length + ' frames to ' + framesDir + '; jumps painted at ' + jumps.map((t) => (t / 1000).toFixed(3)).join(', '))
  }
  for (const p of per) console.log('  pinch ' + p.from + ' -> ' + p.to + ': ' + p.frames + ' frames, ' + p.jumped + ' jumped, worst card/view ' + p.worstRatio + ' (' + p.worstPx + ' px); ' + p.apart + ' of ' + p.tasks + ' tasks left them apart')
  const jumped = per.reduce((n, p) => n + p.jumped, 0), frames = per.reduce((n, p) => n + p.frames, 0)
  const worst = per.reduce((m, p) => Math.max(m, Math.abs(p.worstRatio - 1)), 0)
  check('every painted frame of ' + per.length + ' pinches shows the notebook at its view\'s size (no jump when the zoom settles)', jumped === 0 && frames > per.length * 20,
    jumped + ' of ' + frames + ' frames jumped; worst card/view ratio off by ' + r3(worst))
  const apart = per.reduce((n, p) => n + p.apart, 0), tasks = per.reduce((n, p) => n + p.tasks, 0)
  check('no task leaves the notebook and its view apart, so no frame can paint them apart', apart === 0 && tasks > per.length, apart + ' of ' + tasks + ' tasks')
  check('no page errors', !errors.length, errors.join(' | '))
} catch (e) { check('no exception', false, e.stack) }
await app.close()
const failed = results.filter((r) => !r.ok).length
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed')
process.exit(failed ? 1 : 0)

// Focused check of the minimap's sharpness and the new-work marks. node test/minimap-new-work-e2e.mjs <shots-dir>
// FRIDAY_E2E_DPR=2 forces Retina.
// - The minimap's canvases are its CSS size x devicePixelRatio, also when it mounted collapsed (scale(0.5)) and was opened.
// - An agent run's writes off screen get a mark on the minimap and a "New: <title>" chip at the canvas edge; the chip
//   flies there, the mark fades once seen, a press on a mark flies too, and × dismisses.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-minimap-new-work-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const tag = dpr ? '-dpr' + dpr : ''
const profile = await mkdtemp(join(tmpdir(), 'friday-minimap-new-work-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []
const app = await electron.launch({
  args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
  env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile },
})
let page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
const ready = async () => {
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready() && window.__fridayMinimap)
  if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
  await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
}
await ready()
const ed = (fn, arg) => page.evaluate(fn, arg)
const wait = (ms = 250) => page.waitForTimeout(ms)
const send = (ch, e) => app.evaluate(({ BrowserWindow }, [ch, e]) => BrowserWindow.getAllWindows()[0].webContents.send(ch, e), [ch, e])
const store = () => ed(() => {
  const s = document.querySelector('.minimap-scene'), v = document.querySelector('.minimap-view'), host = document.querySelector('.minimap')
  return { dpr: devicePixelRatio, cssW: host.clientWidth, cssH: host.clientHeight, scene: [s.width, s.height], view: [v.width, v.height], seen: host.getBoundingClientRect().width }
})
const sharp = (s) => s.scene[0] === Math.round(s.cssW * s.dpr) && s.scene[1] === Math.round(s.cssH * s.dpr) && s.view[0] === s.scene[0] && s.view[1] === s.scene[1]

// ---------- sharpness: backing store = CSS size x DPR, open at mount, and mounted collapsed then opened ----------
let s = await store()
check('open at mount: the backing store is the CSS size x DPR', sharp(s), JSON.stringify(s))
await ed(() => document.querySelector('.minimap-collapse').click()); await wait(400)
await page.reload(); await ready(); await wait(400)
s = await store()
check('mounted collapsed: getBoundingClientRect reads the scale(0.5) size (the old measure)', Math.abs(s.seen - s.cssW / 2) < 1, JSON.stringify(s))
await ed(() => document.querySelector('.minimap-open').click()); await wait(400)
s = await store()
check('mounted collapsed, then opened: the backing store is still the CSS size x DPR', sharp(s), JSON.stringify(s))

// ---------- new work ----------
const rect = (o) => ({ id: 'r', type: 'rectangle', x: 0, y: 0, width: 240, height: 140, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: '#ffc9c9',
  fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false, ...o })
await ed((els) => { window.__friday.load(els) }, [rect({ id: 'home' }), rect({ id: 'old-far', x: 2600, y: 1500, backgroundColor: '#d0ebff' })])
await ed(() => window.__friday.centerOn(120, 70)); await wait(300)
await ed(() => window.__fridayBoards.flush())
const boardId = await ed(() => window.__fridayBoards.activeId())
const now = Date.now()
const S = { id: 'sess-nw', boardId, provider: 'claude', model: null, permissionMode: 'ask', status: 'idle', nativeRef: null, error: null, createdAt: now, updatedAt: now }
const run = (id, title) => ({ id, sessionId: S.id, parentRunId: null, ordinal: 1, kind: 'turn', title, status: 'completed', providerRef: null, baseRev: 0, endRev: 5, createdAt: now, startedAt: now, endedAt: now, model: null, usage: null, error: null, cardId: null, worktreeId: null, baseSha: null, endSha: null })
await send('friday:coordinator:event', { type: 'session', boardId, session: S })
await send('friday:coordinator:event', { type: 'run', boardId, run: run('turn-a', 'Add a cache layer'), usage: null })
await send('friday:coordinator:event', { type: 'run', boardId, run: run('turn-b', 'Sketch the retry flow'), usage: null })
await wait(200)
const put = (el, z) => ({ id: el.id, z, el })
await send('friday:boards:external', { boardId, rev: 1e6, put: [put(rect({ id: 'cache', x: 2600, y: 1300, backgroundColor: '#b2f2bb' }), 'zz1'), put(rect({ id: 'cache2', x: 2900, y: 1300 }), 'zz2')], del: [], runId: 'turn-a', label: 'Added 2 shapes' })
await send('friday:boards:external', { boardId, rev: 1e6 + 1, put: [put(rect({ id: 'retry', x: -2200, y: -300, backgroundColor: '#ffec99' }), 'zz3')], del: [], runId: 'turn-b', label: 'Added a shape' })
await wait(500)
const state = () => ed(() => {
  const w = window.__fridayNewWork, m = window.__fridayMinimap
  const chips = [...document.querySelectorAll('.nw-chip-pos')].map((el) => {
    const r = el.querySelector('.nw-chip').getBoundingClientRect()
    return { run: el.dataset.run, shown: el.hasAttribute('data-shown'), text: el.querySelector('.nw-chip-label').textContent, x: r.x, y: r.y, w: r.width, h: r.height }
  })
  return { marks: w.marks.map((x) => ({ run: x.runId, ids: x.ids, fading: x.fadeAt !== null })), drawn: m.marks.map((x) => ({ run: x.runId, b: x.b })), chips, host: document.querySelector('.canvas-host').getBoundingClientRect().toJSON() }
})
let st = await state()
check('each run gets its own mark, with the ids it wrote', st.marks.length === 2 && st.marks[0].ids.join() === 'cache,cache2' && st.marks[1].ids.join() === 'retry', JSON.stringify(st.marks))
check('both marks are drawn on the minimap', st.drawn.length === 2, JSON.stringify(st.drawn))
// a blue-ish pixel inside the first mark on the view canvas
const markPx = await ed(() => {
  const m = window.__fridayMinimap, c = document.querySelector('.minimap-view'), d = devicePixelRatio, b = m.marks[0].b
  const p = c.getContext('2d').getImageData(Math.round((b.minX + b.maxX) / 2 * d), Math.round((b.minY + b.maxY) / 2 * d), 1, 1).data
  return [...p]
})
check('the mark is painted in the accent', markPx[3] > 20 && markPx[2] > markPx[0], JSON.stringify(markPx))
const a = st.chips.find((c) => c.run === 'turn-a'), b = st.chips.find((c) => c.run === 'turn-b')
check('off screen: a "New: <title>" chip per run', a?.shown && b?.shown && a.text === 'New: Add a cache layer' && b.text === 'New: Sketch the retry flow', JSON.stringify(st.chips))
check('each chip sits at the edge on the side of its work (right/below vs left)', a.x + a.w > st.host.width - 40 && b.x < 40, JSON.stringify({ a, b, w: st.host.width }))
check('the chips stay inside the canvas', st.chips.every((c) => c.x >= 0 && c.y >= 0 && c.x + c.w <= st.host.width && c.y + c.h <= st.host.height))
const mm = await ed(() => document.querySelector('.minimap').getBoundingClientRect().toJSON())
check('a chip never covers the minimap', st.chips.every((c) => c.x + c.w <= mm.x || c.x >= mm.right || c.y + c.h <= mm.y || c.y >= mm.bottom), JSON.stringify({ mm, a }))
await ed(() => document.activeElement?.blur())
await ed(() => window.__friday.setTheme('light')); await wait(400)
await page.screenshot({ path: join(out, 'new-work-light' + tag + '.png') })
await ed(() => window.__friday.setTheme('dark')); await wait(400)
await page.screenshot({ path: join(out, 'new-work-dark' + tag + '.png') })
await ed(() => window.__friday.setTheme('light')); await wait(200)
const zoom0 = await ed(() => window.__friday.viewport.zoom)

// the chip flies there; seen for a moment, the mark fades and the chip goes
await ed(() => document.querySelector('.nw-chip-pos[data-run="turn-a"] .nw-chip-go').click())
await wait(1200)
const centre = await ed(() => { const e = window.__friday, { w, h } = e.viewSize(), v = e.viewport; return { cx: w / 2 / v.zoom - v.scrollX, cy: h / 2 / v.zoom - v.scrollY, zoom: v.zoom } })
check('the chip flies the camera to the work, at the same zoom', Math.abs(centre.cx - 2870) < 2 && Math.abs(centre.cy - 1370) < 2 && Math.abs(centre.zoom - zoom0) < 1e-6, JSON.stringify(centre))
st = await state()
check('on arrival its chip hides', !st.chips.find((c) => c.run === 'turn-a')?.shown, JSON.stringify(st.chips))
await page.screenshot({ path: join(out, 'new-work-arrived' + tag + '.png') })
await wait(1800)
st = await state()
check('once seen for a moment, its mark fades and goes; the other run keeps its own', st.marks.length === 1 && st.marks[0].run === 'turn-b' && st.drawn.length === 1, JSON.stringify(st.marks))

// a press on the remaining minimap mark flies there too
const mk = st.drawn[0].b, panel = await ed(() => document.querySelector('.minimap-view').getBoundingClientRect().toJSON())
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(false))
await page.mouse.click(panel.x + (mk.minX + mk.maxX) / 2, panel.y + (mk.minY + mk.maxY) / 2)
await wait(1200)
const c2 = await ed(() => { const e = window.__friday, { w, h } = e.viewSize(), v = e.viewport; return { cx: w / 2 / v.zoom - v.scrollX, cy: h / 2 / v.zoom - v.scrollY } })
check('a press on a minimap mark flies to its work', Math.abs(c2.cx - (-2080)) < 2 && Math.abs(c2.cy - (-230)) < 2, JSON.stringify(c2))

// dismiss: a fresh run off screen, then ×
await ed(() => window.__friday.centerOn(120, 70)); await wait(300)
await send('friday:boards:external', { boardId, rev: 1e6 + 2, put: [put(rect({ id: 'later', x: 0, y: 2400 }), 'zz4')], del: [], runId: 'turn-c', label: 'Added a shape' })
await wait(400)
st = await state()
check('a run with no title still gets a chip', st.chips.find((c) => c.run === 'turn-c')?.text === 'New: Agent run', JSON.stringify(st.chips))
await ed(() => document.querySelector('.nw-chip-pos[data-run="turn-c"] .nw-chip-x').click())
await wait(700)
st = await state()
check('× dismisses the mark and its chip, and the view stays', !st.marks.some((m) => m.run === 'turn-c') && !st.chips.some((c) => c.run === 'turn-c'), JSON.stringify(st))

// frame cost while panning with marks: drawn on the existing view canvas, cache rebuilds stay throttled
const perf = await ed(async () => {
  const e = window.__friday, m = window.__fridayMinimap
  window.__fridayNewWork.add('turn-p', 'Perf', ['home'])
  const b0 = m.builds, t0 = m.drawTimes.length
  for (let i = 0; i < 120; i++) { e.centerOn(120 + i * 20, 70); await new Promise((r) => requestAnimationFrame(r)) }
  const d = m.drawTimes.slice(t0).sort((a, b) => a - b)
  return { builds: m.builds - b0, p95: d[Math.floor(d.length * 0.95)], n: d.length }
})
check('panning with a mark: no cache rebuilds, draw p95 under 2 ms', perf.builds === 0 && perf.p95 < 2, JSON.stringify(perf))
check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

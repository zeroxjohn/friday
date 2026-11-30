// End-to-end check of the graph element: a real board object drawn live with Mafs. It is created, moved and resized like
// a shape; a double-click focuses it, and then a drag pans the graph, not the board; a slider value is saved in
// friday.db and survives a restart; undo takes a slider move back. Light and dark screenshots.
// node test/graph-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces Retina.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-graph-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const profile = await mkdtemp(join(tmpdir(), 'friday-graph-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

let app, page
async function launch() {
  app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
  await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
}
async function quit() {
  await app.evaluate(({ app }) => app.quit())
  await app.waitForEvent('close').catch(() => {})
}
const ed = (fn, arg) => page.evaluate(fn, arg)
const wait = (ms = 120) => page.waitForTimeout(ms)
const box = (sel) => ed((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height } }, sel)
const el = (id) => ed((id) => { const e = window.__friday.scene.get(id); return e && { x: e.x, y: e.y, width: e.width, height: e.height, state: e.state ?? null } }, id)
const near = (a, b, d = 1.5) => Math.abs(a - b) <= d
const drag = async (x0, y0, x1, y1) => { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 8 }); await page.mouse.up(); await wait() }

const SPEC = {
  title: 'Gradient descent on $L(x)$', x: [-3, 3], y: [-0.5, 5],
  params: [{ name: 'lr', label: '\\eta', min: 0.01, max: 1.1, value: 0.2 }],
  plots: [{ kind: 'function', id: 'L', y: 'x^2/2 + sin(2x)/4 + 0.6', label: 'L(x)' }],
  points: [{ id: 's', x: -2.5, on: 'L', draggable: true, label: 'x_0', color: 'blue' }],
  descents: [{ f: 'x^2/2 + sin(2x)/4 + 0.6', from: 's', rate: 'lr', steps: 12 }],
}

await launch()
await page.keyboard.press(M + '+n')
await wait(300)
const board = await ed(() => window.__fridayBoards.activeId())

// ---------- create: a graph is a board element, drawn live over the canvas ----------
// it lands where the pointer last was (a paste's rule): the middle of the canvas, clear of the panels
await page.mouse.move(820, 470)
await ed((spec) => {
  const e = window.__friday
  e.insertElements([{ id: 'tmp', type: 'graph', x: 0, y: 0, width: 480, height: 432, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false, spec }])
}, SPEC)
await wait(400)
const id = await ed(() => window.__friday.scene.elements.find((e) => e.type === 'graph').id)
check('the graph is on the board and selected', (await ed(() => window.__friday.getUI().selectionTypes.join())) === 'graph')
check('it is drawn with Mafs, with its KaTeX title and a slider', !!(await box('[data-embed="' + id + '"] .MafsView')) && !!(await box('[data-embed="' + id + '"] .graph-title .katex')) && !!(await box('[data-embed="' + id + '"] input[type=range]')))
const minimapInk = await ed(() => { const c = document.querySelector('.minimap-scene'); if (!c) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++; return n })
check('the minimap draws it', minimapInk > 50, String(minimapInk))
await page.screenshot({ path: join(out, 'graph-light.png') })

// ---------- move and resize, as a shape ----------
let card = await box('[data-embed="' + id + '"]')
const before = await el(id)
const z0 = await ed(() => window.__friday.viewport.zoom)
await drag(card.x + card.w / 2, card.y + 120, card.x + card.w / 2 + 80, card.y + 160)
const moved = await el(id)
check('a drag on the unfocused graph moves it (the board takes the pointer)', near(moved.x - before.x, 80 / z0, 2) && near(moved.y - before.y, 40 / z0, 2), JSON.stringify([before, moved]))
card = await box('[data-embed="' + id + '"]')
check('the live view follows the element', near(card.x, (await ed((i) => { const e = window.__friday.scene.get(i); return window.__friday.worldToScreen(e.x, e.y)[0] }, id)), 1.5))
const zoom = await ed(() => window.__friday.viewport.zoom)
await drag(card.x + card.w + 4, card.y + card.h + 4, card.x + card.w + 4 + 120, card.y + card.h + 4 + 60)
await wait(300)
const resized = await el(id)
card = await box('[data-embed="' + id + '"]')
check('the se handle resizes it', resized.width > before.width + 60 && resized.height > before.height + 30, JSON.stringify(resized))
check('the live view takes the new size', near(card.w, resized.width * zoom, 2) && near(card.h, resized.height * zoom, 2), JSON.stringify(card))

// ---------- focus: the graph takes the pointer; a drag pans the graph, not the board ----------
const plot = await box('[data-embed="' + id + '"] .MafsView')
await page.mouse.dblclick(plot.x + plot.w * 0.7, plot.y + plot.h * 0.3)
await wait(200)
check('a double-click focuses it', (await ed(() => window.__friday.getUI().focusedEmbed)) === id)
const vb0 = await ed((i) => document.querySelector('[data-embed="' + i + '"] .graph-plot svg').getAttribute('viewBox'), id)
const vp0 = await ed(() => ({ ...window.__friday.viewport }))
const at0 = await el(id)
await drag(plot.x + plot.w * 0.7, plot.y + plot.h * 0.3, plot.x + plot.w * 0.7 + 90, plot.y + plot.h * 0.3 + 40)
const vb1 = await ed((i) => document.querySelector('[data-embed="' + i + '"] .graph-plot svg').getAttribute('viewBox'), id)
const vp1 = await ed(() => ({ ...window.__friday.viewport }))
const at1 = await el(id)
check('a drag in the focused plot pans the graph', vb0 !== vb1, vb0 + ' -> ' + vb1)
check('… and neither pans the board nor moves the element', vp0.scrollX === vp1.scrollX && vp0.scrollY === vp1.scrollY && at0.x === at1.x && at0.y === at1.y)

// ---------- slider: saved as the element's state, one undo step ----------
const sl = await box('[data-embed="' + id + '"] input[type=range]')
await page.mouse.click(sl.x + sl.w * 0.75, sl.y + sl.h / 2)
await wait(250)
const lr = (await el(id)).state?.params?.lr
check('a slider move is saved in the element', typeof lr === 'number' && lr > 0.7 && lr < 0.9, String(lr))
check('the descent path follows the slider', (await ed((i) => document.querySelectorAll('[data-embed="' + i + '"] .MafsView circle').length, id)) > 3)
await page.screenshot({ path: join(out, 'graph-focused-light.png') })
await page.keyboard.press('Escape')
await wait(100)
check('Esc gives the board back', (await ed(() => window.__friday.getUI().focusedEmbed)) === null)
await page.keyboard.press(M + '+z')
await wait(200)
check('undo takes the slider back', (await el(id)).state?.params?.lr === undefined && (await ed((i) => document.querySelector('[data-embed="' + i + '"] .graph-slider-value').textContent, id)) === '0.2')
await page.keyboard.press(M + '+Shift+z')
await wait(200)
check('redo puts it back', (await el(id)).state?.params?.lr === lr)

// ---------- a matrix: a heatmap with labels; the value under the pointer shows without a focus ----------
await ed(() => window.__friday.setSelection([]))
await page.mouse.move(820, 470)
await ed(() => window.__friday.zoomToFit?.())
await ed(() => {
  const e = window.__friday, g = e.scene.elements.find((x) => x.type === 'graph')
  e.insertElements([{ id: 'tmp', type: 'matrix', x: 0, y: 0, width: 360, height: 330, angle: 0, seed: 1, version: 1, strokeColor: 'transparent', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false,
    spec: { title: 'Attention $\\mathrm{softmax}(QK^T/\\sqrt{d})$', rows: ['the', 'cat', 'sat'], cols: ['the', 'cat', 'sat'], rowTitle: 'query', colTitle: 'key', values: [[0.7, 0.2, 0.1], [0.3, 0.6, 0.1], [0.1, 0.5, 0.4]] } }])
  const m = e.scene.elements.find((x) => x.type === 'matrix')
  e.scene.update(m.id, { x: g.x + g.width + 60, y: g.y })
  e.invalidate()
  e.zoomToFit()
})
await wait(500)
const mid = await ed(() => window.__friday.scene.elements.find((e) => e.type === 'matrix').id)
const cells = await ed((i) => [...document.querySelectorAll('[data-embed="' + i + '"] .matrix-cell')].map((c) => { const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, fill: getComputedStyle(c).fill } }), mid)
check('the matrix draws 9 cells, darker for larger values', cells.length === 9 && cells[0].fill !== cells[2].fill, cells.map((c) => c.fill).slice(0, 3).join(' '))
await page.mouse.move(cells[4].x, cells[4].y)
await wait(150)
const tip = await ed(() => document.querySelector('.matrix-tip')?.textContent)
check('hovering a cell shows its row, column and value', tip === 'cat → cat0.600', String(tip))
await page.screenshot({ path: join(out, 'matrix-light.png') })
const mBefore = await el(mid)
const z1 = await ed(() => window.__friday.viewport.zoom)
await drag(cells[4].x, cells[4].y, cells[4].x + 40, cells[4].y + 20)
const mAfter = await el(mid)
check('a press on the matrix still moves it', near(mAfter.x - mBefore.x, 40 / z1, 2), JSON.stringify([mBefore.x, mAfter.x]))

// ---------- the matrix's value is never clipped: in its maximized view (zoom to selection) a top-row cell's value is drawn above
// the card, outside it, and a cell near the window's top gets it below ----------
await ed(() => {
  const e = window.__friday
  e.insertElements([{ id: 'tmp', type: 'matrix', x: 0, y: 0, width: 420, height: 130, angle: 0, seed: 1, version: 1, strokeColor: 'transparent', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false,
    spec: { rows: ['kernel'], values: [[1, -1, 1]] } }])
  e.setSelection([e.scene.elements.find((x) => x.type === 'matrix' && x.spec.rows?.[0] === 'kernel').id])
  e.zoomToFit(true)
})
await wait(400)
const kid = await ed(() => window.__friday.scene.elements.find((x) => x.type === 'matrix' && x.spec.rows?.[0] === 'kernel').id)
const tipState = () => ed(() => {
  const t = document.querySelector('.matrix-tip'), c = document.querySelector('.matrix-hover')
  if (!t || !c) return null
  const r = t.getBoundingClientRect(), h = c.getBoundingClientRect()
  return { top: r.top, left: r.left, bottom: r.bottom, right: r.right, cellTop: h.top, cellBottom: h.bottom, vw: innerWidth, vh: innerHeight, inCard: !!t.closest('.graph-card, .board-embeds') }
})
for (const [name, j] of [['left', 0], ['right', 2]]) {
  const c = await ed(([i, j]) => { const r = document.querySelectorAll('[data-embed="' + i + '"] .matrix-cell')[j].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }, [kid, j])
  await page.mouse.move(c.x, c.y)
  await wait(200)
  const t = await tipState()
  check('maximized, a top-row cell (' + name + ') shows its value in full: outside the card, inside the window, above the cell',
    t && !t.inCard && t.top >= 0 && t.left >= 0 && t.right <= t.vw && t.bottom <= t.vh && t.bottom <= t.cellTop, JSON.stringify(t))
}
await ed(() => window.__friday.setSelection([]))
await ed(() => new Promise((res) => {
  const e = window.__friday
  e.viewport = { scrollX: 0, scrollY: 0, zoom: 1 }
  e.invalidate()
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const r = [...document.querySelectorAll('.matrix-card')].find((n) => n.closest('[data-embed]')?.dataset.embed === window.__friday.scene.elements.find((x) => x.type === 'matrix' && x.spec.rows?.[0] === 'kernel').id).getBoundingClientRect()
    e.viewport = { scrollX: 500 - r.x, scrollY: 18 - r.y, zoom: 1 }
    e.invalidate()
    res()
  }))
}))
await wait(300)
const c1 = await ed((i) => { const r = document.querySelectorAll('[data-embed="' + i + '"] .matrix-cell')[1].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }, kid)
await page.mouse.move(c1.x, c1.y)
await wait(200)
const flipped = await tipState()
check('a cell too near the window\'s top gets its value below it, inside the window', flipped && flipped.top >= flipped.cellBottom && flipped.top >= 0 && flipped.bottom <= flipped.vh, JSON.stringify(flipped))
await page.mouse.move(5, 5)
await ed((i) => { const e = window.__friday; e.setSelection([i]); e.deleteSelection(); e.zoomToFit() }, kid)
await wait(300)

// ---------- a board text with maths: KaTeX draws it where the canvas would; editing shows the source ----------
await ed(() => {
  const e = window.__friday, m = e.scene.elements.find((x) => x.type === 'matrix')
  e.insertElements([{ id: 'tmp', type: 'text', x: 0, y: 0, width: 420, height: 50, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false,
    text: 'The slope of $e^x$ is $\\frac{d}{dx}e^x = e^x$\nso $$f(1) = e$$', fontSize: 20, fontFamily: 'normal', textAlign: 'left', lineHeight: 1.25 }])
  const t = e.scene.elements.find((x) => x.type === 'text' && x.text.startsWith('The slope'))
  e.scene.update(t.id, { x: m.x, y: m.y + m.height + 40 })
  e.invalidate()
})
await wait(400)
const tid = await ed(() => window.__friday.scene.elements.find((x) => x.type === 'text' && x.text.startsWith('The slope')).id)
check('a text with maths is drawn with KaTeX on the board', (await ed((i) => document.querySelectorAll('[data-embed="' + i + '"] .katex').length, tid)) === 3)
await ed(() => window.__friday.setSelection([]))
await page.screenshot({ path: join(out, 'math-text-light.png') })
const tb = await box('[data-embed="' + tid + '"]')
await page.mouse.dblclick(tb.x + 30, tb.y + 10)
await wait(200)
check('editing it shows the source and hides the KaTeX view', !!(await box('.text-editor')) && !(await box('[data-embed="' + tid + '"]')))
await page.keyboard.press('Escape')
await wait(200)
await ed(() => window.__friday.setTheme('dark'))
await wait(300)
await page.screenshot({ path: join(out, 'graph-dark.png') })
const bg = await ed((i) => getComputedStyle(document.querySelector('[data-embed="' + i + '"] .graph-card')).backgroundColor, id)
check('dark mode draws the card with the dark tokens (not inverted)', bg === 'rgb(0, 0, 0)', bg)
await ed(() => window.__friday.setTheme('light'))

// ---------- the slider value is in friday.db: a restart keeps it ----------
await ed(() => window.__fridayBoards.flush())
await quit()
await launch()
await page.waitForFunction((b) => window.__fridayBoards.activeId() === b, board).catch(() => {})
await wait(400)
const back = await el(id)
check('after a restart the graph is there with its slider value', back?.state?.params?.lr === lr && (await ed((i) => document.querySelector('[data-embed="' + i + '"] .graph-slider-value')?.textContent, id)) === String(Number(lr.toPrecision(3))), JSON.stringify(back?.state))
await quit()

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

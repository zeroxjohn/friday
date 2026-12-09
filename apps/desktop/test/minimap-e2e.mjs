// End-to-end check of the minimap (bottom right): it draws the board and the viewport, a press jumps, a drag pans, the
// wheel zooms, ⇧M and the button hide it and the choice is kept, it follows the theme, it stays clear of the bottom-left
// controls, and it stays cheap on large boards. node test/minimap-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces Retina.
// FRIDAY_MINIMAP_BOARD=<file.json> also loads that board ({ elements }) and checks it the same way (the t3code board).
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-minimap-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const profile = await mkdtemp(join(tmpdir(), 'friday-minimap-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

const launch = () => electron.launch({
  args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
  env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile },
})
let app = await launch()
let page
async function open() {
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready() && window.__fridayMinimap)
  if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
  await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
}
await open()

const ed = (fn, arg) => page.evaluate(fn, arg)
const wait = (ms = 60) => page.waitForTimeout(ms)
const settle = () => wait(REBUILD + 80)
const REBUILD = 150
const near = (a, b, d = 1.5) => Math.abs(a - b) <= d
const box = (sel) => ed((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom } }, sel)
const map = () => ed(() => { const m = window.__fridayMinimap; return { fit: m.fit, rect: m.rect, cache: m.cache && { ...m.cache }, builds: m.builds, frozen: !!m.frozen } })
const view = () => ed(() => { const e = window.__friday, { w, h } = e.viewSize(), v = e.viewport; return { zoom: v.zoom, cx: w / 2 / v.zoom - v.scrollX, cy: h / 2 / v.zoom - v.scrollY } })
const load = async (els) => { await ed((els) => { window.__friday.load(els) }, els); await settle() }
// non-clear pixels in the scene canvas: the board was drawn
const inked = () => ed(() => {
  const c = document.querySelector('.minimap-scene'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  let n = 0
  for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++
  return n
})
const rectInside = async (label) => {
  const m = await map(), p = await box('.minimap')
  const r = m.rect
  check(label, r && r.minX >= -0.5 && r.minY >= -0.5 && r.maxX <= p.w + 0.5 && r.maxY <= p.h + 0.5 && r.maxX - r.minX >= 6 && r.maxY - r.minY >= 6, JSON.stringify(r))
}
const rect = (o = {}) => ({
  id: 'r' + Math.random().toString(36).slice(2), type: 'rectangle', x: 0, y: 0, width: 200, height: 120, angle: 0, seed: 1, version: 1,
  strokeColor: '#1e1e1e', backgroundColor: '#ffc9c9', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100,
  rounded: false, groupIds: [], locked: false, ...o,
})

// ---------- placement: bottom right, level with the bottom-left controls, never over them ----------
const panel = await box('.minimap'), stage = await box('.stage'), left = await box('.bottom-left')
check('the minimap is shown by default, at the bottom right of the canvas', (await page.getAttribute('.minimap', 'data-open')) !== null && near(stage.r - panel.r, 12) && near(stage.b - panel.b, 12), JSON.stringify(panel))
check('its bottom edge lines up with the bottom-left controls', near(panel.b, left.b, 1), JSON.stringify({ panel: panel.b, left: left.b }))
const op = (s) => ed((s) => +getComputedStyle(document.querySelector(s)).opacity, s)
check('the collapsed-map button is hidden while the map is open', (await page.getAttribute('.minimap-open', 'data-open')) === null && (await op('.minimap-open')) === 0)
await page.mouse.move(700, 450)
await wait(250)
check('the "−" is hidden until the pointer is over the map', (await op('.minimap-collapse')) === 0)
await page.mouse.move(panel.x + panel.w / 2, panel.y + panel.h / 2)
await wait(250)
const minus = await box('.minimap-collapse')
check('over the map, a "−" shows at its top right', (await op('.minimap-collapse')) === 1 && near(panel.r - minus.r, 8) && near(minus.y - panel.y, 8), JSON.stringify(minus))
await page.mouse.click(minus.x + minus.w / 2, minus.y + minus.h / 2)
await wait(350)
const opened = await box('.minimap-open')
check('the "−" collapses the map into a map button in the same corner', (await page.getAttribute('.minimap', 'data-open')) === null && (await op('.minimap')) === 0 && (await op('.minimap-open')) === 1 && near(opened.r, panel.r) && near(opened.b, panel.b), JSON.stringify(opened))
check('collapsing saves the choice', (await ed(() => localStorage.getItem('friday:minimap'))) === 'hidden')
await page.click('.minimap-open')
await wait(350)
check('the map button opens it again', (await page.getAttribute('.minimap', 'data-open')) !== null && (await op('.minimap')) === 1 && (await op('.minimap-open')) === 0)
await page.mouse.move(700, 450)

// ---------- empty board: just the viewport, centred ----------
await load([])
let m = await map()
check('an empty board has no cache and draws no blocks', m.cache === null && (await inked()) === 0)
await rectInside('an empty board shows the viewport rectangle inside the panel')
check('the empty viewport is centred', near((m.rect.minX + m.rect.maxX) / 2, panel.w / 2) && near((m.rect.minY + m.rect.maxY) / 2, panel.h / 2), JSON.stringify(m.rect))

// ---------- a single element ----------
await load([rect({ x: 0, y: 0 })])
check('one element is drawn', (await inked()) > 0)
await rectInside('one element: the viewport rectangle is inside the panel')

// ---------- very wide and very tall boards ----------
for (const [name, els] of [
  ['very wide', Array.from({ length: 40 }, (_, i) => rect({ x: i * 2500, y: 0, width: 400, height: 200 }))],
  ['very tall', Array.from({ length: 40 }, (_, i) => rect({ x: 0, y: i * 2500, width: 400, height: 200 }))],
]) {
  await load(els)
  m = await map()
  const b = m.cache.bounds
  const pts = [[b.minX, b.minY], [b.maxX, b.maxY]].map(([x, y]) => [x * m.fit.scale + m.fit.x, y * m.fit.scale + m.fit.y])
  check(name + ' board: fits inside the panel', pts.every(([x, y]) => x >= 11 && y >= 11 && x <= panel.w - 11 && y <= panel.h - 11), JSON.stringify(pts))
  check(name + ' board: drawn', (await inked()) > 0)
  await rectInside(name + ' board: the viewport rectangle is visible')
  await page.screenshot({ path: out + '/' + name.replace(' ', '-') + '.png', clip: { x: panel.x - 8, y: panel.y - 8, width: panel.w + 16, height: panel.h + 16 } })
}

// ---------- the t3code board (or a stand-in) ----------
const boardFile = process.env.FRIDAY_MINIMAP_BOARD
const big = boardFile ? JSON.parse(await readFile(boardFile, 'utf8')).elements : Array.from({ length: 261 }, (_, i) => rect({ x: (i % 20) * 260, y: Math.floor(i / 20) * 180, backgroundColor: i % 3 ? 'transparent' : '#a5d8ff' }))
await load(big)
check('board of ' + big.length + ' elements loads and draws', (await inked()) > 0 && (await map()).cache !== null)
await ed(() => window.__friday.zoomAt(1))
await settle()
await rectInside('at 100% the viewport rectangle is inside the panel')
await page.screenshot({ path: out + '/board-light.png' })

// ---------- press to jump ----------
m = await map()
let v0 = await view()
// a press near the panel's top-left corner, away from the rectangle
let px = 24, py = 24
if (m.rect.minX < 40 && m.rect.minY < 40) { px = panel.w - 24; py = panel.h - 24 }
const target = [(px - m.fit.x) / m.fit.scale, (py - m.fit.y) / m.fit.scale]
await page.mouse.click(panel.x + px, panel.y + py)
await wait(30)
const mid = await view()
check('a press starts a jump, not a cut (the board is part way there a frame later)', !near(mid.cx, target[0], 1) || !near(mid.cy, target[1], 1), JSON.stringify({ mid, target }))
await wait(700)
let v1 = await view()
check('a press on the minimap centres the board on that point', near(v1.cx, target[0], 1) && near(v1.cy, target[1], 1), JSON.stringify({ v1, target }))
check('the jump keeps the zoom', v1.zoom === v0.zoom)
await settle()

// ---------- drag the rectangle: 1:1, from where it was grabbed ----------
m = await map()
v0 = await view()
const gx = panel.x + (m.rect.minX + m.rect.maxX) / 2 + 2, gy = panel.y + (m.rect.minY + m.rect.maxY) / 2 + 1
await page.mouse.move(gx, gy)
await page.mouse.down()
await page.mouse.move(gx + 10, gy + 6, { steps: 4 })
const during = await map()
await page.mouse.move(gx + 30, gy + 20, { steps: 8 })
v1 = await view()
check('dragging the rectangle pans the board by the drag over the minimap scale', near(v1.cx - v0.cx, 30 / m.fit.scale, 2 / m.fit.scale) && near(v1.cy - v0.cy, 20 / m.fit.scale, 2 / m.fit.scale), JSON.stringify({ dx: v1.cx - v0.cx, want: 30 / m.fit.scale }))
check('the fit holds still during the drag, so the rectangle stays under the pointer', during.frozen && during.fit.scale === m.fit.scale)
await page.mouse.up()
await wait()
check('the fit is free again after the release', !(await map()).frozen)

// ---------- the wheel zooms the board ----------
v0 = await view()
await page.mouse.move(panel.x + panel.w / 2, panel.y + panel.h / 2)
await page.mouse.wheel(0, -100)
await wait()
v1 = await view()
check('scrolling up over the minimap zooms the board in, about its centre', v1.zoom > v0.zoom * 1.5 && near(v1.cx, v0.cx, 1) && near(v1.cy, v0.cy, 1), JSON.stringify({ v0, v1 }))
await page.mouse.wheel(0, 100)
await wait()
check('scrolling down zooms back out', near((await view()).zoom, v0.zoom, 0.01))

// ---------- glass: the open map is panel glass, the collapsed button is control glass, both keep their open and close transitions ----------
await page.waitForSelector('.minimap[data-glass]', { timeout: 15000 })
await page.waitForSelector('.minimap-open[data-glass]', { timeout: 15000 })
const gl = (sel) => ed((sel) => {
  const el = document.querySelector(sel), cs = getComputedStyle(el)
  return { kind: el.dataset.glass, bend: el.dataset.glassBend ?? null, blur: cs.backdropFilter, tint: cs.backgroundColor, rim: !!el.style.getPropertyValue('--lg-rim'), bg: cs.backgroundImage.startsWith('url('), shadow: cs.boxShadow }
}, sel)
// each property with its duration, with the element open and closed (a CSS list repeats a short duration list)
const transitions = (sel) => ed((sel) => {
  const el = document.querySelector(sel), had = el.hasAttribute('data-open')
  const read = () => { const cs = getComputedStyle(el), p = cs.transitionProperty.split(', '), d = cs.transitionDuration.split(', '); return Object.fromEntries(p.map((n, i) => [n, d[i % d.length]])) }
  el.setAttribute('data-open', ''); const open = read()
  el.removeAttribute('data-open'); const closed = read()
  if (had) el.setAttribute('data-open', '')
  return { open, closed }
}, sel)
const gMap = await gl('.minimap'), gBtn = await gl('.minimap-open')
check('the open map is panel glass: 12px blur, a tint, the rim, never bent', gMap.kind === 'panel' && gMap.blur.includes('blur(12px)') && !gMap.blur.includes('url(') && gMap.tint !== 'rgb(255, 255, 255)' && gMap.rim && gMap.bg && gMap.bend === 'off', JSON.stringify(gMap))
check('the map button is control glass: 6px blur, a tint, the rim', gBtn.kind === 'control' && gBtn.blur.includes('blur(6px)') && gBtn.rim && gBtn.bg, JSON.stringify(gBtn))
const tMap = await transitions('.minimap'), tBtn = await transitions('.minimap-open')
check('the glass keeps the open fade and scale of the map and its button (200ms)', ['opacity', 'transform'].every((p) => tMap.open[p] === '0.2s' && tBtn.open[p] === '0.2s'), JSON.stringify([tMap.open, tBtn.open]))
check('the glass tint and shadow also fade (150ms)', ['background-color', 'box-shadow'].every((p) => tMap.open[p] === '0.15s' && tBtn.open[p] === '0.15s') && tBtn.open.color === '0.15s', JSON.stringify([tMap.open, tBtn.open]))
check('closing is quicker than opening, for every property', [tMap, tBtn].every((t) => Object.values(t.closed).every((d) => d === '0.15s')), JSON.stringify([tMap.closed, tBtn.closed]))
const fill = await ed(() => { const c = document.querySelector('.minimap-scene'), x = c.getContext('2d'), d = x.getImageData(0, 0, c.width, c.height).data; let opaque = 0, clear = 0; for (let i = 3; i < d.length; i += 4) d[i] === 255 ? opaque++ : d[i] === 0 && clear++; return { opaque, clear, total: d.length / 4 } })
check('the map canvas paints no opaque fill over the glass', fill.clear / fill.total > 0.5, JSON.stringify(fill))
const wsd = await ed(() => getComputedStyle(document.querySelector('.minimap-collapse')).backgroundColor)
check('the "−" is a veil on the glass, not a solid chip', wsd !== 'rgb(255, 255, 255)' && /rgba\(0, 0, 0, 0\.0/.test(wsd), wsd)
await page.screenshot({ path: out + '/glass-light.png', clip: { x: panel.x - 200, y: panel.y - 120, width: panel.w + 216, height: panel.h + 136 } })

// ---------- dark ----------
await page.keyboard.press('Alt+Shift+D')
await wait(300)
const filter = await ed(() => getComputedStyle(document.querySelector('.minimap-scene')).filter)
const stroke = await ed(() => getComputedStyle(document.querySelector('.minimap')).getPropertyValue('--fd-focus').trim())
check('dark mode inverts the board like the canvas, and the rectangle uses the dark focus blue', filter.includes('invert') && stroke.toLowerCase() === '#427aff', filter + ' ' + stroke)
await page.screenshot({ path: out + '/board-dark.png' })
check('dark glass: the tint is near black and the map stays inverted over it', (await gl('.minimap')).tint.startsWith('rgba(14, 14, 16'), (await gl('.minimap')).tint)
await page.screenshot({ path: out + '/glass-dark.png', clip: { x: panel.x - 200, y: panel.y - 120, width: panel.w + 216, height: panel.h + 136 } })
await page.screenshot({ path: out + '/panel-dark.png', clip: { x: panel.x - 8, y: panel.y - 8, width: panel.w + 16, height: panel.h + 16 } })
await page.keyboard.press('Alt+Shift+D')
await wait(300)
await page.screenshot({ path: out + '/panel-light.png', clip: { x: panel.x - 8, y: panel.y - 8, width: panel.w + 16, height: panel.h + 16 } })

// ---------- hide and show: ⇧M, the button, kept across a restart ----------
await page.mouse.click(700, 450)
await page.keyboard.press('Shift+M')
await wait(300)
check('⇧M collapses the minimap', (await page.getAttribute('.minimap', 'data-open')) === null && (await page.getAttribute('.minimap-open', 'data-open')) !== null)
const gBtn2 = await gl('.minimap-open')
check('the collapsed button is shown on glass, bent in Chromium', gBtn2.bend === 'on' && /url\("?#fd-glass-bend-/.test(gBtn2.blur), JSON.stringify(gBtn2))
await page.hover('.minimap-open')
await wait(250)
const hov = await ed(() => { const cs = getComputedStyle(document.querySelector('.minimap-open')); return { bg: cs.backgroundColor, img: cs.backgroundImage.startsWith('url(') } })
check('hovering the button keeps its rim and swaps to the glass highlight', hov.img && /rgba\(0, 0, 0, 0\.1/.test(hov.bg), JSON.stringify(hov))
await page.screenshot({ path: out + '/glass-button.png', clip: { x: panel.x - 40, y: panel.y - 40, width: panel.w + 56, height: panel.h + 56 } })
await page.mouse.move(700, 450)
check('a hidden minimap takes no clicks', (await ed(() => getComputedStyle(document.querySelector('.minimap')).pointerEvents)) === 'none')
const builds = (await map()).builds
await ed(() => window.__friday.applyStyle({}))
await ed(() => { const e = window.__friday; e.scene.update(e.scene.elements[0].id, { x: e.scene.elements[0].x + 5 }); e.invalidate() })
await settle()
check('a hidden minimap does not build', (await map()).builds === builds)
await page.click('.minimap-open')
await wait(300)
check('the map button shows it again', (await page.getAttribute('.minimap', 'data-open')) !== null)
check('shown again, it draws the current board at once', (await map()).builds > builds && (await inked()) > 0)
await page.keyboard.press('Shift+M')
await wait(300)
await app.close()
app = await launch()
await open()
check('hidden stays hidden after a restart', (await page.getAttribute('.minimap', 'data-open')) === null)
await page.keyboard.press('Shift+M')
await wait(300)
check('and ⇧M brings it back', (await page.getAttribute('.minimap', 'data-open')) !== null)
await ed(() => document.querySelector('.canvas-host').focus())
// typing an M into a text must not toggle it
await page.mouse.dblclick(500, 400)
await page.waitForSelector('.text-editor')
await page.keyboard.type('MAP')
await wait()
check('typing a capital M in a text does not toggle the minimap', (await page.getAttribute('.minimap', 'data-open')) !== null)
await page.keyboard.press('Escape')
await wait()

// ---------- 5,000 elements: a cached board, a throttled rebuild, a cheap frame ----------
await ed(() => {
  const els = []
  const kinds = ['rectangle', 'ellipse', 'diamond', 'text', 'arrow']
  for (let i = 0; i < 5000; i++) {
    const t = kinds[i % kinds.length], x = (i % 80) * 180, y = Math.floor(i / 80) * 140
    const base = { id: 'p' + i, type: t, x, y, width: 120, height: 70, angle: i % 7 === 0 ? 0.3 : 0, seed: i, version: 1, strokeColor: '#1e1e1e', backgroundColor: i % 3 ? 'transparent' : '#b2f2bb', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false }
    if (t === 'text') els.push({ ...base, text: 'Queue consumer', fontSize: 20, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25 })
    else if (t === 'arrow') els.push({ ...base, points: [[0, 0], [60, 20], [120, 70]], startArrowhead: null, endArrowhead: 'arrow' })
    else els.push(base)
  }
  window.__friday.load(els)
})
await settle()
const stats = (xs) => { const a = [...xs].sort((p, q) => p - q); return { n: a.length, p50: +a[Math.floor(a.length / 2)]?.toFixed(3), p95: +a[Math.floor(a.length * 0.95)]?.toFixed(3), max: +a[a.length - 1]?.toFixed(3) } }
const build5k = await ed(() => window.__fridayMinimap.buildTimes.at(-1))
check('5,000 elements: one cache build takes under 50 ms', build5k < 50, build5k.toFixed(2) + ' ms')
await ed(() => window.__friday.zoomAt(1))
await ed(() => { window.__fridayMinimap.drawTimes = [] })
await page.mouse.move(700, 450)
for (let i = 0; i < 60; i++) { await page.mouse.wheel(i < 30 ? 40 : -40, 25); await wait(16) }
const draws = await ed(() => window.__fridayMinimap.drawTimes)
const ds = stats(draws)
check('5,000 elements: panning costs the minimap under 1 ms a frame (p95)', ds.p95 < 1, JSON.stringify(ds))
// a drag changes the scene on every frame: the cache is rebuilt at most once per REBUILD ms
const b0 = (await map()).builds, t0 = Date.now()
for (let i = 0; i < 40; i++) {
  await ed((i) => { const e = window.__friday; e.scene.update('p0', { x: i * 3 }); e.invalidate() }, i)
  await wait(16)
}
await settle()
const elapsed = Date.now() - t0, rebuilt = (await map()).builds - b0
check('5,000 elements: a scene changing every frame rebuilds the cache at most every ' + REBUILD + ' ms', rebuilt >= 2 && rebuilt <= Math.ceil(elapsed / REBUILD) + 1, JSON.stringify({ rebuilt, elapsed }))
check('and the last change is in the cache', await ed(() => window.__fridayMinimap.builtVersion === window.__friday.scene.version))
await page.screenshot({ path: out + '/5k.png' })

// ---------- the smallest window with the widest sidebar: the minimap and the bottom-left controls do not meet ----------
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 640))
await page.keyboard.press(M + '+b')
await ed(() => { const s = JSON.parse(localStorage.getItem('friday:sidebar') ?? '{}') })
await wait(500)
await page.evaluate(() => document.querySelector('.app').style.setProperty('--sb-w', '420px'))
await wait(450)  // the overlays slide for 220 ms
const p2 = await box('.minimap'), l2 = await box('.bottom-left')
check('at 960 wide with a 420px sidebar the minimap clears the bottom-left controls', l2.r + 8 <= p2.x, JSON.stringify({ leftEnd: l2.r, mapStart: p2.x }))
await page.screenshot({ path: out + '/narrow.png' })

check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(results.length - failed.length + '/' + results.length + ' passed' + (dpr ? ' at dpr ' + dpr : ''))
process.exit(failed.length ? 1 : 0)

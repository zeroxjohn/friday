// End-to-end check of resizing from the sides of a selection, Excalidraw's rules (transformHandles.ts, resizeTest.ts,
// resizeElements.ts), through real input in the real app.
// node test/side-resize-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-side-resize-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const profile = await mkdtemp(join(tmpdir(), 'friday-side-resize-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

const app = await electron.launch({
  args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
  env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile },
})
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)

const ed = (fn, arg) => page.evaluate(fn, arg)
// The real mouse of a shared desktop still sends trusted pointermoves to this window: macOS sends mouse moves to the key
// window wherever the pointer is, and setIgnoreMouseEvents does not stop them. While a cursor check waits for its frame,
// one of them would set the cursor for another point, so the page drops every pointermove that is not the test's own.
await ed(() => {
  window.__stray = 0
  window.addEventListener('pointermove', (e) => {
    const p = window.__onlyMove
    if (p && (Math.abs(e.clientX - p[0]) > 1 || Math.abs(e.clientY - p[1]) > 1)) { window.__stray++; e.stopImmediatePropagation() }
  }, true)
})
const frame = () => page.waitForTimeout(60)
const els = () => ed(() => window.__friday.scene.elements)
const get = (id) => ed((id) => window.__friday.scene.get(id), id)
const zoom = () => ed(() => window.__friday.viewport.zoom)
const toScreen = (x, y) => ed(([x, y]) => window.__friday.worldToScreen(x, y), [x, y])
const near = (a, b, d = 1) => Math.abs(a - b) <= d
const fmt = (o) => JSON.stringify(o, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v))
const drag = async (x0, y0, x1, y1, steps = 12) => { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps }); await page.mouse.up(); await frame() }
const cursorAt = async (sx, sy) => {
  await ed((p) => { window.__onlyMove = p }, [sx, sy])
  await page.mouse.move(sx, sy); await frame()
  return ed(() => { window.__onlyMove = null; return document.querySelector('.canvas-overlay').style.cursor })
}
// a pointermove of another pointer type (Playwright's mouse is always 'mouse'). The hover check runs at most once a frame,
// so the cursor is read after the next one.
const cursorFor = (pointerType, sx, sy) => ed(async ([pointerType, sx, sy]) => {
  const c = document.querySelector('.canvas-overlay'), r = c.getBoundingClientRect()
  c.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + sx, clientY: r.top + sy, pointerType, bubbles: true }))
  await new Promise(requestAnimationFrame)
  return c.style.cursor
}, [pointerType, sx, sy])
const ink = (sx, sy) => ed(([sx, sy]) => {
  const c = document.querySelector('.canvas-overlay'), r = c.getBoundingClientRect(), d = devicePixelRatio
  const p = c.getContext('2d').getImageData(Math.round((sx - r.left) * d) - 1, Math.round((sy - r.top) * d) - 1, 3, 3).data
  let a = 0
  for (let i = 3; i < p.length; i += 4) a = Math.max(a, p[i])
  return a
}, [sx, sy])
const reset = async () => { await ed(() => { window.__friday.load([]); window.__friday.centerOrigin(); window.__friday.applyStyle({ fontSize: 20, fontFamily: 'hand', textAlign: 'left', strokeColor: '#1e1e1e', backgroundColor: 'transparent' }) }); await frame() }
async function shape(key, x0, y0, x1, y1) {
  await page.keyboard.press(key)
  await drag(x0, y0, x1, y1)
  return (await els()).at(-1)
}
const select = async (ids) => { await ed((ids) => window.__friday.setSelection(ids), ids); await frame() }
const rotateTo = async (id, angle) => { await ed(([id, angle]) => { const f = window.__friday; f.scene.update(id, { angle }); f.setSelection([id]) }, [id, angle]); await frame() }
const theme = async (t) => { await ed((t) => window.__friday.setTheme(t), t); await frame() }

// world point at fractions (fx, fy) of an element's local box, turned with the element
const local = (e, fx, fy) => {
  const cx = e.width / 2, cy = e.height / 2, c = Math.cos(e.angle), s = Math.sin(e.angle)
  const lx = e.width * fx - cx, ly = e.height * fy - cy
  return [e.x + cx + lx * c - ly * s, e.y + cy + lx * s + ly * c]
}
/**
 * A screen point on a side of an element's selection outline (4 screen px outside the element, Excalidraw's padding),
 * t along the side, d px further out along the side's normal (negative is towards the element).
 */
async function sidePoint(e, side, t, d = 0) {
  const p = (4 + d) / (await zoom())
  const lx = side === 'e' ? e.width + p : side === 'w' ? -p : e.width * t
  const ly = side === 's' ? e.height + p : side === 'n' ? -p : e.height * t
  return toScreen(...local(e, lx / e.width, ly / e.height))
}

console.log('dpr ' + (await ed(() => devicePixelRatio)))

// ---------- the sides draw no handle; the corners do ----------
await reset()
let r = await shape('r', 520, 300, 760, 440)
await select([r.id])
{
  const [ex, ey] = await sidePoint(r, 'e', 0.5)
  const [cx, cy] = await toScreen(r.x + r.width + 4, r.y - 4)
  check('no handle square at the middle of a side (Excalidraw omits side handles on desktop)', (await ink(ex - 3, ey)) === 0 && (await ink(ex + 3, ey)) === 0)
  check('a corner handle is drawn', (await ink(cx + 2, cy - 2)) > 0 && (await ink(cx - 2, cy + 2)) > 0)
}
await page.screenshot({ path: out + '/01-selected-light.png' })
await theme('dark')
await page.screenshot({ path: out + '/01-selected-dark.png' })
await theme('light')

// ---------- the whole side is the grab zone, 4 px either side of the outline, at every zoom ----------
const SIDE_CURSOR = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' }
for (const z of [0.5, 1, 2, 4]) {
  await reset()
  r = await shape('r', 560, 330, 720, 430)
  await select([r.id])
  await ed(([z, c]) => window.__friday.zoomAt(z, ...c), [z, await toScreen(r.x + r.width / 2, r.y + r.height / 2)])
  r = await get(r.id)
  const bad = []
  for (const side of ['n', 'e', 's', 'w']) {
    for (const t of [0.15, 0.5, 0.85]) {
      for (const d of [-3, 0, 3]) {
        const c = await cursorAt(...(await sidePoint(r, side, t, d)))
        if (c !== SIDE_CURSOR[side]) bad.push(side + ' t' + t + ' d' + d + ': ' + c)
      }
    }
    const outside = await cursorAt(...(await sidePoint(r, side, 0.5, 6)))
    if (outside === SIDE_CURSOR[side]) bad.push(side + ' 6 px out still resizes')
    const inside = await cursorAt(...(await sidePoint(r, side, 0.5, -6)))
    if (inside !== 'move') bad.push(side + ' 2 px inside the shape: ' + inside)
  }
  check('zoom ' + z * 100 + '%: every side resizes along its whole length, within 4 screen px of the outline', bad.length === 0, bad.join('; '))
}

// ---------- dragging each side moves only that side ----------
for (const z of [1, 2]) {
  for (const [side, dx, dy] of [['e', 60, 0], ['w', -50, 0], ['s', 0, 40], ['n', 0, -30]]) {
    await reset()
    r = await shape('r', 560, 330, 720, 430)
    await select([r.id])
    await ed((z) => window.__friday.zoomAt(z), z)
    r = await get(r.id)
    const [sx, sy] = await sidePoint(r, side, 0.8, 2)
    await drag(sx, sy, sx + dx, sy + dy)
    const r2 = await get(r.id)
    const wdx = dx / z, wdy = dy / z
    const ok = side === 'e' ? near(r2.width, r.width + wdx) && near(r2.x, r.x) && near(r2.height, r.height) && near(r2.y, r.y)
      : side === 'w' ? near(r2.width, r.width - wdx) && near(r2.x + r2.width, r.x + r.width) && near(r2.height, r.height)
      : side === 's' ? near(r2.height, r.height + wdy) && near(r2.y, r.y) && near(r2.width, r.width) && near(r2.x, r.x)
      : near(r2.height, r.height - wdy) && near(r2.y + r2.height, r.y + r.height) && near(r2.width, r.width)
    check('zoom ' + z * 100 + '%: dragging the ' + side + ' side near its end resizes from that side only', ok, fmt({ before: [r.x, r.y, r.width, r.height], after: [r2.x, r2.y, r2.width, r2.height] }))
  }
}

// ---------- Shift keeps the aspect ratio, Alt resizes from the centre ----------
{
  await reset()
  r = await shape('r', 560, 330, 760, 430)
  await select([r.id])
  let [sx, sy] = await sidePoint(r, 'e', 0.5)
  await page.keyboard.down('Shift'); await drag(sx, sy, sx + 100, sy); await page.keyboard.up('Shift')
  let r2 = await get(r.id)
  check('Shift + e side keeps the aspect ratio, growing evenly up and down', near(r2.width, 300) && near(r2.height, 150) && near(r2.x, r.x) && near(r2.y + r2.height / 2, r.y + r.height / 2), fmt([r2.x, r2.y, r2.width, r2.height]))
  await page.keyboard.press(M + '+z'); await frame()
  ;[sx, sy] = await sidePoint(r, 'e', 0.3)
  await page.keyboard.down('Alt'); await drag(sx, sy, sx + 40, sy); await page.keyboard.up('Alt')
  r2 = await get(r.id)
  check('Alt + e side resizes from the centre: both sides move', near(r2.width, 280) && near(r2.x, r.x - 40) && near(r2.height, r.height), fmt([r2.x, r2.width, r2.height]))
  await page.keyboard.press(M + '+z'); await frame()
  ;[sx, sy] = await sidePoint(r, 's', 0.5)
  await page.keyboard.down('Shift'); await page.keyboard.down('Alt'); await drag(sx, sy, sx, sy + 50); await page.keyboard.up('Alt'); await page.keyboard.up('Shift')
  r2 = await get(r.id)
  check('Shift + Alt + s side scales evenly about the centre', near(r2.height, 200) && near(r2.width, 400) && near(r2.x + r2.width / 2, r.x + r.width / 2) && near(r2.y + r2.height / 2, r.y + r.height / 2), fmt([r2.x, r2.y, r2.width, r2.height]))
  await page.keyboard.press(M + '+z'); await frame()
  const [kx, ky] = await toScreen(r.x + r.width + 4, r.y + r.height + 4)
  await page.keyboard.down('Shift'); await drag(kx, ky, kx + 100, ky + 10); await page.keyboard.up('Shift')
  r2 = await get(r.id)
  check('Shift + se corner keeps the aspect ratio', near(r2.width / r2.height, 2, 0.01) && near(r2.x, r.x) && near(r2.y, r.y), fmt([r2.width, r2.height]))
}

// ---------- rotated shapes: the cursor turns with the shape, and the opposite side stays put ----------
{
  await reset()
  r = await shape('r', 560, 330, 760, 430)
  await rotateTo(r.id, Math.PI / 6)
  r = await get(r.id)
  const want = { n: 'nesw-resize', e: 'nwse-resize', s: 'nesw-resize', w: 'nwse-resize' }
  const got = {}
  for (const side of ['n', 'e', 's', 'w']) got[side] = await cursorAt(...(await sidePoint(r, side, 0.5)))
  check('30°: side cursors turn with the shape (Excalidraw rotateResizeCursor)', JSON.stringify(got) === JSON.stringify(want), fmt(got))
  const p = 4 / (await zoom())
  const corner = local({ ...r, x: r.x - p, y: r.y - p, width: r.width + 2 * p, height: r.height + 2 * p }, 1, 1)
  check('30°: the se corner shows ns-resize', (await cursorAt(...(await toScreen(...corner)))) === 'ns-resize')
  await rotateTo(r.id, Math.PI / 2)
  r = await get(r.id)
  check('90°: the e side shows ns-resize', (await cursorAt(...(await sidePoint(r, 'e', 0.5)))) === 'ns-resize')
  await rotateTo(r.id, Math.PI / 6)
  r = await get(r.id)
  const anchor = local(r, 0, 0.5)
  const [sx, sy] = await sidePoint(r, 'e', 0.7)
  const z = await zoom()
  await drag(sx, sy, sx + 50 * z * Math.cos(r.angle), sy + 50 * z * Math.sin(r.angle))
  const r2 = await get(r.id)
  const anchor2 = local(r2, 0, 0.5)
  check('30°: dragging the e side along its normal widens the shape and keeps the w side in place', near(r2.width, r.width + 50) && near(r2.height, r.height) && near(anchor2[0], anchor[0]) && near(anchor2[1], anchor[1]) && near(r2.angle, r.angle, 1e-6), fmt({ w: [r.width, r2.width], anchor: [anchor, anchor2] }))
  await page.mouse.move(1300, 800); await frame()
  await page.screenshot({ path: out + '/02-rotated-light.png' })
  await theme('dark')
  await page.screenshot({ path: out + '/02-rotated-dark.png' })
  await theme('light')
}

// ---------- the rotation handle is untouched ----------
{
  await reset()
  r = await shape('r', 560, 330, 760, 430)
  await select([r.id])
  const [rx, ry] = await toScreen(r.x + r.width / 2, r.y - 4 - 22)
  check('the rotation handle shows the grab cursor', (await cursorAt(rx, ry)) === 'grab')
  const [cx, cy] = await toScreen(r.x + r.width / 2, r.y + r.height / 2)
  await drag(rx, ry, cx + 200, cy, 16)
  const r2 = await get(r.id)
  check('the rotation handle rotates', near(r2.angle, Math.PI / 2, 0.1) && near(r2.width, r.width), 'angle ' + r2.angle.toFixed(2))
}

// ---------- the hit size of a corner follows the pointer type (8 mouse, 16 pen, 28 touch) ----------
{
  await reset()
  r = await shape('r', 560, 330, 760, 430)
  await select([r.id])
  const [ox, oy] = await toScreen(r.x + r.width + 4, r.y + r.height + 4)
  const at = (type, d) => cursorFor(type, ox + d, oy + d)
  const mouse = [await at('mouse', 3), await at('mouse', 6)]
  const pen = [await at('pen', 7), await at('pen', 10)]
  const touch = [await at('touch', 13), await at('touch', 16)]
  check('mouse: a corner takes a press 3 px off it, not 6', mouse[0] === 'nwse-resize' && mouse[1] !== 'nwse-resize', fmt(mouse))
  check('pen: a corner takes a press 7 px off it, not 10', pen[0] === 'nwse-resize' && pen[1] !== 'nwse-resize', fmt(pen))
  check('touch: a corner takes a press 13 px off it, not 16', touch[0] === 'nwse-resize' && touch[1] !== 'nwse-resize', fmt(touch))

  const burst = await ed(async ([x, y]) => {
    const ed = window.__friday, c = document.querySelector('.canvas-overlay'), b = c.getBoundingClientRect()
    const frame = () => new Promise(requestAnimationFrame)
    const move = (d) => c.dispatchEvent(new PointerEvent('pointermove', { clientX: b.left + x + d, clientY: b.top + y + d, pointerType: 'mouse', bubbles: true }))
    await frame(); await frame()
    let checks = 0
    ed.updateHoverCursor = function (...a) { checks++; return Object.getPrototypeOf(this).updateHoverCursor.apply(this, a) }
    for (const d of [40, 50, 60, 3]) move(d)
    const atOnce = [checks, c.style.cursor]
    await frame()
    delete ed.updateHoverCursor
    return { atOnce, after: [checks, c.style.cursor] }
  }, [ox, oy])
  check('four moves in one frame: the first is checked at once, the last on the next frame', burst.atOnce[0] === 1 && burst.atOnce[1] !== 'nwse-resize' && burst.after[0] === 2 && burst.after[1] === 'nwse-resize', fmt(burst))
}

// ---------- several selected shapes resize from the sides of their common box ----------
{
  await reset()
  const a = await shape('r', 480, 300, 600, 380)
  const b = await shape('o', 680, 420, 840, 500)
  await select([a.id, b.id])
  const box = { x: a.x, y: a.y, width: b.x + b.width - a.x, height: b.y + b.height - a.y, angle: 0 }
  check('two shapes: the e side of their common box shows ew-resize', (await cursorAt(...(await sidePoint(box, 'e', 0.2)))) === 'ew-resize')
  check('two shapes: the n side of their common box shows ns-resize', (await cursorAt(...(await sidePoint(box, 'n', 0.8)))) === 'ns-resize')
  const [sx, sy] = await sidePoint(box, 'e', 0.5)
  await drag(sx, sy, sx + 120, sy)
  const a2 = await get(a.id), b2 = await get(b.id)
  const k = (box.width + 120) / box.width
  check('two shapes: dragging the e side stretches both across, heights unchanged', near(a2.x, a.x) && near(a2.width, a.width * k) && near(b2.width, b.width * k) && near(b2.x + b2.width, b.x + b.width + 120) && near(a2.height, a.height) && near(b2.height, b.height), fmt({ k, a: [a2.x, a2.width], b: [b2.x, b2.width] }))
  await page.mouse.move(1300, 800); await frame()
  await page.screenshot({ path: out + '/03-multi-light.png' })
  await theme('dark')
  await page.screenshot({ path: out + '/03-multi-dark.png' })
  await theme('light')

  // with a rotated shape in the selection the resize is even (Excalidraw resizeMultipleElements)
  await reset()
  const c = await shape('r', 480, 300, 600, 380)
  const d = await shape('r', 680, 420, 840, 500)
  await rotateTo(d.id, 0.3)
  await select([c.id, d.id])
  const c1 = await get(c.id), d1 = await get(d.id)
  const [px, py] = await toScreen(c1.x - 4, c1.y + c1.height / 2)
  await drag(px, py, px - 60, py)
  const c2 = await get(c.id), d2 = await get(d.id)
  check('two shapes, one rotated: a side drag scales both evenly', near(c2.width / c1.width, c2.height / c1.height, 0.01) && near(d2.width / d1.width, d2.height / d1.height, 0.01) && c2.width > c1.width && near(d2.angle, 0.3, 1e-6), fmt({ c: [c2.width / c1.width, c2.height / c1.height], d: [d2.width / d1.width, d2.height / d1.height] }))
}

// ---------- bound text rewraps when a side moves, and scales with Shift ----------
{
  await reset()
  r = await shape('r', 520, 320, 820, 420)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.text-editor')
  await page.keyboard.type('one two three four five six seven')
  await page.keyboard.press('Escape'); await frame()
  r = await get(r.id)
  const label = async () => (await els()).find((e) => e.type === 'text' && e.containerId === r.id)
  const t = await label()
  let [sx, sy] = await sidePoint(r, 'w', 0.5)
  await drag(sx, sy, sx + 170, sy)
  let r2 = await get(r.id), t2 = await label()
  check('w side inward: the text rewraps onto more lines at the same font size', t2.fontSize === t.fontSize && t2.height > t.height && near(t2.width, r2.width - 10, 0.01), fmt({ fs: [t.fontSize, t2.fontSize], h: [t.height, t2.height] }))
  check('w side inward: the e side stays where it was', near(r2.x + r2.width, r.x + r.width), fmt([r.x + r.width, r2.x + r2.width]))
  await page.mouse.move(1300, 800); await frame()
  await page.screenshot({ path: out + '/04-bound-rewrap-light.png' })
  await theme('dark')
  await page.screenshot({ path: out + '/04-bound-rewrap-dark.png' })
  await theme('light')

  // past the narrowest the text allows, the shape keeps room for it and grows away from the side that stays put
  ;[sx, sy] = await sidePoint(r2, 'w', 0.5)
  await drag(sx, sy, sx + (r2.width - 5) * (await zoom()), sy)
  const r3 = await get(r.id), t3 = await label()
  check('w side past the text: the shape keeps room for the text and its e side stays put', r3.width >= 20 && near(r3.x + r3.width, r.x + r.width) && r3.height >= t3.height + 10 - 0.5, fmt({ w: r3.width, right: [r.x + r.width, r3.x + r3.width] }))
  await page.keyboard.press(M + '+z'); await frame()
  await page.keyboard.press(M + '+z'); await frame()

  r2 = await get(r.id)
  check('undo twice restores the shape', near(r2.width, r.width) && near(r2.x, r.x), fmt([r2.x, r2.width]))
  ;[sx, sy] = await sidePoint(r2, 'e', 0.5)
  await page.keyboard.down('Shift'); await drag(sx, sy, sx + r2.width * (await zoom()), sy); await page.keyboard.up('Shift')
  const r4 = await get(r.id), t4 = await label()
  check('Shift + e side: the text scales with its shape', near(t4.fontSize, t.fontSize * 2, 0.5) && near(r4.width, r2.width * 2), fmt({ fs: t4.fontSize, w: [r2.width, r4.width] }))
  await page.keyboard.press(M + '+z'); await frame()
  const t5 = await label()
  check('undo restores the font size', t5.fontSize === t.fontSize, String(t5.fontSize))
}

check('no page errors', errors.length === 0, errors.join(' | '))
const stray = await ed(() => window.__stray)
if (stray) console.log('dropped ' + stray + ' pointermoves from the real mouse during cursor checks')
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
await rm(profile, { recursive: true, force: true })
const failed = results.filter((x) => !x.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

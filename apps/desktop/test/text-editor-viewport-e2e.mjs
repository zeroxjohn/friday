// End-to-end check that an open text editor stays on its text when the board pans or zooms, as in Excalidraw, and that
// a shape and its bound text always move as one, through real input in the real app.
// node test/text-editor-viewport-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-text-editor-viewport-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const profile = await mkdtemp(join(tmpdir(), 'friday-text-editor-viewport-e2e-'))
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
const frame = () => page.waitForTimeout(60)
const els = () => ed(() => window.__friday.scene.elements)
const get = (id) => ed((id) => window.__friday.scene.get(id), id)
const sel = () => ed(() => [...window.__friday.selection])
const viewport = () => ed(() => ({ ...window.__friday.viewport }))
const toScreen = (x, y) => ed(([x, y]) => window.__friday.worldToScreen(x, y), [x, y])
const centre = (e) => [e.x + e.width / 2, e.y + e.height / 2]
const near = (a, b, d = 1.5) => Math.abs(a - b) <= d
const drag = async (x0, y0, x1, y1, steps = 12) => { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps }); await page.mouse.up(); await frame() }
const reset = async () => { await ed(() => { window.__friday.load([]); window.__friday.centerOrigin(); window.__friday.applyStyle({ fontSize: 20, fontFamily: 'hand', textAlign: 'left', strokeColor: '#1e1e1e', backgroundColor: 'transparent' }) }); await frame() }
const esc = async () => { await page.keyboard.press('Escape'); await frame() }
const labelOf = async (id) => (await els()).find((t) => t.type === 'text' && t.containerId === id)
async function shape(key, x0, y0, x1, y1) {
  await page.keyboard.press(key)
  await drag(x0, y0, x1, y1)
  return (await els()).at(-1)
}
// the editor's box in canvas pixels: its top-left (a free text's anchor) and its centre (a bound text's anchor)
const editor = () => ed(() => {
  const t = document.querySelector('.text-editor')
  if (!t) return null
  const r = t.getBoundingClientRect(), h = document.querySelector('.canvas-host').getBoundingClientRect()
  return { x: r.x - h.x, y: r.y - h.y, w: r.width, cx: r.x - h.x + r.width / 2, cy: r.y - h.y + r.height / 2, focused: document.activeElement === t, value: t.value }
})
async function freeEditorOnText(id) {
  const [e, t] = [await editor(), await get(id)]
  const [sx, sy] = await toScreen(t.x, t.y)
  return { ok: !!e && near(e.x, sx) && near(e.y, sy), detail: JSON.stringify({ editor: e && [e.x, e.y], text: [sx, sy] }) }
}
async function boundEditorOnText(id) {
  const [e, t] = [await editor(), await get(id)]
  const [sx, sy] = await toScreen(...centre(t))
  return { ok: !!e && near(e.cx, sx) && near(e.cy, sy), detail: JSON.stringify({ editor: e && [e.cx, e.cy], text: [sx, sy] }) }
}

// ---------- John's report: edit a free text, then pan the board with the trackpad ----------
await reset()
await page.mouse.dblclick(700, 300)
await page.waitForSelector('.text-editor')
await page.keyboard.type('subagents')
await frame()
let t = (await els()).find((e) => e.type === 'text')
const start = { x: t.x, y: t.y }
let at = await freeEditorOnText(t.id)
check('the editor opens on its text', at.ok, at.detail)

let v0 = await viewport()
await page.mouse.move(400, 600)
await page.mouse.wheel(120, 80)
await frame()
let v1 = await viewport()
at = await freeEditorOnText(t.id)
check('a trackpad pan moves the board', near(v1.scrollX - v0.scrollX, -120 / v0.zoom) && near(v1.scrollY - v0.scrollY, -80 / v0.zoom), JSON.stringify({ v0, v1 }))
check('the open editor moves with the board (it stays on its text)', at.ok, at.detail)
t = await get(t.id)
check('the text keeps its place on the board', t.x === start.x && t.y === start.y, JSON.stringify({ start, now: [t.x, t.y] }))
let e = await editor()
check('the editor stays open and focused through the pan', e?.focused && e.value === 'subagents', JSON.stringify(e))
await page.screenshot({ path: out + '/01-free-text-after-pan.png' })

// a wheel over the editor itself pans the board too, as in Excalidraw
e = await editor()
v0 = await viewport()
await page.mouse.move(e.cx, e.cy)
await page.mouse.wheel(-60, 40)
await frame()
v1 = await viewport()
at = await freeEditorOnText(t.id)
check('a wheel over the editor pans the board', near(v1.scrollX - v0.scrollX, 60 / v0.zoom) && near(v1.scrollY - v0.scrollY, -40 / v0.zoom), JSON.stringify({ v0, v1 }))
check('and the editor follows', at.ok, at.detail)

// a pinch (ctrl + wheel) zooms the board under the editor
const w0 = (await editor()).w
v0 = await viewport()
await page.mouse.move(400, 600)
await page.keyboard.down('Control')
await page.mouse.wheel(0, -40)
await page.keyboard.up('Control')
await frame()
v1 = await viewport()
at = await freeEditorOnText(t.id)
e = await editor()
check('a pinch zooms the board while the text is open', v1.zoom > v0.zoom * 1.2, JSON.stringify({ z0: v0.zoom, z1: v1.zoom }))
check('the editor stays on its text and scales with the zoom', at.ok && near(e.w / w0, v1.zoom / v0.zoom, 0.05), at.detail + ' ' + JSON.stringify({ w0, w1: e.w }))

// typing still goes to the same text, and Escape leaves it where it was on the board
await page.keyboard.type('!')
await frame()
await esc()
t = await get(t.id)
check('typing after the pan edits the same text', t.text === 'subagents!' && (await els()).length === 1, JSON.stringify(t.text))
check('the committed text is where it was written', t.x === start.x && t.y === start.y, JSON.stringify([t.x, t.y]))
await page.screenshot({ path: out + '/02-free-text-committed.png' })

// ---------- the same for a text bound inside a shape ----------
await reset()
let r = await shape('r', 520, 300, 760, 440)
await page.keyboard.press('Enter')
await page.waitForSelector('.text-editor')
await page.keyboard.type('Queue consumer')
await frame()
t = await labelOf(r.id)
at = await boundEditorOnText(t.id)
check('the label editor opens on the shape', at.ok, at.detail)
await page.mouse.move(300, 650)
await page.mouse.wheel(-150, 90)
await frame()
at = await boundEditorOnText(t.id)
check('a pan moves the label editor with its shape', at.ok, at.detail)
await page.screenshot({ path: out + '/03-bound-text-after-pan.png' })
await esc()
r = await get(r.id); t = await labelOf(r.id)
check('the label is still centred in its shape after the pan', near(centre(t)[0], centre(r)[0], 0.5) && near(centre(t)[1], centre(r)[1], 0.5))

// ---------- a shape and its bound text always move as one ----------
// a drag that starts on the text moves the shape and the text
await page.mouse.click(300, 150); await frame()
let [tx, ty] = await toScreen(...centre(t))
await drag(tx, ty, tx + 140, ty + 60)
let r2 = await get(r.id), t2 = await get(t.id)
check('a drag that starts on the text moves its shape', near(r2.x - r.x, 140) && near(r2.y - r.y, 60), JSON.stringify({ dx: r2.x - r.x, dy: r2.y - r.y }))
check('and the text with it', near(centre(t2)[0], centre(r2)[0], 0.5) && near(centre(t2)[1], centre(r2)[1], 0.5))
check('the drag selects the shape, not its text', JSON.stringify(await sel()) === JSON.stringify([r.id]), JSON.stringify(await sel()))
await page.keyboard.press(M + '+z'); await frame()
let r3 = await get(r.id), t3 = await get(t.id)
check('one undo takes both back', near(r3.x, r.x, 0.01) && near(r3.y, r.y, 0.01) && near(t3.x, t.x, 0.01) && near(t3.y, t.y, 0.01), JSON.stringify({ r: [r3.x, r.x], t: [t3.x, t.x] }))

// while the label is open, a press on the shape's edge closes the editor and leaves the text inside the shape
r = await get(r.id)
const [ix, iy] = await toScreen(r.x + 30, r.y + 25)
await page.mouse.dblclick(ix, iy)
await page.waitForSelector('.text-editor')
const [ex, ey] = await toScreen(r.x + 2, r.y + r.height / 2)
await drag(ex, ey, ex + 80, ey + 40)
r2 = await get(r.id); t2 = await labelOf(r.id)
check('a drag on the shape while its label is open never splits them', !(await editor()) && near(centre(t2)[0], centre(r2)[0], 0.5) && near(centre(t2)[1], centre(r2)[1], 0.5), JSON.stringify({ t: centre(t2), r: centre(r2) }))

// two labelled shapes selected together move, nudge and undo with their texts
await reset()
const a = await shape('r', 300, 300, 480, 400)
await page.keyboard.press('Enter'); await page.waitForSelector('.text-editor'); await page.keyboard.type('A'); await esc()
const b = await shape('r', 600, 300, 780, 400)
await page.keyboard.press('Enter'); await page.waitForSelector('.text-editor'); await page.keyboard.type('B'); await esc()
await page.mouse.click(200, 150); await frame()
await drag(250, 250, 850, 450)
check('a marquee selects both shapes', (await sel()).includes(a.id) && (await sel()).includes(b.id), JSON.stringify(await sel()))
const ta0 = await labelOf(a.id)
;[tx, ty] = await toScreen(...centre(ta0))
await drag(tx, ty, tx + 50, ty + 70)
await page.keyboard.press('ArrowRight'); await frame()
let together = true
for (const s of [a, b]) {
  const sr = await get(s.id), st = await labelOf(s.id)
  if (!(near(sr.x - s.x, 51) && near(sr.y - s.y, 70) && near(centre(st)[0], centre(sr)[0], 0.5) && near(centre(st)[1], centre(sr)[1], 0.5))) together = false
}
check('a drag from one label and an arrow-key nudge move both shapes with their texts', together)
await page.keyboard.press(M + '+z'); await frame()
await page.keyboard.press(M + '+z'); await frame()
let back = true
for (const s of [a, b]) { const sr = await get(s.id), st = await labelOf(s.id); if (!(near(sr.x, s.x, 0.01) && near(centre(st)[0], centre(sr)[0], 0.5))) back = false }
check('two undos (nudge, then drag) take both shapes and texts back', back)
await page.screenshot({ path: out + '/04-multi-select.png' })

check('no page errors', errors.length === 0, errors.join(' | '))
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
await rm(profile, { recursive: true, force: true })
const failed = results.filter((x) => !x.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

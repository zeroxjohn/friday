// End-to-end check of text bound inside shapes (Excalidraw's containerId model), through real input in the real app.
// node test/bound-text-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces a Retina scale factor. FRIDAY_E2E_VIDEO=<dir> records it.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-bound-text-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const video = process.env.FRIDAY_E2E_VIDEO
const profile = await mkdtemp(join(tmpdir(), 'friday-bound-text-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []
let app, page

async function launch() {
  app = await electron.launch({
    args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
    env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile },
    ...(video ? { recordVideo: { dir: video, size: { width: 1440, height: 900 } } } : {}),
  })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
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
const frame = () => page.waitForTimeout(video ? 250 : 60)
const els = () => ed(() => window.__friday.scene.elements)
const get = (id) => ed((id) => window.__friday.scene.get(id), id)
const sel = () => ed(() => [...window.__friday.selection])
const texts = async () => (await els()).filter((e) => e.type === 'text')
const toScreen = (x, y) => ed(([x, y]) => window.__friday.worldToScreen(x, y), [x, y])
const centre = (e) => [e.x + e.width / 2, e.y + e.height / 2]
const near = (a, b, d = 1.5) => Math.abs(a - b) <= d
const editor = () => ed(() => { const t = document.querySelector('.text-editor'); if (!t) return null; const r = t.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, focused: document.activeElement === t, value: t.value, start: t.selectionStart, align: t.style.textAlign } })
const drag = async (x0, y0, x1, y1, steps = 12) => { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps }); await page.mouse.up(); await frame() }
const reset = async () => { await ed(() => { window.__friday.load([]); window.__friday.centerOrigin(); window.__friday.applyStyle({ fontSize: 20, fontFamily: 'hand', textAlign: 'left', strokeColor: '#1e1e1e', backgroundColor: 'transparent' }) }); await frame() }
async function shape(key, x0, y0, x1, y1) {
  await page.keyboard.press(key)
  await drag(x0, y0, x1, y1)
  return (await els()).at(-1)
}
async function write(text) {
  await page.waitForSelector('.text-editor')
  if (text) await page.keyboard.type(text, { delay: video ? 40 : 0 })
  await frame()
}
const esc = async () => { await page.keyboard.press('Escape'); await frame() }
const labelOf = async (id) => (await texts()).find((t) => t.containerId === id)

await launch()

// ---------- double-click the centre of a shape: the text locks into it ----------
await reset()
let r = await shape('r', 520, 300, 760, 440)
await page.mouse.dblclick(640 + 12, 370 - 10)
await page.waitForSelector('.text-editor')
let caret = await editor()
check('double-click near the centre opens the editor in the middle of the shape', caret && near(caret.cx, 640, 2) && near(caret.cy, 370, 2) && caret.focused && caret.align === 'center', JSON.stringify(caret))
await write('Queue consumer')
let t = await labelOf(r.id)
check('the text is bound to the shape (containerId)', t && t.text === 'Queue consumer' && t.textAlign === 'center' && t.verticalAlign === 'middle', JSON.stringify(t && { c: t.containerId, a: t.textAlign, v: t.verticalAlign }))
await esc()
r = await get(r.id); t = await get(t.id)
check('the text is centred both ways in the shape', near(centre(t)[0], centre(r)[0], 0.5) && near(centre(t)[1], centre(r)[1], 0.5), JSON.stringify({ t: centre(t), r: centre(r) }))
check('Escape leaves the shape selected, not its text', JSON.stringify(await sel()) === JSON.stringify([r.id]), JSON.stringify(await sel()))
await page.screenshot({ path: out + '/01-bound-centre.png' })

// moving the shape moves its text
await drag(580, 300, 780, 400)
let r2 = await get(r.id); t = await get(t.id)
check('dragging the shape moves its text with it', near(r2.x - r.x, 200) && near(centre(t)[0], centre(r2)[0], 0.5) && near(centre(t)[1], centre(r2)[1], 0.5), JSON.stringify({ dx: r2.x - r.x, t: centre(t), r: centre(r2) }))
check('the moved text is not selected on its own', !(await sel()).includes(t.id))
await page.keyboard.press('ArrowLeft'); await frame()
t = await get(t.id); r2 = await get(r.id)
check('arrow-key nudge moves the text too', near(centre(t)[0], centre(r2)[0], 0.5))

// a click on the text of a transparent shape selects the shape
await page.mouse.click(400, 150); await frame()
const [tx, ty] = await toScreen(...centre(t))
await page.mouse.click(tx, ty); await frame()
check('a click on the text selects its shape', JSON.stringify(await sel()) === JSON.stringify([r.id]), JSON.stringify(await sel()))

// double-click anywhere in a shape that has a text edits that text
await page.mouse.click(400, 150); await frame()
const [ix, iy] = await toScreen(r2.x + 30, r2.y + 25)
await page.mouse.dblclick(ix, iy)
await page.waitForSelector('.text-editor')
caret = await editor()
check('double-click off-centre in a shape with a text edits its text', caret?.value === 'Queue consumer' && (await texts()).length === 1, JSON.stringify(caret))
await esc()

// ---------- double-click away from the centre: a free text, not locked ----------
await reset()
r = await shape('r', 520, 300, 760, 440)
await page.mouse.click(400, 150); await frame()
await page.mouse.dblclick(560, 420)
await write('free')
caret = await editor()
await esc()
t = (await texts())[0]
check('double-click away from the centre writes a free text at the point', t && !t.containerId && t.textAlign === 'left' && near(t.x, -160, 1), JSON.stringify(t && { c: t.containerId, x: t.x, a: t.textAlign }))
await page.mouse.click(400, 150); await frame()
await drag(640, 300, 640, 200)
const tAfter = await get(t.id); r2 = await get(r.id)
check('moving the shape leaves a free text where it was', near(r2.y, r.y - 100) && near(tAfter.y, t.y) && near(tAfter.x, t.x), JSON.stringify({ ry: r2.y, ty: [t.y, tAfter.y] }))
await page.screenshot({ path: out + '/02-free-text-left-behind.png' })

// 30 canvas units is the edge (Excalidraw TEXT_TO_CENTER_SNAP_THRESHOLD)
for (const [d, bound] of [[26, true], [34, false]]) {
  await reset()
  r = await shape('r', 520, 300, 760, 440)
  await page.mouse.click(400, 150); await frame()
  await page.mouse.dblclick(640 + d, 370)
  await write('x'); await esc()
  t = (await texts())[0]
  check(`double-click ${d} units from the centre ${bound ? 'binds' : 'does not bind'}`, !!t?.containerId === bound)
}

// ⌥ double-click at the centre: a free text over the shape
await reset()
r = await shape('r', 520, 300, 760, 440)
await page.mouse.click(400, 150); await frame()
await page.keyboard.down('Alt'); await page.mouse.dblclick(640, 370); await page.keyboard.up('Alt')
await write('over'); await esc()
t = (await texts())[0]
check('⌥ double-click at the centre writes a free text', t && !t.containerId)

// a filled shape counts the whole inside as its centre
await reset()
await ed(() => window.__friday.applyStyle({ backgroundColor: '#a5d8ff' }))
r = await shape('r', 520, 300, 760, 440)
await page.mouse.click(400, 150); await frame()
await page.mouse.dblclick(550, 320)
await write('filled'); await esc()
t = await labelOf(r.id)
check('double-click anywhere in a filled shape binds', !!t)

// double-click on the outline of a transparent shape binds too
await reset()
r = await shape('r', 520, 300, 760, 440)
await page.mouse.click(400, 150); await frame()
await page.mouse.dblclick(520, 330)
await write('edge'); await esc()
check('double-click on the outline binds', !!(await labelOf(r.id)))

// ---------- Enter on a selected shape ----------
await reset()
r = await shape('r', 520, 300, 760, 440)
check('a drawn shape is selected', JSON.stringify(await sel()) === JSON.stringify([r.id]))
await page.keyboard.press('Enter')
caret = await editor()
check('Enter on a selected shape opens its text editor at the centre', caret && near(caret.cx, 640, 2) && near(caret.cy, 370, 2), JSON.stringify(caret))
await write('Enter'); await esc()
await page.keyboard.press('Enter')
caret = await editor()
check('Enter again edits the same text', caret?.value === 'Enter' && (await texts()).length === 1)
await esc()

// ---------- wrapping and the shape's height ----------
await reset()
r = await shape('r', 560, 330, 720, 410)
await page.keyboard.press('Enter')
await write('the quick brown fox jumps over the lazy dog')
t = await labelOf(r.id); r2 = await get(r.id)
const lines = await ed((id) => { const e = window.__friday.scene.get(id); return e.height / (e.fontSize * e.lineHeight) }, t.id)
check('a long text wraps to the inner width of the shape', near(t.width, r2.width - 10, 0.01) && lines > 1, JSON.stringify({ w: t.width, cw: r2.width, lines }))
check('the shape grows taller to hold the text', r2.height > 80 && near(r2.height, t.height + 10, 1), JSON.stringify({ h: r2.height, th: t.height }))
const fit = await ed(() => { const t = document.querySelector('.text-editor'); return { scroll: t.scrollHeight, client: t.clientHeight } })
check('the editor wraps the text onto as many lines as the canvas', fit.scroll <= fit.client + 1, JSON.stringify(fit))
check('the shape keeps its width', near(r2.width, 160), JSON.stringify({ w0: r.width, w: r2.width, lines: await ed((id) => { const t = window.__friday.scene.get(id); const c = document.createElement('canvas').getContext('2d'); c.font = t.fontSize + 'px Virgil'; return t.text }, t.id) }))
await page.screenshot({ path: out + '/03-wrapped-grown.png' })
await page.keyboard.press(M + '+a'); await page.keyboard.type('ok'); await frame()
r2 = await get(r.id)
check('as the text gets shorter the shape shrinks back to its first height, no further', near(r2.height, 80), String(r2.height))
await esc()
await page.keyboard.press(M + '+z'); await frame()
check('one undo removes the text and the growth', !(await labelOf(r.id)) && near((await get(r.id)).height, 80))
await page.keyboard.press(M + '+Shift+z'); await frame()
check('redo brings the text back', (await labelOf(r.id))?.text === 'ok')

// worst cases (break-ui): an unbreakable word, emoji and CJK, a one-letter shape
for (const [name, text] of [['an unbreakable word', 'https://example.com/a/very/long/unbreakable/path/segment'], ['emoji and CJK', '数据库 🚀 キュー 消费者 ✅ 다시 시도']]) {
  await reset()
  const s = await shape('r', 560, 330, 720, 410)
  await page.keyboard.press('Enter'); await write(text)
  const f = await ed(() => { const t = document.querySelector('.text-editor'); return { scroll: t.scrollHeight, client: t.clientHeight } })
  await esc()
  const lt = await labelOf(s.id), ls = await get(s.id)
  check(name + ' wraps inside the shape without widening it', near(ls.width, 160) && ls.height >= lt.height + 10 - 0.5 && f.scroll <= f.client + 1, JSON.stringify({ w: ls.width, h: ls.height, th: lt.height, f }))
  await page.screenshot({ path: out + '/05-worst-' + name.replace(/\W+/g, '-') + '.png' })
}
await reset()
const tiny = await shape('r', 600, 360, 606, 366)
await page.keyboard.press('Enter'); await write('W'); await esc()
const tg = await get(tiny.id), tt = await labelOf(tiny.id)
check('a shape too small for one letter grows to hold it', tg.width >= 20 && tg.height >= tt.height + 10 - 0.5, JSON.stringify({ w: tg.width, h: tg.height }))
await reset()
r = await shape('r', 560, 330, 720, 410)
await page.keyboard.press('Enter'); await write('ok'); await esc()

// resizing the shape rewraps the text, and the shape cannot get shorter than its text
await ed(() => window.__friday.applyStyle({}))
await page.keyboard.press('Enter'); await page.keyboard.press(M + '+a'); await write('one two three four five six'); await esc()
r = await get(r.id)
let [ex, ey] = await toScreen(r.x + r.width, r.y + r.height)
await drag(ex, ey, ex + 160, ey)
r2 = await get(r.id); t = await labelOf(r.id)
check('widening the shape rewraps the text to the new width', near(t.width, r2.width - 10, 0.01) && near(centre(t)[0], centre(r2)[0], 0.5), JSON.stringify({ tw: t.width, w: r2.width }))
;[ex, ey] = await toScreen(r2.x + r2.width, r2.y + r2.height)
await drag(ex, ey, ex, ey - 200)
r2 = await get(r.id); t = await labelOf(r.id)
check('a shape cannot be resized shorter than its text', r2.height >= t.height + 10 - 0.5, JSON.stringify({ h: r2.height, th: t.height }))

// ---------- style of a selected shape reaches its text ----------
await page.mouse.click(...(await toScreen(r2.x + 1, r2.y + r2.height / 2))); await frame()
const panel = await ed(() => [...document.querySelectorAll('.properties legend')].map((l) => l.firstChild?.textContent))
check('a selected shape with a text shows the text controls and Position', panel.includes('Font size') && panel.includes('Position'), panel.join(','))
await page.click('button[aria-label="XL"]'); await frame()
t = await labelOf(r.id); r2 = await get(r.id)
check('font size on the shape applies to its text, and the shape grows', t.fontSize === 36 && r2.height >= t.height + 10 - 0.5, JSON.stringify({ fs: t.fontSize, h: r2.height, th: t.height }))
await page.click('button[aria-label="Top"]'); await frame()
t = await labelOf(r.id); r2 = await get(r.id)
check('Position top puts the text at the top of the shape', t.verticalAlign === 'top' && near(t.y, r2.y + 5, 0.5), JSON.stringify({ ty: t.y, ry: r2.y }))
await page.click('fieldset:has(legend:text("Stroke")) button[aria-label="#e03131"]'); await frame()
check('stroke colour on the shape colours its text', (await labelOf(r.id)).strokeColor === '#e03131')
await ed(() => window.__friday.applyStyle({ fontSize: 20, strokeColor: '#1e1e1e', verticalAlign: 'middle' }))

// ---------- delete, undo ----------
await reset()
r = await shape('r', 520, 300, 760, 440)
await page.keyboard.press('Enter'); await write('gone'); await esc()
await page.keyboard.press('Backspace'); await frame()
check('deleting the shape deletes its text', (await els()).length === 0)
await page.keyboard.press(M + '+z'); await frame()
check('undo brings both back, still bound', (await labelOf(r.id))?.text === 'gone')
await page.keyboard.press('Enter'); await page.keyboard.press(M + '+a'); await page.keyboard.press('Backspace'); await esc()
check('emptying the text deletes the text, keeps the shape selected', (await texts()).length === 0 && JSON.stringify(await sel()) === JSON.stringify([r.id]))

// ---------- duplicate, copy and paste ----------
await reset()
r = await shape('r', 520, 300, 760, 440)
await page.keyboard.press('Enter'); await write('copy me'); await esc()
await page.keyboard.press(M + '+d'); await frame()
let all = await els()
let shapes = all.filter((e) => e.type === 'rectangle'), labels = all.filter((e) => e.type === 'text')
check('duplicate copies the shape with its text, bound to the copy', shapes.length === 2 && labels.length === 2 && new Set(labels.map((l) => l.containerId)).size === 2 && labels.every((l) => shapes.some((s) => s.id === l.containerId)))
let now = await sel()
check('only the copied shape is selected', now.length === 1 && shapes.some((s) => s.id === now[0]) && now[0] !== r.id)
await page.keyboard.press(M + '+c')
await page.mouse.move(300, 650)
await page.keyboard.press(M + '+v'); await frame()
all = await els(); shapes = all.filter((e) => e.type === 'rectangle'); labels = all.filter((e) => e.type === 'text')
now = await sel()
const pasted = shapes.find((s) => s.id === now[0])
const pl = labels.find((l) => l.containerId === pasted?.id)
check('copy and paste bring the text along, bound and centred', shapes.length === 3 && labels.length === 3 && pl && near(centre(pl)[1], centre(pasted)[1], 0.5))
// ⌥-drag duplicates too
await page.mouse.click(400, 150); await frame()
const [ax, ay] = await toScreen(r.x, r.y + 40)
await page.keyboard.down('Alt'); await drag(ax, ay, ax, ay + 300); await page.keyboard.up('Alt')
all = await els()
check('⌥-drag duplicates the shape with its text', all.filter((e) => e.type === 'rectangle').length === 4 && all.filter((e) => e.type === 'text' && e.containerId).length === 4)

// ---------- unbind and bind ----------
await reset()
r = await shape('r', 520, 300, 760, 440)
await page.keyboard.press('Enter'); await write('Unbind me'); await esc()
t = await labelOf(r.id)
await page.click('button[aria-label="Unbind text"]'); await frame()
let ft = await get(t.id)
check('Unbind text frees the text where it was drawn', !ft.containerId && near(centre(ft)[0], centre(t)[0], 1) && near(centre(ft)[1], centre(t)[1], 1), JSON.stringify({ was: centre(t), now: centre(ft) }))
check('after unbind the shape and its text are selected', (await sel()).length === 2)
await page.mouse.click(400, 150); await frame()
await drag(640, 300, 640, 200)
check('the freed text no longer follows the shape', near((await get(t.id)).y, ft.y))
await page.keyboard.press(M + '+a'); await frame()
await page.click('button[aria-label="Bind text"]'); await frame()
t = await get(t.id); r2 = await get(r.id)
check('Bind text puts a free text back into the shape, centred', t.containerId === r.id && near(centre(t)[1], centre(r2)[1], 0.5) && JSON.stringify(await sel()) === JSON.stringify([r.id]))

// ---------- arrows, rotation, ellipse and diamond ----------
await reset()
r = await shape('r', 420, 300, 620, 420)
await page.keyboard.press('Enter'); await write('API'); await esc()
const r3 = await shape('r', 860, 300, 1060, 420)
await page.keyboard.press('a'); await drag(625, 360, 855, 360)
const arrow = (await els()).find((e) => e.type === 'arrow')
check('an arrow drawn from the shape binds to the shape, not its text', arrow.startBinding?.elementId === r.id && arrow.endBinding?.elementId === r3.id, JSON.stringify([arrow.startBinding?.elementId, arrow.endBinding?.elementId]))
await page.mouse.click(460, 300); await frame()
await drag(460, 300, 460, 200)
const arrow2 = await get(arrow.id); t = await labelOf(r.id); r2 = await get(r.id)
check('moving the shape moves its text and its arrow', near(centre(t)[1], centre(r2)[1], 0.5) && near(arrow2.y, arrow.y - 100, 30))
await ed((id) => { const e = window.__friday; e.setSelection([id]) }, r.id); await frame()
r2 = await get(r.id)
const [hx, hy] = await toScreen(r2.x + r2.width / 2, r2.y - 30 / (await ed(() => window.__friday.viewport.zoom)))
await drag(hx, hy, hx + 120, hy + 40)
t = await labelOf(r.id); r2 = await get(r.id)
check('rotating the shape turns its text with it, about the same centre', r2.angle !== 0 && near(t.angle, r2.angle, 1e-9) && near(centre(t)[0], centre(r2)[0], 0.5) && near(centre(t)[1], centre(r2)[1], 0.5), JSON.stringify({ a: r2.angle, ta: t.angle }))
const el1 = await shape('o', 380, 560, 600, 700)
await page.keyboard.press('Enter'); await write('an ellipse holds this text inside it'); await esc()
const d1 = await shape('d', 760, 540, 1000, 720)
await page.keyboard.press('Enter'); await write('a diamond too'); await esc()
const el2 = await get(el1.id), elt = await labelOf(el1.id), dl = await labelOf(d1.id), d2 = await get(d1.id)
check('an ellipse wraps its text to the box inside it', near(elt.width, Math.round(el2.width / 2 * Math.SQRT2) - 10, 0.01))
check('a diamond wraps its text to its inner half', near(dl.width, Math.round(d2.width / 2) - 10, 0.01))
for (const theme of ['light', 'dark']) {
  await ed((th) => { window.__friday.setTheme(th); window.__friday.setSelection([]) }, theme); await frame(); await page.waitForTimeout(150)
  await page.screenshot({ path: out + '/04-shapes-' + theme + '.png' })
}
await ed(() => window.__friday.setTheme('light'))

// ---------- older boards, Excalidraw files, agents ----------
await ed(() => window.__friday.load([
  { id: 'old-r', type: 'rectangle', x: 0, y: 0, width: 200, height: 100, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: true, groupIds: [], locked: false },
  { id: 'old-t', type: 'text', x: 60, y: 38, width: 80, height: 25, angle: 0, seed: 2, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false, text: 'old', fontSize: 20, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25 },
  { id: 'orphan', type: 'text', containerId: 'nope', verticalAlign: 'middle', x: 300, y: 0, width: 50, height: 25, angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false, text: 'a b c', fontSize: 20, fontFamily: 'hand', textAlign: 'center', lineHeight: 1.25 },
]))
const old = await get('old-t')
check('a board saved before bound text loads with its texts unchanged and free', old && !old.containerId && old.x === 60 && old.y === 38)
check('a text whose shape is gone loads as a free text', !(await get('orphan')).containerId)
await ed(() => window.__friday.pasteText(JSON.stringify({ type: 'excalidraw/clipboard', elements: [
  { id: 'xr', type: 'rectangle', x: 0, y: 0, width: 160, height: 70, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', boundElements: [{ type: 'text', id: 'xt' }] },
  { id: 'xt', type: 'text', x: 10, y: 20, width: 140, height: 50, text: 'Excalidraw\nlabel', originalText: 'Excalidraw label', fontSize: 20, fontFamily: 1, textAlign: 'center', verticalAlign: 'middle', containerId: 'xr', lineHeight: 1.25 },
] })))
all = await els()
const xr = all.find((e) => e.type === 'rectangle' && e.width === 160), xt = all.find((e) => e.type === 'text' && e.containerId)
check('an Excalidraw label imports bound, with its unwrapped text', xr && xt && xt.containerId === xr.id && xt.text === 'Excalidraw label' && near(centre(xt)[1], centre(xr)[1], 0.5), JSON.stringify(xt && { c: xt.containerId, t: xt.text }))

// ---------- the binding is saved in the board library ----------
await reset()
r = await shape('r', 520, 300, 760, 440)
await page.keyboard.press('Enter'); await write('saved label'); await esc()
await ed(() => window.__fridayBoards.flush())
check('no page errors before restart', errors.length === 0, errors.join(' | '))
await quit()
await launch()
await page.waitForTimeout(300)
all = await els()
const sr = all.find((e) => e.type === 'rectangle'), st = all.find((e) => e.type === 'text')
check('after a restart the text is still bound to its shape', sr && st && st.containerId === sr.id && st.text === 'saved label', JSON.stringify(st && { c: st.containerId, r: sr?.id }))
if (sr) {
  const [sx, sy] = await toScreen(sr.x + 1, sr.y + sr.height / 2)
  await page.mouse.click(sx, sy); await frame()
  await drag(sx, sy, sx + 100, sy + 50)
  const st2 = await get(st.id), sr2 = await get(sr.id)
  check('and still moves with it', near(centre(st2)[0], centre(sr2)[0], 0.5) && near(sr2.x - sr.x, 100))
}

check('no page errors', errors.length === 0, errors.join(' | '))
await quit()
await rm(profile, { recursive: true, force: true })
const failed = results.filter((x) => !x.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

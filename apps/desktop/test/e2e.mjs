// End-to-end check of friday v0 through real input events in the real Electron app.
// node test/e2e.mjs <shots-dir> [excalidraw files...]
// FRIDAY_E2E_DPR=2 forces a Retina scale factor on any display.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-e2e'
const imports = process.argv.slice(3)
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }

const dpr = process.env.FRIDAY_E2E_DPR
const profile = await mkdtemp(join(tmpdir(), 'friday-e2e-'))
const app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!s.includes('Debugger')) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
// Real mouse events from a person using this Mac would mix with the test's input, so the window
// ignores the OS pointer; Playwright's input goes straight to the page and still arrives.
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForSelector('.canvas-overlay')
await page.waitForFunction(() => window.__friday)
const ed = (fn, arg) => page.evaluate(fn, arg)
const state = () => ed(() => { const e = window.__friday; return { n: e.scene.elements.length, sel: [...e.selection], tool: e.tool, zoom: e.viewport.zoom, scrollX: e.viewport.scrollX, theme: e.theme, types: e.scene.elements.map((x) => x.type) } })
const el = (id) => ed((id) => window.__friday.scene.get(id), id)
const toScreen = (x, y) => ed(([x, y]) => window.__friday.worldToScreen(x, y), [x, y])
const frame = () => page.waitForTimeout(60)
const drag = async (x0, y0, x1, y1, steps = 12) => {
  await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps }); await page.mouse.up()
  await frame()
}
const M = process.platform === 'darwin' ? 'Meta' : 'Control'

// this suite places the pointer in window coordinates on a full-window canvas, so it hides the boards sidebar
// first (test/boards-e2e.mjs covers the sidebar and a canvas next to it)
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
await ed(() => { window.__friday.load([]); window.__friday.centerOrigin() })
await page.mouse.click(700, 500)

// arrows and lines are not selected once drawn, and the tool goes back to selection (or stays with tool lock)
{
  const last = async () => ed(() => window.__friday.scene.elements.at(-1))
  const clickClick = async (key, pts, finish) => {
    await page.keyboard.press(key)
    await page.mouse.move(...pts[0]); await page.mouse.down(); await page.mouse.up()
    for (const p of pts.slice(1)) { await page.mouse.move(...p, { steps: 6 }); await page.mouse.down(); await page.mouse.up() }
    await finish()
    await frame()
  }
  for (const [key, type] of [['a', 'arrow'], ['l', 'line']]) {
    await ed(() => window.__friday.load([]))
    await page.keyboard.press(key)
    await drag(300, 150, 460, 200)
    let s = await state()
    check('drag-drawn ' + type + ' is not selected', s.n === 1 && s.types[0] === type && s.sel.length === 0, s.sel.length + ' selected')
    check('tool returns to selection after a drag-drawn ' + type, s.tool === 'selection', s.tool)

    await ed(() => window.__friday.load([]))
    await clickClick(key, [[300, 150], [400, 220], [500, 180]], async () => { await page.mouse.click(500, 180) })
    s = await state()
    let pts = s.n === 1 ? (await last()).points.length : 0
    check('click-click ' + type + ' (click last point) is not selected', s.n === 1 && s.sel.length === 0 && pts === 3, s.sel.length + ' selected, ' + pts + ' points')
    check('tool returns to selection after a click-click ' + type, s.tool === 'selection', s.tool)

    await ed(() => window.__friday.load([]))
    await clickClick(key, [[300, 150], [400, 220], [500, 180]], async () => { await page.keyboard.press('Enter') })
    s = await state()
    check('click-click ' + type + ' (Enter) is not selected', s.n === 1 && s.sel.length === 0 && s.tool === 'selection', s.sel.length + ' selected, tool ' + s.tool)

    await page.keyboard.press('q')
    await page.keyboard.press(key)
    await drag(300, 150, 460, 200)
    s = await state()
    check('with tool lock a drag-drawn ' + type + ' is not selected and the tool stays', s.sel.length === 0 && s.tool === type, s.sel.length + ' selected, tool ' + s.tool)
    await page.keyboard.press('q')
    await page.keyboard.press('Escape')
  }
  await ed(() => { window.__friday.load([]); window.__friday.centerOrigin() })
  await page.mouse.click(700, 500)
}

// hit testing, Excalidraw's rules: a selected shape drags from anywhere in its box, the edge tolerance is in screen px
{
  const setup = () => ed(() => {
    const e = window.__friday
    const mk = (type, x, y, w, h) => ({ ...e.base(type, x, y), width: w, height: h })
    const els = [mk('rectangle', -320, -90, 200, 140), mk('ellipse', 120, -90, 200, 140)]
    e.load(els); e.centerOrigin(); e.setSelection([])
    return els.map((x) => x.id)
  })
  const sel = async () => (await state()).sel
  let [rectId, ellId] = await setup()
  for (const [id, name] of [[rectId, 'rectangle'], [ellId, 'ellipse']]) {
    const a = await el(id)
    const [ex, ey] = await toScreen(a.x + a.width / 2, a.y)
    await page.mouse.click(ex, ey); await frame()
    check('click on the top edge selects the unfilled ' + name, (await sel()).join() === id)
    const [cx, cy] = await toScreen(a.x + a.width / 2, a.y + a.height / 2)
    await drag(cx, cy, cx + 60, cy + 30)
    const b = await el(id)
    check('drag from the centre moves the selected unfilled ' + name, Math.abs(b.x - a.x - 60) < 1 && Math.abs(b.y - a.y - 30) < 1 && (await sel()).join() === id, 'dx=' + (b.x - a.x).toFixed(1) + ' dy=' + (b.y - a.y).toFixed(1) + ' sel=' + (await sel()).length)
  }
  ;[rectId, ellId] = await setup()
  {
    const a = await el(rectId)
    const [cx, cy] = await toScreen(a.x + a.width / 2, a.y + a.height / 2)
    await page.mouse.click(cx, cy); await frame()
    check('click inside an unselected unfilled shape does not select it', (await sel()).length === 0)
    await ed((id) => window.__friday.setSelection([id]), rectId)
    await page.mouse.click(cx, cy); await frame()
    check('click (no drag) inside a selected unfilled shape deselects it', (await sel()).length === 0)
    await ed((id) => window.__friday.setSelection([id]), rectId)
    await page.mouse.click(700, 820); await frame()
    check('click on empty canvas far from any shape deselects', (await sel()).length === 0)
  }
  for (const z of [1, 2]) {
    ;[rectId, ellId] = await setup()
    await ed((z) => window.__friday.zoomAt(z), z)
    const r = await el(rectId), o = await el(ellId)
    // [name, id, world point on the outline, outward unit normal]
    const R = 32 / 4
    const spots = [
      ['rectangle top edge', rectId, [r.x + r.width / 2, r.y], [0, -1]],
      ['rectangle rounded corner', rectId, [r.x + R, r.y + R], [-Math.SQRT1_2, -Math.SQRT1_2]],
      ['ellipse right edge', ellId, [o.x + o.width, o.y + o.height / 2], [1, 0]],
    ]
    for (const [name, id, [wx, wy], [nx, ny]] of spots) {
      const [sx, sy] = await toScreen(wx, wy)
      for (const d of [0, 5, 8, -8]) {
        await page.mouse.click(700, 820); await frame()
        await page.mouse.click(sx + nx * d, sy + ny * d); await frame()
        const where = d === 0 ? 'on' : Math.abs(d) + ' px ' + (d > 0 ? 'outside' : 'inside')
        check('zoom ' + z * 100 + '%: click ' + where + ' the ' + name + ' selects it', (await sel()).join() === id, (await sel()).length + ' selected')
      }
    }
  }
  await ed(() => { window.__friday.load([]); window.__friday.centerOrigin() })
  await page.mouse.click(700, 500)
}

// arrows and lines, Excalidraw's rules: a selected 2-point arrow or line has no box, only point handles and a midpoint
// handle, and an arrow end binds to a shape near it and follows that shape
{
  const GAP = 6
  const setup = () => ed(() => {
    const e = window.__friday
    const mk = (type, x, y, w, h) => ({ ...e.base(type, x, y), width: w, height: h, rounded: false })
    const els = [mk('rectangle', -400, -100, 200, 140), mk('rectangle', 150, -100, 200, 140)]
    e.load(els); e.centerOrigin(); e.setSelection([])
    return els.map((x) => x.id)
  })
  const sel = async () => (await state()).sel
  const last = () => ed(() => window.__friday.scene.elements.at(-1))
  const ends = (a) => {
    const cx = a.x + a.width / 2, cy = a.y + a.height / 2, c = Math.cos(a.angle), s = Math.sin(a.angle)
    return a.points.map(([px, py]) => { const dx = a.x + px - cx, dy = a.y + py - cy; return [cx + dx * c - dy * s, cy + dx * s + dy * c] })
  }
  const endOf = (a) => ends(a).at(-1), startOf = (a) => ends(a)[0]
  // signed distance from a world point to a sharp rectangle's outline, negative inside
  const rectDist = (r, [x, y]) => {
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2, c = Math.cos(-r.angle), s = Math.sin(-r.angle)
    const lx = Math.abs(cx + (x - cx) * c - (y - cy) * s - cx) - r.width / 2, ly = Math.abs(cy + (x - cx) * s + (y - cy) * c - cy) - r.height / 2
    return lx > 0 || ly > 0 ? Math.hypot(Math.max(lx, 0), Math.max(ly, 0)) : Math.max(lx, ly)
  }
  const ink = (sx, sy) => page.evaluate(([sx, sy]) => {
    const c = document.querySelector('.canvas-overlay'), r = c.getBoundingClientRect(), d = devicePixelRatio
    const p = c.getContext('2d').getImageData(Math.round((sx - r.left) * d) - 2, Math.round((sy - r.top) * d) - 2, 5, 5).data
    let a = 0
    for (let i = 3; i < p.length; i += 4) a = Math.max(a, p[i])
    return a
  }, [sx, sy])
  const near = (p, q, tol = 1.5) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol
  const fmt = (p) => p ? '(' + p[0].toFixed(1) + ', ' + p[1].toFixed(1) + ')' : String(p)

  // linear selection
  let [aId, bId] = await setup()
  await page.keyboard.press('a')
  const [p0x, p0y] = await toScreen(-300, 150), [p1x, p1y] = await toScreen(-50, 250)
  await drag(p0x, p0y, p1x, p1y)
  let arrow = await last()
  const arrowId = arrow.id
  check('a drawn arrow in empty space binds to nothing', !arrow.startBinding && !arrow.endBinding)
  await page.mouse.click((p0x + p1x) / 2, (p0y + p1y) / 2); await frame()
  check('click on a 2-point arrow selects it', (await sel()).join() === arrowId)
  check('a selected 2-point arrow draws no bounding box', (await ink(p1x + 6, p0y - 6)) === 0 && (await ink(p0x - 6, p1y + 6)) === 0)
  check('a selected 2-point arrow draws its endpoint handles', (await ink(p0x + 5, p0y)) > 0 && (await ink(p1x + 5, p1y)) > 0)
  check('a selected 2-point arrow draws a midpoint handle', (await ink((p0x + p1x) / 2, (p0y + p1y) / 2 - 2)) > 0 || (await ink((p0x + p1x) / 2, (p0y + p1y) / 2 + 2)) > 0)
  await page.mouse.click(p1x - 20, p0y + 20); await frame()
  check('a press inside a selected 2-point arrow\'s box but off its line does not hit it', (await sel()).length === 0)
  await ed((id) => window.__friday.setSelection([id]), arrowId)
  await drag(p1x, p1y, p1x + 40, p1y + 30)
  arrow = await el(arrowId)
  check('dragging an endpoint moves only that point', near(endOf(arrow), [-10, 280]) && near(startOf(arrow), [-300, 150]) && arrow.points.length === 2, fmt(startOf(arrow)) + ' -> ' + fmt(endOf(arrow)))
  {
    const [ex, ey] = endOf(arrow), [mx, my] = await toScreen((-300 + ex) / 2, (150 + ey) / 2)
    await drag(mx, my, mx, my - 60)
    arrow = await el(arrowId)
    const mid = arrow.points.length === 3 ? ends(arrow)[1] : null
    const [wx, wy] = [(-300 + ex) / 2, (150 + ey) / 2 - 60]
    check('dragging the midpoint handle adds a bend point under the pointer', !!mid && near(mid, [wx, wy]) && near(startOf(arrow), [-300, 150]) && near(endOf(arrow), [ex, ey]), arrow.points.length + ' points, mid ' + fmt(mid))
    await ed((id) => window.__friday.setSelection([id]), arrowId); await frame()
    const b = await ed((id) => { const e = window.__friday; const a = e.scene.get(id); return [a.x, a.y, a.width, a.height] }, arrowId)
    const [bx, by] = await toScreen(b[0] + b[2], b[1])
    check('a selected arrow with 3 points keeps its bounding box', (await ink(bx + 6, by - 6)) > 0)
  }
  await page.keyboard.press(M + '+a'); await frame()
  {
    const [ux, uy] = await toScreen(-400, -100)
    check('a multi-selection that includes an arrow keeps its bounding box', (await ink(ux - 6, uy - 6)) > 0)
  }

  // binding
  ;[aId, bId] = await setup()
  await page.keyboard.press('a')
  const [hx, hy] = await toScreen(-196, -30)
  await page.mouse.move(hx, hy, { steps: 4 }); await frame()
  const [lx, ly] = await toScreen(-400, 10)
  check('with the arrow tool, hovering near a shape highlights it', (await ink(lx, ly)) > 0)
  {
    const [sx, sy] = await toScreen(-300, -30), [tx, ty] = await toScreen(170, -30)
    await drag(sx, sy, tx, ty)
  }
  arrow = await last()
  const bound = arrow.id
  check('an arrow started on a shape binds its start to it', arrow.startBinding?.elementId === aId, JSON.stringify(arrow.startBinding))
  check('an arrow ended on a shape binds its end to it', arrow.endBinding?.elementId === bId, JSON.stringify(arrow.endBinding))
  check('a bound start sits on the shape outline plus the gap', near(startOf(arrow), [-200 + GAP, -30]), fmt(startOf(arrow)))
  check('a bound end sits on the shape outline plus the gap', near(endOf(arrow), [150 - GAP, -30]), fmt(endOf(arrow)))

  const gapOk = async (label) => {
    const a = await el(bound), b = await el(bId)
    const d = a && b ? rectDist(b, endOf(a)) : NaN
    check(label, a?.endBinding?.elementId === bId && Math.abs(d - GAP) < 1.5, 'gap ' + (isNaN(d) ? 'n/a' : d.toFixed(2)) + ' end ' + fmt(a && endOf(a)))
    return a
  }
  {
    const [ex, ey] = await toScreen(250, -100)
    await page.mouse.click(ex, ey); await frame()
    const before = await el(bound)
    await drag(ex, ey, ex, ey + 80)
    const after = await gapOk('a bound arrow follows its shape when the shape moves')
    check('the bound end moved with the shape', after && Math.abs(endOf(after)[1] - endOf(before)[1]) > 20, fmt(endOf(before)) + ' -> ' + fmt(after && endOf(after)))
  }
  {
    const b = await el(bId)
    const [hx2, hy2] = await toScreen(b.x + b.width + 6, b.y + b.height + 6)
    await drag(hx2, hy2, hx2 + 60, hy2 + 40)
    await gapOk('a bound arrow follows its shape when the shape resizes')
  }
  const beforeRotate = await el(bound)
  {
    const b = await el(bId)
    const [rx, ry] = await toScreen(b.x + b.width / 2, b.y - 6 - 22)
    const [cx, cy] = await toScreen(b.x + b.width / 2, b.y + b.height / 2)
    await drag(rx, ry, cx + 200, cy - 120, 16)
    check('the rotate handle rotated the bound shape', Math.abs((await el(bId)).angle) > 0.3)
    await gapOk('a bound arrow follows its shape when the shape rotates')
  }
  await page.keyboard.press(M + '+z'); await frame()
  {
    const a = await el(bound)
    check('undo restores the shape and the bound arrow together', Math.abs((await el(bId)).angle) < 1e-6 && near(endOf(a), endOf(beforeRotate), 0.5), fmt(endOf(beforeRotate)) + ' vs ' + fmt(endOf(a)))
  }
  await ed((id) => window.__friday.setSelection([id]), bId)
  await page.keyboard.press('Backspace'); await frame()
  {
    const a = await el(bound)
    check('deleting a bound shape unbinds the arrow and keeps it', !!a && !a.endBinding && a.startBinding?.elementId === aId)
  }
  await page.keyboard.press(M + '+z'); await frame()
  check('undo of the delete restores the binding', (await el(bound))?.endBinding?.elementId === bId)
  const midOf = (a) => { const [s, t] = [startOf(a), endOf(a)]; return [(s[0] + t[0]) / 2, (s[1] + t[1]) / 2] }
  {
    const a = await el(bound)
    await page.mouse.click(700, 820); await frame()
    const [ex, ey] = await toScreen(...endOf(a))
    await page.mouse.click(...(await toScreen(...midOf(a)))); await frame()
    check('click on the bound arrow selects it', (await sel()).join() === bound)
    await drag(ex, ey, ex - 120, ey + 150)
    check('dragging a bound end into empty space unbinds it', !(await el(bound)).endBinding)
    const b = await el(bId)
    const [mx, my] = await toScreen(b.x - 3, b.y + b.height / 2)
    const a2 = await el(bound)
    const [e2x, e2y] = await toScreen(...endOf(a2))
    await drag(e2x, e2y, mx, my)
    const a3 = await el(bound)
    check('dragging an end next to a side midpoint binds it there', a3.endBinding?.elementId === bId && near(endOf(a3), [b.x - GAP, b.y + b.height / 2]), fmt(endOf(a3)))
  }
  {
    // a quarter of the way along, away from the midpoint handle (dragging that one adds a bend point)
    const a0 = await el(bound), m = [(3 * startOf(a0)[0] + endOf(a0)[0]) / 4, (3 * startOf(a0)[1] + endOf(a0)[1]) / 4]
    await page.mouse.click(700, 820); await frame()
    await page.mouse.click(...(await toScreen(...m))); await frame()
    await drag(...(await toScreen(...m)), ...(await toScreen(m[0], m[1] + 90)))
    const a = await el(bound)
    check('moving a bound arrow by itself unbinds both ends', !a.startBinding && !a.endBinding)
  }
  {
    await page.mouse.click(700, 820)
    await page.keyboard.press('l')
    await drag(...(await toScreen(-300, 0)), ...(await toScreen(200, 0)))
    const l = await last()
    check('lines do not bind (Excalidraw binds arrows only)', l.type === 'line' && !l.startBinding && !l.endBinding)
  }

  // .excalidraw import keeps bindings: v2 (fixedPoint + mode) and v1 (focus + gap)
  {
    const rect = (id, x) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 80, angle: 0, strokeWidth: 2, roughness: 0, groupIds: [], roundness: null })
    const arrowX = (id, x0, x1, startBinding, endBinding) => ({ id, type: 'arrow', x: x0, y: 40, width: x1 - x0, height: 0, angle: 0, strokeWidth: 2, groupIds: [], points: [[0, 0], [x1 - x0, 0]], startBinding, endBinding, endArrowhead: 'arrow' })
    const file = out + '/binding.excalidraw'
    await writeFile(file, JSON.stringify({ type: 'excalidraw', version: 2, elements: [
      rect('r1', 0), rect('r2', 300),
      arrowX('a1', 106, 294, { elementId: 'r1', mode: 'orbit', fixedPoint: [0.5, 0.5] }, { elementId: 'r2', mode: 'orbit', fixedPoint: [0.5, 0.5] }),
      { ...arrowX('a2', 106, 294, { elementId: 'r1', focus: 0, gap: 6 }, { elementId: 'r2', focus: 0, gap: 6 }), y: 60 },
    ] }))
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, file)
    await ed(() => { window.confirm = () => true })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'open'))
    await page.waitForTimeout(400)
    const els = await ed(() => window.__friday.scene.elements)
    const ids = Object.fromEntries(els.map((x) => [x.type + els.filter((y) => y.type === x.type).indexOf(x), x]))
    const [r1, r2, a1, a2] = [ids.rectangle0, ids.rectangle1, ids.arrow0, ids.arrow1]
    check('the .excalidraw file opened', els.length === 4 && r1?.id === 'r1' && a2?.id === 'a2', els.map((x) => x.id).join())
    check('import keeps v2 arrow bindings', a1?.startBinding?.elementId === r1?.id && a1?.endBinding?.elementId === r2?.id, JSON.stringify([a1?.startBinding, a1?.endBinding]))
    check('import migrates v1 arrow bindings', a2?.startBinding?.elementId === r1?.id && a2?.endBinding?.elementId === r2?.id, JSON.stringify([a2?.startBinding, a2?.endBinding]))
    await ed(() => window.__friday.zoomAt(1))
    const [tx, ty] = await toScreen(r2.x + r2.width / 2, r2.y)
    await page.mouse.click(tx, ty); await frame()
    await drag(tx, ty, tx + 50, ty + 100)
    const m = await el(a1.id), r2m = await el(r2.id)
    check('an imported bound arrow follows its moved shape', !!m && Math.abs(rectDist(r2m, endOf(m)) - GAP) < 1.5, fmt(m && endOf(m)))
  }
  await ed(() => { window.__friday.load([]); window.__friday.centerOrigin() })
  await page.mouse.click(700, 500)
}

// each tool through its Excalidraw key
const tools = [['r', 'rectangle', [300, 220, 460, 320]], ['d', 'diamond', [520, 220, 660, 330]], ['o', 'ellipse', [720, 220, 880, 320]], ['a', 'arrow', [300, 420, 460, 470]], ['l', 'line', [520, 420, 660, 500]]]
for (const [key, type, [x0, y0, x1, y1]] of tools) {
  await page.keyboard.press(key)
  const t = (await state()).tool
  await drag(x0, y0, x1, y1)
  const s = await state()
  check('key ' + key.toUpperCase() + ' draws a ' + type, t === type && s.types.at(-1) === type && s.tool === 'selection' && s.sel.length === (type === 'arrow' || type === 'line' ? 0 : 1))
}
await page.keyboard.press('p')
await page.mouse.move(720, 430); await page.mouse.down()
for (let i = 0; i < 30; i++) await page.mouse.move(720 + i * 6, 450 + Math.sin(i / 3) * 25)
await page.mouse.up(); await frame()
check('key P draws freehand', (await state()).types.at(-1) === 'freedraw')
await page.keyboard.press('t')
await page.mouse.click(310, 560)
await page.waitForSelector('.text-editor')
await page.keyboard.type('Queue consumer: retries?')
await page.keyboard.press('Escape'); await frame()
{
  const t = await ed(() => window.__friday.scene.elements.at(-1))
  check('key T writes text', t.type === 'text' && t.text === 'Queue consumer: retries?' && t.width > 100, t.text)
}
await page.mouse.click(1100, 700); await frame()
await page.screenshot({ path: out + '/01-all-tools-light.png' })

// select, move, resize, rotate
const rid = await ed(() => window.__friday.scene.elements.find((e) => e.type === 'rectangle').id)
await page.mouse.click(340, 220); await frame()
check('click on a shape edge selects it', (await state()).sel[0] === rid)
const before = await el(rid)
await drag(340, 220, 400, 250)
const after = await el(rid)
check('drag moves the selection', Math.abs(after.x - before.x - 60) < 1 && Math.abs(after.y - before.y - 30) < 1, 'dx=' + (after.x - before.x).toFixed(1) + ' dy=' + (after.y - before.y).toFixed(1))
const [hx, hy] = await toScreen(after.x + after.width + 6, after.y + after.height + 6)
await drag(hx, hy, hx + 80, hy + 40)
const resized = await el(rid)
check('se handle resizes', Math.abs(resized.width - after.width - 80) < 2 && Math.abs(resized.height - after.height - 40) < 2, 'w ' + after.width.toFixed(0) + ' -> ' + resized.width.toFixed(0))
await page.screenshot({ path: out + '/02-selected-handles.png' })
const [rx, ry] = await toScreen(resized.x + resized.width / 2, resized.y - 6 - 22)
const [cx, cy] = await toScreen(resized.x + resized.width / 2, resized.y + resized.height / 2)
await drag(rx, ry, cx + 200, cy, 16)
const rotated = await el(rid)
check('rotate handle rotates', Math.abs(rotated.angle - Math.PI / 2) < 0.1, 'angle=' + rotated.angle.toFixed(2))
await page.screenshot({ path: out + '/03-rotated.png' })
await page.keyboard.press(M + '+z'); await frame()
check('undo restores the angle', Math.abs((await el(rid)).angle) < 1e-6)
await page.keyboard.press(M + '+Shift+z'); await frame()
check('redo applies it again', Math.abs((await el(rid)).angle - rotated.angle) < 1e-6)

// marquee multi-select, shift-click
await page.mouse.click(1100, 700)
await drag(250, 180, 1000, 620)
const multi = (await state()).sel.length
check('marquee selects everything inside', multi === (await state()).n, multi + ' selected')
await page.screenshot({ path: out + '/04-multi-select.png' })
await page.keyboard.press('Escape')
const r2 = await el(rid)
const [ex, ey] = await toScreen(r2.x + r2.width / 2, r2.y + r2.height / 2)
await page.mouse.click(1100, 700)
await ed((id) => window.__friday.setSelection([id]), rid)
await page.keyboard.down('Shift'); await page.mouse.click(720, 270); await page.keyboard.up('Shift'); await frame()
check('shift-click adds to the selection', (await state()).sel.length === 2)
void ex; void ey

// clipboard
const n0 = (await state()).n
await page.keyboard.press(M + '+c')
await page.mouse.move(800, 650)
await page.keyboard.press(M + '+v'); await frame()
const n1 = (await state()).n
check('copy and paste duplicate the selection', n1 === n0 + 2, n0 + ' -> ' + n1)
await page.keyboard.press(M + '+z'); await frame()
check('undo removes the paste', (await state()).n === n0)
await page.keyboard.press(M + '+a'); await frame()
check('Cmd+A selects all', (await state()).sel.length === n0)
await page.keyboard.press(M + '+d'); await frame()
check('Cmd+D duplicates', (await state()).n === n0 * 2)
await page.keyboard.press('Backspace'); await frame()
check('Backspace deletes', (await state()).n === n0)

// view
const z0 = (await state()).zoom
await page.keyboard.press(M + '+Equal'); await frame()
check('Cmd+= zooms in', (await state()).zoom > z0)
await page.keyboard.press(M + '+Digit0'); await frame()
check('Cmd+0 resets zoom', (await state()).zoom === 1)
const sx0 = (await state()).scrollX
await page.mouse.move(700, 500); await page.mouse.wheel(120, 0); await frame()
check('scroll pans', (await state()).scrollX !== sx0)
const sx1 = (await state()).scrollX
await page.keyboard.down('Space'); await drag(700, 500, 600, 450); await page.keyboard.up('Space')
check('space + drag pans and draws nothing', (await state()).n === n0 && (await state()).scrollX !== sx1)
await page.keyboard.press('Shift+Digit1'); await frame()
check('Shift+1 zooms to fit', (await state()).zoom > 0)
const theme0 = (await state()).theme
await page.keyboard.press('Alt+Shift+KeyD'); await frame()
const theme1 = (await state()).theme
check('Alt+Shift+D toggles the theme', theme1 !== theme0 && (await page.evaluate(() => document.documentElement.dataset.theme)) === theme1, theme0 + ' -> ' + theme1)
if (theme1 !== 'dark') { await page.keyboard.press('Alt+Shift+KeyD'); await frame() }
await page.screenshot({ path: out + '/05-dark.png' })
await ed(() => window.__friday.setTheme('light')); await frame()

// styles via the properties panel
await page.mouse.click(1100, 700)
await page.keyboard.press('r')
await page.click('fieldset:has(legend:text("Stroke")) button[aria-label="#e03131"]')
await page.click('fieldset:has(legend:text("Background")) button[aria-label="#a5d8ff"]')
await drag(1000, 500, 1150, 600)
const styled = await ed(() => window.__friday.scene.elements.at(-1))
check('panel sets stroke and fill before drawing', styled.strokeColor === '#e03131' && styled.backgroundColor === '#a5d8ff', styled.strokeColor + ' ' + styled.backgroundColor)
await page.click('button[aria-label="Dashed"]'); await frame()
check('panel changes the selected element', (await ed(() => window.__friday.scene.elements.at(-1))).strokeStyle === 'dashed')
await page.screenshot({ path: out + '/06-properties.png' })

// text editor: caret colour, and the panel while the editor is open
{
  const keep = await ed(() => structuredClone(window.__friday.scene.elements))
  const reset = async (els = []) => { await ed((els) => { window.__friday.load(els); window.__friday.centerOrigin() }, els); await page.mouse.click(1250, 800); await frame() }
  const editing = () => ed(() => ({ open: !!document.querySelector('.text-editor'), focused: document.activeElement?.classList.contains('text-editor') ?? false, value: document.querySelector('.text-editor')?.value, font: document.querySelector('.text-editor')?.style.font ?? '' }))
  // React draws the chrome at most once per frame, so the panel can lag the text editor by a frame
  // (this check failed 1-2 times in every run on main at 014f952)
  const panelShown = async () => { await frame(); return page.locator('aside.properties').isVisible() }
  const textEls = () => ed(() => window.__friday.scene.elements.filter((e) => e.type === 'text'))
  // page.screenshot leaves the caret out, so the window is captured the way the compositor draws it
  const grab = (clip) => app.evaluate(async ({ BrowserWindow }, clip) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(clip)).toPNG().toString('base64'), clip)
  // strongest ink per pixel column of a capture, grouped into runs. The last run is the caret when it is thin and apart from the glyphs.
  const analyse = (b64) => ed(async (b64) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
    const x = c.getContext('2d'); x.drawImage(img, 0, 0)
    const d = x.getImageData(0, 0, c.width, c.height).data
    const dist = (r, g, b) => Math.abs(r - d[0]) + Math.abs(g - d[1]) + Math.abs(b - d[2])
    const cols = []
    for (let cx = 0; cx < c.width; cx++) {
      let best = null, bd = 60
      for (let cy = 0; cy < c.height; cy++) { const i = (cy * c.width + cx) * 4; const k = dist(d[i], d[i + 1], d[i + 2]); if (k > bd) { bd = k; best = [d[i], d[i + 1], d[i + 2]] } }
      cols.push(best && { c: best, k: bd })
    }
    const runs = []
    cols.forEach((v, i) => { if (!v) return; const l = runs.at(-1); if (l && i - l.at(-1) <= 2) l.push(i); else runs.push([i]) })
    const strongest = (idx) => idx.map((i) => cols[i]).sort((a, b) => b.k - a.k)[0]?.c ?? null
    const last = runs.at(-1)
    const caret = runs.length > 1 && last.length <= 4 * (c.width / 200) ? strongest(last) : null
    return { glyph: strongest((caret ? runs.slice(0, -1) : runs).flat()), caret }
  }, b64)
  const close = (a, b, tol = 30) => a && b && a.every((v, i) => Math.abs(v - b[i]) <= tol)

  for (const theme of ['light', 'dark']) {
    await ed((t) => window.__friday.setTheme(t), theme)
    await reset()
    await page.keyboard.press('t')
    await page.click('fieldset:has(legend:text("Stroke")) button[aria-label="#e03131"]')
    await page.click('button[aria-label="XL"]')
    await page.click('button[aria-label="Normal"]')
    await page.mouse.click(520, 400)
    await page.waitForSelector('.text-editor')
    await page.keyboard.type('H ')
    const css = await ed(() => { const t = document.querySelector('.text-editor'); const s = getComputedStyle(t); return { color: s.color, caret: s.caretColor, filter: s.filter, canvasFilter: getComputedStyle(document.querySelector('.canvas-static')).filter } })
    check(theme + ': caret colour is the text stroke colour', css.caret === css.color && css.color === 'rgb(224, 49, 49)', css.caret + ' vs ' + css.color)
    check(theme + ': editor filter matches the canvas filter, so the caret is inverted like the drawing', css.filter === css.canvasFilter, css.filter + ' vs ' + css.canvasFilter)
    const clip = { x: 500, y: 360, width: 200, height: 90 }
    await page.screenshot({ path: out + '/07-caret-' + theme + '.png' })
    let live = { glyph: null, caret: null }
    for (let i = 0; i < 14 && !live.caret; i++) { live = await analyse(await grab(clip)); if (!live.caret) await page.waitForTimeout(100) }
    check(theme + ': the caret is drawn in the text stroke colour', live.caret && close(live.caret, live.glyph), JSON.stringify(live))
    // a selected text carries the Ask button (white on the dark canvas), which the clip would read as the strongest ink, so deselect it first (clicking empty canvas; the corner at 1250,800 is the minimap)
    await page.keyboard.press('Escape'); await frame()
    await page.mouse.click(900, 600); await frame()
    const onCanvas = (await analyse(await grab(clip))).glyph
    check(theme + ': the caret matches the text drawn on the canvas', live.caret && close(live.caret, onCanvas), JSON.stringify({ caret: live.caret, canvas: onCanvas }))
  }
  await ed(() => window.__friday.setTheme('light'))

  // the panel while the editor is open, for an empty text: T tool and double-click
  for (const how of ['T tool', 'double-click']) {
    await reset()
    if (how === 'T tool') { await page.keyboard.press('t'); await page.mouse.click(520, 300) } else await page.mouse.dblclick(520, 300)
    await page.waitForSelector('.text-editor')
    check(how + ': panel shows for an empty text being written', await panelShown())
    await page.click('button[aria-label="XL"]'); await frame()
    let e = await editing(); let s = await state(); let t = await textEls()
    check(how + ': font size click keeps the editor open and focused', e.open && e.focused, JSON.stringify(e))
    check(how + ': panel stays after the font size click', await panelShown())
    check(how + ': the empty text stays selected', s.sel.length === 1 && t.length === 1 && s.sel[0] === t[0].id, s.sel.length + ' selected, ' + t.length + ' texts')
    check(how + ': font size applies to the text being written', t[0]?.fontSize === 36 && e.font.includes('36px'), (t[0]?.fontSize) + ' ' + e.font)
    await page.click('button[aria-label="Code"]'); await page.click('button[aria-label="#2f9e44"]'); await page.click('button[aria-label="Center"]'); await frame()
    t = await textEls(); e = await editing()
    check(how + ': font, colour and alignment apply too', t[0]?.fontFamily === 'code' && t[0]?.strokeColor === '#2f9e44' && t[0]?.textAlign === 'center' && e.open && e.focused, JSON.stringify({ f: t[0]?.fontFamily, c: t[0]?.strokeColor, a: t[0]?.textAlign, e }))
    await page.keyboard.type('next'); await frame()
    t = await textEls()
    check(how + ': what is typed next uses the new style', t.length === 1 && t[0].text === 'next' && t[0].fontSize === 36 && t[0].fontFamily === 'code', JSON.stringify(t[0] && { text: t[0].text, s: t[0].fontSize, f: t[0].fontFamily }))
    check(how + ': history has no step while editing', !(await ed(() => window.__friday.history.canUndo)))
    await page.keyboard.press('Escape'); await frame()
    t = await textEls()
    check(how + ': text is kept on Escape with its style', t.length === 1 && t[0].text === 'next' && t[0].fontSize === 36, t.length + ' texts')
    await page.keyboard.press(M + '+z'); await frame()
    check(how + ': one undo removes the whole text', (await textEls()).length === 0)
    // the next text starts with the style just chosen
    await page.keyboard.press('t'); await page.mouse.click(520, 300); await page.waitForSelector('.text-editor')
    t = await textEls()
    check(how + ': the next text starts with the chosen style', t[0]?.fontSize === 36 && t[0]?.fontFamily === 'code', JSON.stringify(t[0] && { s: t[0].fontSize, f: t[0].fontFamily }))
    await page.keyboard.press('Escape'); await frame()
    await ed(() => window.__friday.applyStyle({ fontSize: 20, fontFamily: 'hand', textAlign: 'left', strokeColor: '#1e1e1e' }))
  }

  // a text that already has content
  {
    await reset()
    await page.keyboard.press('t'); await page.mouse.click(520, 300); await page.waitForSelector('.text-editor')
    await page.keyboard.type('keep me'); await page.keyboard.press('Escape'); await frame()
    const [tx, ty] = await toScreen(...(await ed(() => { const t = window.__friday.scene.elements[0]; return [t.x + t.width / 2, t.y + t.height / 2] })))
    await page.mouse.dblclick(tx, ty); await page.waitForSelector('.text-editor')
    check('existing text: panel shows while its editor is open', await panelShown())
    await page.click('button[aria-label="S"]'); await frame()
    let e = await editing(); let t = await textEls(); let s = await state()
    check('existing text: font size click keeps the editor open and focused', e.open && e.focused, JSON.stringify(e))
    check('existing text: font size applies and the text is untouched', t.length === 1 && t[0].fontSize === 16 && t[0].text === 'keep me', JSON.stringify(t[0] && { s: t[0].fontSize, t: t[0].text }))
    check('existing text: still selected with the panel up', s.sel.length === 1 && (await panelShown()))
    await page.keyboard.type('!'); await frame()
    t = await textEls()
    check('existing text: typing continues after the panel click', t[0].text.endsWith('!') && t[0].fontSize === 16, t[0].text)
    await page.keyboard.press('Escape'); await frame()
    check('existing text: Escape closes the editor and keeps the text', !(await editing()).open && (await textEls()).length === 1)
  }

  // leaving an empty editor removes the text
  for (const [name, leave] of [
    ['Escape', async () => page.keyboard.press('Escape')],
    ['a click on the canvas', async () => page.mouse.click(900, 600)],
    ['a click on the canvas after a panel click', async () => { await page.click('button[aria-label="L"]'); await page.mouse.click(900, 600) }],
    ['Escape after a panel click', async () => { await page.click('button[aria-label="M"]'); await page.keyboard.press('Escape') }],
  ]) {
    await reset([keep.find((x) => x.type === 'rectangle')].filter(Boolean))
    const before = (await state()).n
    await page.keyboard.press('t'); await page.mouse.click(520, 300); await page.waitForSelector('.text-editor')
    await leave(); await frame()
    const e = await editing()
    check('empty text is removed on ' + name, !e.open && (await textEls()).length === 0 && (await state()).n === before, JSON.stringify(e))
    check('no history step from an empty text (' + name + ')', !(await ed(() => window.__friday.history.canUndo)))
  }
  await reset(keep)
}

// save and open through the real IPC path, with the dialogs stubbed
const file = out + '/roundtrip.friday'
await rm(file, { force: true })
await app.evaluate(({ dialog }, f) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: f })
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
}, file)
const send = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)
const nSaved = (await state()).n
await send('saveAs'); await page.waitForTimeout(400)
const saved = JSON.parse(await readFile(file, 'utf8'))
check('Save As writes a .friday file', saved.type === 'friday' && saved.elements.length === nSaved)
await ed(() => { window.confirm = () => true })
await send('new'); await page.waitForTimeout(100)
check('New clears the board', (await state()).n === 0)
await send('open'); await page.waitForTimeout(400)
check('Open restores the saved board', (await state()).n === nSaved)

// .excalidraw import
for (const f of imports) {
  const src = JSON.parse(await readFile(f, 'utf8')).elements.filter((e) => !e.isDeleted)
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, f)
  await send('open'); await page.waitForTimeout(500)
  const s = await state()
  const supported = src.filter((e) => ['rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw', 'text'].includes(e.type)).length
  check('import ' + basename(f), s.n === supported, s.n + ' of ' + src.length + ' elements')
  await page.waitForTimeout(150)
  await page.screenshot({ path: out + '/import-' + basename(f).replace(/\.excalidraw$/, '') + '.png' })
}

const info = await page.evaluate(() => window.fridayDesktop.app.info())
check('bridge answers app.info', info.electron && info.platform === process.platform, JSON.stringify(info))
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
await page.waitForTimeout(200)
const hidden = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return { exists: !!w, visible: !!w && w.isVisible() } })
check('closing the window hides it (macOS)', process.platform !== 'darwin' || (hidden.exists && !hidden.visible))
await app.evaluate(({ app }) => app.emit('activate'))
await page.waitForTimeout(200)
check('activating shows it again with the board intact', await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()) && (await state()).n > 0)
check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
await rm(profile, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

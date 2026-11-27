// Focused check of a notebook card's resize and wheel (no kernel: main's notebook service is stubbed with cells that
// already have outputs). A corner drag scales the card and its text between NOTEBOOK_MIN_SCALE and NOTEBOOK_MAX_SCALE and
// saves the scale in the element; a side drag reflows at the same scale. While focused, a wheel anywhere inside the card
// (an output, a gap, the header) scrolls its cells and never pans the board; a long output scrolls first; a pinch zooms.
// node scripts/build.mjs && node test/notebook-scale-scroll-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-notebook-scale-scroll'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-nb-scale-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const only = process.env.ONLY

const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
await app.evaluate(({ ipcMain }, dir) => {
  const text = (s) => [{ output_type: 'stream', name: 'stdout', text: s }]
  const long = Array.from({ length: 80 }, (_, i) => 'line ' + i).join('\n')
  const cells = Array.from({ length: 8 }, (_, i) => ({ id: 'c' + i, cell_type: 'code', source: 'print(' + i + ')', execution_count: i + 1, metadata: {}, outputs: text(i === 3 ? long : 'output of cell ' + i) }))
  const make = (boardId, id) => ({ notebookId: id, boardId, title: 'Scale and scroll', path: dir + '/' + id + '.ipynb', rev: 1, cells })
  const docs = new Map()
  ipcMain.removeHandler('friday:notebook:create')
  ipcMain.removeHandler('friday:notebook:open')
  ipcMain.handle('friday:notebook:create', (_e, a) => { const d = make(a.boardId, 'nb' + Date.now().toString(36)); docs.set(d.notebookId, d); return d })
  ipcMain.handle('friday:notebook:open', (_e, a) => { const id = typeof a === 'string' ? a : a.notebookId; return docs.get(id) ?? make('', id) })
}, profile)
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)

const ed = (fn, arg) => page.evaluate(fn, arg)
const frame = () => page.waitForTimeout(80)
const fmt = (o) => JSON.stringify(o, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v))
const card = () => ed(() => { const e = window.__friday.scene.elements.find((e) => e.type === 'notebook'); return { id: e.id, x: e.x, y: e.y, w: e.width, h: e.height, scale: e.scale ?? 1 } })
const view = () => ed(() => ({ ...window.__friday.viewport }))
const host = await ed(() => { const r = document.querySelector('.canvas-host').getBoundingClientRect(); return [r.left, r.top] })
/** The client point of a resize handle of the selected card, found with the editor's own hit test. */
const handleAt = (name) => ed(([name, hx, hy]) => {
  const f = window.__friday, e = f.scene.elements.find((e) => e.type === 'notebook')
  const [x0, y0] = f.worldToScreen(e.x, e.y), [x1, y1] = f.worldToScreen(e.x + e.width, e.y + e.height)
  const cx = name.includes('w') ? x0 : name.includes('e') ? x1 : (x0 + x1) / 2
  const cy = name.startsWith('n') ? y0 : name.includes('s') ? y1 : (y0 + y1) / 2
  // the mouse lands on whole pixels: the nearest whole pixel whose 3x3 neighbourhood is all this handle
  const ok = (x, y) => [-1, 0, 1].every((a) => [-1, 0, 1].every((b) => f.hitHandle(x + a, y + b, 'mouse') === name))
  const x = Math.round(cx), y = Math.round(cy)
  for (let r = 0; r <= 16; r++) for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) if (ok(x + dx, y + dy)) return [hx + x + dx, hy + y + dy]
  return null
}, [name, ...host])
const drag = async (at, dx, dy, mods = []) => {
  if (!at) throw new Error('no handle')
  const [x0, y0] = at
  for (const m of mods) await page.keyboard.down(m)
  await page.mouse.move(x0, y0)
  await page.mouse.down()
  await page.mouse.move(x0 + dx, y0 + dy, { steps: 12 })
  await page.mouse.up()
  for (const m of mods) await page.keyboard.up(m)
  await page.waitForTimeout(250)
}
const titleH = () => ed(() => document.querySelector('.nb-card .nb-title').getBoundingClientRect().height)
/** A screenshot in each theme (Alt+Shift+D toggles it). */
const shots = async (name) => {
  for (let i = 0; i < 2; i++) {
    const theme = await ed(() => document.documentElement.dataset.theme || 'light')
    await page.screenshot({ path: out + '/' + name + '-' + theme + '.png' })
    await page.keyboard.press('Alt+Shift+KeyD'); await page.waitForTimeout(200)
  }
}
const select = () => ed(() => { const f = window.__friday; f.selection = new Set([f.scene.elements.find((e) => e.type === 'notebook').id]); f.invalidate(false); f.emit() })

await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await page.mouse.move(10, 10)
await page.keyboard.press('n')
await page.mouse.click(500, 400)
await page.waitForSelector('.nb-card .nb-out-text', { timeout: 15_000 })
await ed(() => window.__friday.focusEmbed(null))
await select()
await frame()

// ---------- 1. corner scales, side reflows, clamped, saved ----------
if (only !== 'wheel') {
  const c0 = await card(), t0 = await titleH()
  await drag(await handleAt('se'), c0.w * 0.5, c0.h * 0.5)
  const c1 = await card(), t1 = await titleH()
  check('a corner drag scales the card and its text', Math.abs(c1.scale - 1.5) < 0.05 && Math.abs(t1 / t0 - 1.5) < 0.08 && Math.abs(c1.w / c0.w - 1.5) < 0.05, fmt({ c0, c1, t0, t1 }))
  await shots('scaled')
  await drag(await handleAt('e'), 200, 0)
  const c2 = await card(), t2 = await titleH()
  check('a side drag reflows at the same scale', c2.scale === c1.scale && c2.w > c1.w + 150 && Math.abs(t2 - t1) < 0.5 && c2.h === c1.h, fmt({ c1, c2 }))
  const fit = (c, at = 0.6) => ed(([c, at]) => { const f = window.__friday, z = Math.min(1100 / c.w, 700 / c.h) * at; f.load(f.scene.elements, { scrollX: -c.x + 350 / z, scrollY: -c.y + 120 / z, zoom: z }) }, [c, at])
  await fit(c2); await select(); await page.waitForTimeout(300)
  await drag(await handleAt('se'), 150, 60, ['Shift'])
  const c3 = await card()
  check('Shift+corner reflows too', c3.scale === c2.scale && c3.w > c2.w + 200, fmt({ c2, c3 }))
  await fit(c3, 0.115); await select(); await page.waitForTimeout(300)
  await drag(await handleAt('se'), 520, 330)
  const c4 = await card()
  check('past the maximum scale the box keeps growing at 6x', c4.scale === 6 && c4.w > c3.w * (6 / c3.scale) + 50, fmt({ c3, c4 }))
  await page.waitForTimeout(300)
  const z = (await view()).zoom, zs = Number(await ed(() => document.querySelector('.nb-card').style.zoom))
  check('the card is zoomed by board zoom times scale', Math.abs(zs - z * c4.scale) < 0.01, fmt({ zs, z }))
  await fit(c4); await select(); await page.waitForTimeout(300)
  await drag(await handleAt('se'), -1000, -800)
  const c5 = await card()
  check('a corner drag stops shrinking at 0.75x', Math.abs(c5.scale - 0.75) < 0.01 && c5.w > 50, fmt(c5))
  await page.keyboard.press(M + '+z'); await frame()
  check('the scale is in the element and undoes with it', (await card()).scale === 6 && Math.abs((await card()).w - c4.w) < 0.5, fmt(await card()))
}

// ---------- 2. wheel anywhere inside a focused card ----------
await ed(() => { const f = window.__friday, e = f.scene.elements.find((e) => e.type === 'notebook'); f.scene.set({ ...e, scale: 1, width: 560, height: 520, version: e.version + 1 }); f.load(f.scene.elements, { scrollX: -e.x + 450, scrollY: -e.y + 160, zoom: 1 }) })
await page.waitForTimeout(400)
const id = (await card()).id
await ed((id) => window.__friday.focusEmbed(id), id)
await page.waitForSelector('.embed[data-focused] .nb-card')
await page.waitForTimeout(300)
const list = () => ed(() => document.querySelector('.nb-card .nb-scroll').scrollTop)
const center = (sel) => ed((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [r.left + Math.min(r.width / 2, 120), r.top + r.height / 2] }, sel)
const wheelAt = async ([x, y], dy, mods = []) => {
  for (const m of mods) await page.keyboard.down(m)
  await page.mouse.move(x, y); await page.mouse.wheel(0, dy)
  for (const m of mods) await page.keyboard.up(m)
  await page.waitForTimeout(300)
}
for (const [name, sel] of [['a code cell', '.nb-cell[data-cell="c0"] .nb-input'], ['a short output', '.nb-cell[data-cell="c0"] .nb-out-text'], ['the header', '.nb-card .nb-head'], ['a cell gutter', '.nb-cell[data-cell="c1"] .nb-gutter']]) {
  await ed(() => { document.querySelector('.nb-card .nb-scroll').scrollTop = 0 })
  await frame()
  const v0 = await view(), s0 = await list()
  await wheelAt(await center(sel), 120)
  const v1 = await view(), s1 = await list()
  check('a wheel over ' + name + ' scrolls the cells and not the board', s1 > s0 + 20 && v1.scrollX === v0.scrollX && v1.scrollY === v0.scrollY, fmt({ s0, s1, v0, v1 }))
}
await ed(() => { const s = document.querySelector('.nb-card .nb-scroll'), o = document.querySelector('.nb-cell[data-cell="c3"] .nb-out-text'); s.scrollTop = o.offsetTop - 40; o.scrollTop = 0 })
await frame()
const inner = () => ed(() => document.querySelector('.nb-cell[data-cell="c3"] .nb-out-text').scrollTop)
const l0 = await list(), i0 = await inner()
await wheelAt(await center('.nb-cell[data-cell="c3"] .nb-out-text'), 120)
const l1 = await list(), i1 = await inner()
check('a long output scrolls first, the cells stay', i1 > i0 + 20 && Math.abs(l1 - l0) < 1, fmt({ l0, l1, i0, i1 }))
await ed(() => { const o = document.querySelector('.nb-cell[data-cell="c3"] .nb-out-text'); o.scrollTop = o.scrollHeight })
await frame()
const v2 = await view(), l2 = await list()
await wheelAt(await center('.nb-cell[data-cell="c3"] .nb-out-text'), 120)
const v3 = await view(), l3 = await list()
check('at its end the long output stops: neither the cells nor the board move', Math.abs(l3 - l2) < 1 && v3.scrollY === v2.scrollY, fmt({ l2, l3 }))
const z0 = (await view()).zoom
await wheelAt(await center('.nb-cell[data-cell="c0"] .nb-out-text'), 40, ['Control'])
check('a pinch (Ctrl+wheel) inside the card zooms the board', (await view()).zoom !== z0, fmt({ z0, z1: (await view()).zoom }))
await shots('focused')

// ---------- 3. a focused card's header: a button press is the card's, a drag elsewhere moves the card ----------
await ed((id) => window.__friday.focusEmbed(id), id)
await page.waitForSelector('.embed[data-focused] .nb-card')
await page.waitForTimeout(200)
const k0 = await card()
const env = await ed(() => { const b = [...document.querySelectorAll('.nb-card .nb-tools button')].at(-1).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2] })
await page.mouse.click(...env); await page.waitForTimeout(250)
const k1 = await card()
check('a click on a header button presses it; the card stays put and focused', !!(await page.$('.nb-card .nb-env')) && k1.x === k0.x && k1.y === k0.y && (await ed(() => window.__friday.getUI().focusedEmbed)) === id, fmt({ k0, k1 }))
await page.mouse.click(...await center('.nb-card .nb-cell[data-cell="c0"] .nb-gutter')); await page.waitForTimeout(150)
const v4 = await view(), z4 = v4.zoom
const title = await ed(() => { const r = document.querySelector('.nb-card .nb-title').getBoundingClientRect(); return [r.left + 10, r.top + r.height / 2] })
await page.mouse.move(...title); await page.mouse.down(); await page.mouse.move(title[0] + 120, title[1] + 80, { steps: 10 }); await page.mouse.up(); await page.waitForTimeout(250)
const k2 = await card(), v5 = await view()
check('a drag on a focused card\'s header moves the card, not the board', Math.abs(k2.x - k1.x - 120 / z4) < 1 && Math.abs(k2.y - k1.y - 80 / z4) < 1 && v5.scrollX === v4.scrollX && v5.scrollY === v4.scrollY, fmt({ k1, k2, z4 }))

check('no page errors', !errors.length, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok).length
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed')
process.exit(failed ? 1 : 0)

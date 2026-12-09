// End-to-end check of boards: storage, migration, the boards sidebar. Real input in the real app, and real
// restarts on one profile, so persistence is proven by relaunching, not by reading state back.
// node test/boards-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { layoutCheckScript } from './layout-in-page.mjs'

const out = process.argv[2] || '/tmp/friday-boards-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const profile = await mkdtemp(join(tmpdir(), 'friday-boards-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

let app, page
async function launch() {
  app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await page.waitForSelector('.sidebar')
}
async function quit() {
  await app.evaluate(({ app }) => app.quit())
  await app.waitForEvent('close').catch(() => {})
}
const ed = (fn, arg) => page.evaluate(fn, arg)
const n = () => ed(() => window.__friday.scene.elements.length)
const rows = () => page.$$eval('.board-row', (els) => els.map((e) => ({ id: e.dataset.id, title: e.querySelector('.board-title')?.textContent, preview: e.querySelector('.board-preview')?.textContent, active: e.getAttribute('aria-current') === 'page' })))
const active = async () => (await rows()).find((r) => r.active)
const activeId = () => ed(() => window.__fridayBoards.activeId())
const flush = () => ed(() => window.__fridayBoards.flush())
const settle = () => page.waitForTimeout(80)
const slide = () => page.waitForTimeout(400)  // the sidebar and the overlays slide for 220 ms (transform + opacity)
const send = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)
const row = (title) => page.locator('.board-row', { has: page.locator('.board-title', { hasText: title }) }).first()
const drag = async (x0, y0, x1, y1) => { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 10 }); await page.mouse.up(); await settle() }
const canvasBox = () => page.locator('.canvas-host').boundingBox()

// ---------- a test run never touches the real library ----------
{
  const { spawn } = await import('node:child_process')
  const env = { ...process.env, FRIDAY_E2E: '1' }
  delete env.FRIDAY_USER_DATA
  const bin = (await import('electron')).default
  const code = await new Promise((resolve) => {
    const p = spawn(bin, ['.'], { cwd: process.cwd(), env, stdio: 'ignore' })
    const t = setTimeout(() => { p.kill(); resolve('still running') }, 15000)
    p.on('exit', (c) => { clearTimeout(t); resolve(c) })
  })
  check('an e2e launch without a temp profile refuses to start', code === 2, String(code))
}

// ---------- first run ----------
await launch()
{
  const r = await rows()
  check('a fresh library opens the friday architecture board, listed and active', r.length === 1 && r[0].active && r[0].title === 'friday architecture' && (await n()) > 30, JSON.stringify(r) + ' ' + (await n()))
  const arch = await ed(() => {
    const e = window.__friday, els = e.scene.elements, byId = new Map(els.map((x) => [x.id, x]))
    const arrows = els.filter((x) => x.type === 'arrow')
    const texts = els.filter((x) => x.type === 'text')
    // a box label must fit its box with the real fonts
    const tight = texts.filter((t) => t.groupIds[0]).filter((t) => {
      const box = els.find((x) => x.type === 'rectangle' && x.groupIds[0] === t.groupIds[0])
      return t.x < box.x + 4 || t.x + t.width > box.x + box.width - 4 || t.y < box.y || t.y + t.height > box.y + box.height
    }).map((t) => t.text)
    // everything on screen at the fit zoom the board opens with
    const [x0, y0] = e.worldToScreen(Math.min(...els.map((x) => x.x)), Math.min(...els.map((x) => x.y)))
    const [x1, y1] = e.worldToScreen(Math.max(...els.map((x) => x.x + x.width)), Math.max(...els.map((x) => x.y + x.height)))
    const host = document.querySelector('.canvas-host').getBoundingClientRect()
    return {
      arrows: arrows.length, unbound: arrows.filter((a) => !byId.has(a.startBinding?.elementId) || !byId.has(a.endBinding?.elementId)).length,
      texts: texts.map((t) => t.text), tight, zoom: e.viewport.zoom, onScreen: x0 >= 0 && y0 >= 0 && x1 <= host.width && y1 <= host.height,
    }
  })
  check('every arrow on the architecture board is bound at both ends', arch.arrows > 6 && arch.unbound === 0, JSON.stringify(arch.arrows))
  check('it shows the canvas, the library, the MCP server, both agents and the later parts', ['Editor', 'Scene', 'Renderer', 'Board library', 'friday-board MCP', 'Agent backend', 'Outside agents', 'Sync', 'AI UI'].every((t) => arch.texts.includes(t)), JSON.stringify(arch.texts))
  await page.evaluate(await layoutCheckScript())
  const layout = await ed(() => window.__layout.check(window.__friday.scene.elements))
  check('the architecture board passes the layout check with the real fonts (room, no monospace, bound arrows that cross nothing)', layout.length === 0, JSON.stringify(layout.slice(0, 6)))
  const rebuilt = await ed(() => window.__layout.check(window.__layout.build()))
  check('a fresh build of it passes too', rebuilt.length === 0, JSON.stringify(rebuilt.slice(0, 6)))
  check('every box label fits its box with the real fonts', arch.tight.length === 0, JSON.stringify(arch.tight))
  check('it opens fitted to the window, readable', arch.onScreen && arch.zoom >= 0.6, 'zoom ' + arch.zoom.toFixed(3))
  await page.screenshot({ path: out + '/architecture.png' })
  const sb = await page.locator('.sidebar').boundingBox()
  const cv = await canvasBox()
  const bl = await page.locator('.bottom-left').boundingBox()
  check('the open sidebar floats at x 8, y 8 over the full-width x 0 canvas', sb && cv && Math.abs(sb.x - 8) <= 1 && Math.abs(sb.y - 8) <= 1 && Math.abs(sb.height - (cv.height - 16)) <= 1 && cv.x <= 1 && Math.abs(cv.width - 1440) <= 1, JSON.stringify({ sb, cv }))
  check('the bottom-left pills clear the open floating sidebar', sb && bl && bl.x >= sb.x + sb.width + 8, JSON.stringify({ sb, bl }))
  // seed the pre-boards autosave, as friday v0 wrote it, then restart
  const legacy = { type: 'friday', version: 1, source: 'friday-desktop', elements: [
    { id: 'l1', type: 'rectangle', x: 0, y: 0, width: 120, height: 80, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false },
    { id: 'l2', type: 'ellipse', x: 200, y: 0, width: 120, height: 80, angle: 0, seed: 2, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false },
  ], viewport: { scrollX: 300, scrollY: 200, zoom: 1 } }
  await ed((file) => localStorage.setItem('friday:board', JSON.stringify({ file: JSON.stringify(file), path: null, name: 'Legacy board' })), legacy)
  await quit()
}

// ---------- migration ----------
await launch()
{
  const r = await rows()
  const legacyRow = r.find((x) => x.title === 'Legacy board')
  check('first run with boards imports the old autosave as a board', !!legacyRow && r.length === 2, JSON.stringify(r.map((x) => x.title)))
  check('the imported board opens with its elements', legacyRow?.active && (await n()) === 2)
  check('the old autosave key is gone', (await ed(() => localStorage.getItem('friday:board'))) === null)
  await quit()
}
await launch()
check('a restart does not import the autosave twice', (await rows()).length === 2)

// ---------- edits persist across a restart ----------
{
  await page.mouse.click(900, 600)
  await page.keyboard.press('r')
  await drag(700, 300, 860, 420)
  check('drawing adds to the active board', (await n()) === 3)
  // bindings: an arrow bound at both ends, written through the normal save path
  await ed(() => {
    const e = window.__friday
    const base = { angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false }
    e.scene.add({ ...base, id: 'b-arrow', type: 'arrow', x: 120, y: 40, width: 80, height: 0, points: [[0, 0], [80, 0]], startArrowhead: null, endArrowhead: 'arrow',
      startBinding: { elementId: 'l1', fixedPoint: [1, 0.5], mode: 'orbit' }, endBinding: { elementId: 'l2', fixedPoint: [0, 0.5], mode: 'orbit' } })
    e.commit?.()
    e.invalidate()
  })
  await page.waitForTimeout(900) // the debounce writes on its own
  check('the sidebar preview line shows the last activity', /Added|Edited|Drew/.test((await active())?.preview ?? ''), (await active())?.preview)
  await quit()
}
await launch()
{
  check('a restart reopens the last active board with every element', (await active())?.title === 'Legacy board' && (await n()) === 4, String(await n()))
  const arrow = await ed(() => window.__friday.scene.get('b-arrow'))
  check('arrow bindings survive a restart', arrow?.startBinding?.elementId === 'l1' && arrow?.endBinding?.elementId === 'l2' && arrow?.endBinding?.mode === 'orbit', JSON.stringify(arrow?.startBinding))
}

// ---------- new, switch, text in progress ----------
{
  const before = (await rows()).length
  await send('new'); await settle()
  const r = await rows()
  check('New Board adds a row and opens it empty', r.length === before + 1 && r[0].active && (await n()) === 0, JSON.stringify(r.map((x) => x.title)))
  await page.keyboard.press('t')
  await page.mouse.click(600, 400)
  await page.waitForSelector('.text-editor')
  await page.keyboard.type('Half typed')
  await row('Legacy board').click(); await settle()
  check('clicking a row switches boards', (await active())?.title === 'Legacy board' && (await n()) === 4)
  await page.locator('.board-row').first().click(); await settle()
  const texts = await ed(() => window.__friday.scene.elements.filter((e) => e.type === 'text').map((e) => e.text))
  check('text being typed is kept when switching away', texts.length === 1 && texts[0] === 'Half typed', JSON.stringify(texts))
}

// ---------- rename ----------
{
  const first = page.locator('.board-row').first()
  await first.locator('.board-title').dblclick()
  await page.waitForSelector('input.board-rename')
  await page.keyboard.press(M + '+a')
  await page.keyboard.type('Sprint review')
  await page.keyboard.press('Enter'); await settle()
  check('double-click renames inline', (await rows())[0].title === 'Sprint review')
  await first.locator('.board-title').dblclick()
  await page.keyboard.type('nope')
  await page.keyboard.press('Escape'); await settle()
  check('Escape cancels a rename', (await rows())[0].title === 'Sprint review' && !(await page.$('input.board-rename')))
}

// ---------- context menu: duplicate, delete, undo ----------
{
  const before = (await rows()).length
  await row('Legacy board').click({ button: 'right' })
  await page.waitForSelector('.menu [role=menuitem]')
  const items = await page.$$eval('.menu [role=menuitem]', (els) => els.map((e) => e.textContent.trim()))
  check('the context menu has rename, duplicate, delete', ['Rename', 'Duplicate', 'Delete'].every((x) => items.some((i) => i.startsWith(x))), items.join(', '))
  await page.click('.menu [role=menuitem]:has-text("Duplicate")'); await settle()
  const r = await rows()
  check('Duplicate adds a copy and opens it', r.length === before + 1 && (await active())?.title === 'Legacy board copy' && (await n()) === 4)
  await row('Legacy board copy').click({ button: 'right' })
  await page.click('.menu [role=menuitem]:has-text("Delete")'); await settle()
  check('Delete moves the board out of the list', !(await rows()).some((x) => x.title === 'Legacy board copy') && (await rows()).some((x) => x.active))
  await page.click('.toast button:has-text("Undo")'); await settle()
  check('Undo brings the deleted board back', (await rows()).some((x) => x.title === 'Legacy board copy'))
}

// ---------- search ----------
{
  await page.keyboard.press(M + '+f')
  await page.waitForSelector('input.board-search')
  await page.keyboard.type('sprint')
  await settle()
  let r = await rows()
  const why = await ed(() => ({ value: document.querySelector('input.board-search')?.value, focus: document.activeElement?.className }))
  check('search filters the list', r.length === 1 && r[0].title === 'Sprint review', JSON.stringify(r.map((x) => x.title)) + ' ' + JSON.stringify(why))
  await page.keyboard.type(' zzz')
  await settle()
  check('no match shows the empty state', (await rows()).length === 0 && (await page.isVisible('.sidebar-empty')))
  await page.keyboard.press('Escape'); await settle()
  r = await rows()
  check('Escape clears the search', r.length >= 3, String(r.length))
}

// ---------- keyboard navigation ----------
{
  const r = await rows()
  await page.locator('.board-row').first().focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter'); await settle()
  check('arrow keys move through the list and Enter opens', (await active())?.id === r[1].id, (await active())?.title)
  const n0 = await n()
  await page.locator('.board-row').first().focus()
  await page.keyboard.press('Backspace'); await settle()
  check('Backspace on a focused row does not delete canvas shapes', (await n()) === n0)
  await page.click('.toast button:has-text("Undo")').catch(() => {})
  await settle()
}

// ---------- collapse and resize ----------
{
  await page.mouse.click(1000, 700)
  await page.keyboard.press(M + '+b'); await slide()
  let cv = await canvasBox()
  const blCollapsed = await page.locator('.bottom-left').boundingBox()
  check('Cmd+B collapses the sidebar and moves bottom-left controls back to the left edge', (await page.getAttribute('.app', 'data-sidebar')) === 'collapsed' && cv.x <= 1 && blCollapsed && blCollapsed.x <= 16, JSON.stringify({ cv, blCollapsed }))
  await page.screenshot({ path: out + '/collapsed.png' })
  // Electron applies -webkit-app-region rects in document order: a titlebar after the toggle turns the toggle into a
  // window-drag area once the canvas spans the window (clicks moved the window instead of opening the sidebar).
  // Playwright's clicks bypass the OS hit test, so this checks the order itself.
  const order = await ed(() => {
    const stage = document.querySelector('.stage')
    const after = (sel) => !!(stage.compareDocumentPosition(document.querySelector(sel)) & Node.DOCUMENT_POSITION_FOLLOWING)
    return after('.sidebar-toggle') && after('.sidebar')
  })
  check('the toggle and the sidebar come after the titlebar, so its drag region cannot cover them', order)
  const tb = await page.locator('.sidebar-toggle').boundingBox()
  check('the toggle sits 20px clear of the traffic lights', tb.x >= 88, String(tb.x))
  await page.click('.sidebar-toggle'); await page.waitForTimeout(700)
  check('clicking the toggle while collapsed opens the sidebar', (await page.getAttribute('.app', 'data-sidebar')) === 'open')
  await page.keyboard.press(M + '+b'); await slide()

  // peek: the left edge shows the sidebar over the canvas; it goes when the pointer leaves
  const peek = () => page.getAttribute('.sidebar', 'data-peek')
  await page.mouse.move(600, 400); await page.mouse.move(3, 400, { steps: 6 }); await page.waitForTimeout(350)
  const pb = await page.locator('.sidebar').boundingBox()
  cv = await canvasBox()
  check('hovering the left edge shows the sidebar floating over the canvas', (await peek()) === 'open' && pb.width > 200 && pb.x >= 0 && cv.x <= 1, JSON.stringify({ pb, cv }))
  await page.screenshot({ path: out + '/peek.png' })
  await page.mouse.move(150, 300, { steps: 6 }); await page.waitForTimeout(500)
  check('it stays while the pointer is on it', (await peek()) === 'open')
  await page.mouse.move(900, 400, { steps: 6 }); await page.waitForTimeout(700)
  const gone = await page.locator('.sidebar').boundingBox()
  check('it puts itself away when the pointer leaves', (await peek()) === null && gone.x + gone.width <= 1, JSON.stringify(gone))
  await drag(500, 420, 3, 420)
  await page.waitForTimeout(300)
  check('dragging on the canvas into the edge does not open it', (await peek()) === null)
  await page.mouse.move(600, 400); await page.mouse.move(3, 400, { steps: 6 }); await page.waitForTimeout(350)
  await page.click('.sidebar-toggle'); await page.waitForTimeout(700)
  check('the toggle pins a peeking sidebar open', (await page.getAttribute('.app', 'data-sidebar')) === 'open' && (await peek()) === null)
  await page.keyboard.press(M + '+b'); await slide()
  await page.keyboard.press(M + '+b'); await slide()
  check('Cmd+B expands it again', (await page.getAttribute('.app', 'data-sidebar')) === 'open')

  // ⌘B is a GPU transition: .sidebar keeps its width and only translates (and fades), nothing is written per frame
  {
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.sidebar')).backdropFilter !== 'none', null, { timeout: 5000 }).catch(() => {})  // glass.css loads after first paint
    const w0 = (await page.locator('.sidebar').boundingBox()).width
    // sample inside the page while the real key goes through the real window
    await ed(() => {
      const sb = document.querySelector('.sidebar'), app = document.querySelector('.app'), cs = getComputedStyle(sb)
      const p = window.__sbProbe = { rows: [], style: 0, sb: 0, live: true, tp: cs.transitionProperty, td: cs.transitionDuration }
      new MutationObserver((l) => { p.style += l.filter((m) => m.attributeName === 'style').length }).observe(app, { attributes: true })
      addEventListener('sb', () => { p.sb++ })
      const tick = () => { const r = sb.getBoundingClientRect(); p.rows.push({ w: sb.offsetWidth, x: r.x, op: +cs.opacity }); if (p.live) requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    })
    await page.keyboard.press(M + '+b'); await slide()
    const down = await ed(() => { const p = window.__sbProbe; p.live = false; return { ...p, rows: p.rows.slice() } })
    const mid = down.rows.filter((r) => r.x > -w0 + 1 && r.x < 8 - 1)
    check('⌘B collapses with transform + opacity transitions on the sidebar', /transform/.test(down.tp) && /opacity/.test(down.tp) && /0\.22s/.test(down.td), down.tp + ' ' + down.td)
    check('the sidebar keeps its width on every frame while it slides out', down.rows.length > 5 && down.rows.every((r) => r.w === w0), JSON.stringify([...new Set(down.rows.map((r) => r.w))]))
    check('it moves through intermediate positions (a slide, not a jump) and fades', mid.length >= 3 && down.rows.some((r) => r.op > 0.05 && r.op < 0.95), mid.length + ' mid frames')
    check('it ends off the left edge, invisible', down.rows.at(-1).x + down.rows.at(-1).w <= 1 && down.rows.at(-1).op === 0, JSON.stringify(down.rows.at(-1)))
    check('no --sb-w write and one sb event for the whole motion', down.style === 0 && down.sb === 1, JSON.stringify({ style: down.style, sb: down.sb }))
    // interruptible: two quick presses land open again, still the same width, no stuck half-state
    await page.keyboard.press(M + '+b'); await page.waitForTimeout(90); await page.keyboard.press(M + '+b'); await slide()
    const after = await page.locator('.sidebar').boundingBox()
    check('two quick ⌘B presses end where they began, at the same width', (await page.getAttribute('.app', 'data-sidebar')) === 'collapsed' && after.x + after.width <= 1 && after.width === w0, JSON.stringify(after))
    await page.keyboard.press(M + '+b'); await slide()
    const open = await page.locator('.sidebar').boundingBox()
    check('and the next press brings it back to x 8 at full width and opacity', Math.abs(open.x - 8) <= 0.5 && open.width === w0 && (await ed(() => +getComputedStyle(document.querySelector('.sidebar')).opacity)) === 1, JSON.stringify(open))
    const bl = await page.locator('.bottom-left').boundingBox()
    check('the bottom-left pills end clear of the open sidebar', bl.x >= open.x + open.width + 8, JSON.stringify({ bl, open }))
  }

  // the bottom bar: Settings alone on the left, canvas controls on the right; one New board button
  const foot = await ed(() => {
    const bar = document.querySelector('.sb-bottom'), r = bar.getBoundingClientRect(), btns = [...bar.querySelectorAll('button')]
    return {
      labels: btns.map((b) => b.getAttribute('aria-label')), left: btns[1].getBoundingClientRect().left - r.left, right: r.right - btns.at(-1).getBoundingClientRect().right, gear: btns[0].getBoundingClientRect().left - r.left,
      stray: !!document.querySelector('.top-right, .toolbar-wrap .lock-btn'), newBoard: document.querySelectorAll('.sidebar [aria-label="New board"]').length,
    }
  })
  check('Settings sits alone on the left; lock, style panel, shortcuts, usage and theme sit right-aligned in the sidebar bottom bar', foot.labels.length === 6 && foot.labels[0] === 'Settings' && /Keep tool/.test(foot.labels[1]) && foot.labels[2] === 'Style panel' && foot.labels[3] === 'Keyboard shortcuts' && foot.labels[4] === 'Usage' && /Switch to/.test(foot.labels[5]) && foot.gear < 16 && foot.left > foot.gear + 40 && foot.right < 16 && !foot.stray, JSON.stringify(foot))
  check('the sidebar has one New board button', foot.newBoard === 1, String(foot.newBoard))
  await page.click('.sb-bottom .lock-btn'); await settle()
  const locked = await page.getAttribute('.sb-bottom .lock-btn', 'aria-pressed')
  await page.click('.sb-bottom .lock-btn'); await settle()
  check('the lock button in the sidebar toggles the tool lock', locked === 'true' && (await page.getAttribute('.sb-bottom .lock-btn', 'aria-pressed')) === 'false', locked)
  await page.click('.sb-bottom [aria-label="Switch to dark mode"]'); await settle()
  const dark = await page.getAttribute('html', 'data-theme')
  await page.click('.sb-bottom [aria-label="Switch to light mode"]'); await settle()
  check('the theme button in the sidebar switches dark and light', dark === 'dark' && (await page.getAttribute('html', 'data-theme')) === 'light')
  const sb = await page.locator('.sidebar').boundingBox()
  const h = await page.locator('.sidebar-resize').boundingBox()
  await drag(h.x + h.width / 2, 400, h.x + h.width / 2 + 80, 400)
  const sb2 = await page.locator('.sidebar').boundingBox()
  check('dragging the edge resizes the sidebar 1:1', Math.abs(sb2.width - sb.width - 80) <= 1, sb.width + ' -> ' + sb2.width)
  await page.screenshot({ path: out + '/sidebar.png' })
  await flush()
  // quit with the text editor still open and nothing flushed: the quit handshake must commit and write it
  await page.keyboard.press('t')
  await page.mouse.click(900, 600)
  await page.waitForSelector('.text-editor')
  await page.keyboard.type('Typed at quit')
  await quit()
}
await launch()
{
  const sb = await page.locator('.sidebar').boundingBox()
  check('the sidebar width survives a restart', sb.width >= 335, String(sb.width))
  check('renames survive a restart', (await rows()).some((x) => x.title === 'Sprint review'))
  const texts = await ed(() => window.__friday.scene.elements.filter((e) => e.type === 'text').map((e) => e.text))
  check('text still being typed at quit survives a restart', texts.includes('Typed at quit'), JSON.stringify(texts))
}

// ---------- import .friday and .excalidraw as new boards ----------
{
  const file = join(out, 'import.friday')
  await writeFile(file, JSON.stringify({ type: 'friday', version: 1, source: 'test', elements: [{ id: 'i1', type: 'rectangle', x: 0, y: 0, width: 50, height: 50, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false }] }))
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, file)
  const before = (await rows()).length
  await send('open'); await page.waitForTimeout(400)
  check('Import of a .friday file makes a new board', (await rows()).length === before + 1 && (await active())?.title === 'import' && (await n()) === 1, (await active())?.title)
  const ex = join(out, 'sketch.excalidraw')
  await writeFile(ex, JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'x1', type: 'ellipse', x: 0, y: 0, width: 40, height: 40 }, { id: 'x2', type: 'image', x: 0, y: 0, width: 40, height: 40 }] }))
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, ex)
  await send('open'); await page.waitForTimeout(400)
  // the image has no file in its files map: it is kept, drawn as a broken-image placeholder where it was
  check('Import of an .excalidraw file makes a new board', (await rows()).length === before + 2 && (await active())?.title === 'sketch' && (await n()) === 2)
  const exp = join(out, 'export.friday')
  await rm(exp, { force: true })
  await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }) }, exp)
  await send('saveAs'); await page.waitForTimeout(400)
  const written = JSON.parse(await readFile(exp, 'utf8'))
  // the sketch board: the ellipse and the image whose file was missing (nothing to embed, so no files map)
  check('Export writes the active board as a .friday file', written.type === 'friday' && written.elements.length === 2 && !written.files)
}

// ---------- the architecture board, again ----------
{
  const before = (await rows()).length
  await page.click('.sidebar [aria-label="More board actions"]')
  await page.waitForSelector('.menu [role=menuitem]')
  const menuCheck = await ed(() => {
    const sb = document.querySelector('.sidebar')
    const m = document.querySelector('.menu')
    if (!sb || !m) return null
    const sr = sb.getBoundingClientRect()
    const mr = m.getBoundingClientRect()
    const hit = document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2)
    return {
      portaled: !sb.contains(m) && m.parentElement === document.body,
      offsetNotSidebar: m.offsetParent !== sb,
      inViewport: mr.width > 0 && mr.height > 0 && mr.left >= 0 && mr.top >= 0 && mr.right <= innerWidth && mr.bottom <= innerHeight,
      extendsPastSidebar: mr.right > sr.right,
      clickable: !!hit && m.contains(hit),
    }
  })
  check('sidebar … menu portals out of .sidebar and is unclipped', !!menuCheck && menuCheck.portaled && menuCheck.offsetNotSidebar && menuCheck.inViewport && menuCheck.extendsPastSidebar && menuCheck.clickable, JSON.stringify(menuCheck))
  await page.click('.menu [role=menuitem]:has-text("Add friday architecture board")'); await page.waitForTimeout(400)
  const r = await rows()
  check('the sidebar menu adds another architecture board', r.length === before + 1 && (await active())?.title === 'friday architecture' && (await n()) > 30, String(r.length - before))
}

// ---------- a library that never got the architecture board (a migrated one) gets it once ----------
{
  await quit()
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(profile, 'friday.db'))
  db.exec("PRAGMA foreign_keys = ON; DELETE FROM boards WHERE source = 'seed:architecture'; DELETE FROM settings WHERE key = 'seed:architecture'")
  db.close()
  await launch()
  let r = await rows()
  const arch = r.filter((x) => x.title === 'friday architecture')
  check('a library without it gets the architecture board added and opened', arch.length === 1 && arch[0].active && (await n()) > 30, JSON.stringify(r.slice(0, 3)))
  await row('friday architecture').click({ button: 'right' })
  await page.click('.menu [role=menuitem]:has-text("Delete")'); await settle()
  await flush()
  await quit()
  await launch()
  r = await rows()
  check('once deleted, it is not added again', !r.some((x) => x.title === 'friday architecture') && r.some((x) => x.active), JSON.stringify(r.slice(0, 3).map((x) => x.title)))
}

// ---------- a new version of the architecture board reaches libraries that have the old one ----------
{
  const { DatabaseSync } = await import('node:sqlite')
  await page.click('.sidebar [aria-label="More board actions"]')
  await page.click('.menu [role=menuitem]:has-text("Add friday architecture board")'); await page.waitForTimeout(600)
  const archId = await activeId()
  check('opening the seeded board and saving leaves it unedited (rev 1), so it can be upgraded later', await (async () => {
    await page.mouse.move(900, 500); await page.waitForTimeout(300); await flush()
    const db = new DatabaseSync(join(profile, 'friday.db'), { readOnly: true })
    const rev = db.prepare('SELECT rev FROM boards WHERE id = ?').get(archId)?.rev
    db.close()
    return rev === 1
  })(), archId)
  // turn the library's copy into an unedited version-1 board, as a build before versions left it
  const asV1 = (edited) => {
    const db = new DatabaseSync(join(profile, 'friday.db'))
    const old = { id: 'v1old', type: 'text', x: 0, y: 0, width: 80, height: 30, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 0, opacity: 100, rounded: false, groupIds: [], locked: false, text: 'v1 board', fontSize: 20, fontFamily: 'normal', textAlign: 'left', lineHeight: 1.25 }
    db.exec("PRAGMA foreign_keys = ON; DELETE FROM settings WHERE key IN ('seed:architecture:version', 'seed:architecture:rev')")
    db.prepare('DELETE FROM elements WHERE board_id = ?').run(archId)
    db.prepare('INSERT INTO elements(board_id, id, z, rev, data) VALUES(?, ?, ?, 1, ?)').run(archId, 'v1old', 'a0', JSON.stringify(old))
    db.prepare("UPDATE boards SET rev = ?, element_count = 1, viewport = NULL, title = 'friday architecture' WHERE id = ?").run(edited ? 3 : 1, archId)
    db.prepare("INSERT INTO settings(key, value) VALUES('seed:architecture', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(archId)
    db.close()
  }
  const texts = () => ed(() => window.__friday.scene.elements.filter((e) => e.type === 'text').map((e) => e.text))
  await quit(); asV1(false); await launch()
  let r = await rows()
  let t = await texts()
  check('an unedited old copy is replaced in place at launch: same board, opened, new content', (await activeId()) === archId && r.filter((x) => x.title.startsWith('friday architecture')).length === 1 && t.includes('friday-board MCP') && !t.includes('v1 board'), JSON.stringify({ active: await activeId(), archId, t: t.slice(0, 4) }))
  await quit(); await launch()
  check('and only once', (await rows()).filter((x) => x.title.startsWith('friday architecture')).length === 1)
  await quit(); asV1(true); await launch()
  r = await rows()
  const v2 = r.find((x) => x.title === 'friday architecture (v2)')
  t = await texts()
  check('an edited old copy stays, and the new one is added beside it as "friday architecture (v2)" and opened', !!v2 && v2.active && r.some((x) => x.id === archId) && t.includes('friday-board MCP'), JSON.stringify(r.slice(0, 3)))
  await page.locator(`.board-row[data-id="${archId}"]`).click(); await page.waitForTimeout(400)
  check('the edited copy is untouched', (await texts()).includes('v1 board'))
  await quit(); await launch()
  check('and the new one is added only once', (await rows()).filter((x) => x.title === 'friday architecture (v2)').length === 1)
}

// ---------- many boards ----------
{
  const before = (await rows()).length
  await ed(async () => { for (let i = 0; i < 60; i++) await window.fridayDesktop.boards.create({ title: 'Bulk ' + i }) })
  await ed(() => window.__fridayBoards.refresh())
  await settle()
  check('the list shows every board', (await rows()).length === before + 60, before + ' + 60 -> ' + (await rows()).length)
}

await page.screenshot({ path: out + '/final.png' })
check('no page errors', errors.length === 0, errors.join(' | '))
await quit()
await rm(profile, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

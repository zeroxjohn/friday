// End-to-end check of friday v0 through real input events in the real Electron app.
// node test/e2e.mjs <shots-dir> [excalidraw files...]
// FRIDAY_E2E_DPR=2 forces a Retina scale factor on any display.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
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
  const panelShown = () => page.locator('aside.properties').isVisible()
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
    await page.keyboard.press('Escape'); await frame()
    await page.mouse.move(1250, 800); await frame()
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

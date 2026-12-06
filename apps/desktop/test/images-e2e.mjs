// End-to-end check of images on the board (docs/images.md): drop from Finder (several at once, placed where dropped),
// paste, the Insert Image picker and menu item, every supported type, clear toasts for what cannot be shown, dedupe,
// aspect-locked resize, undo, export with the files, relaunch persistence, and 50 large images staying fast.
// node test/images-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces Retina.
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

const out = process.argv[2] || '/tmp/friday-images-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const profile = await mkdtemp(join(tmpdir(), 'friday-images-e2e-'))
const fx = await mkdtemp(join(tmpdir(), 'friday-images-fixtures-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

// ---------- fixtures: a PNG encoder (zlib), then sips, cwebp and ffmpeg for the other types ----------
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1)
    for (let x = 0; x < w; x++) { const [r, g, b] = rgb(x, y); raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b }
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}
const f = (name) => join(fx, name)
const sips = (src, fmt, dst) => execFileSync('/usr/bin/sips', ['-s', 'format', fmt, src, '--out', dst], { stdio: 'ignore' })
// a 6000 x 4000 photo-sized PNG: a gradient with a stripe, so its aspect ratio and orientation can be seen
await writeFile(f('big.png'), png(6000, 4000, (x, y) => [x * 255 / 6000, y * 255 / 4000, (x > 2800 && x < 3200) ? 255 : 80]))
await writeFile(f('small.png'), png(400, 300, (x, y) => [240, 120 + (y % 40), 40]))
await writeFile(f('tall.png'), png(300, 600, (x, y) => [40, 140, 200 + (x % 30)]))
sips(f('small.png'), 'jpeg', f('photo.jpg'))
sips(f('tall.png'), 'heic', f('IMG_0001.HEIC'))
sips(f('small.png'), 'tiff', f('scan.tiff'))
sips(f('small.png'), 'bmp', f('old.bmp'))
sips(f('small.png'), 'avif', f('modern.avif'))
execFileSync('/opt/homebrew/bin/cwebp', ['-quiet', f('tall.png'), '-o', f('web.webp')])
execFileSync('/opt/homebrew/bin/ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=5:duration=1', f('anim.gif')])
// an ICO holding a PNG (what Chromium decodes)
{ const p = png(64, 64, (x, y) => [x * 4, y * 4, 200]); const h = Buffer.alloc(22); h.writeUInt16LE(0, 0); h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4); h[6] = 64; h[7] = 64; h.writeUInt16LE(1, 10); h.writeUInt16LE(32, 12); h.writeUInt32LE(p.length, 14); h.writeUInt32LE(22, 18); await writeFile(f('favicon.ico'), Buffer.concat([h, p])) }
await writeFile(f('evil.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" onload="window.__pwned=1"><script>window.__pwned=2</script><rect width="240" height="120" rx="16" fill="#004BFF"/><text x="24" y="72" font-size="36" fill="white">SVG</text><foreignObject><img xmlns="http://www.w3.org/1999/xhtml" src="x" onerror="window.__pwned=3"/></foreignObject></svg>')
await writeFile(f('empty.png'), '')
await writeFile(f('broken.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.from('this is not really a png at all'.repeat(4))]))
await writeFile(f('notes.txt'), 'plain text is not an image or a document friday takes\n')
const LONG = 'a very long file name that goes on and on '.repeat(6).trim().replace(/ /g, '-') + '.png'
await writeFile(f(LONG), '')
for (let i = 0; i < 50; i++) await writeFile(f(`many-${i}.png`), png(2400, 1600, (x, y) => [(i * 37) % 256, (x * 255 / 2400) | 0, (y * 255 / 1600 + i * 5) % 256]))

const PICK = ['IMG_0001.HEIC', 'scan.tiff', 'anim.gif', 'web.webp', 'old.bmp', 'favicon.ico', 'modern.avif'].map(f).join('\n')
const launch = () => electron.launch({
  args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
  env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FRIDAY_E2E_PICK: PICK },
})
let app, page
async function open() {
  app = await launch()
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
  await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
}
await open()
const ed = (fn, arg) => page.evaluate(fn, arg)
const wait = (ms = 80) => page.waitForTimeout(ms)
const send = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)
const imported = () => page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.every((e) => e.type !== 'image' || e.status !== 'pending'), null, { timeout: 120_000 })
const images = () => ed(() => window.__friday.scene.elements.filter((e) => e.type === 'image').map((e) => ({ id: e.id, x: e.x, y: e.y, w: e.width, h: e.height, fileId: e.fileId, status: e.status, name: e.name, mimeType: e.mimeType, angle: e.angle, scale: e.scale })))
const ready = () => page.waitForFunction(() => window.__friday.scene.elements.filter((e) => e.type === 'image').every((e) => window.__fridayImages.ready(e.fileId)), null, { timeout: 60_000 }).then(() => true, () => false)
const toast = async () => { await page.waitForSelector('.toast[data-open]', { timeout: 5000 }).catch(() => {}); return (await page.textContent('.toast span'))?.trim() ?? '' }
const attachments = async () => (await readdir(join(profile, 'attachments')).catch(() => [])).filter((n) => !n.endsWith('.part')).sort()
async function drop(names, sx, sy, { paste = false } = {}) {
  const list = await Promise.all(names.map(async (n) => ({ name: n, b64: (await readFile(f(n))).toString('base64') })))
  await ed(({ list, sx, sy, paste }) => {
    const dt = new DataTransfer()
    for (const { name, b64 } of list) { const bin = atob(b64); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); dt.items.add(new File([b], name)) }
    if (paste) return document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    const host = document.querySelector('.canvas-host')
    const r = host.getBoundingClientRect()
    host.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, clientX: r.x + sx, clientY: r.y + sy, bubbles: true, cancelable: true }))
    host.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: r.x + sx, clientY: r.y + sy, bubbles: true, cancelable: true }))
  }, { list, sx, sy, paste })
}
const world = (sx, sy) => ed(([sx, sy]) => window.__friday.screenToWorld(sx, sy), [sx, sy])
const screen = (x, y) => ed(([x, y]) => window.__friday.worldToScreen(x, y), [x, y])

// ---------- drop: three files at once, placed where they are dropped ----------
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 0.5 }))
await drop(['big.png', 'photo.jpg', 'evil.svg'], 700, 420)
await page.waitForFunction(() => window.__friday.scene.elements.length === 3)
const pending = await ed(() => window.__friday.scene.elements.map((e) => e.status))
await imported()
let im = await images()
const [dx, dy] = await world(700, 420)
const left = Math.min(...im.map((i) => i.x)), right = Math.max(...im.map((i) => i.x + i.w))
check('dropping three files makes three image elements, side by side, centred on the drop point', im.length === 3 && Math.abs((left + right) / 2 - dx) < 2 && im.every((i) => Math.abs(i.y + i.h / 2 - dy) < 2) && im[0].x < im[1].x && im[1].x < im[2].x, JSON.stringify({ dx, dy, im }))
check('they show as placeholders while they are read in', pending.length === 3, JSON.stringify(pending))
check('each keeps its aspect ratio and fits 640 units', Math.abs(im[0].w / im[0].h - 1.5) < 0.01 && im[0].w === 640 && Math.abs(im[1].w / im[1].h - 400 / 300) < 0.01 && im[2].w === 240 && im[2].h === 120, JSON.stringify(im.map((i) => [i.w, i.h])))
check('each is saved with a sha256 file id and its record (name, type)', im.every((i) => i.status === 'saved' && /^[0-9a-f]{64}$/.test(i.fileId)) && im[0].name === 'big.png' && im[0].mimeType === 'image/png' && im[1].mimeType === 'image/jpeg' && im[2].mimeType === 'image/svg+xml')
let files = await attachments()
check('the files are t3-style <sha256>.<ext> in userData/attachments, with a render copy for the 6000 px image only', files.includes(im[0].fileId + '.png') && files.includes(im[0].fileId + '-render.webp') && files.includes(im[1].fileId + '.jpg') && files.includes(im[2].fileId + '.svg') && !files.includes(im[1].fileId + '-render.webp'), files.join(' '))
const svgText = await readFile(join(profile, 'attachments', im[2].fileId + '.svg'), 'utf8')
check('the SVG is stored without its script, handlers or foreignObject, and nothing in it ran', !/script|onload|onerror|foreignObject/i.test(svgText) && (await ed(() => window.__pwned)) === undefined && (await ed(() => document.querySelectorAll('svg text, .canvas-host svg').length)) === 0)
check('the canvas draws them', await ready())
const render = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', join(profile, 'attachments', im[0].fileId + '-render.webp')]).toString()
check('the render copy is 2000 px on its long side', /pixelWidth: 2000/.test(render) && /pixelHeight: 1333/.test(render), render.replace(/\s+/g, ' '))
await ed(() => window.__friday.zoomToFit())
await wait(300)
await page.screenshot({ path: out + '/drop-light.png' })
await ed(() => window.__friday.setTheme('dark'))
await wait(300)
await page.screenshot({ path: out + '/drop-dark.png' })
// in dark mode the board canvas is inverted by a CSS filter, which cannot give a photo its colours back; an image is drawn on a
// canvas of its own with no filter (canvas/layers.ts), so the person sees the file's own colours
const dk = await ed((id) => {
  const e = window.__friday, el = e.scene.get(id), [sx, sy] = e.worldToScreen(el.x + 8, el.y + el.height / 2)
  const at = (c) => { const k = c.width / c.getBoundingClientRect().width; return [...c.getContext('2d').getImageData(Math.round(sx * k), Math.round(sy * k), 1, 1).data] }
  const raw = document.querySelector('.canvas-raw'), base = document.querySelector('.canvas-static')
  return { raw: raw && at(raw), base: at(base), rawFilter: raw && getComputedStyle(raw).filter, baseFilter: getComputedStyle(base).filter, sx, sy }
}, im[2].id)
const shown = await app.evaluate(async ({ BrowserWindow }, p) => {
  const img = await BrowserWindow.getAllWindows()[0].webContents.capturePage(), b = img.toBitmap(), w = img.getSize().width, k = w / 1440
  const i = (Math.round(p.sy * k) * w + Math.round(p.sx * k)) * 4
  return [b[i + 2], b[i + 1], b[i]]
}, dk)
check('in dark mode an image is drawn on a layer with no filter: the #004BFF square is #004BFF on screen, and the filtered canvas has nothing there', dk.raw && dk.raw[3] === 255 && Math.abs(dk.raw[0]) <= 2 && Math.abs(dk.raw[1] - 75) <= 2 && Math.abs(dk.raw[2] - 255) <= 2 && dk.base[3] === 0 && dk.rawFilter === 'none' && dk.baseFilter !== 'none' && Math.abs(shown[0]) <= 2 && Math.abs(shown[1] - 75) <= 2 && Math.abs(shown[2] - 255) <= 2, JSON.stringify({ ...dk, shown }))
// the sidebar inverts a thumbnail in dark mode; with images the thumbnail has a second square for it (canvas/layers.ts thumbPair): the light picture on the left, the dark one on the right with the images in their own colours
await ed(() => window.__friday.setTheme('light'))
await ed(() => window.__friday.zoomToFit())
const thumb = await ed(async () => {
  for (let n = 0, seen = 'none'; n < 60; n++, await new Promise((r) => setTimeout(r, 500))) {
    const r = await window.fridayDesktop.boards.list(), b = r.boards.find((x) => x.id === r.activeId)
    if (!b?.thumbnail) continue
    const img = new Image(); img.src = b.thumbnail; await img.decode()
    seen = img.naturalWidth + 'x' + img.naturalHeight
    if (img.naturalWidth !== img.naturalHeight * 2) { if (n === 59) return { seen }; continue }
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
    const g = c.getContext('2d'); g.drawImage(img, 0, 0)
    const h = c.height, d = g.getImageData(0, 0, c.width, h).data
    let blue = 0
    for (let x = h; x < c.width; x++) for (let y = 0; y < h; y++) { const i = (y * c.width + x) * 4; if (d[i] < 30 && Math.abs(d[i + 1] - 75) < 30 && d[i + 2] > 225) blue++ }
    if (blue > 2) return { w: c.width, h, light: [...d.slice(0, 3)], dark: [...d.slice(h * 4, h * 4 + 3)], blue }
    if (n === 59) return { w: c.width, h, blue }
  }
})
check('a board with images has a two-up thumbnail: white ground on the left, the dark ground (17) on the right with the image in its own colours', thumb && thumb.light.every((v) => v > 240) && thumb.dark.every((v) => v < 40) && thumb.blue > 2, JSON.stringify(thumb))
await ed(() => window.__friday.setTheme('light'))

// ---------- undo, redo, duplicate ----------
const n0 = (await images()).length
await ed(() => window.__friday.undo())
const afterUndo = (await images()).length
await ed(() => window.__friday.redo())
check('the drop is one undo step: undo takes all three away, redo brings them back', afterUndo === 0 && (await images()).length === n0, JSON.stringify({ n0, afterUndo }))
await ed((id) => { window.__friday.setSelection([id]); window.__friday.duplicateSelection(10, true) }, im[1].id)
im = await images()
check('a duplicate points at the same file', im.length === 4 && im[3].fileId === im[1].fileId && (await attachments()).length === files.length)

// ---------- the same image again: stored once ----------
await drop(['photo.jpg'], 400, 200)
await imported()
check('dropping the same image again adds an element and no file', (await images()).length === 5 && (await attachments()).length === files.length)

// ---------- resize keeps the aspect ratio, Shift frees it; rotate ----------
await ed(() => window.__friday.load(window.__friday.scene.elements.filter((e) => e.type === 'image').slice(0, 1), { scrollX: 100, scrollY: 100, zoom: 0.6 }))
await wait(200)
let [el] = await images()
await ed((id) => window.__friday.setSelection([id]), el.id)
const [hx, hy] = await screen(el.x + el.w, el.y + el.h)
const pad = 4
await page.mouse.move(hx + pad, hy + pad); await page.mouse.down(); await page.mouse.move(hx + pad + 120, hy + pad + 10, { steps: 6 }); await page.mouse.up()
let [r1] = await images()
check('dragging a corner keeps the aspect ratio', Math.abs(r1.w / r1.h - el.w / el.h) < 0.01 && r1.w > el.w + 100, JSON.stringify({ before: [el.w, el.h], after: [r1.w, r1.h] }))
const [hx2, hy2] = await screen(r1.x + r1.w, r1.y + r1.h)
await page.keyboard.down('Shift')
await page.mouse.move(hx2 + pad, hy2 + pad); await page.mouse.down(); await page.mouse.move(hx2 + pad + 10, hy2 + pad + 150, { steps: 6 }); await page.mouse.up()
await page.keyboard.up('Shift')
let [r2] = await images()
check('with Shift held the ratio is free', Math.abs(r2.w / r2.h - r1.w / r1.h) > 0.1, JSON.stringify([r2.w, r2.h]))
const [rx, ry] = await screen(r2.x + r2.w / 2, r2.y)
await page.mouse.move(rx, ry - 4 - 22); await page.mouse.down(); await page.mouse.move(rx + 200, ry + 60, { steps: 8 }); await page.mouse.up()
let [r3] = await images()
await ed(() => window.__friday.flip('h'))
let [r4] = await images()
check('it rotates, and Shift+H mirrors it', Math.abs(r3.angle) > 0.2 && r4.scale[0] === -1, JSON.stringify({ angle: r3.angle, scale: r4.scale }))
await page.screenshot({ path: out + '/transform.png' })
await page.keyboard.press('Backspace')
check('Delete takes it away', (await images()).length === 0)

// ---------- paste ----------
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await page.mouse.move(500, 300)
await drop(['small.png'], 0, 0, { paste: true })
await imported()
const [pw, ph] = await world(500, 300)
const pasted = await images()
check('pasting an image puts it at the pointer', pasted.length === 1 && Math.abs(pasted[0].x + pasted[0].w / 2 - pw) < 2 && Math.abs(pasted[0].y + pasted[0].h / 2 - ph) < 2, JSON.stringify({ pw, ph, pasted }))

// ---------- the picker (menu item and toolbar), every other type ----------
await send('insertImage')
await page.waitForFunction(() => window.__friday.scene.elements.length === 8, null, { timeout: 60_000 })
await imported()
const picked = (await images()).slice(1)
check('Insert Image… opens the picker; HEIC, TIFF, GIF, WebP, BMP, ICO and AVIF all land', picked.length === 7 && picked.every((i) => i.status === 'saved'), JSON.stringify(picked.map((i) => [i.name, i.status, i.mimeType])))
check('HEIC keeps its own aspect ratio after the sips conversion (300 x 600)', Math.abs(picked[0].w / picked[0].h - 0.5) < 0.01, JSON.stringify(picked[0]))
files = await attachments()
check('HEIC, TIFF, BMP, ICO and AVIF get a render copy (a model cannot take them); GIF and WebP do not', ['IMG_0001.HEIC', 'scan.tiff', 'old.bmp', 'favicon.ico', 'modern.avif'].every((n) => files.includes(picked.find((p) => p.name === n).fileId + '-render.webp')) && ['anim.gif', 'web.webp'].every((n) => !files.includes(picked.find((p) => p.name === n).fileId + '-render.webp')))
check('they are all drawn', await ready())
await page.click('.toolbar-wrap [aria-label="Insert image or file"], .toolbar-wrap button:has-text("Insert image or file")').catch(() => {})
await page.waitForFunction(() => window.__friday.scene.elements.length === 15, null, { timeout: 60_000 }).catch(() => {})
await imported()
check('the toolbar button opens the same picker', (await images()).length === 15, String((await images()).length))
await ed(() => window.__friday.zoomToFit())
await wait(300)
await page.screenshot({ path: out + '/types-light.png' })
await ed(() => window.__friday.setTheme('dark')); await wait(300)
await page.screenshot({ path: out + '/types-dark.png' })
await ed(() => window.__friday.setTheme('light'))

// ---------- what cannot be shown says so ----------
const before = (await images()).length
for (const [name, want] of [['empty.png', /empty/], ['broken.png', /could not be read.*damaged/], ['notes.txt', /not a file friday can put on the board/]]) {
  await drop([name], 600, 400)
  await imported()
  const t = await toast()
  check(`${name}: a clear toast, and no element`, want.test(t) && t.includes(name) && (await images()).length === before, t)
  await wait(3400)
}
await drop([LONG], 600, 400)
check('a very long name is cut in the middle in the toast', await page.waitForFunction((n) => { const t = document.querySelector('.toast span')?.textContent ?? ''; return t.includes('…') && t.length < 80 && !t.includes(n) }, LONG, { timeout: 5000 }).then(() => true, () => false))

// ---------- export carries the files; import puts them back ----------
await ed(() => window.__fridayBoards.flush())
const exp = join(out, 'with-images.friday')
await app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }) }, exp)
await send('saveAs'); await wait(1500)
const written = JSON.parse(await readFile(exp, 'utf8'))
const usedIds = [...new Set(written.elements.filter((e) => e.type === 'image').map((e) => e.fileId))]
check('Export as .friday embeds every image file it uses (Excalidraw files map)', usedIds.length > 0 && usedIds.every((id) => written.files?.[id]?.dataURL?.startsWith('data:image/')), usedIds.length + ' files')
await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, exp)
await send('open'); await wait(2500)
const back = await images()
check('importing it gives a new board with the images saved and drawn', back.length === written.elements.filter((e) => e.type === 'image').length && back.every((i) => i.status === 'saved') && (await ready()))

// ---------- copy on one board, paste on another ----------
const copied = await ed(() => {
  const el = window.__friday.scene.elements.find((e) => e.type === 'image')
  window.__friday.setSelection([el.id])
  const dt = new DataTransfer()
  document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }))
  return { text: dt.getData('text/plain'), fileId: el.fileId, board: window.__fridayBoards.activeId() }
})
await send('new'); await wait(800)
await ed((t) => { const d = new DataTransfer(); d.setData('text/plain', t); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) }, copied.text)
const other = await images()
check('an image copied on one board pastes on another, on the same file', (await ed(() => window.__fridayBoards.activeId())) !== copied.board && other.length === 1 && other[0].fileId === copied.fileId && (await ready()))

// ---------- relaunch ----------
await ed(() => window.__fridayBoards.flush())
const kept = (await images()).map((i) => i.fileId).sort()
await app.close()
await open()
await wait(500)
const again = (await images()).map((i) => i.fileId).sort()
check('after a relaunch the board has the same images and draws them', again.length === kept.length && again.every((id, i) => id === kept[i]) && (await ready()), again.length + ' images')
await page.screenshot({ path: out + '/relaunch.png' })

// ---------- 50 large images ----------
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 0.1 }))
const t0 = Date.now()
await drop(Array.from({ length: 50 }, (_, i) => `many-${i}.png`), 700, 450)
await imported()
const importMs = Date.now() - t0
await ed(() => window.__friday.zoomToFit())
await ready()
const frames = await ed(async () => {
  const e = window.__friday
  e.renderTimes.length = 0
  const gaps = []
  let last = performance.now()
  for (let i = 0; i < 120; i++) {
    e.scrollBy(i % 60 < 30 ? 12 : -12, 0)
    if (i % 40 === 0) e.zoomAt(e.viewport.zoom * (i % 80 ? 1.4 : 0.7))
    await new Promise((r) => requestAnimationFrame(() => r()))
    const now = performance.now(); gaps.push(now - last); last = now
  }
  const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length * p)].toFixed(2) }
  return { n: e.renderTimes.length, renderMedian: q(e.renderTimes, 0.5), renderP95: q(e.renderTimes, 0.95), frameMedian: q(gaps.slice(1), 0.5), frameP95: q(gaps.slice(1), 0.95) }
})
const mem = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, mb: Math.round(m.memory.workingSetSize / 1024) })))
check('50 large (2400 x 1600) images: panning and zooming stay at the display rate (95th percentile frame under 20 ms)', frames.frameP95 < 20 && frames.renderP95 < 8, JSON.stringify({ importMs, frames, mem }))
await page.screenshot({ path: out + '/fifty.png' })

check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(results.length - failed.length + '/' + results.length + ' passed' + (dpr ? ' at dpr ' + dpr : ''))
process.exit(failed.length ? 1 : 0)

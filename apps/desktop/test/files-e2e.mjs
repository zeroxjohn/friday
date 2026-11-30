// End-to-end check of documents on the board (docs/files.md): drop, paste and the Insert picker make file cards; a card
// moves, resizes and undoes like a shape; a double-click opens a copy under its name; what friday cannot take says so;
// the text an agent reads with board_file is cached beside each file; the card shows page 1 and a focused card its pages.
// LibreOffice is hidden (FRIDAY_SOFFICE=none), so Office files take the Quick Look path whatever the Mac has installed;
// test/office-convert-e2e.mjs covers conversion.
// node test/files-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-files-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-files-e2e-'))
const fx = await mkdtemp(join(tmpdir(), 'friday-files-fixtures-'))
const f = (name) => join(fx, name)
const office = join(import.meta.dirname, 'fixtures/office')
await copyFile(join(office, 'plan.docx'), f('Launch plan.docx'))
await copyFile(join(office, 'slides.pptx'), f('Board review.pptx'))
await copyFile(join(office, 'book.xlsx'), f('Budget.xlsx'))
await copyFile(join(office, 'two-pages.pdf'), f('Two pages.pdf'))
await writeFile(f('notes.txt'), 'plain text\n')
await writeFile(f('old.doc'), Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0]))

const errors = []
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FRIDAY_E2E_PICK: f('Two pages.pdf'), FRIDAY_SOFFICE: 'none' } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+b')
await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)

const ed = (fn, arg) => page.evaluate(fn, arg)
const wait = (ms = 80) => page.waitForTimeout(ms)
const send = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)
const imported = () => page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.every((e) => e.type !== 'image' || e.status !== 'pending'), null, { timeout: 60_000 })
const cards = () => ed(() => window.__friday.scene.elements.filter((e) => e.type === 'file').map((e) => ({ id: e.id, x: e.x, y: e.y, w: e.width, h: e.height, fileId: e.fileId, kind: e.kind, name: e.name, sizeBytes: e.sizeBytes })))
const toast = async () => { await page.waitForSelector('.toast[data-open]', { timeout: 5000 }).catch(() => {}); return (await page.textContent('.toast span'))?.trim() ?? '' }
const screen = (x, y) => ed(([x, y]) => window.__friday.worldToScreen(x, y), [x, y])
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

// ---------- drop, paste, insert ----------
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await drop(['Launch plan.docx', 'Board review.pptx'], 500, 300)
await imported()
let c = await cards()
check('dropping a docx and a pptx makes two file cards with their type, name and size', c.length === 2 && c[0].kind === 'docx' && c[1].kind === 'pptx' && c[0].name === 'Launch plan.docx' && c[0].sizeBytes > 1000 && c.every((x) => /^[0-9a-f]{64}$/.test(x.fileId)), JSON.stringify(c))
await ed(() => window.__friday.setSelection([]))
await page.mouse.move(700, 600)
await drop(['Budget.xlsx'], 0, 0, { paste: true })
await imported()
c = await cards()
check('pasting an xlsx makes a card', c.length === 3 && c[2].kind === 'xlsx', JSON.stringify(c.map((x) => x.kind)))
await send('insertImage')
await page.waitForFunction(() => window.__friday.scene.elements.filter((e) => e.type === 'file').length === 4, null, { timeout: 20_000 }).catch(() => {})
await imported()
c = await cards()
check('Insert Image or File… takes a PDF', c.length === 4 && c[3].kind === 'pdf', JSON.stringify(c.map((x) => x.kind)))
const stored = (await import('node:fs')).readdirSync(join(profile, 'attachments')).filter((n) => !n.endsWith('.part'))
check('each original is stored as attachments/<sha256>.<ext>', ['docx', 'pptx', 'xlsx', 'pdf'].every((k) => stored.includes(c.find((x) => x.kind === k).fileId + '.' + k)), JSON.stringify(stored))
const textOf = (k) => readFile(join(profile, 'attachments', c.find((x) => x.kind === k).fileId + '-text.txt'), 'utf8').catch(() => '')
await new Promise((r) => setTimeout(r, 1500))
const texts = Object.fromEntries(await Promise.all(['docx', 'pptx', 'xlsx', 'pdf'].map(async (k) => [k, await textOf(k)])))
check('the text is read when the file is added and cached beside it (<sha256>-text.txt)', texts.docx.includes('Launch plan') && texts.pptx.includes('## Slide 1: Roadmap') && texts.pptx.includes('## Slide 3: Asks') && texts.xlsx.includes('## Sheet: Budget') && texts.pdf.includes('## Page 2'), JSON.stringify(Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, v.slice(0, 60)]))))

// ---------- previews: page 1 on the card, every page in the strip ----------
const full = await ed(() => window.__friday.scene.elements.filter((e) => e.type === 'file').map((e) => ({ kind: e.kind, pages: e.pages, rendered: e.rendered, h: e.height })))
const by = (k) => full.find((x) => x.kind === k)
check('Quick Look gives the docx, pptx and xlsx cards page 1, and the deck its slide count', ['docx', 'pptx', 'xlsx'].every((k) => by(k).rendered === 1 && by(k).h > 64 + 100) && by('pptx').pages === 3, JSON.stringify(full))
check('PDFKit gives the PDF card both pages', by('pdf').rendered === 2 && by('pdf').pages === 2, JSON.stringify(by('pdf')))
const pdfCard = c.find((x) => x.kind === 'pdf')
await ed((id) => window.__friday.setSelection([id]), pdfCard.id)
await page.waitForSelector('.file-strip', { timeout: 5000 }).catch(() => {})
const strip = await page.evaluate(() => { const s = document.querySelector('.file-strip'); return s && { n: s.querySelectorAll('img').length, loaded: [...s.querySelectorAll('img')].every((i) => i.complete && i.naturalWidth > 0), caption: s.querySelector('.file-strip-caption')?.textContent } })
check('selecting the PDF card shows its page strip with both pages', strip?.n === 2 && strip.loaded && strip.caption === 'Page 1 of 2', JSON.stringify(strip))

// ---------- turning pages: the strip, PageUp/PageDown, and the reader ----------
const pageOf = (id) => ed((id) => window.__friday.scene.get(id)?.page ?? 1, id)
await page.click('.file-strip-page[data-page="2"]')
await wait(100)
const picked = await page.evaluate(() => ({ current: document.querySelector('.file-strip-page[aria-current="page"]')?.dataset.page, caption: document.querySelector('[data-file-page]')?.textContent }))
check('a click on page 2 in the strip shows it on the card and marks it', (await pageOf(pdfCard.id)) === 2 && picked.current === '2' && picked.caption === 'Page 2 of 2', JSON.stringify(picked))
await page.keyboard.press('PageUp')
check('PageUp on the selected card goes back to page 1', (await pageOf(pdfCard.id)) === 1)
await page.keyboard.press('PageDown')
check('PageDown goes to page 2, and stops at the last page', (await pageOf(pdfCard.id)) === 2 && (await page.keyboard.press('PageDown'), await pageOf(pdfCard.id)) === 2)

await ed(() => window.__friday.setSelection([]))
await wait(100)
check('the strip goes when the card is not selected', !(await page.$('.file-strip')))

// ---------- what friday cannot take says so ----------
for (const [name, want] of [['notes.txt', /not a file friday can put on the board/], ['old.doc', /not a file friday can put on the board/]]) {
  await drop([name], 600, 400)
  await imported()
  const t = await toast()
  check(`${name}: a clear toast, and no element`, want.test(t) && t.includes(name) && (await cards()).length === 4 && (await ed(() => window.__friday.scene.elements.length)) === 4, t)
  await wait(3400)
}

// ---------- move, resize, undo ----------
await ed(() => window.__friday.zoomToFit())
await wait(200)
let [card] = await cards()
await ed((id) => window.__friday.setSelection([id]), card.id)
const [mx, my] = await screen(card.x + card.w / 2, card.y + card.h / 2)
await page.mouse.move(mx, my); await page.mouse.down(); await page.mouse.move(mx + 80, my + 60, { steps: 6 }); await page.mouse.up()
let [moved] = await cards()
check('a card moves like a shape', moved.x > card.x + 20 && moved.y > card.y + 20 && moved.w === card.w, JSON.stringify({ card, moved }))
const [hx, hy] = await screen(moved.x + moved.w, moved.y + moved.h)
await page.mouse.move(hx + 4, hy + 4); await page.mouse.down(); await page.mouse.move(hx + 84, hy + 44, { steps: 6 }); await page.mouse.up()
let [sized] = await cards()
check('a card resizes like a shape', sized.w > moved.w + 20 && sized.h > moved.h + 10, JSON.stringify({ moved, sized }))
await ed(() => window.__friday.undo()); await ed(() => window.__friday.undo())
let [back] = await cards()
check('undo puts it back where and as big as it was', back.x === card.x && back.y === card.y && back.w === card.w && back.h === card.h, JSON.stringify({ card, back }))
await ed(() => window.__friday.undo())
await ed(() => window.__friday.undo())
check('the insert and the paste are one undo step each', (await cards()).length === 2, String((await cards()).length))
await ed(() => window.__friday.redo()); await ed(() => window.__friday.redo())
check('redo brings them back', (await cards()).length === 4)

// ---------- double-click opens a copy ----------
;[card] = await cards()
const [ox, oy] = await screen(card.x + card.w / 2, card.y + card.h / 2)
await page.mouse.dblclick(ox, oy)
await wait(500)
const opened = await app.evaluate(() => process.env.FRIDAY_E2E_OPENED ?? '')
check('a double-click opens a copy named Launch plan.docx (shell.openPath in the app)', opened.endsWith('/Launch plan.docx') && existsSync(opened), opened)
check('and does not start text editing', (await ed(() => window.__friday.scene.elements.length)) === 4)

// ---------- light and dark, the deck focused ----------
await ed(() => {
  let x = 0
  const els = window.__friday.scene.elements.filter((e) => e.type === 'file').map((e) => { const out = { ...e, x, y: 0, angle: 0 }; x += e.width + 40; return out })
  window.__friday.load(els, { scrollX: 0, scrollY: 0, zoom: 1 })
})
await ed(() => window.__friday.zoomToFit())
await ed((id) => window.__friday.setSelection([id]), (await cards()).find((x) => x.kind === 'pptx').id)
await wait(400)
await page.screenshot({ path: out + '/cards-light.png' })
await ed(() => window.__friday.setTheme('dark')); await wait(300)
await page.screenshot({ path: out + '/cards-dark.png' })
await ed(() => window.__friday.setTheme('light'))

// ---------- the reader ----------
// a 30-page PDF, so the reader also shows pages past the 24 made at import
const long = await app.evaluate(async ({ BrowserWindow }) => {
  const w = new BrowserWindow({ show: false })
  const html = Array.from({ length: 30 }, (_, i) => '<h1 style="page-break-after:always">Page ' + (i + 1) + '</h1>').join('')
  await w.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'))
  const pdf = await w.webContents.printToPDF({})
  w.destroy()
  return pdf.toString('base64')
})
await writeFile(f('Thirty pages.pdf'), Buffer.from(long, 'base64'))
await drop(['Thirty pages.pdf'], 900, 500)
await page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.some((e) => e.type === 'file' && e.pages === 30 && e.rendered), null, { timeout: 60_000 })
const thirty = await ed(() => { const e = window.__friday.scene.elements.find((x) => x.pages === 30); return { id: e.id, rendered: e.rendered } })
check('a 30-page PDF gets 24 page images at import', thirty.rendered === 24, JSON.stringify(thirty))
await ed((id) => window.__friday.setSelection([id]), thirty.id)
await page.waitForSelector('.file-strip')
await page.keyboard.press('Enter')
await page.waitForSelector('.file-reader-page img', { timeout: 10_000 }).catch(() => {})
const opened0 = await page.evaluate(() => ({ slots: document.querySelectorAll('.file-reader-page').length, imgs: document.querySelectorAll('.file-reader-page img').length, label: document.querySelector('[data-reader-page]')?.textContent }))
check('Enter opens the reader with a slot for every page and images only near the page in view', opened0.slots === 30 && opened0.imgs > 0 && opened0.imgs <= 7 && opened0.label === 'Page 1 of 30', JSON.stringify(opened0))
await page.keyboard.press('End')
await page.waitForFunction(() => document.querySelector('[data-reader-page]')?.dataset.readerPage === '30', null, { timeout: 5000 }).catch(() => {})
await page.waitForFunction(() => { const i = document.querySelector('.file-reader-page[data-page="30"] img'); return i && i.complete && i.naturalWidth > 0 }, null, { timeout: 30_000 }).catch(() => {})
const atEnd = await page.evaluate(() => ({ label: document.querySelector('[data-reader-page]')?.textContent, imgs: document.querySelectorAll('.file-reader-page img').length, last: (() => { const i = document.querySelector('.file-reader-page[data-page="30"] img'); return !!i && i.complete && i.naturalWidth > 0 })() }))
check('End goes to page 30, rendered on demand past the 24 made at import, still with at most 7 images', atEnd.label === 'Page 30 of 30' && atEnd.last && atEnd.imgs <= 7, JSON.stringify(atEnd))
check('the board keeps its keys out of the reader (Delete deletes nothing)', (await page.keyboard.press('Delete'), await ed((id) => !!window.__friday.scene.get(id), thirty.id)))
await page.keyboard.press('Escape')
await wait(200)
check('Esc closes the reader and the card shows the page it was on', !(await page.$('.file-reader')) && (await pageOf(thirty.id)) === 30)

// ---------- the strip lists every page, windowed ----------
// 60 pages: the strip has a slot for each, images only near the view, pages past the 24 made at import render when scrolled to
const sixty = await app.evaluate(async ({ BrowserWindow }) => {
  const w = new BrowserWindow({ show: false })
  const html = Array.from({ length: 60 }, (_, i) => '<h1 style="page-break-after:always">Page ' + (i + 1) + '</h1>').join('')
  await w.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'))
  const pdf = await w.webContents.printToPDF({})
  w.destroy()
  return pdf.toString('base64')
})
await writeFile(f('Sixty pages.pdf'), Buffer.from(sixty, 'base64'))
await drop(['Sixty pages.pdf'], 900, 300)
await page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.some((e) => e.type === 'file' && e.pages === 60 && e.rendered), null, { timeout: 60_000 })
const six = await ed(() => { const e = window.__friday.scene.elements.find((x) => x.pages === 60); return { id: e.id, rendered: e.rendered } })
check('a 60-page PDF gets 24 page images at import', six.rendered === 24, JSON.stringify(six))
const stripInfo = () => page.evaluate(() => {
  const s = document.querySelector('.file-strip')
  const box = s?.querySelector('.file-strip-pages')
  const cur = s?.querySelector('[aria-current="page"]')
  const inView = (b) => { const r = b.getBoundingClientRect(), q = box.getBoundingClientRect(); return r.left >= q.left - 1 && r.right <= q.right + 1 }
  return s && { items: s.querySelectorAll('.file-strip-page').length, imgs: s.querySelectorAll('img').length, current: cur?.dataset.page, currentInView: !!cur && inView(cur), caption: s.querySelector('[data-file-page]')?.textContent, text: s.textContent }
})
const imgReady = (n) => page.waitForFunction((n) => { const i = document.querySelector('.file-strip-page[data-page="' + n + '"] img'); return i && i.complete && i.naturalWidth > 0 }, n, { timeout: 30_000 }).then(() => true, () => false)
await ed((id) => window.__friday.setSelection([id]), six.id)
await page.waitForSelector('.file-strip-page img')
const s0 = await stripInfo()
check('the strip of a 60-page PDF has a slot for every page, no "shown" note, images only near the view', s0.items === 60 && s0.imgs > 0 && s0.imgs <= 20 && s0.caption === 'Page 1 of 60' && !/shown/.test(s0.text), JSON.stringify({ ...s0, text: undefined }))
await page.evaluate(() => { const b = document.querySelector('.file-strip-pages'); b.scrollLeft = b.scrollWidth })
const last = await imgReady(60)
const s1 = await stripInfo()
check('scrolling to the end renders page 60 (past the 24 made at import), still with few images', last && s1.imgs <= 20, JSON.stringify({ last, imgs: s1.imgs }))
await page.evaluate(() => document.querySelector('.file-strip-page[data-page="40"]').scrollIntoView({ inline: 'center', block: 'nearest' }))
await imgReady(40)
await page.click('.file-strip-page[data-page="40"]')
await wait(150)
const s2 = await stripInfo()
check('picking page 40 shows it on the card and marks it', (await pageOf(six.id)) === 40 && s2.current === '40' && s2.caption === 'Page 40 of 60', JSON.stringify({ page: await pageOf(six.id), current: s2.current, caption: s2.caption }))
await ed(() => window.__friday.setSelection([]))
await wait(150)
check('the strip goes when the card is not selected (60 pages)', !(await page.$('.file-strip')))
await ed((id) => window.__friday.setSelection([id]), six.id)
await page.waitForSelector('.file-strip-page img')
await wait(150)
const s3 = await stripInfo()
const shown40 = await imgReady(40)
check('reopening the strip marks page 40 and scrolls it into view', s3.current === '40' && s3.currentInView && shown40 && s3.imgs <= 20, JSON.stringify({ current: s3.current, inView: s3.currentInView, shown40, imgs: s3.imgs }))
await page.keyboard.press('PageDown')
await wait(100)
check('PageDown after reopening goes to page 41', (await pageOf(six.id)) === 41 && (await stripInfo()).current === '41')

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

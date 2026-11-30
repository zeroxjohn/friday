// End-to-end check of Office documents shown as PDFs (docs/files.md: Conversion). Two runs of the app:
//   1. with LibreOffice: a dropped docx and pptx land at once, say "Converting…", and become cards with every page from
//      LibreOffice's PDF (<sha256>-converted.pdf), a page strip, the reader, and Open original;
//   2. with LibreOffice hidden (FRIDAY_SOFFICE=none): the same files get Quick Look's page 1, Open preview (the Quick
//      Look panel) and the "Install LibreOffice for page previews" note.
// Run 1 needs LibreOffice installed (it runs the real soffice, started 3 s late); without it the run says so and fails. Screenshots go to the shots dir.
// node test/office-convert-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { existsSync, readdirSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-office-convert-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const fx = await mkdtemp(join(tmpdir(), 'friday-office-fixtures-'))
const office = join(import.meta.dirname, 'fixtures/office')
await copyFile(join(office, 'plan.docx'), join(fx, 'Launch plan.docx'))
await copyFile(join(office, 'slides.pptx'), join(fx, 'Board review.pptx'))
const NAMES = ['Launch plan.docx', 'Board review.pptx']

async function launch(soffice) {
  const profile = await mkdtemp(join(tmpdir(), 'friday-office-e2e-'))
  const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FRIDAY_SOFFICE: soffice ?? 'none' }
  const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+b')
  await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
  await page.evaluate(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
  return { app, page, errors, attachments: join(profile, 'attachments') }
}

async function drop(page, names, sx, sy) {
  const list = await Promise.all(names.map(async (n) => ({ name: n, b64: (await readFile(join(fx, n))).toString('base64') })))
  await page.evaluate(({ list, sx, sy }) => {
    const dt = new DataTransfer()
    for (const { name, b64 } of list) { const bin = atob(b64); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); dt.items.add(new File([b], name)) }
    const host = document.querySelector('.canvas-host')
    const r = host.getBoundingClientRect()
    host.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, clientX: r.x + sx, clientY: r.y + sy, bubbles: true, cancelable: true }))
    host.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: r.x + sx, clientY: r.y + sy, bubbles: true, cancelable: true }))
  }, { list, sx, sy })
}

const cards = (page) => page.evaluate(() => window.__friday.scene.elements.filter((e) => e.type === 'file').map((e) => ({ id: e.id, kind: e.kind, fileId: e.fileId, pages: e.pages, rendered: e.rendered, via: e.via, w: e.width, h: e.height })))
const landed = (page) => page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.filter((e) => e.type === 'file').length === 2, null, { timeout: 60_000 })
const shots = async (page, name) => {
  await page.screenshot({ path: join(out, name + '-light.png') })
  await page.evaluate(() => window.__friday.setTheme('dark')); await page.waitForTimeout(300)
  await page.screenshot({ path: join(out, name + '-dark.png') })
  await page.evaluate(() => window.__friday.setTheme('light')); await page.waitForTimeout(200)
}
const foot = (page) => page.evaluate(() => {
  const s = document.querySelector('.file-strip')
  return s && {
    caption: s.querySelector('[data-file-page]')?.textContent, pages: s.querySelectorAll('.file-strip-page img').length,
    actions: [...s.querySelectorAll('[data-file-action]')].map((b) => b.textContent), note: s.querySelector('[data-file-note]')?.textContent ?? null,
    link: s.querySelector('[data-file-note] a')?.getAttribute('href') ?? null,
  }
})

// ---------- 1. with LibreOffice ----------
const soffice = ['/Applications/LibreOffice.app/Contents/MacOS/soffice', '/opt/homebrew/bin/soffice'].find(existsSync)
check('LibreOffice is installed for run 1', !!soffice, soffice ?? 'install it: brew install --cask libreoffice')
if (soffice) {
  // the real soffice, 3 s late, so the "Converting…" state is there to check however warm LibreOffice is
  const slow = join(fx, 'soffice')
  await writeFile(slow, '#!/bin/sh\nsleep 3\nexec "' + soffice + '" "$@"\n')
  await chmod(slow, 0o755)
  const { app, page, errors, attachments } = await launch(slow)
  const t0 = Date.now()
  await drop(page, NAMES, 700, 420)
  await landed(page)
  const landedMs = Date.now() - t0
  let c = await cards(page)
  const waiting = await page.evaluate(() => window.__friday.scene.elements.filter((e) => e.type === 'file' && !e.rendered).length)
  check('both cards land within 3 s, before LibreOffice is done, at a page-sized placeholder', landedMs < 3000 && waiting >= 1 && c.every((x) => x.h > 64 + 100), JSON.stringify({ landedMs, c }))
  await page.evaluate(() => window.__friday.zoomToFit())
  const pending = await page.evaluate(() => window.__friday.scene.elements.find((e) => e.type === 'file' && !e.rendered)?.id)
  if (pending) await page.evaluate((id) => window.__friday.setSelection([id]), pending)
  await page.waitForTimeout(150)
  const conv = await foot(page)
  if (pending && conv?.caption === 'Converting to PDF…') await shots(page, 'converting')
  check('a card LibreOffice is still converting says so in its strip', !!pending && conv?.caption === 'Converting to PDF…' && conv.actions.join() === 'Open original', JSON.stringify(conv))
  await page.waitForFunction(() => window.__friday.scene.elements.filter((e) => e.type === 'file').every((e) => e.via === 'converted' && e.rendered >= 1), null, { timeout: 180_000 }).catch(() => {})
  c = await cards(page)
  const doc = c.find((x) => x.kind === 'docx'), deck = c.find((x) => x.kind === 'pptx')
  check('the docx becomes a converted card with every page', doc?.via === 'converted' && doc.pages >= 1 && doc.rendered === doc.pages, JSON.stringify(doc))
  check('the pptx becomes a converted card with one page per slide', deck?.via === 'converted' && deck.pages === 3 && deck.rendered === 3, JSON.stringify(deck))
  const stored = readdirSync(attachments)
  check('each PDF is kept beside its original as <sha256>-converted.pdf', c.every((x) => stored.includes(x.fileId + '-converted.pdf')), JSON.stringify(stored.filter((n) => n.endsWith('.pdf'))))
  const text = await readFile(join(attachments, doc.fileId + '-text.txt'), 'utf8').catch(() => '')
  check('the docx text is still read from the docx itself', text.includes('Launch plan'), text.slice(0, 60))
  await page.evaluate((id) => window.__friday.setSelection([id]), deck.id)
  await page.waitForFunction(() => [...document.querySelectorAll('.file-strip-page img')].length === 3 && [...document.querySelectorAll('.file-strip-page img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 10_000 }).catch(() => {})
  const strip = await foot(page)
  check('the converted deck has a page strip with every slide, Open original, and no Quick Look note', strip?.pages === 3 && strip.caption === 'Slide 1 of 3' && strip.actions.join() === 'Open original' && strip.note === null, JSON.stringify(strip))
  await page.waitForTimeout(300)
  await shots(page, 'converted')
  await page.click('[data-file-action="original"]')
  await page.waitForTimeout(300)
  const opened = await app.evaluate(() => process.env.FRIDAY_E2E_OPENED ?? '')
  check('Open original opens a copy named Board review.pptx', opened.endsWith('/Board review.pptx') && existsSync(opened), opened)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.file-reader-page img', { timeout: 10_000 }).catch(() => {})
  const reader = await page.evaluate(() => ({ slots: document.querySelectorAll('.file-reader-page').length, label: document.querySelector('[data-reader-page]')?.textContent }))
  check('Read opens the converted deck in the reader', reader.slots === 3 && reader.label === 'Slide 1 of 3', JSON.stringify(reader))
  await page.keyboard.press('Escape')
  check('no page errors (run 1)', errors.length === 0, errors.slice(0, 3).join(' | '))
  await app.close()
}

// ---------- 2. LibreOffice hidden: the Quick Look card ----------
{
  const { app, page, errors, attachments } = await launch(null)
  await drop(page, NAMES, 700, 420)
  await landed(page)
  await page.waitForFunction(() => window.__friday.scene.elements.filter((e) => e.type === 'file').every((e) => e.via === 'quicklook'), null, { timeout: 30_000 }).catch(() => {})
  const c = await cards(page)
  check('without LibreOffice each card gets Quick Look page 1', c.every((x) => x.via === 'quicklook' && x.rendered === 1), JSON.stringify(c))
  check('and no PDF is made', !readdirSync(attachments).some((n) => n.endsWith('-converted.pdf')))
  await page.evaluate(() => window.__friday.zoomToFit())
  await page.evaluate((id) => window.__friday.setSelection([id]), c.find((x) => x.kind === 'docx').id)
  await page.waitForSelector('[data-file-note]', { timeout: 5000 }).catch(() => {})
  const strip = await foot(page)
  check('the strip offers Open preview and Open original, and links to LibreOffice', strip?.actions.join() === 'Open preview,Open original' && strip.note === 'Install LibreOffice for page previews' && strip.link === 'https://www.libreoffice.org/download/download-libreoffice/', JSON.stringify(strip))
  await page.waitForTimeout(300)
  await shots(page, 'fallback')
  await page.click('[data-file-action="preview"]')
  await page.waitForTimeout(300)
  const previewed = await app.evaluate(() => process.env.FRIDAY_E2E_PREVIEWED ?? '')
  check('Open preview shows a copy named Launch plan.docx in Quick Look', previewed.endsWith('/Launch plan.docx') && existsSync(previewed), previewed)
  check('no page errors (run 2)', errors.length === 0, errors.slice(0, 3).join(' | '))
  await app.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

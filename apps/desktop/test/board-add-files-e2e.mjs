// End-to-end check of board_add_files (docs/board-mcp.md): an agent calls the tool over the friday-board MCP server, as
// an outside agent or friday's own chat does, to put two local PDFs on the open board. Both become file cards with page
// previews, side by side at the centre of the view without overlapping, in one undo step; a file friday does not take
// is skipped with the reason.
// node test/board-add-files-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { appendFile, copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-add-files-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-add-files-e2e-'))
const fx = await mkdtemp(join(tmpdir(), 'friday-add-files-fixtures-'))
const pdf = join(import.meta.dirname, 'fixtures/office/two-pages.pdf')
const a = join(fx, 'chapter23_4e.pdf'), b = join(fx, 'Chapter_23_Summary.pdf')
await copyFile(pdf, a)
await copyFile(pdf, b)
// a different file: bytes after %%EOF are ignored by PDF readers, and the sha256 differs
await appendFile(b, '\n% summary\n')
await writeFile(join(fx, 'notes.txt'), 'plain text\n')

const errors = []
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
await page.evaluate(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await page.evaluate(() => window.__fridayBoards.flush())
for (let i = 0; i < 100 && !existsSync(join(profile, 'board-mcp.json')); i++) await page.waitForTimeout(100)
const disco = JSON.parse(await readFile(join(profile, 'board-mcp.json'), 'utf8'))
let id = 0
const call = async (name, args) => {
  const res = await fetch(disco.url, { method: 'POST', headers: { authorization: 'Bearer ' + disco.token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) })
  const r = (await res.json()).result
  return { isError: r.isError, data: r.content[0].text.startsWith('{') ? JSON.parse(r.content[0].text) : r.content[0].text }
}

const list = await fetch(disco.url, { method: 'POST', headers: { authorization: 'Bearer ' + disco.token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/list' }) }).then((r) => r.json())
const tool = list.result.tools.find((t) => t.name === 'board_add_files')
check('tools/list has board_add_files, told to use it instead of an outside viewer', tool && /never an outside viewer/.test(tool.description), tool?.description.slice(0, 80))

const t0 = Date.now()
const r = await call('board_add_files', { paths: [a, b, join(fx, 'notes.txt')] })
check('both PDFs are added, and the text file is skipped with the reason', !r.isError && r.data.added.length === 2 && r.data.added.every((x) => x.type === 'file' && x.previews >= 1 && x.pages === 2) &&
  r.data.skipped.length === 1 && /is not a file friday can put on the board/.test(r.data.skipped[0].reason), JSON.stringify(r.data) + ' in ' + (Date.now() - t0) + ' ms')

await page.waitForFunction(() => window.__friday.scene.elements.filter((e) => e.type === 'file').length === 2, null, { timeout: 10_000 }).catch(() => {})
const cards = await page.evaluate(() => window.__friday.scene.elements.filter((e) => e.type === 'file').map((e) => ({ id: e.id, x: e.x, y: e.y, w: e.width, h: e.height, name: e.name, kind: e.kind, pages: e.pages, rendered: e.rendered, fileId: e.fileId })))
check('the open board shows two PDF cards with their names', cards.length === 2 && cards.map((c) => c.name).join() === 'chapter23_4e.pdf,Chapter_23_Summary.pdf' && cards.every((c) => c.kind === 'pdf'), JSON.stringify(cards))
check('each card has its page previews (2 pages rendered) and is taller than a card without one', cards.every((c) => c.pages === 2 && c.rendered === 2 && c.h > 64))
const loaded = await page.evaluate(async (ids) => Promise.all(ids.map(async (id) => { const r = await fetch('friday-file://' + id + '/p1'); return r.ok && r.headers.get('content-type') === 'image/png' })), cards.map((c) => c.fileId))
check('page 1 of each is served as a PNG', loaded.every(Boolean), JSON.stringify(loaded))
const apart = cards.length === 2 && (cards[0].x + cards[0].w <= cards[1].x || cards[1].x + cards[1].w <= cards[0].x)
check('the cards sit in one row, tops aligned, without overlapping', apart && cards[0].y === cards[1].y, JSON.stringify(cards.map((c) => [c.x, c.y, c.w, c.h])))
const view = await page.evaluate(() => window.__friday.viewCenter())
const mid = cards.length === 2 ? [(Math.min(cards[0].x, cards[1].x) + Math.max(cards[0].x + cards[0].w, cards[1].x + cards[1].w)) / 2, cards[0].y + Math.max(cards[0].h, cards[1].h) / 2] : [NaN, NaN]
check('the row is centred on the view', Math.abs(mid[0] - view[0]) <= 2 && Math.abs(mid[1] - view[1]) <= 2, JSON.stringify({ mid, view }))
await page.waitForTimeout(400)
await page.screenshot({ path: join(out, 'two-pdfs.png') })

const again = await call('board_add_files', { paths: [a] })
const third = await page.evaluate((id) => window.__friday.scene.elements.find((e) => e.id === id), again.data.added?.[0]?.id)
const hits = third && cards.some((c) => !(third.x + third.width + 40 <= c.x || c.x + c.w + 40 <= third.x || third.y + third.height + 40 <= c.y || c.y + c.h + 40 <= third.y))
check('a second call lands in free space, clear of the first two', third && !hits, JSON.stringify(third && [third.x, third.y]))
await page.evaluate(() => window.__friday.undo())
check('one undo takes that call away', await page.evaluate(() => window.__friday.scene.elements.filter((e) => e.type === 'file').length) === 2)
await page.evaluate(() => window.__friday.undo())
check('one more undo takes both PDFs of the first call away together', await page.evaluate(() => window.__friday.scene.elements.filter((e) => e.type === 'file').length) === 0)

const nb = join(fx, 'Plots lab.ipynb')
await copyFile(join(import.meta.dirname, 'fixtures/notebook-plots.ipynb'), nb)
const before = await readFile(nb, 'utf8')
const n = await call('board_add_files', { paths: [nb] })
await page.waitForFunction((id) => window.__friday.scene.elements.some((e) => e.id === id), n.data.added?.[0]?.id, { timeout: 5000 }).catch(() => {})
const card = await page.evaluate((id) => window.__friday.scene.elements.find((e) => e.id === id), n.data.added?.[0]?.id)
check('an .ipynb becomes a notebook card on the file where it is, and the file is not rewritten', !n.isError && card?.type === 'notebook' && card.path === nb && card.title === 'Plots lab' && (await readFile(nb, 'utf8')) === before, JSON.stringify(n.data))
await page.evaluate(() => window.__friday.undo())

const none = await call('board_add_files', { paths: [join(fx, 'missing.pdf'), fx] })
check('nothing to add is an error that names each reason', none.isError && none.data.skipped.map((s) => s.reason).join('|') === 'does not exist|is a folder: name the files in it', JSON.stringify(none.data))

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300))
await app.close()
const failed = results.filter((x) => !x.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

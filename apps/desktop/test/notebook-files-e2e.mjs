// End-to-end check of a notebook's file on a project board (captain drive handoffs/notebook-spec.md §2 "Files"): a new
// card's .ipynb is <project>/notebooks/Untitled notebook.ipynb; typing in a cell updates the file on disk and the header
// says Saved; a double-click on the title renames it and the file; Esc cancels; F2 renames too, and a taken name is
// refused in place; the File panel shows the path; a change from another program shows in the card; after a relaunch
// the title and the cell are intact. No kernel runs, so it needs no uv. Not in the e2e script.
// node test/notebook-files-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-notebook-files-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await realpath(await mkdtemp(join(tmpdir(), 'friday-notebook-files-e2e-')))
const profile = join(root, 'profile'), PROJECT = join(root, 'analysis'), NB = join(PROJECT, 'notebooks')
await mkdir(profile)
await mkdir(PROJECT)
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: PROJECT })
const errors = []

let app, page
async function open() {
  app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
}
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 200) => page.waitForTimeout(ms)
const waitFor = (fn, timeout = 5000) => page.waitForFunction(fn, null, { timeout }).then(() => true, () => false)
const until = async (fn, timeout = 5000) => { for (const t = Date.now(); Date.now() - t < timeout; await new Promise((r) => setTimeout(r, 50))) if (fn()) return true; return false }
const source = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')).cells.map((c) => c.source.join('')).join('\n') } catch { return null } }
const ls = async () => (await readdir(NB).catch(() => [])).sort()
const shoot = async (name) => {
  for (const theme of ['light', 'dark']) {
    await ed((t) => window.__friday.setTheme(t), theme)
    await settle(300)
    await page.screenshot({ path: join(out, name + '-' + theme + '.png') })
  }
  await ed(() => window.__friday.setTheme('light'))
}

await open()
// ---------- a project board, and a notebook on it ----------
await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }) }, PROJECT)
const firstBoard = await ed(() => window.__fridayBoards.activeId())
await page.click('.sb-top button[aria-label="New board"]')
await page.click('.menu [role=menuitem]:has-text("New project board…")')
await waitFor(() => !!document.querySelector('.proj-group'))
await page.waitForFunction((b) => window.__fridayBoards.activeId() !== b, firstBoard)
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+b')
await settle(300)
await page.click('.toolbar-wrap button[aria-label="Notebook"]')
await page.waitForSelector('.nb-card .nb-title', { timeout: 15_000 })
const el = () => ed(() => window.__friday.scene.elements.find((e) => e.type === 'notebook'))
const first = await el()
check('a new notebook on a project board is <project>/notebooks/Untitled notebook.ipynb', first?.path === join(NB, 'Untitled notebook.ipynb') && existsSync(first.path), first?.path)

// ---------- edit: the file on disk follows, and the header says Saved ----------
await waitFor(() => document.activeElement?.closest('.cm-editor'))
await page.keyboard.type('x = 42')
const saving = await waitFor(() => /Saving/.test(document.querySelector('.nb-saved')?.textContent ?? ''), 2000)
check('typing shows Saving… in the header', saving)
check('the edit reaches the .ipynb on disk', await until(() => source(join(NB, 'Untitled notebook.ipynb')) === 'x = 42'), source(join(NB, 'Untitled notebook.ipynb')))
check('the header says Saved once it is on disk', await waitFor(() => document.querySelector('.nb-saved')?.textContent === 'Saved'))

// ---------- double-click the title: rename it and its file ----------
await page.dblclick('.nb-card .nb-title', { force: true })
const field = await waitFor(() => document.activeElement?.classList.contains('nb-title-input'))
check('a double-click on the title opens the name field, focused and selected', field && await ed(() => { const i = document.activeElement; return i.selectionStart === 0 && i.selectionEnd === i.value.length }))
await page.keyboard.type('Gradient descent')
await shoot('rename-field')
await page.keyboard.press('Enter')
check('Enter renames the file on disk', await until(() => existsSync(join(NB, 'Gradient descent.ipynb')) && !existsSync(join(NB, 'Untitled notebook.ipynb'))), JSON.stringify(await ls()))
check('the renamed file keeps the cell', source(join(NB, 'Gradient descent.ipynb')) === 'x = 42')
check('the header and the board element have the new title and path', await waitFor(() => document.querySelector('.nb-title')?.textContent === 'Gradient descent')
  && (await el()).title === 'Gradient descent' && (await el()).path === join(NB, 'Gradient descent.ipynb'))
check('a toast offers Undo', await waitFor(() => /Renamed to “Gradient descent.ipynb”/.test(document.body.textContent ?? '')))

// ---------- Esc cancels ----------
await page.dblclick('.nb-card .nb-title', { force: true })
await waitFor(() => document.activeElement?.classList.contains('nb-title-input'))
await page.keyboard.type('Never mind')
await page.keyboard.press('Escape')
check('Esc cancels the rename and changes nothing', await waitFor(() => !document.querySelector('.nb-title-input') && document.querySelector('.nb-title')?.textContent === 'Gradient descent')
  && JSON.stringify(await ls()) === JSON.stringify(['Gradient descent.ipynb']), JSON.stringify(await ls()))

// ---------- F2 on the selected card; a taken name is refused in place ----------
writeFileSync(join(NB, 'Taken.ipynb'), JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }))
await page.keyboard.press('Escape')
await page.keyboard.press('Escape')
await ed((id) => { window.__friday.focusEmbed(null); window.__friday.setSelection([id]) }, first.id)
await settle()
await page.keyboard.press('F2')
check('F2 on the selected card opens the name field', await waitFor(() => document.activeElement?.classList.contains('nb-title-input')))
await page.keyboard.type('Taken')
await page.keyboard.press('Enter')
const refused = await waitFor(() => /already exists/.test(document.querySelector('.nb-title-error')?.textContent ?? ''))
check('a taken name is refused in place, and the field stays open', refused && await ed(() => document.activeElement?.classList.contains('nb-title-input')))
check('the refused rename changes no file', JSON.stringify(await ls()) === JSON.stringify(['Gradient descent.ipynb', 'Taken.ipynb']), JSON.stringify(await ls()))
await shoot('rename-taken')
await page.keyboard.press('Escape')

// ---------- the File panel: the path and Reveal in Finder ----------
await page.click('.nb-tools [aria-label="File"]')
const panel = await waitFor(() => !!document.querySelector('.nb-file'))
const shownPath = await page.$eval('.nb-file-path', (e) => e.getAttribute('title')).catch(() => null)
check('the File panel shows the file path and Reveal in Finder', panel && shownPath === join(NB, 'Gradient descent.ipynb') && !!(await page.$('.nb-file button:has-text("Reveal in Finder")')), shownPath)
await shoot('file-panel')
await page.keyboard.press('Escape')

// ---------- a change from another program shows in the card ----------
const path = join(NB, 'Gradient descent.ipynb')
const json = JSON.parse(readFileSync(path, 'utf8'))
json.cells[0].source = ['x = 7  # from git pull']
writeFileSync(path, JSON.stringify(json, null, 1))
check('a change on disk (no unsaved edits) reloads the card', await waitFor(() => /from git pull/.test(document.querySelector('.nb-card')?.textContent ?? ''), 5000))

// ---------- relaunch ----------
await ed(() => window.__fridayBoards.flush())
await app.close()
await open()
await page.waitForSelector('.nb-card .nb-title', { timeout: 15_000 }).catch(() => {})
check('after a relaunch the card has its new title', await waitFor(() => document.querySelector('.nb-title')?.textContent === 'Gradient descent', 10_000))
check('after a relaunch the cell is intact', await waitFor(() => /from git pull/.test(document.querySelector('.nb-card')?.textContent ?? ''), 10_000))
check('the file on disk is intact, with no temp file left', source(path) === 'x = 7  # from git pull' && JSON.stringify(await ls()) === JSON.stringify(['Gradient descent.ipynb', 'Taken.ipynb']), JSON.stringify(await ls()))
await page.screenshot({ path: join(out, 'relaunch.png') })

check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(results.length - failed.length + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

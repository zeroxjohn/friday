// End-to-end check of a notebook on the board (captain drive handoffs/notebook-spec.md §1): N and a click place a card,
// its first cell takes the keys, print(6*7) run with Shift+Enter shows 42 (the first run makes the Python env, so up to
// 120 s), and after a relaunch on the same profile the card and its 42 are still there. The toolbar button places a
// card at the view's centre. Not in the e2e script: it needs uv and a network the first time.
// node test/notebook-e2e.mjs <shots-dir>
// FRIDAY_NOTEBOOK_STUB=1 stands in for main's notebook service (create and open only), to check the tool and the card
// on a branch that has no kernel yet; the run and output checks are skipped then.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-notebook-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const skip = (name) => console.log('SKIP ' + name + '  (FRIDAY_NOTEBOOK_STUB: no kernel)')
const stub = process.env.FRIDAY_NOTEBOOK_STUB === '1'
const profile = await mkdtemp(join(tmpdir(), 'friday-notebook-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

const launch = () => electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
let app, page
async function open() {
  app = await launch()
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  if (stub) {
    // the docs this stub makes live in main for this launch only; open of an unknown id gives an empty notebook
    await app.evaluate(({ ipcMain }, dir) => {
      const docs = new Map()
      const make = (boardId, id) => ({ notebookId: id, boardId, title: 'Untitled notebook', path: dir + '/' + id + '.ipynb', rev: 1, cells: [{ id: 'c1', cell_type: 'code', source: '', execution_count: null, outputs: [], metadata: {} }] })
      ipcMain.handle('friday:notebook:create', (_e, a) => { const d = make(a.boardId, 'nb' + Date.now().toString(36)); docs.set(d.notebookId, d); return d })
      ipcMain.handle('friday:notebook:open', (_e, a) => { const id = typeof a === 'string' ? a : a.notebookId; return docs.get(id) ?? make('', id) })
    }, profile)
  }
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
const notebooks = () => ed(() => window.__friday.scene.elements.filter((e) => e.type === 'notebook').map((e) => ({ id: e.id, notebookId: e.notebookId, path: e.path, x: e.x, y: e.y, w: e.width, h: e.height })))
const has42 = (timeout) => page.waitForFunction(() => [...document.querySelectorAll('.nb-card')].some((c) => /(^|\D)42(\D|$)/.test(c.textContent ?? '')), null, { timeout }).then(() => true, () => false)

// ---------- N, then a click: a card under the cursor, its first cell asked to take focus ----------
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await ed(() => { window.__focusAsks = []; window.addEventListener('friday:notebook-focus', (e) => window.__focusAsks.push(e.detail.notebookId)) })
await page.mouse.move(10, 10)
await page.keyboard.press('n')
const armed = await ed(() => window.__friday.tool)
await page.mouse.click(700, 450)
const placed = await page.waitForSelector('.nb-card', { timeout: 15_000 }).then(() => true, () => false)
let nb = await notebooks()
const [wx, wy] = await ed(() => window.__friday.screenToWorld(700, 450))
check('N picks the Notebook tool', armed === 'notebook', armed)
check('a click places one notebook card, centred under the cursor, and its live card mounts', placed && nb.length === 1 && Math.abs(nb[0].x + nb[0].w / 2 - wx) < 1 && Math.abs(nb[0].y + nb[0].h / 2 - wy) < 1, JSON.stringify(nb))
const after = await ed(() => ({ tool: window.__friday.tool, selection: [...window.__friday.selection], canUndo: window.__friday.history.canUndo }))
check('the card is selected and the tool is back to selection', after.tool === 'selection' && after.selection.length === 1 && after.selection[0] === nb[0]?.id, JSON.stringify(after))
check('the card is asked to focus its first cell', (await ed(() => window.__focusAsks)).includes(nb[0]?.notebookId))
await page.screenshot({ path: out + '/placed.png' })

// ---------- print(6*7), Shift+Enter: 42 ----------
if (stub) skip('print(6*7) with Shift+Enter shows 42')
else {
  await page.keyboard.type('print(6*7)')
  await page.keyboard.press('Shift+Enter')
  check('print(6*7) with Shift+Enter shows 42 (the first run makes the env)', await has42(120_000))
  await page.screenshot({ path: out + '/ran.png' })
  const runNext = async (code) => { await page.keyboard.type(code); await page.keyboard.press('Shift+Enter') }
  const cardHas = (fn, timeout) => page.waitForFunction(fn, null, { timeout }).then(() => true, () => false)
  await runNext('import matplotlib.pyplot as plt; plt.plot([0, 1, 4, 9]); plt.show()')
  check('a matplotlib plot shows as an image', await cardHas(() => !!document.querySelector('.nb-card img[src^="data:image/png"]'), 60_000))
  await runNext("import pandas as pd; pd.DataFrame({'step': [0, 1, 2], 'x': [3.0, 2.4, 1.92]})")
  check('a pandas DataFrame shows as an HTML table', await cardHas(() => [...document.querySelectorAll('.nb-card table')].some((t) => /1\.92/.test(t.textContent ?? '')), 60_000))
  await runNext('%pip install six')
  await runNext('import six; print(six.__name__ + "-ok")')
  check('%pip install works and the package imports', await cardHas(() => /six-ok/.test(document.querySelector('.nb-card')?.textContent ?? ''), 120_000))
  await runNext('import yaml; print("yaml-" + "ok")')
  const install = page.getByRole('button', { name: 'Install pyyaml' })
  const offered = await install.waitFor({ timeout: 60_000 }).then(() => true, () => false)
  check('a ModuleNotFoundError offers Install pyyaml (import name mapped)', offered)
  if (offered) await install.click()
  check('the Install button installs and re-runs the cell', await cardHas(() => /yaml-ok/.test(document.querySelector('.nb-card')?.textContent ?? ''), 120_000))
  await page.screenshot({ path: out + '/outputs-light.png' })
  await page.hover('.nb-cell .nb-input')
  await page.hover('.nb-cell-tools .fd-mt-tool')
  await page.waitForTimeout(900)
  await page.screenshot({ path: out + '/tooltip-light.png' })
  await ed(() => window.__friday.setTheme('dark'))
  await page.waitForTimeout(600)
  await page.screenshot({ path: out + '/outputs-dark.png' })
  await ed(() => window.__friday.setTheme('light'))
}

// ---------- the toolbar button places a card at the view's centre ----------
await page.keyboard.press('Escape')
await page.click('.toolbar-wrap button[aria-label="Notebook"]')
await page.waitForFunction(() => window.__friday.scene.elements.filter((e) => e.type === 'notebook').length === 2, null, { timeout: 15_000 }).catch(() => {})
nb = await notebooks()
const size = await ed(() => window.__friday.viewSize())
const [cx, cy] = await ed(([x, y]) => window.__friday.screenToWorld(x, y), [size.w / 2, size.h / 2])
const second = nb.find((n) => Math.abs(n.x + n.w / 2 - cx) < 1 && Math.abs(n.y + n.h / 2 - cy) < 1)
check('one click on the toolbar button places a card at the view\'s centre', nb.length === 2 && !!second, JSON.stringify({ cx, cy, nb }))
await ed(() => window.__friday.undo())
check('the toolbar card is one undo step', (await notebooks()).length === 1)

// ---------- relaunch ----------
await ed(() => window.__fridayBoards.flush())
const kept = (await notebooks()).map((n) => n.notebookId)
await app.close()
await open()
await ed(() => { const els = window.__friday.scene.elements; if (els.length) window.__friday.zoomToFit() })
await ed(() => { const v = window.__friday.viewport; if (v.zoom < 0.5) window.__friday.zoomAt?.(1) })
const back = (await notebooks()).map((n) => n.notebookId)
const mounted = await page.waitForSelector('.nb-card', { timeout: 15_000 }).then(() => true, () => false)
check('after a relaunch the board has the same notebook card, and it mounts', back.length === 1 && back[0] === kept[0] && mounted, JSON.stringify({ kept, back }))
if (stub) skip('after a relaunch the card still shows 42')
else check('after a relaunch the card still shows 42', await has42(30_000))
await page.screenshot({ path: out + '/relaunch.png' })

check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(results.length - failed.length + '/' + results.length + ' passed' + (stub ? ' (stubbed service)' : ''))
process.exit(failed.length ? 1 : 0)

// Notebook area D, one focused run on a real kernel (captain drive handoffs/notebook-spec.md):
// 1. Plots: every cell of test/fixtures/notebook-plots.ipynb runs with no error, and each case draws as it should:
//    retina PNGs (drawn at 2x, shown at their metadata size), several figures in one cell, plt.show() before the last
//    expression, SVG, a wide high-DPI figure that fits the card, seaborn, plotly and a pandas Styler and a matplotlib
//    animation and an HTML5 video in sandboxed frames, a plain DataFrame inline, a large image, and a plot updated in a
//    loop with clear_output(wait=True) that ends as one figure. Screenshots in light and dark.
// 2. Ask on a selection: one line selected in a cell, then ⌘E, opens the ask box about that line ("Cell 3, line 3") with
//    the Ask button shown by the selection; the Explain action sends a turn whose prompt holds the notebook, the cell, the
//    line with its number and the cell's code (the fake harness FRIDAY_AGENT_FAKE=echo says the prompt back). A cell with
//    an error offers "Fix this error". An agent's edit shows as a diff in the cell, and Undo puts the code back.
// Needs uv and the network (the env, seaborn and plotly, plotly.js), and ffmpeg for the video cell.
// node scripts/build.mjs && node test/notebook-ask-plots-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const out = process.argv[2] || '/tmp/friday-notebook-ask-plots'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-nb-ask-plots-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'echo' }
delete env.FRIDAY_ENABLE_CODEX
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const fixture = JSON.parse(await readFile(new URL('./fixtures/notebook-plots.ipynb', import.meta.url), 'utf8'))
const ERROR_CELL = { id: 'err', cell_type: 'code', source: 'total = 10\nprint(totl)' }

const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning|Kernel is running over TCP/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 300) => page.waitForTimeout(ms)
try {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
  await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))

  // ---------- a card, its first run (makes the env), then the fixture's cells ----------
  await page.mouse.move(10, 10)
  await page.keyboard.press('n')
  await page.mouse.click(520, 470)
  await page.waitForSelector('.nb-card .cm-editor', { timeout: 15_000 })
  await settle(500)
  await page.keyboard.type('print("ready")')
  await page.keyboard.press('Shift+Enter')
  await page.waitForFunction(() => /ready/.test(document.querySelector('.nb-card .nb-outputs')?.textContent ?? ''), null, { timeout: 180_000 })
  const nb = await ed(() => { const e = window.__friday.scene.elements.find((e) => e.type === 'notebook'); return { id: e.id, notebookId: e.notebookId } })
  const cells = [...fixture.cells.map((c) => ({ id: c.id, cell_type: c.cell_type, source: c.source.join('') })), ERROR_CELL]
  await ed(async ({ notebookId, cells }) => {
    const n = window.fridayDesktop.notebook
    let after = (await n.open(notebookId)).cells[0].id
    for (const c of cells) { await n.patch({ notebookId, patch: { op: 'add', cell: c, after } }); after = c.id }
  }, { notebookId: nb.notebookId, cells })

  // ---------- run every code cell in order, as Run all does ----------
  const runs = await ed(async ({ notebookId }) => {
    const n = window.fridayDesktop.notebook, doc = await n.open(notebookId), out = {}
    for (const c of doc.cells) if (c.cell_type === 'code') out[c.id] = (await n.run({ boardId: doc.boardId, notebookId, cellId: c.id })).ok
    return out
  }, { notebookId: nb.notebookId })
  await page.waitForFunction((n) => document.querySelectorAll('.nb-card [data-cell]').length === n, cells.length + 1, { timeout: 10_000 }).catch(() => {})
  const plotIds = fixture.cells.filter((c) => c.cell_type === 'code').map((c) => c.id)
  const failed = plotIds.filter((id) => !runs[id])
  check('every plot cell runs with no error (and the error cell fails)', failed.length === 0 && runs.err === false, JSON.stringify(runs))

  // frames report their height once their scripts ran (plotly.js loads from its CDN)
  await page.waitForFunction(() => [...document.querySelectorAll('.nb-card iframe.nb-out-frame')].every((f) => f.getBoundingClientRect().height !== 160 * (parseFloat(getComputedStyle(f.closest('.nb-card')).zoom) || 1)), null, { timeout: 30_000 }).catch(() => {})
  await settle(800)
  const look = await ed(() => {
    const cells = {}
    for (const cell of document.querySelectorAll('.nb-card [data-cell]')) {
      const outs = cell.querySelector('.nb-outputs')
      const kids = outs ? [...outs.children].filter((k) => !k.classList.contains('nb-out-grip')) : []
      cells[cell.dataset.cell] = {
        kinds: kids.map((k) => (k.tagName === 'IMG' ? (k.src.startsWith('data:image/svg') ? 'svg' : 'img') : k.tagName === 'IFRAME' ? 'frame' : k.querySelector('table') ? 'table' : k.classList.contains('nb-out-error') ? 'error' : 'text')),
        imgs: kids.filter((k) => k.tagName === 'IMG').map((k) => ({ natural: k.naturalWidth, attr: Number(k.getAttribute('width')), shown: k.clientWidth, fits: k.clientWidth <= outs.clientWidth + 0.5 })),
        frames: kids.filter((k) => k.tagName === 'IFRAME').map((k) => k.clientHeight),
        text: outs?.textContent?.slice(0, 80) ?? '',
      }
    }
    return cells
  })
  const c = (id) => look[id] ?? { kinds: [], imgs: [], frames: [], text: '' }
  const retina = (i) => i.natural > 0 && Math.abs(i.natural - 2 * i.attr) <= 2
  check('%matplotlib inline is the default: a figure with no plt.show() draws at the end of the cell, as a retina PNG', JSON.stringify(c('plots-02').kinds) === '["text","img"]' && c('plots-02').imgs.every(retina), JSON.stringify(c('plots-02')))
  check('plt.show() draws the figure before the last expression\'s value', JSON.stringify(c('plots-03').kinds) === '["img","text"]' && /after the figure/.test(c('plots-03').text), JSON.stringify(c('plots-03')))
  check('several figures in one cell draw as three images', c('plots-04').kinds.filter((k) => k === 'img').length === 3, JSON.stringify(c('plots-04').kinds))
  check('figure_formats svg draws an SVG image', c('plots-05').kinds.includes('svg'), JSON.stringify(c('plots-05').kinds))
  check('a wide 150-dpi figure fits the card width and stays sharp', c('plots-06').imgs.length === 1 && c('plots-06').imgs[0].fits && c('plots-06').imgs[0].natural > c('plots-06').imgs[0].shown, JSON.stringify(c('plots-06').imgs))
  check('seaborn draws a plot', c('plots-07').kinds.includes('img'), JSON.stringify(c('plots-07').kinds))
  check('plotly draws in a frame, sized to the figure', c('plots-08').frames.length === 1 && c('plots-08').frames[0] > 300, JSON.stringify(c('plots-08')))
  check('a pandas Styler table draws in a frame with its colours', c('plots-09').frames.length === 1 && c('plots-09').frames[0] > 60, JSON.stringify(c('plots-09')))
  check('a plain DataFrame stays an inline table', c('plots-10').kinds.includes('table'), JSON.stringify(c('plots-10').kinds))
  check('a FuncAnimation draws as a JavaScript player in a frame', c('plots-11').frames.length === 1 && c('plots-11').frames[0] > 200, JSON.stringify(c('plots-11')))
  check('an HTML5 video draws in a frame', c('plots-12').frames.length === 1 && c('plots-12').frames[0] > 100, JSON.stringify(c('plots-12')))
  check('a large image fits the card', c('plots-13').imgs.length === 1 && c('plots-13').imgs[0].natural > 2000 && c('plots-13').imgs[0].fits, JSON.stringify(c('plots-13').imgs))
  check('a plot updated in a loop with clear_output(wait=True) ends as one figure', JSON.stringify(c('plots-14').kinds) === '["img"]', JSON.stringify(c('plots-14').kinds))

  // ---------- screenshots: the card's cells, light and dark ----------
  const shoot = async (name, cell) => {
    await ed((id) => document.querySelector('.nb-card [data-cell="' + id + '"]')?.scrollIntoView({ block: 'start' }), cell)
    await settle(400)
    const box = await page.locator('.nb-card').boundingBox()
    await page.screenshot({ path: out + '/' + name + '.png', clip: box ?? undefined })
  }
  for (const theme of ['light', 'dark']) {
    await ed((t) => window.__friday.setTheme(t), theme)
    await settle(500)
    for (const [i, cell] of ['plots-02', 'plots-05', 'plots-07', 'plots-08', 'plots-09', 'plots-11', 'plots-13'].entries()) await shoot('plots-' + theme + '-' + (i + 1), cell)
  }
  await ed(() => window.__friday.setTheme('light'))

  // ---------- ask about one line: select line 3 of cell 3, ⌘E ----------
  await ed(() => document.querySelector('.nb-card [data-cell="plots-02"]').scrollIntoView({ block: 'center' }))
  await settle(300)
  const line = page.locator('.nb-card [data-cell="plots-02"] .cm-line').nth(2)
  await line.click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await settle(300)
  const button = await page.waitForSelector('.nb-ask-btn[data-visible]', { timeout: 3000 }).then(() => true, () => false)
  await page.screenshot({ path: out + '/ask-button.png' })
  check('selecting a line in a cell shows the Ask button by it', button)
  await page.keyboard.press(M + '+e')
  const opened = await page.waitForSelector('.ask-box', { timeout: 3000 }).then(() => true, () => false)
  const at = (id) => ed((id) => [...document.querySelectorAll('.nb-card [data-cell]')].findIndex((x) => x.dataset.cell === id) + 1, id)
  const n3 = await at('plots-02'), total = await ed(() => document.querySelectorAll('.nb-card [data-cell]').length)
  await settle(400)
  const box = await ed(() => ({ ctx: document.querySelector('.ask-ctx-text')?.textContent ?? null, actions: [...document.querySelectorAll('.ask-action')].map((b) => b.textContent) }))
  await page.screenshot({ path: out + '/ask-box-light.png' })
  check('⌘E opens the ask box about that line, with Explain and Optimize', opened && box.ctx === 'Cell ' + n3 + ', line 3' && box.actions.join() === 'Explain,Optimize', JSON.stringify(box))
  await page.click('.ask-action[data-action="explain"]')
  await page.waitForFunction(() => document.querySelectorAll('.an-item').length && !document.querySelector('.an-item[data-status="working"]'), null, { timeout: 20_000 }).catch(() => {})
  const prompt = await ed(async () => {
    const s = await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId())
    return s.messages.filter((m) => m.role === 'assistant').at(-1)?.text ?? ''
  })
  const has = (s) => prompt.includes(s)
  check('the agent\'s context holds the notebook, the cell, the selected line with its number, and the whole cell',
    has('Explain this line') && has('notebookId ' + nb.notebookId) && has('Cell ' + n3 + ' of ' + total + ', cellId plots-02, code. Selected lines 3 of its code:') &&
      has('  3 | x = np.linspace(0, 2 * np.pi, 200)') && has('Its full code:\n  1 | import matplotlib.pyplot as plt') && has('startLine 3 and endLine 3'), prompt.slice(0, 600))

  // ---------- a cell with an error offers Fix this error ----------
  const focused = await ed(() => !!document.querySelector('.nb-card[data-focused]'))
  if (!focused) await page.locator('.nb-card .nb-head').dblclick()
  await ed(() => document.querySelector('.nb-card [data-cell="err"]').scrollIntoView({ block: 'center' }))
  await settle(300)
  await page.locator('.nb-card [data-cell="err"] .cm-line').nth(1).click()
  await page.keyboard.press(M + '+e')
  await page.waitForSelector('.ask-box', { timeout: 3000 }).catch(() => {})
  const fix = await ed(() => ({ ctx: document.querySelector('.ask-ctx-text')?.textContent ?? null, actions: [...document.querySelectorAll('.ask-action')].map((b) => b.textContent) }))
  await page.screenshot({ path: out + '/ask-fix-light.png' })
  check('⌘E in a cell with an error (nothing selected) asks about the cell and offers Fix this error', fix.ctx === 'Cell ' + (await at('err')) && fix.actions.includes('Fix this error'), JSON.stringify(fix))
  await page.keyboard.press('Escape')
  await settle(300)

  // ---------- an agent's edit shows as a diff; Undo puts the code back ----------
  const doc = await ed((id) => window.fridayDesktop.notebook.open(id), nb.notebookId)
  const edited = { ...doc, rev: doc.rev + 1, cells: doc.cells.map((x) => (x.id === 'err' ? { ...x, source: 'total = 10\nprint(total)' } : x)) }
  await app.evaluate(({ BrowserWindow }, d) => BrowserWindow.getAllWindows()[0].webContents.send('friday:notebook:event', { type: 'doc', doc: d }), edited)
  const diff = await page.waitForSelector('.nb-card [data-cell="err"] .nb-change', { timeout: 3000 }).then(() => true, () => false)
  const rows = await ed(() => [...document.querySelectorAll('.nb-card [data-cell="err"] .nb-change-line')].map((l) => l.dataset.kind + ':' + l.textContent.trim()))
  await page.screenshot({ path: out + '/diff-light.png', clip: (await page.locator('.nb-card').boundingBox()) ?? undefined })
  await ed(() => window.__friday.setTheme('dark'))
  await settle(400)
  await page.screenshot({ path: out + '/diff-dark.png', clip: (await page.locator('.nb-card').boundingBox()) ?? undefined })
  await ed(() => window.__friday.setTheme('light'))
  check('an agent\'s edit shows in the cell as a diff: the old line struck, the new line added', diff && rows.join('|') === 'same:total = 10|del:print(totl)|add:print(total)', JSON.stringify(rows))
  await page.locator('.nb-card [data-cell="err"] .nb-change-btn', { hasText: 'Undo' }).click()
  await settle(800)
  const back = await ed((id) => window.fridayDesktop.notebook.open(id).then((d) => d.cells.find((x) => x.id === 'err').source), nb.notebookId)
  const gone = await ed(() => !document.querySelector('.nb-card [data-cell="err"] .nb-change'))
  check('Undo puts the old code back, in the card and in the file', gone && back === ERROR_CELL.source, JSON.stringify({ gone, back }))
} catch (err) {
  await page.screenshot({ path: out + '/failed.png' }).catch(() => {})
  check('the run finished', false, String(err?.message ?? err).split('\n')[0] + ' ' + JSON.stringify(await ed(() => document.querySelector('.nb-card')?.textContent?.slice(0, 400)).catch(() => null)))
} finally {
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 800))
  await app.close().catch(() => {})
}
const bad = results.filter((r) => !r.ok)
console.log(results.length - bad.length + '/' + results.length + ' passed')
process.exit(bad.length ? 1 : 0)

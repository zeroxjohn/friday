// The notebook's keyboard flows, end to end (FRID-96; the table is captain drive handoffs/notebook-dx-audit.md): edit and
// command modes, Shift/⌘/Alt+Enter, A/B, D D and Z, M/Y, C/V, J/K and Shift+J, Shift+M, the split key, L, ⌘F, and that
// no key reaches the board while the card has them, and Esc in command mode gives them back. Runs one real cell (uv and
// ipykernel; the first run makes the env, so up to 120 s). Not in the e2e script.
// node test/notebook-keys-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-notebook-keys-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-notebook-keys-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
const ed = (fn, arg) => page.evaluate(fn, arg)

// the card's state as the person sees it: its mode, and each cell's kind, current/selected marks and text
const state = () => ed(() => {
  const card = document.querySelector('.nb-card')
  return {
    mode: card?.dataset.mode ?? null,
    cells: [...(card?.querySelectorAll('.nb-cell') ?? [])].map((c) => ({
      kind: c.dataset.kind, active: c.dataset.active !== undefined, selected: c.dataset.selected !== undefined,
      text: (c.querySelector('.cm-content')?.innerText ?? c.querySelector('.nb-input')?.textContent ?? '').replace(/\u200b/g, '').trim(),
    })),
  }
})
const settle = () => page.waitForTimeout(150)
const press = async (...keys) => { for (const k of keys) await page.keyboard.press(k); await settle() }
const activeIndex = (s) => s.cells.findIndex((c) => c.active)
const texts = (s) => s.cells.map((c) => c.text)

await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await page.mouse.move(10, 10)
await page.keyboard.press('n')
await page.mouse.click(700, 450)
await page.waitForSelector('.nb-card .cm-editor', { timeout: 15_000 })
await settle()
let s = await state()
check('a new notebook opens in edit mode on its first cell', s.mode === 'edit' && s.cells.length === 1 && s.cells[0].active, JSON.stringify(s))

// ---------- Shift+Enter: run, and the last cell makes a new cell in edit mode ----------
await page.keyboard.type('x = 20')
await press('Shift+Enter')
s = await state()
check('Shift+Enter on the last cell adds a cell below and edits it', s.cells.length === 2 && activeIndex(s) === 1 && s.mode === 'edit', JSON.stringify(s))
await page.keyboard.type('print(x + 22)')
await press(M + '+Enter')
s = await state()
check('⌘/Ctrl+Enter runs and stays on the cell, in command mode', s.cells.length === 2 && activeIndex(s) === 1 && s.mode === 'command', JSON.stringify(s))
const ran = await page.waitForFunction(() => /(^|\D)42(\D|$)/.test(document.querySelector('.nb-card .nb-outputs')?.textContent ?? ''), null, { timeout: 120_000 }).then(() => true, () => false)
check('the run prints 42 (the first run makes the env)', ran)
check('the run shows its count and its time', await ed(() => { const g = document.querySelectorAll('.nb-card .nb-gutter')[1]; return /\[\d+\]/.test(g?.textContent ?? '') && !!g?.querySelector('.nb-time') }))

// ---------- the board never gets the card's keys ----------
await press('r', 'Backspace')
const board = await ed(() => ({ tool: window.__friday.tool, notebooks: window.__friday.scene.elements.filter((e) => e.type === 'notebook').length }))
check('in command mode, board keys (R, Backspace) do nothing to the board', board.tool === 'selection' && board.notebooks === 1, JSON.stringify(board))

// ---------- navigation and insert ----------
await press('k')
s = await state()
check('K moves to the cell above', activeIndex(s) === 0 && s.mode === 'command', JSON.stringify(s))
await press('b')
s = await state()
check('B inserts a cell below the current cell (not at the end) and selects it', s.cells.length === 3 && activeIndex(s) === 1 && s.cells[1].text === '', JSON.stringify(texts(s)))
await press('a')
s = await state()
check('A inserts a cell above the current cell', s.cells.length === 4 && activeIndex(s) === 1 && texts(s)[2] === '', JSON.stringify(texts(s)))

// ---------- D D, Z ----------
await press('d', 'd')
s = await state()
check('D D deletes the current cell', s.cells.length === 3, JSON.stringify(texts(s)))
await press('d', 'd')
s = await state()
check('D D again deletes the next empty cell', s.cells.length === 2 && texts(s)[0] === 'x = 20', JSON.stringify(texts(s)))
await press('z')
s = await state()
check('Z brings the last deleted cell back where it was', s.cells.length === 3 && texts(s)[1] === '', JSON.stringify(texts(s)))
await press('d', 'd')

// ---------- M / Y, Enter edits ----------
await press('j')
s = await state()
const runIndex = activeIndex(s)
await press('k', 'm')
s = await state()
check('M makes the cell markdown', s.cells[0].kind === 'markdown', JSON.stringify(s.cells.map((c) => c.kind)))
await press('y')
s = await state()
check('Y makes it code again', s.cells[0].kind === 'code')
await press('Enter')
s = await state()
check('Enter edits the current cell', s.mode === 'edit' && activeIndex(s) === 0, JSON.stringify(s))
await press('Escape')
s = await state()
check('Esc goes to command mode and keeps the cell current', s.mode === 'command' && activeIndex(s) === 0 && runIndex === 1, JSON.stringify(s))

// ---------- C / V, Shift+J, Shift+M ----------
await press('c', 'v')
s = await state()
check('C then V pastes a copy below', s.cells.length === 3 && texts(s)[1] === 'x = 20' && activeIndex(s) === 1, JSON.stringify(texts(s)))
await press('k', 'Shift+J')
s = await state()
check('Shift+J extends the selection to two cells', s.cells.filter((c) => c.selected).length === 2, JSON.stringify(s.cells))
await press('Shift+M')
s = await state()
check('Shift+M merges the selected cells with a blank line', s.cells.length === 2 && /x = 20\s+x = 20/.test(texts(s)[0]), JSON.stringify(texts(s)))

// ---------- split, Alt+Enter ----------
await press('Enter')
await page.keyboard.press(M + '+ArrowUp')
await page.keyboard.press('ArrowDown')
await page.keyboard.press('Home')
await press('Control+Shift+Minus')
s = await state()
check('Ctrl+Shift+- splits the cell at the cursor', s.cells.length === 3 && texts(s)[0] === 'x = 20' && texts(s)[1] === 'x = 20' && s.mode === 'edit', JSON.stringify(texts(s)))
await press('Alt+Enter')
s = await state()
check('Alt+Enter runs and inserts a cell below in edit mode', s.cells.length === 4 && activeIndex(s) === 2 && s.mode === 'edit', JSON.stringify(texts(s)))
await page.keyboard.type('len(')
await page.keyboard.press('Shift+Tab')
const help = await page.waitForFunction(() => /Return the number of items/.test(document.querySelector('.nb-help')?.textContent ?? ''), null, { timeout: 10_000 }).then(() => true, () => false)
check('Shift+Tab shows the kernel\'s help for the call at the cursor', help)
await page.screenshot({ path: out + '/help-light.png' })
await press('Escape')
check('Esc closes the help first and stays in edit mode', await ed(() => !document.querySelector('.nb-help') && document.querySelector('.nb-card')?.dataset.mode === 'edit'))
await press('Escape', 'd', 'd')

// ---------- L, O, ⌘F ----------
await press('l')
check('L shows line numbers', await ed(() => !!document.querySelector('.nb-card .cm-lineNumbers')))
await press('l')
await press('j', 'j')
await press('o')
check('O hides the current cell\'s output', await ed(() => !!document.querySelector('.nb-card .nb-hidden') && !document.querySelector('.nb-card .nb-outputs')))
await press('o')
await press(M + '+f')
await page.keyboard.type('x + 22')
await settle()
const found = await ed(() => ({ bar: !!document.querySelector('.nb-find-bar'), count: document.querySelector('.nb-find-count')?.textContent, marks: document.querySelectorAll('.nb-card .nb-find-current').length }))
check('⌘F opens find in the notebook and marks the match', found.bar && found.count === '1 of 1' && found.marks === 1, JSON.stringify(found))
await page.screenshot({ path: out + '/find-light.png' })
await press('Escape')
await page.screenshot({ path: out + '/command-light.png' })
await ed(() => window.__friday.setTheme('dark'))
await page.waitForTimeout(400)
await page.screenshot({ path: out + '/command-dark.png' })
await ed(() => window.__friday.setTheme('light'))

// ---------- the header's cell toolbar: one per notebook, acting on the current cell and the selection ----------
const bar = () => ed(() => Object.fromEntries([...document.querySelectorAll('.nb-card .nb-head .nb-cellbar .fd-mt-tool')].map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-disabled') !== 'true'])))
const tool = async (name) => { await page.click(`.nb-card .nb-cellbar [aria-label="${name}"]`, { force: true }); await page.mouse.move(10, 10); await settle() }
check('no cell has its own toolbar; the header has one', await ed(() => !document.querySelector('.nb-scroll .fd-mt-bar') && document.querySelectorAll('.nb-card .nb-cellbar').length === 1))
await press('k', 'k', 'k', 'k')
let b = await bar()
check('on the first cell, the toolbar is on and Move up is disabled', b['Run'] && !b['Move up'] && b['Move down'] && b['Insert below'] && b['Delete cell'], JSON.stringify(b))
s = await state()
const top = texts(s)[0], count = s.cells.length
await tool('Move up')
check('a press on the disabled Move up does nothing', texts(await state())[0] === top)
await tool('Move down')
s = await state()
check('Move down moves the current cell down and keeps it current, in command mode', texts(s)[1] === top && activeIndex(s) === 1 && s.mode === 'command', JSON.stringify(texts(s)))
await tool('Insert below')
s = await state()
check('Insert below adds a cell under the current cell and edits it', s.cells.length === count + 1 && activeIndex(s) === 2 && s.mode === 'edit', JSON.stringify(s))
await press('Escape', 'Shift+K')
b = await bar()
check('with two cells selected, the delete tool says Delete cells', b['Delete cells'] === true, JSON.stringify(b))
await tool('Delete cells')
s = await state()
check('Delete cells deletes the whole selection', s.cells.length === count - 1 && s.mode === 'command', JSON.stringify(texts(s)))
await press('z')
check('Z brings the deleted cells back', (await state()).cells.length === count + 1)
await press('k', 'k', 'k', 'k')
await tool('Run')
s = await state()
check('Run runs the current cell and moves to the next one, as Shift+Enter', activeIndex(s) === 1 && s.mode === 'command', JSON.stringify(s))
await page.locator('.nb-card').screenshot({ path: out + '/cellbar-current-light.png' })
await ed(() => window.__friday.setTheme('dark'))
await page.waitForTimeout(400)
await page.locator('.nb-card').screenshot({ path: out + '/cellbar-current-dark.png' })
await ed(() => window.__friday.setTheme('light'))

// ---------- leaving ----------
await press('Escape')
const left = await ed(() => ({ focused: window.__friday.getUI().focusedEmbed, mode: document.querySelector('.nb-card')?.dataset.mode ?? null }))
check('Esc in command mode gives the keys back to the board', left.focused === null && left.mode === null, JSON.stringify(left))
b = await bar()
check('with the card not focused, no cell is current and every cell tool is aria-disabled', Object.keys(b).length === 5 && Object.values(b).every((on) => !on), JSON.stringify(b))
await page.waitForTimeout(300)
await page.locator('.nb-card').screenshot({ path: out + '/cellbar-none-light.png' })
await ed(() => window.__friday.setTheme('dark'))
await page.waitForTimeout(400)
await page.locator('.nb-card').screenshot({ path: out + '/cellbar-none-dark.png' })
await ed(() => window.__friday.setTheme('light'))
await press('r')
check('after leaving, board keys work again (R picks the rectangle)', (await ed(() => window.__friday.tool)) === 'rectangle')

check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(results.length - failed.length + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

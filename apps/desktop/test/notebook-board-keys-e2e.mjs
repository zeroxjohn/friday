// A focused notebook keeps the board's shortcuts, its clipboard and the Edit menu (FRID-109, #62): in edit mode and in
// command mode, ⌘X/⌘C/⌘V, ⌘A, ⌘D, Delete and Backspace act on the text or the cells, never on the card. The Edit menu's
// paths are driven as the menu drives them (webContents.cut/copy/paste for the roles, friday:menu:command for the rest).
// Esc, or a press on the board, gives the board its keys back. Runs no cell, so no kernel is needed. Not in the e2e script.
// node test/notebook-board-keys-e2e.mjs
import { _electron as electron } from 'playwright-core'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-notebook-board-keys-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 200) => page.waitForTimeout(ms)
const press = async (...keys) => { for (const k of keys) { await page.keyboard.press(k); await settle(120) } await settle() }
const menu = async (id) => { await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id); await settle(300) }
const role = async (r) => { await app.evaluate(({ BrowserWindow }, r) => BrowserWindow.getAllWindows()[0].webContents[r](), r); await settle(300) }
const clip = () => app.evaluate(({ clipboard }) => clipboard.readText())
const board = () => ed(() => {
  const e = window.__friday, card = document.querySelector('.nb-card')
  return {
    elements: e.scene.elements.length, notebooks: e.scene.elements.filter((x) => x.type === 'notebook').length,
    focused: e.getUI().focusedEmbed, selected: e.selected().length, mode: card?.dataset.mode ?? null,
    cells: [...(card?.querySelectorAll('.nb-cell') ?? [])].map((c) => (c.querySelector('.cm-content')?.innerText ?? '').replace(/\u200b/g, '').trim()),
  }
})
const same = (a, b) => a.elements === b.elements && a.notebooks === b.notebooks && b.focused !== null

await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await page.mouse.move(10, 10)
await page.keyboard.press('n')
await page.mouse.click(700, 450)
await page.waitForSelector('.nb-card .cm-editor', { timeout: 15_000 })
await settle(400)
let s0 = await board(), s
check('a new notebook is focused, in edit mode', s0.notebooks === 1 && s0.focused && s0.mode === 'edit', JSON.stringify(s0))

// ---------- 1. editing a cell ----------
await page.keyboard.type('hello world')
await press(M + '+a')
s = await board()
const selText = await ed(() => document.getSelection()?.toString())
check('edit: ⌘A selects the cell text, not the board', same(s0, s) && selText === 'hello world', JSON.stringify({ s, selText }))
await press(M + '+c')
check('edit: ⌘C copies the cell text', (await clip()) === 'hello world')
await press(M + '+x')
s = await board()
check('edit: ⌘X cuts the text, the card stays', same(s0, s) && s.cells[0] === '' && (await clip()) === 'hello world', JSON.stringify(s))
await press(M + '+v')
s = await board()
check('edit: ⌘V pastes the text into the cell', same(s0, s) && s.cells[0] === 'hello world', JSON.stringify(s))
await press(M + '+a', 'Backspace', 'Backspace', 'Backspace')
s = await board()
check('edit: Backspace in an empty cell leaves the card', same(s0, s) && s.cells[0] === '' && s.mode === 'edit', JSON.stringify(s))
await page.keyboard.type('abc')
await press(M + '+d', 'Delete')
s = await board()
check('edit: ⌘D and Delete leave the card', same(s0, s), JSON.stringify(s))
await press(M + '+a', 'Backspace')
await page.keyboard.type('abc')
await press(M + '+a')
await role('cut')
s = await board()
const cutText = await clip()
check('edit: Edit ▸ Cut cuts the text, the card stays', same(s0, s) && s.cells[0] === '' && cutText === 'abc', JSON.stringify({ s, cutText }))
await role('paste')
s = await board()
check('edit: Edit ▸ Paste pastes into the cell', same(s0, s) && s.cells[0] === 'abc', JSON.stringify(s))
await menu('delete'); await menu('duplicate'); await menu('selectAll')
s = await board()
check('edit: Edit ▸ Delete, Duplicate and Select All leave the card', same(s0, s), JSON.stringify(s))

// ---------- 2. command mode ----------
await press('Escape')
s = await board()
check('Esc in a cell goes to command mode, the notebook stays focused', s.mode === 'command' && s.focused, JSON.stringify(s))
await press(M + '+x', M + '+d', 'Delete', 'Backspace', M + '+a')
s = await board()
check('command: ⌘X, ⌘D, Delete, Backspace and ⌘A leave the card', same(s0, s) && s.mode === 'command', JSON.stringify(s))
await role('cut'); await role('copy'); await role('paste')
await menu('delete'); await menu('duplicate'); await menu('selectAll')
s = await board()
check('command: Edit ▸ Cut/Copy/Paste/Delete/Duplicate/Select All leave the card', same(s0, s) && s.mode === 'command', JSON.stringify(s))
await press('c', 'v', 'b')
let n = (await board()).cells.length
await press('d', 'd')
let after = (await board()).cells.length
await press('x')
const afterX = (await board()).cells.length
s = await board()
check('command: C, V, D D and X still act on cells', n >= 2 && after === n - 1 && afterX === after - 1 && same(s0, s), JSON.stringify({ n, after, afterX }))

// ---------- 3. back on the board ----------
await press('Escape')
s = await board()
check('Esc in command mode gives the board its keys, the card stays selected', s.focused === null && s.mode === null && s.selected === 1, JSON.stringify(s))
await press(M + '+d')
s = await board()
check('board: ⌘D duplicates the selected card', s.notebooks === 2, JSON.stringify(s))
await press('Delete')
s = await board()
check('board: Delete deletes the selected card', s.notebooks === 1, JSON.stringify(s))
await ed(() => window.__friday.setSelection([window.__friday.scene.elements.find((x) => x.type === 'notebook').id]))
// ⌘X on the board is the Edit menu's Cut (a role). The DOM selection is still in the left notebook's cell, so the cut
// event targets that cell: focus, not the target, says it is the board's
await role('cut')
s = await board()
check('board: Edit ▸ Cut (⌘X) cuts the selected card', s.notebooks === 0, JSON.stringify(s))
await press(M + '+v')
await page.waitForSelector('.nb-card', { timeout: 10_000 }).catch(() => {})
await settle(500)
s = await board()
check('board: ⌘V pastes the card back', s.notebooks === 1, JSON.stringify(s))

// a press on the board leaves the notebook too
const card = await ed(() => { const r = document.querySelector('.nb-card .cm-content')?.getBoundingClientRect(); return r && [r.x + 20, r.y + 8] })
await ed(() => window.__friday.focusEmbed(window.__friday.scene.elements.find((x) => x.type === 'notebook').id))
await settle(400)
if (card) await page.mouse.click(...card)
await settle(300)
s = await board()
const inside = s.focused !== null
await page.mouse.click(120, 820)
await settle(300)
s = await board()
check('a press on the board leaves the notebook', inside && s.focused === null && s.mode === null, JSON.stringify({ inside, s }))
await ed(() => window.__friday.setSelection([window.__friday.scene.elements.find((x) => x.type === 'notebook').id]))
await press('Backspace')
s = await board()
check('board: after a press outside, Backspace deletes the selected card', s.notebooks === 0, JSON.stringify(s))

check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(results.length - failed.length + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

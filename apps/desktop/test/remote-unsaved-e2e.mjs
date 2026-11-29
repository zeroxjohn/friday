// An outside change (an agent's board tool today, another device later) lands on an open board while the person's
// last edit is still waiting for the debounced writer. The person's edit must still reach friday.db: real input in the
// real app, the outside change through the main-process tool path, and the board reopened from the library.
// node test/remote-unsaved-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-remote-unsaved-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-remote-unsaved-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
await page.waitForSelector('.sidebar')

const ed = (fn, arg) => page.evaluate(fn, arg)
const activeId = () => ed(() => window.__fridayBoards.activeId())
const tool = (boardId, name, args) => app.evaluate(async (_e, a) => globalThis.__fridayAgent().runOutsideTool(a.boardId, a.name, a.args), { boardId, name, args })
const home = await activeId()
// longer than the writer's 2 s max wait
const pastSave = () => page.waitForTimeout(2600)

/** What friday.db holds for the board: live elements in draw order, and the deleted ids. */
function stored(boardId) {
  const db = new DatabaseSync(join(profile, 'friday.db'), { readOnly: true })
  const rows = db.prepare('SELECT id, z, deleted, data FROM elements WHERE board_id = ? ORDER BY z').all(boardId)
  db.close()
  const live = rows.filter((r) => !r.deleted).map((r) => ({ ...JSON.parse(r.data), z: r.z }))
  return { live, byId: new Map(live.map((e) => [e.id, e])), deleted: new Set(rows.filter((r) => r.deleted).map((r) => r.id)) }
}
const scene = () => ed(() => window.__friday.scene.elements.map((e) => ({ id: e.id, type: e.type, x: Math.round(e.x), y: Math.round(e.y), text: e.text })))
const ids = async () => (await scene()).map((e) => e.id).join()

/** The outside change: board_read for the rev, then board_apply_patch, and wait until the page shows it. */
async function outside(boardId, put, del = []) {
  const { rev } = JSON.parse((await tool(boardId, 'board_read', {})).text)
  const res = JSON.parse((await tool(boardId, 'board_apply_patch', { baseRev: rev, put, del, summary: 'outside change' })).text)
  await page.waitForFunction((r) => r.put.every((id) => window.__friday.scene.get(id)) && r.del.every((id) => !window.__friday.scene.get(id)), res.applied)
  return res
}
const moveB = (boardId, name) => outside(boardId, [{ id: name + 'B', y: 60 }])

/** A new board with three solid rectangles A, B and C side by side, put there by the outside path. */
async function board(name) {
  const before = await activeId()
  await page.click('.sidebar [aria-label="New board"]')
  await page.locator('[role=menu] button, [role=menuitem]').filter({ hasText: /^New board/ }).first().click()
  await page.waitForFunction((b) => window.__fridayBoards.activeId() !== b && window.__friday.scene.elements.length === 0, before)
  const id = await activeId()
  const rect = (rid, x) => ({ id: rid, type: 'rectangle', x, y: -100, width: 120, height: 80, backgroundColor: '#a5d8ff', fillStyle: 'solid' })
  await outside(id, [rect(name + 'A', -320), rect(name + 'B', -60), rect(name + 'C', 200)])
  await pastSave()
  await page.keyboard.press('v')
  return id
}

/** The centre of an element on screen, in page coordinates. */
async function at(id) {
  const host = await page.locator('.canvas-host').boundingBox()
  const [x, y] = await ed((i) => { const e = window.__friday.scene.get(i); return window.__friday.worldToScreen(e.x + e.width / 2, e.y + e.height / 2) }, id)
  return [host.x + x, host.y + y]
}
async function drag(id, dx, dy) {
  const [x, y] = await at(id)
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 8 }); await page.mouse.up()
}

/** Open another board, then this one again: the scene comes back from friday.db. */
async function reopen(boardId) {
  await page.locator('.board-row[data-id="' + home + '"]').click()
  await page.waitForFunction((h) => window.__fridayBoards.activeId() === h, home)
  await page.locator('.board-row[data-id="' + boardId + '"]').click()
  await page.waitForFunction((b) => window.__fridayBoards.activeId() === b, boardId)
  await page.waitForTimeout(200)
}

// ---------- a move ----------
{
  const id = await board('m')
  await drag('mA', 0, 180)
  const view = await ed(() => ({ ...window.__friday.viewport }))
  const t0 = Date.now()
  await moveB(id, 'm')
  const ms = Date.now() - t0
  const early = stored(id).byId.get('mA')
  const after = await ed(() => ({ view: { ...window.__friday.viewport }, sel: [...window.__friday.selection] }))
  check('the outside change landed while the move was still unsaved', Math.round(early.y) !== 80, ms + ' ms after mouseup, stored y ' + early.y)
  check('the viewport and the selection stay as the person left them', JSON.stringify(after.view) === JSON.stringify(view) && after.sel.join() === 'mA', JSON.stringify(after))
  await pastSave()
  const s = stored(id)
  check("the person's move of A is in friday.db", Math.round(s.byId.get('mA').y) === 80, 'stored y ' + s.byId.get('mA').y)
  check('and the outside change to B too', s.byId.get('mB').y === 60, 'stored y ' + s.byId.get('mB').y)
  const shown = JSON.stringify(await scene())
  await reopen(id)
  check('the reopened board is what the person saw', JSON.stringify(await scene()) === shown, JSON.stringify(await scene()))
}

// ---------- a new shape ----------
{
  const id = await board('n')
  const [x, y] = await at('nA')
  await page.keyboard.press('r')
  await page.mouse.move(x - 40, y + 160); await page.mouse.down(); await page.mouse.move(x + 60, y + 230, { steps: 6 }); await page.mouse.up()
  const drawn = await ed(() => window.__friday.scene.elements.at(-1).id)
  await moveB(id, 'n')
  check('the outside change landed while the new shape was still unsaved', !stored(id).byId.has(drawn))
  check('the new shape stays on top of the shapes that were there', (await ed(() => window.__friday.scene.elements.at(-1).id)) === drawn, await ids())
  await pastSave()
  const s = stored(id)
  check("the person's new shape is in friday.db, on top", s.byId.get(drawn)?.type === 'rectangle' && s.live.at(-1).id === drawn, s.live.map((e) => e.id).join())
  const shown = JSON.stringify(await scene())
  await reopen(id)
  check('the reopened board is what the person saw', JSON.stringify(await scene()) === shown, JSON.stringify(await scene()))
}

// ---------- a delete ----------
{
  const id = await board('d')
  const [x, y] = await at('dC')
  await page.mouse.click(x, y)
  await page.keyboard.press('Backspace')
  await moveB(id, 'd')
  check('the outside change landed while the delete was still unsaved', !stored(id).deleted.has('dC') && !(await ed(() => !!window.__friday.scene.get('dC'))))
  await pastSave()
  const s = stored(id)
  check("the person's delete of C is in friday.db", s.deleted.has('dC') && !s.byId.has('dC'), s.live.map((e) => e.id).join())
  await reopen(id)
  check('C stays deleted after a reopen', !(await ed(() => !!window.__friday.scene.get('dC'))), await ids())
}

// ---------- half-typed text ----------
{
  const id = await board('t')
  const [x, y] = await at('tA')
  await page.keyboard.press('t')
  await page.mouse.click(x, y + 200)
  await page.waitForSelector('.text-editor')
  await page.keyboard.type('half typed')
  const textId = await ed(() => window.__friday.editingTextId)
  await moveB(id, 't')
  check('the outside change landed while the text was still being typed', !stored(id).byId.has(textId))
  await pastSave()
  const s = stored(id)
  check('the half-typed text is in friday.db', s.byId.get(textId)?.text === 'half typed', JSON.stringify(s.byId.get(textId)?.text))
  await reopen(id)
  check('and on the board after a reopen', (await ed((i) => window.__friday.scene.get(i)?.text, textId)) === 'half typed')
}

// ---------- a text box opened and left empty ----------
{
  const id = await board('e')
  const [x, y] = await at('eA')
  await page.keyboard.press('t')
  await page.mouse.click(x, y + 200)
  await page.waitForSelector('.text-editor')
  const textId = await ed(() => window.__friday.editingTextId)
  await moveB(id, 'e')
  const live = await ed((i) => ({ el: !!window.__friday.scene.get(i), editing: window.__friday.editingTextId, ta: !!document.querySelector('.text-editor') }), textId)
  check('an empty text box is closed and removed, as a board switch does', !live.el && !live.editing && !live.ta, JSON.stringify(live))
  await pastSave()
  check('no empty text box reaches friday.db', !stored(id).byId.has(textId))
}

// ---------- the outside change deletes the text being typed ----------
{
  const id = await board('x')
  const [x, y] = await at('xA')
  await page.keyboard.press('t')
  await page.mouse.click(x, y + 200)
  await page.waitForSelector('.text-editor')
  await page.keyboard.type('to be removed')
  const textId = await ed(() => window.__friday.editingTextId)
  await pastSave()
  await page.keyboard.type(' more')
  await outside(id, [], [textId])
  const live = await ed((i) => ({ el: !!window.__friday.scene.get(i), editing: window.__friday.editingTextId, ta: !!document.querySelector('.text-editor') }), textId)
  check('an outside delete of the text being typed removes it and closes the editor', !live.el && !live.editing && !live.ta, JSON.stringify(live))
  await pastSave()
  check('it stays deleted in friday.db', stored(id).deleted.has(textId))
}

// ---------- a reorder ----------
{
  const id = await board('o')
  const [x, y] = await at('oA')
  await page.mouse.click(x, y)
  await page.keyboard.press(M + '+Shift+BracketRight')
  const order = await ids()
  check('bring to front puts A on top', order === 'oB,oC,oA', order)
  await outside(id, [{ id: 'oD', type: 'rectangle', x: -320, y: 120, width: 120, height: 80 }])
  const shown = await ids()
  check('after the outside change A stays above B and C, and D is added', shown === 'oB,oC,oA,oD', shown)
  await pastSave()
  const s = stored(id).live.map((e) => e.id).join()
  check("friday.db has the person's order", s === 'oB,oC,oA,oD', s)
  const zs = stored(id).live.map((e) => e.z)
  check('every element has its own key', zs.every((z, i) => !i || zs[i - 1] < z), zs.join())
  await reopen(id)
  check('the reopened board has that order', (await ids()) === 'oB,oC,oA,oD', await ids())
}

// ---------- the outside change puts an element the page holds unsaved ----------
{
  const id = await board('w')
  await drag('wA', 0, 180)
  await drag('wC', 0, 180)
  const { rev } = JSON.parse((await tool(id, 'board_read', {})).text)
  await tool(id, 'board_apply_patch', { baseRev: rev, put: [{ id: 'wA', x: -400 }], del: [], summary: 'outside change' })
  await page.waitForFunction(() => Math.round(window.__friday.scene.get('wA').x) === -400)
  const a = await ed(() => ({ y: Math.round(window.__friday.scene.get('wA').y), c: Math.round(window.__friday.scene.get('wC').y) }))
  check("the stored version of A wins over the person's unsaved move of A", a.y === -100, JSON.stringify(a))
  check("the person's unsaved move of C stays", a.c === 80, JSON.stringify(a))
  await pastSave()
  const s = stored(id)
  check('friday.db has the stored A and the moved C', Math.round(s.byId.get('wA').y) === -100 && s.byId.get('wA').x === -400 && Math.round(s.byId.get('wC').y) === 80, JSON.stringify([s.byId.get('wA').y, s.byId.get('wA').x, s.byId.get('wC').y]))
}

// ---------- undo ----------
{
  const id = await board('u')
  await drag('uA', 0, 180)
  await moveB(id, 'u')
  const y = () => ed(() => ({ a: Math.round(window.__friday.scene.get('uA').y), b: Math.round(window.__friday.scene.get('uB').y) }))
  await page.keyboard.press(M + '+z')
  const one = await y()
  check('one undo takes back only the outside change', one.a === 80 && one.b === -100, JSON.stringify(one))
  await page.keyboard.press(M + '+z')
  const two = await y()
  check("a second undo takes back the person's move", two.a === -100 && two.b === -100, JSON.stringify(two))
  await pastSave()
}

await page.screenshot({ path: out + '/final.png' })
check('no page errors', errors.length === 0, errors.join(' | '))
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
await rm(profile, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

// End-to-end check of project boards in the sidebar: New project board (and cancelling the folder dialog), the project
// group (title, branch, collapse, search, keyboard), a moved folder (missing, Locate…, a mismatched repo), the Changes
// popover (dry run, Merge, Undo merge, Discard, Clean up landed) and Detach. Every repo is a temp git repo; the folder
// dialog is stubbed from main; worktrees are made through main's WorktreeManager, as a subagent run makes them.
// node test/projects-e2e.mjs [shots-dir]    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const dpr = process.env.FRIDAY_E2E_DPR
const out = process.argv[2] || '/tmp/friday-projects-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const suffix = dpr ? '-dpr' + dpr : '-dpr1'
const errors = []

// ---------- temp repos: never a real one ----------
const root = await realpath(await mkdtemp(join(tmpdir(), 'friday-projects-e2e-')))
const profile = join(root, 'profile'), bin = join(root, 'empty-bin')
const REPO = join(root, 'retry-service — 再試行')
const MOVED = join(root, 'moved', basename(REPO))
const OTHER = join(root, 'other-repo')
await mkdir(profile); await mkdir(bin)
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
async function makeRepo(dir, file) {
  await mkdir(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'friday e2e'); git(dir, 'config', 'user.email', 'e2e@friday.invalid'); git(dir, 'config', 'commit.gpgsign', 'false')
  await writeFile(join(dir, file), 'hello\n')
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'init ' + file)
}
await makeRepo(REPO, 'README.md')

const app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
  env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FRIDAY_PROVIDER_PATH: bin } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
await page.waitForSelector('.sidebar')

const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 150) => page.waitForTimeout(ms)
const stubFolder = (p) => app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => (p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] }) }, p)
const menuItem = (label) => page.click('.menu [role=menuitem]:has-text("' + label + '")')
const rows = () => page.$$eval('.board-row[data-id]', (els) => els.map((e) => ({ id: e.dataset.id, title: e.querySelector('.board-title')?.textContent, project: e.closest('.proj-group')?.dataset.project ?? null, active: e.getAttribute('aria-current') === 'page' })))
const shoot = async (name) => {
  for (const theme of ['light', 'dark']) {
    await ed((t) => window.__friday.setTheme(t), theme); await settle(250)
    await page.screenshot({ path: join(out, name + '-' + theme + suffix + '.png') })
  }
  await ed(() => window.__friday.setTheme('light')); await settle()
}
const newProjectBoard = async () => {
  await page.click('.sb-top button[aria-label="New board"]')
  await page.waitForSelector('.menu [role=menuitem]')
  const items = await page.$$eval('.menu [role=menuitem]', (els) => els.map((e) => e.textContent.trim()))
  await menuItem('New project board…')
  return items
}

// ---------- New project board: cancel does nothing, a folder makes a grouped board ----------
const before = await rows()
await stubFolder(null)
const items = await newProjectBoard()
check('the + menu offers New board (⌘N) and New project board…', items[0] === 'New board⌘N' && items[1] === 'New project board…', JSON.stringify(items))
await settle(400)
check('cancelling the folder dialog changes nothing', (await rows()).length === before.length && (await page.$$('.proj-group')).length === 0)

await stubFolder(REPO)
await newProjectBoard()
await page.waitForSelector('.proj-group')
await settle(300)
const projectId = await page.$eval('.proj-group', (e) => e.dataset.project)
{
  const r = await rows()
  const head = await page.$eval('.proj-group', (g) => ({ title: g.querySelector('.proj-title')?.textContent, branch: g.querySelector('.proj-branch')?.textContent, path: g.querySelector('.proj-toggle')?.title, glyph: !!g.querySelector('.proj-glyph svg') }))
  const mine = r.filter((x) => x.project === projectId)
  check('a project board is grouped under its project', mine.length === 1 && r.length === before.length + 1, JSON.stringify(r))
  check('the new board opens and is active', mine[0]?.active && (await ed(() => window.__fridayBoards.activeId())) === mine[0]?.id)
  check('the group header shows the folder name, a folder glyph and the branch', head.title === basename(REPO) && head.branch === 'main' && head.path === REPO && head.glyph, JSON.stringify(head))
  check('boards without a project stay outside the group', r.filter((x) => !x.project).length === before.length)
}
await shoot('sidebar-project')

// the Boards … menu has it too
await page.click('.sb-head button[aria-label="More board actions"]')
await page.waitForSelector('.menu [role=menuitem]')
check('the Boards … menu has New project board…', (await page.$$eval('.menu [role=menuitem]', (els) => els.map((e) => e.textContent.trim()))).includes('New project board…'))
await page.keyboard.press('Escape')

// ---------- collapse (remembered), search, keyboard ----------
await page.click('.proj-toggle')
await settle()
check('collapsing hides the group\'s boards', (await rows()).every((x) => x.project !== projectId) && (await page.getAttribute('.proj-toggle', 'aria-expanded')) === 'false')
check('the collapsed state is remembered', (await ed(() => localStorage.getItem('friday:sidebar:collapsed'))).includes(projectId))
await page.click('.proj-toggle')
await settle()
check('expanding shows them again', (await rows()).some((x) => x.project === projectId))

await page.click('button[aria-label="Search boards"]')
await page.keyboard.type('再試行')
await settle()
check('search matches a group by its project title', (await rows()).length === 1 && (await rows())[0].project === projectId, JSON.stringify(await rows()))
await page.fill('.board-search', 'architecture')
await settle()
check('a group with no match hides', (await page.$$('.proj-group')).length === 0 && (await rows()).length >= 1)
await page.keyboard.press('Escape')
await settle()

await page.locator('.board-row[data-id]').first().focus()
await page.keyboard.press('End')
check('arrow keys walk into the group (End lands on the project board)', await ed(() => !!document.activeElement?.closest('.proj-group')))
await page.keyboard.press('ArrowUp')
check('and back out of it (ArrowUp)', await ed(() => document.activeElement?.matches('.board-row') && !document.activeElement.closest('.proj-group')))
await page.keyboard.press('Escape')

// ---------- the folder moves: missing, then Locate… ----------
await mkdir(join(root, 'moved'))
await rename(REPO, MOVED)
const loose = (await rows()).find((x) => !x.project)
const mine = (await rows()).find((x) => x.project === projectId)
await page.click('.board-row[data-id="' + loose.id + '"]'); await settle()
await page.click('.board-row[data-id="' + mine.id + '"]')
await page.waitForSelector('.proj-group[data-missing]', { timeout: 5000 }).catch(() => {})
{
  const alert = await page.$eval('.proj-group', (g) => ({ missing: g.hasAttribute('data-missing'), title: g.querySelector('.proj-toggle')?.title, line: !!g.querySelector('.proj-alert, .proj-locate') }))
  check('opening the board notices the moved folder: the glyph alone, the path in its tooltip', alert.missing && alert.title === 'Folder not found: ' + REPO && !alert.line, JSON.stringify(alert))
}
await shoot('missing')

await stubFolder(MOVED)
await page.hover('.proj-head:has(.proj-more)')
await page.click('.proj-more')
await menuItem('Locate folder…')
await page.waitForFunction(() => !document.querySelector('.proj-group[data-missing]'), null, { timeout: 5000 }).catch(() => {})
check('Locate… relinks to the new folder and clears the warning', !(await page.$('.proj-group[data-missing]')) && (await page.getAttribute('.proj-toggle', 'title')) === MOVED && !(await page.$('.proj-note')))

await makeRepo(OTHER, 'other.txt')
await stubFolder(OTHER)
await page.hover('.proj-head:has(.proj-more)')
await page.click('.proj-more')
await page.waitForSelector('.menu [role=menuitem]')
const groupItems = await page.$$eval('.menu [role=menuitem]', (els) => els.map((e) => e.textContent.trim()))
check('the group … menu has New board in this project, Locate folder…, Changes…', JSON.stringify(groupItems) === JSON.stringify(['New board in this project', 'Locate folder…', 'Changes…']), JSON.stringify(groupItems))
await menuItem('Locate folder…')
await page.waitForSelector('.proj-note', { timeout: 5000 }).catch(() => {})
{
  const note = await page.$eval('.proj-note', (n) => n.textContent).catch(() => null)
  check('Locate… on an unrelated repo says it is a different repository, inline', /different repository/.test(note ?? ''), note)
  check('and the project keeps its folder', (await page.getAttribute('.proj-toggle', 'title')) === MOVED)
}
await page.click('.proj-note-close')
check('the note dismisses', !(await page.$('.proj-note')))

// ---------- Changes: two worktrees made through main, as a subagent run would ----------
const makeWorktree = (title) => app.evaluate(async (_e, [pid, title]) => {
  const p = globalThis.__fridayProjects().row(pid)
  const { row } = await globalThis.__fridayWorktrees().create({ project: p, boardId: null, title })
  return { id: row.id, path: row.path, branch: row.branch }
}, [projectId, title])
const finish = (id) => app.evaluate(async (_e, id) => { await globalThis.__fridayWorktrees().finish(id, null) }, id)
const A = await makeWorktree('Exponential backoff for the consumer')
await writeFile(join(A.path, 'backoff.txt'), 'delay = 200ms * 2^n, max 5\n')
await finish(A.id)
const B = await makeWorktree('Thử nghiệm hàng đợi — 再試行キューの長いタイトル, with a title long enough to wrap onto a second line')
await writeFile(join(B.path, 'scratch.txt'), 'throwaway\n')
await finish(B.id)
await page.waitForFunction(() => document.querySelector('.proj-badge')?.textContent === '2', null, { timeout: 5000 }).catch(() => {})
check('the group shows a count of open changes', (await page.textContent('.proj-badge').catch(() => null)) === '2')

await page.click('.proj-badge')
await page.waitForSelector('.changes')
await page.waitForFunction(() => document.querySelectorAll('.wt-check[data-state="clean"]').length === 2, null, { timeout: 8000 }).catch(() => {})
{
  const cards = await page.$$eval('.wt-card', (els) => els.map((c) => ({ id: c.dataset.id, title: c.querySelector('.wt-title')?.textContent, branch: c.querySelector('.wt-branch')?.textContent, stat: c.querySelector('.wt-stat')?.textContent, check: c.querySelector('.wt-check')?.textContent, merge: c.querySelector('.wt-merge')?.textContent, mergeOn: !c.querySelector('.wt-merge')?.disabled })))
  const a = cards.find((c) => c.id === A.id)
  check('the popover lists both worktrees', cards.length === 2, JSON.stringify(cards))
  check('a card has title, branch, "+A −D in N files", the dry run and Merge into main', a?.title === 'Exponential backoff for the consumer' && a.branch === A.branch && a.stat === '+1 −0 in 1 file' && a.check === 'Clean' && a.merge === 'Merge into main' && a.mergeOn, JSON.stringify(a))
  check('the footer shows the worktrees on disk', /^\d+ worktrees?, [\d.,]+ (KB|MB|GB)$/.test(await page.textContent('.changes-storage')), await page.textContent('.changes-storage'))
  check('no chat or dialog class names in the popover', (await ed(() => ['.chat', '.chat-toggle', '.dialog'].filter((s) => document.querySelector(s)))).length === 0)
  const box = await page.locator('.changes').boundingBox()
  const spill = await ed(() => { const p = document.querySelector('.changes').getBoundingClientRect(); return [...document.querySelectorAll('.changes *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > p.right + 0.5 || b.left < p.left - 0.5) }).map((e) => e.className) })
  check('the popover stays in the window and nothing spills out of it', box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1440 && box.y + box.height <= 900 && spill.length === 0, JSON.stringify({ box, spill }))
}
await shoot('changes')

// Merge: the file lands in the checkout and the card goes; Undo merge takes it back out
await page.click('.wt-card[data-id="' + A.id + '"] .wt-merge')
await page.waitForFunction((id) => !document.querySelector('.wt-card[data-id="' + id + '"]'), A.id, { timeout: 8000 }).catch(() => {})
check('Merge puts the file in the project checkout', existsSync(join(MOVED, 'backoff.txt')) && git(MOVED, 'log', '-1', '--format=%s').startsWith('Merge friday/'), git(MOVED, 'log', '-1', '--format=%s'))
check('the card is gone, a Merged line with Undo merge stays', !(await page.$('.wt-card[data-id="' + A.id + '"]')) && !!(await page.$('.wt-landed[data-id="' + A.id + '"] button:has-text("Undo merge")')))
await page.click('.wt-landed[data-id="' + A.id + '"] button:has-text("Undo merge")')
await page.waitForFunction((id) => !document.querySelector('.wt-landed[data-id="' + id + '"]'), A.id, { timeout: 8000 }).catch(() => {})
check('Undo merge takes the merge back out', !existsSync(join(MOVED, 'backoff.txt')) && !(await page.$('.wt-landed[data-id="' + A.id + '"]')))

// Discard asks first, then removes the worktree and its branch
await page.click('.wt-card[data-id="' + B.id + '"] .wt-discard')
check('Discard asks before it runs', !!(await page.$('.wt-card[data-id="' + B.id + '"] .wt-confirm')) && existsSync(B.path))
await page.click('.wt-card[data-id="' + B.id + '"] .wt-discard-confirm')
await page.waitForFunction((id) => !document.querySelector('.wt-card[data-id="' + id + '"]'), B.id, { timeout: 8000 }).catch(() => {})
let branchGone = false
try { git(MOVED, 'show-ref', '--verify', '--quiet', 'refs/heads/' + B.branch) } catch { branchGone = true }
check('Discard removes the card, the folder and the branch', !(await page.$('.wt-card[data-id="' + B.id + '"]')) && !existsSync(B.path) && branchGone)
await page.waitForSelector('.changes-empty', { timeout: 5000 }).catch(() => {})
check('with nothing open, the popover says "No open changes"', (await page.textContent('.changes-empty').catch(() => null)) === 'No open changes')
await page.click('.changes-clean')
await page.waitForFunction(() => /Removed|Nothing/.test(document.querySelector('.changes-storage')?.textContent ?? ''), null, { timeout: 8000 }).catch(() => {})
check('Clean up landed reports what it removed', /^(Removed \d+ folders?|Nothing to clean up)$/.test(await page.textContent('.changes-storage')), await page.textContent('.changes-storage'))
await page.keyboard.press('Escape')
await settle()
check('Escape closes the popover and the count is gone', !(await page.$('.changes')) && !(await page.$('.proj-badge')))

// ---------- Detach ----------
{
  const r = (await rows()).find((x) => x.project === projectId)
  await page.click('.board-row[data-id="' + r.id + '"]', { button: 'right' })
  await page.waitForSelector('.menu [role=menuitem]')
  await menuItem('Detach from project')
  await page.waitForFunction(() => !document.querySelector('.proj-group'), null, { timeout: 5000 }).catch(() => {})
  const after = (await rows()).find((x) => x.id === r.id)
  check('Detach from project moves the board back to the plain list', after && !after.project && !(await page.$('.proj-group')), JSON.stringify(after))
}

// ---------- an outside agent makes boards over the MCP server, then draws on them ----------
{
  const { readFileSync } = await import('node:fs')
  const disco = JSON.parse(readFileSync(join(profile, 'board-mcp.json'), 'utf8'))
  let id = 0
  const call = async (name, args) => {
    const res = await fetch(disco.url, { method: 'POST', headers: { authorization: 'Bearer ' + disco.token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) })
    const r = (await res.json()).result
    return { isError: r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) }
  }
  const plain = await call('board_create', { title: 'Made by an agent' })
  check('board_create makes a board with no project', !plain.isError && plain.data.board.title === 'Made by an agent' && plain.data.board.projectId === null, JSON.stringify(plain.data))
  await page.waitForSelector('.board-row[data-id="' + plain.data.board.id + '"]', { timeout: 5000 }).catch(() => {})
  check('the sidebar lists it without a relaunch, outside any project group', (await rows()).some((x) => x.id === plain.data.board.id && !x.project))

  await makeRepo(OTHER, 'main.ts')
  const proj = await call('project_board_create', { path: OTHER })
  check('project_board_create makes a board in the project for the folder', !proj.isError && proj.data.project.rootPath === OTHER && proj.data.board.projectId === proj.data.project.id && proj.data.board.title === basename(OTHER), JSON.stringify(proj.data))
  await page.waitForSelector('.proj-group[data-project="' + proj.data.project.id + '"] .board-row[data-id="' + proj.data.board.id + '"]', { timeout: 5000 }).catch(() => {})
  check('the sidebar groups it under the project', (await rows()).some((x) => x.id === proj.data.board.id && x.project === proj.data.project.id))
  const bad = await call('project_board_create', { path: join(root, 'no-such-folder') })
  check('a folder that does not exist is an error and makes nothing', bad.isError && /does not exist/.test(bad.data))

  // arrows keep their bindings, texts their groups, and the page measures a text the agent did not size
  const bid = proj.data.board.id
  const box = (id, x) => ({ id, type: 'rectangle', x, y: 0, width: 200, height: 100, groupIds: ['card-' + id] })
  const patch = await call('board_apply_patch', { boardId: bid, baseRev: proj.data.board.rev, put: [
    box('a', 0), box('b', 480),
    { id: 'ab', type: 'arrow', x: 205, y: 50, width: 270, height: 0, points: [[0, 0], [270, 0]],
      startBinding: { elementId: 'a', fixedPoint: [1, 0.5], mode: 'orbit' }, endBinding: { elementId: 'b', fixedPoint: [0, 0.5], mode: 'orbit' } },
    { id: 'lost', type: 'arrow', x: 205, y: 200, width: 100, height: 0, points: [[0, 0], [100, 0]], startBinding: { elementId: 'a', fixedPoint: [1, 0.5], mode: 'orbit' }, endBinding: { elementId: 'gone', fixedPoint: [0, 0.5], mode: 'orbit' } },
    { id: 'title', type: 'text', text: 'Thread — 再試行 queue', x: 10, y: 10, groupIds: ['card-a'] },
  ] })
  check('board_apply_patch with boardId changes that board, not the open one', !patch.isError && patch.data.applied.put.length === 5 && patch.data.conflicts.length === 0, JSON.stringify(patch.data))
  const read = await call('board_read', { boardId: bid })
  const ab = read.data.arrows.find((e) => e.id === 'ab')
  check('board_read shows the arrow connected at both ends', ab?.from === 'a' && ab?.to === 'b', JSON.stringify(read.data.arrows))
  await page.click('.board-row[data-id="' + bid + '"]')
  await page.waitForFunction((id) => window.__fridayBoards.activeId() === id, bid, { timeout: 5000 })
  await settle(400)
  const shown = await ed(() => Object.fromEntries(window.__friday.scene.elements.map((e) => [e.id, e])))
  check('the page loads both bindings of the arrow', shown.ab?.startBinding?.elementId === 'a' && shown.ab?.endBinding?.elementId === 'b', JSON.stringify([shown.ab?.startBinding, shown.ab?.endBinding]))
  check('a binding to a missing element was dropped', shown.lost?.startBinding?.elementId === 'a' && shown.lost?.endBinding === null)
  check('the groups are kept', JSON.stringify(shown.a?.groupIds) === '["card-a"]' && JSON.stringify(shown.title?.groupIds) === '["card-a"]')
  check('the page measured the text with its own fonts (the stored width was an estimate)', Math.abs(shown.title.width - Math.round('Thread — 再試行 queue'.length * 20 * 0.58)) > 5, String(shown.title?.width))
  await shoot('agent-made-board')
}

check('no page errors', errors.length === 0, errors.join(' | '))
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
await rm(root, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed  (shots in ' + out + ')')
process.exit(failed.length ? 1 : 0)

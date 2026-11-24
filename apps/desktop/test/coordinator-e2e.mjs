// End-to-end check of the coordinator chat in the real Electron app. The harness is a replay adapter
// (src/main/agents/fake.ts, FRIDAY_AGENT_FAKE), so the agent host, the utility process, the service, friday.db, the
// board tools, the canvas and the chat panel all run for real and no token is spent. The ProviderRegistry finds a fake
// `claude` (test/fake-cli.mjs), so the person's own CLI is never looked up.
// node test/coordinator-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { calls, installFakes } from './fake-cli.mjs'

const out = process.argv[2] || '/tmp/friday-coordinator-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const tag = dpr ? '-' + dpr + 'x' : ''
const root = await mkdtemp(join(tmpdir(), 'friday-coordinator-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state'), profile = join(root, 'profile')
await mkdir(profile, { recursive: true })
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

let app, page
async function launch(scenario) {
  app = await electron.launch({
    args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
    env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: scenario },
  })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
}
async function quit() {
  await app.evaluate(({ app }) => app.quit())
  await app.waitForEvent('close').catch(() => {})
}
const shot = (name) => page.screenshot({ path: join(out, name + tag + '.png') })
const panel = () => page.locator('.chat')
const openChat = async () => {
  // Electron applies -webkit-app-region rects in document order, and the titlebar's drag rect spans the window while
  // the chat is closed: a real click on the toggle moved the window instead of opening the chat (#7's bug again).
  // Playwright's clicks skip the OS hit test, so this checks the two things that keep a real click working.
  const toggleSafe = await page.evaluate(() => {
    const stage = document.querySelector('.stage')
    const btn = document.querySelector('.chat-toggle')
    return {
      afterStage: !!(stage.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING),
      region: getComputedStyle(btn).getPropertyValue('-webkit-app-region'),
    }
  })
  check('the chat toggle comes after the titlebar and opts out of its drag region', toggleSafe.afterStage && toggleSafe.region === 'no-drag', JSON.stringify(toggleSafe))
  if ((await page.getAttribute('.app', 'data-chat')) !== 'open') await page.click('.chat-toggle')
  await page.waitForSelector('.chat-field', { timeout: 10000 }).catch(() => {})
  check('the chat toggle opens the chat', (await page.getAttribute('.app', 'data-chat')) === 'open')
  await page.click('.chat-actions [aria-label="Chat settings"]')
  await page.waitForSelector('.chat-settings')
  const fields = await page.locator('.chat-field > span').allTextContents()
  check('one harness means no provider choice in the chat: Model and Permissions only', fields.join() === 'Model,Permissions', JSON.stringify(fields))
  await page.click('.chat-actions [aria-label="Chat settings"]')
  await panel().waitFor({ state: 'visible' })
}
const send = async (text) => {
  await page.fill('[data-testid="chat-input"]', text)
  await page.click('[data-testid="chat-send"]')
}
const scene = () => page.evaluate(() => window.__friday.scene.elements.map((e) => ({ id: e.id, type: e.type, text: e.text ?? null })))
const linked = () => page.evaluate(() => [...window.__friday.linked])
const waitFor = async (fn, arg, timeout = 15000) => {
  try { await page.waitForFunction(fn, arg, { timeout }); return true } catch { return false }
}

// ---------- the panel opens beside the board ----------
await launch('greet')
check('the chat is closed at launch', (await page.getAttribute('.app', 'data-chat')) === 'closed')
await openChat()
check('the panel docks on the right and the canvas makes room', await page.evaluate(() => {
  const chat = document.querySelector('.chat').getBoundingClientRect()
  const stage = document.querySelector('.stage').getBoundingClientRect()
  return chat.width > 300 && Math.round(stage.right) <= Math.round(chat.left) + 1
}))
check('the empty state names the harness', (await panel().innerText()).includes('Claude Code'))
await page.waitForTimeout(1500)
check('a signed-in Claude Code is never reported as not installed while its check runs', !(await panel().innerText()).includes('not installed'), await panel().innerText())
await shot('chat-empty')

// ---------- select a shape, ask, and watch the agent work ----------
await page.evaluate(() => {
  const els = window.__friday.scene.elements
  const pick = els.find((e) => e.type === 'rectangle' || e.type === 'text') ?? els[0]
  window.__friday.setSelection(pick ? [pick.id] : [])
})
const selectedCount = await page.evaluate(() => window.__friday.selection.size)
check('a shape is selected before sending', selectedCount === 1, String(selectedCount))
await page.waitForTimeout(120)
check('the composer shows the selection', (await panel().innerText()).includes('1 shape selected'))

await send('Why does this retry 3 times? Put a note next to Consumer.')
check('the message appears at once', await waitFor(() => [...document.querySelectorAll('[data-testid="chat-message-user"]')].some((e) => e.textContent.includes('retry 3 times'))))
check('board.read and board.add_note are shown as tool rows', await waitFor(() => {
  const rows = [...document.querySelectorAll('[data-testid="chat-tool"]')].map((r) => r.querySelector('.chat-tool-label')?.textContent)
  return rows.includes('board.read') && rows.includes('board.add_note')
}, null, 15000))
check('the agent\'s note is drawn on the canvas', await waitFor(() => window.__friday.scene.elements.some((e) => e.type === 'text' && String(e.text).includes('Retries: 3'))))
check('the note arrives as one undo step of its own', await page.evaluate(() => window.__friday.history.canUndo))
{
  const before = (await scene()).length
  await page.keyboard.press(M + '+z')
  await page.waitForTimeout(120)
  const undone = (await scene()).some((e) => String(e.text ?? '').includes('Retries: 3')) === false
  check('undo takes the agent\'s note back off the board', undone, 'elements ' + before + ' -> ' + (await scene()).length)
  await page.keyboard.press(M + '+Shift+z')
  await page.waitForTimeout(120)
  check('redo puts it back', (await scene()).some((e) => String(e.text ?? '').includes('Retries: 3')))
}
check('the assistant answer streams into the transcript', await waitFor(() => [...document.querySelectorAll('[data-testid="chat-message-assistant"]')].some((e) => e.textContent.includes('Done: the note is next to Consumer.'))))
check('a board tool row carries the revision it produced', await waitFor(() => [...document.querySelectorAll('[data-testid="chat-tool"]')].some((r) => /rev \d+/.test(r.textContent))))
check('the chat shows its cost and tokens', /\$|<\$/.test(await page.locator('.chat-usage').innerText()))
{
  const links = await page.evaluate(() => window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId()))
  check('the selection is linked to the message', links.links.some((l) => l.fromKind === 'message' && l.role === 'selection'))
  check('the tool call is linked to what it made', links.links.some((l) => l.fromKind === 'tool_call' && l.role === 'created'))
}
// hovering a message that points at a shape rings that shape
const chip = page.locator('[data-testid="chat-message-user"] .chat-chip').first()
if (await chip.count()) {
  await chip.hover()
  await page.waitForTimeout(80)
  check('hovering a message highlights the shapes it points at', (await linked()).length > 0, JSON.stringify(await linked()))
  await page.mouse.move(10, 10)
  await page.waitForTimeout(80)
  check('the highlight clears when the pointer leaves', (await linked()).length === 0)
}
await shot('chat-turn')

// ---------- the sidebar preview line ----------
{
  await page.click('.chat-actions [aria-label="Hide the chat"]').catch(() => {})
  await openChat()
  const previews = await page.evaluate(() => [...document.querySelectorAll('.board-row')].map((r) => r.textContent))
  check('the board row previews the coordinator\'s last message', previews.some((t) => t.includes('Done: the note is next to Consumer.')))
}

// ---------- everything is in friday.db ----------
{
  const db = new DatabaseSync(join(profile, 'friday.db'))
  const one = (sql) => db.prepare(sql).get()
  const session = one("SELECT * FROM sessions WHERE kind = 'coordinator'")
  check('one coordinator session for the board', !!session && !!session.board_id)
  check('the session keeps its native resume', typeof session?.provider_resume === 'string' && JSON.parse(session.provider_resume).native?.sessionId?.startsWith('fake-session-'))
  check('the turn is a run with base and end revisions', db.prepare("SELECT count(*) AS n FROM runs WHERE kind = 'turn' AND status = 'completed' AND base_rev IS NOT NULL AND end_rev >= base_rev").get().n > 0)
  check('tool calls are stored with the scene revision', db.prepare("SELECT count(*) AS n FROM tool_calls WHERE name LIKE '%board_add_note' AND scene_rev IS NOT NULL").get().n > 0)
  check('links point from the chat at the board', db.prepare('SELECT count(*) AS n FROM links').get().n >= 2)
  check('the assistant message is stored', db.prepare("SELECT count(*) AS n FROM messages WHERE role = 'assistant'").get().n > 0)
  db.close()
}

// ---------- quit and come back: the history and the session survive ----------
await quit()
await launch('greet')
await openChat()
check('the transcript is back after a restart', await waitFor(() => [...document.querySelectorAll('[data-testid="chat-message-assistant"]')].some((e) => e.textContent.includes('Done: the note is next to Consumer.'))))
check('the provider answers with its own status', (await panel().innerText()).length > 20)
await send('and again?')
check('a second turn runs on the stored session', await waitFor(() => [...document.querySelectorAll('[data-testid="chat-message-user"]')].length >= 2 && [...document.querySelectorAll('[data-testid="chat-tool"]')].length >= 4))
await shot('chat-resumed')
await quit()

// ---------- approvals are friday's own UI ----------
await launch('approval')
await openChat()
await send('run the tests')
check('a shell command asks the person first', await waitFor(() => !!document.querySelector('[data-testid="chat-approval"]')))
await shot('chat-approval')
{
  const text = await page.locator('[data-testid="chat-approval"]').innerText()
  check('the approval card says what will run', text.includes('Run a shell command') && text.includes('npm test'))
}
await page.click('[data-testid="chat-approval"] .btn[data-primary]')
check('answering lets the turn finish', await waitFor(() => !document.querySelector('[data-testid="chat-approval"]') && [...document.querySelectorAll('[data-testid="chat-message-assistant"]')].some((e) => e.textContent.includes('The command passed.'))))
await send('run them again')
check('"always for this chat" means the next call does not ask', await waitFor(() => [...document.querySelectorAll('[data-testid="chat-message-user"]')].length >= 2 && !document.querySelector('[data-testid="chat-approval"]'), null, 15000))

// ---------- no model ran, and nothing reached the person's own CLI ----------
check('the fake CLI was never asked to run a model', calls(state).every((c) => !c.forbidden), JSON.stringify(calls(state).slice(0, 3)))
check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '))
await quit()

const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed')
if (failed.length) {
  console.log('failed: ' + failed.map((f) => f.name).join(', '))
  process.exit(1)
}

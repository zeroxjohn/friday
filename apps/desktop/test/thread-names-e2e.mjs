// Thread names (FRID-111) in the real app, on the replay harness with its fake namer (FRIDAY_AGENT_FAKE=cards,
// FRIDAY_AGENT_FAKE_NAMER=1, src/main/agents/fake.ts fakeName): it never runs a model. A thread is named after its first
// reply through the agent host's one-shot call, keeps its name on a follow-up on the same subject, is renamed when the
// subject moves, and the agent card's row for the thread shows the name; the name survives a relaunch.
// node test/thread-names-e2e.mjs [shots-dir]
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const out = process.argv[2] || join(homedir(), '.capy/work/thread-names-e2e')
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-thread-names-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const errors = []
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'cards', FRIDAY_AGENT_FAKE_NAMER: '1' }
delete env.FRIDAY_ENABLE_CODEX

let app, page
async function launch() {
  app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  app.process().stdout.on('data', (d) => { const s = String(d); if (/naming/.test(s)) process.stdout.write('[main] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
}
await launch()
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 150) => page.waitForTimeout(ms)
const menu = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)

await menu('new'); await settle(400)
const boardId = await ed(() => window.__fridayBoards.activeId())
/** A turn through the service (the ask box is answer-cards-e2e's), then the namer's call after it. */
const send = (text, cardId) => app.evaluate(async (_e, a) => {
  const agent = globalThis.__fridayAgent()
  const sent = await agent.send({ boardId: a.boardId, text: a.text, ...(a.cardId ? { cardId: a.cardId } : {}) })
  for (let i = 0; i < 400; i++) {
    const s = agent.open(a.boardId)
    if (s.session && s.session.status === 'idle' && !s.runs.some((r) => r.status === 'running')) break
    await new Promise((r) => setTimeout(r, 50))
  }
  return sent.cardId
}, { boardId, text, cardId })
const nameOf = (cardId) => ed(async (a) => (await window.fridayDesktop.coordinator.open(a.boardId)).cards.find((c) => c.id === a.cardId)?.name ?? null, { boardId, cardId })
const waitName = async (cardId, want) => { for (let i = 0; i < 60; i++) { if ((await nameOf(cardId)) === want) return want; await settle(100) } return nameOf(cardId) }
const rowTitles = () => ed(() => [...document.querySelectorAll('.agent-card .ac-agent[data-kind="turn"] .ac-agent-title')].map((t) => t.textContent))

const card = await send('why does it retry 3 times?')
check('the first reply names the thread', (await waitName(card, 'Fake why does it')) === 'Fake why does it')
await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card .ac-agent'); await settle(500)
check("the agent card's row for the thread shows its name", (await rowTitles()).join(' | ') === 'Fake why does it', JSON.stringify(await rowTitles()))

await send('would 5 be safer?', card); await settle(600)
check('a follow-up on the same subject keeps the name', (await nameOf(card)) === 'Fake why does it')
check('the thread row keeps the name, and the reply under it keeps its question', (await rowTitles()).join(' | ') === 'Fake why does it | would 5 be safer?', JSON.stringify(await rowTitles()))

await send('new topic: dead-letter queue', card)
check('a follow-up that moves the subject renames the thread', (await waitName(card, 'Fake deadletter queue')) === 'Fake deadletter queue')
await settle(300)
check('the thread row takes the new name', (await rowTitles())[0] === 'Fake deadletter queue', JSON.stringify(await rowTitles()))
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'thread-names-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))

await ed(() => window.__fridayBoards.flush())
await app.close()
await launch()
check('the name survives a relaunch', (await nameOf(card)) === 'Fake deadletter queue')

await app.close()
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (errors.length ? '; page errors: ' + errors.join(' | ') : ''))
process.exit(failed.length || errors.length ? 1 : 0)

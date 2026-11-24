// One real Claude turn on the cheapest model, as a manual smoke check (FRID-22). This is the only test that spends
// tokens: one Haiku turn, a tiny prompt that calls board_read and board_add_note. Not part of pnpm e2e.
// node test/real-claude-smoke.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const out = process.argv[2] || '/tmp/friday-real-claude'
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-real-'))
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main] ' + s) })
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center() })
await page.waitForFunction(() => window.__fridayBoards?.ready())
const boardId = await page.evaluate(() => window.__fridayBoards.activeId())

await page.click('.chat-toggle')
await page.waitForSelector('.chat', { state: 'visible' })
await page.click('.chat-actions [aria-label="Chat settings"]')
await page.selectOption('.chat-field select >> nth=1', 'haiku')
await page.waitForTimeout(400)
const sessionId = await page.evaluate(async (id) => (await window.fridayDesktop.coordinator.open(id)).session?.id ?? null, boardId)
console.log('session', sessionId)

await page.fill('[data-testid="chat-input"]', 'Call board_read once, then board_add_note with the text "Claude was here" at any point. Then reply in one sentence.')
const t0 = Date.now()
await page.click('[data-testid="chat-send"]')
const done = await page.waitForFunction(
  () => [...document.querySelectorAll('[data-testid="chat-message-assistant"]')].some((e) => e.textContent.trim().length > 10) && !document.querySelector('.chat-working'),
  null, { timeout: 180000 },
).then(() => true).catch(() => false)
console.log('turn finished:', done, 'in', Math.round((Date.now() - t0) / 1000) + 's')
await page.screenshot({ path: join(out, 'real-claude-turn.png'), fullPage: false })
const text = await page.locator('.chat').innerText()
await writeFile(join(out, 'real-claude-chat.txt'), text)

const db = new DatabaseSync(join(profile, 'friday.db'))
const run = db.prepare("SELECT status, result, base_rev, end_rev FROM runs ORDER BY rowid DESC LIMIT 1").get()
const tools = db.prepare('SELECT name, status, scene_rev FROM tool_calls ORDER BY rowid').all()
const notes = db.prepare("SELECT data FROM elements WHERE deleted = 0 AND data LIKE '%Claude was here%'").all()
const resume = db.prepare("SELECT provider_resume FROM sessions WHERE id = ?").get(sessionId)
console.log('run:', JSON.stringify(run))
console.log('tools:', JSON.stringify(tools))
console.log('note drawn on the board:', notes.length)
console.log('resume:', resume?.provider_resume?.slice(0, 120))
db.close()
await app.evaluate(({ app }) => app.quit())

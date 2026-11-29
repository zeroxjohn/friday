// Real Claude turns on the cheapest model, as a manual smoke check (FRID-22). This is the only test that spends tokens:
// two Haiku turns with tiny prompts. Not part of bun run e2e. It needs the person's own claude binary, signed in.
//   1. friday's own session: CoordinatorService.send, so the Agent SDK in the agent host calls board_read and
//      board_add_note through the friday-board MCP server, with the session header.
//   2. an outside agent: claude -p with the stdio shim (dist/board-mcp.mjs), as docs/board-mcp.md tells a person to
//      connect Claude Code, calls board_read on the board open in friday.
// Run after a build: node test/real-claude-smoke.mjs <out-dir> (CLAUDE_BIN names the claude binary when it is not on PATH)
import { _electron as electron } from 'playwright-core'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const run = promisify(execFile)
const out = process.argv[2] || '/tmp/friday-real-claude'
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-real-'))
const shim = resolve('dist/board-mcp.mjs')
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main] ' + s) })
const page = await app.firstWindow()
await page.waitForFunction(() => window.__fridayBoards?.ready())
const boardId = await page.evaluate(() => window.__fridayBoards.activeId())
for (let i = 0; i < 100 && !existsSync(join(profile, 'board-mcp.json')); i++) await page.waitForTimeout(100)
console.log('board', boardId, 'discovery file:', existsSync(join(profile, 'board-mcp.json')))

// 1. friday's own session
const t0 = Date.now()
const snap = await app.evaluate(async (_e, a) => {
  const agent = globalThis.__fridayAgent()
  agent.configure({ boardId: a.boardId, model: 'haiku' })
  await agent.send({ boardId: a.boardId, text: 'Call board_read once, then board_add_note with the text "Claude was here" at any point. Then reply in one sentence.' })
  for (let i = 0; i < 1800; i++) {
    const s = agent.open(a.boardId)
    if (s.session && (s.session.status === 'idle' || s.session.status === 'error')) return s
    await new Promise((r) => setTimeout(r, 100))
  }
  return agent.open(a.boardId)
}, { boardId })
console.log('session turn:', snap.session?.status, 'in', Math.round((Date.now() - t0) / 1000) + 's')
console.log('tools:', JSON.stringify(snap.toolCalls.map((t) => [t.name, t.label, t.status])))
console.log('usage:', JSON.stringify(snap.runs.at(-1)?.usage ?? null))
console.log('answer:', snap.messages.filter((m) => m.role === 'assistant').map((m) => m.text).join(' ').slice(0, 200))
const onCanvas = await page.evaluate(() => window.__friday.scene.elements.some((x) => String(x.text ?? '').includes('Claude was here')))
console.log('note on the canvas:', onCanvas)
await page.screenshot({ path: join(out, 'real-claude-session.png') })

// 2. an outside agent through the stdio shim
const config = JSON.stringify({ mcpServers: { 'friday-board': { command: process.execPath, args: [shim, '--user-data', profile] } } })
const t1 = Date.now()
const call = run(process.env.CLAUDE_BIN ?? 'claude', ['-p', '--model', 'haiku', '--output-format', 'json', '--strict-mcp-config', '--mcp-config', config, '--allowedTools', 'mcp__friday-board', '--',
  'Call the board_read tool of the friday-board server once. Reply with only the rev number it returned.'], { cwd: profile, timeout: 180000 })
call.child.stdin.end()
const outside = await call.catch((e) => ({ stdout: e.stdout ?? '', stderr: String(e) }))
const result = (() => { try { return JSON.parse(outside.stdout) } catch { return { raw: outside.stdout, err: outside.stderr } } })()
console.log('outside agent:', Math.round((Date.now() - t1) / 1000) + 's', JSON.stringify({ result: result.result, cost: result.total_cost_usd, usage: result.usage, err: result.err }))

const db = new DatabaseSync(join(profile, 'friday.db'))
const rows = db.prepare('SELECT name, status, scene_rev FROM tool_calls ORDER BY rowid').all()
const notes = db.prepare("SELECT count(*) AS n FROM elements WHERE deleted = 0 AND data LIKE '%Claude was here%'").get()
const rev = db.prepare('SELECT rev FROM boards WHERE id = ?').get(boardId)
console.log('db tool_calls:', JSON.stringify(rows), 'notes:', notes.n, 'board rev:', rev?.rev)
await writeFile(join(out, 'real-claude.json'), JSON.stringify({ snap, outside: result, rows, rev }, null, 2))
db.close()
await app.evaluate(({ app }) => app.quit())

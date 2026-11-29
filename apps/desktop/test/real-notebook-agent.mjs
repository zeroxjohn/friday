// One real agent turn that should end in a runnable notebook: "show me gradient descent in numpy" (captain drive
// handoffs/notebook-spec.md §1, step 5). Manual and not in bun run e2e: it spends tokens on the person's own claude login and
// needs uv. Run after a build: node test/real-notebook-agent.mjs <out-dir> [model]
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-real-notebook'
const model = process.argv[3] || 'haiku'
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-real-nb-'))
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main] ' + s) })
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1440, 900); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
await page.evaluate(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await page.evaluate(() => window.__fridayBoards.flush())
const boardId = await page.evaluate(() => window.__fridayBoards.activeId())
const t0 = Date.now()
const snap = await app.evaluate(async (_e, a) => {
  const agent = globalThis.__fridayAgent()
  agent.configure({ boardId: a.boardId, model: a.model })
  await agent.send({ boardId: a.boardId, text: 'show me gradient descent in numpy' })
  for (let i = 0; i < 4800; i++) {
    const s = agent.open(a.boardId)
    if (s.session && (s.session.status === 'idle' || s.session.status === 'error')) return JSON.parse(JSON.stringify(s))
    await new Promise((r) => setTimeout(r, 100))
  }
  return JSON.parse(JSON.stringify(agent.open(a.boardId)))
}, { boardId, model })
console.log('turn:', snap.session?.status, 'in', Math.round((Date.now() - t0) / 1000) + 's')
console.log('tools:', JSON.stringify((snap.toolCalls ?? snap.tools ?? []).map((t) => [t.name ?? t.tool, t.status, t.title].filter(Boolean))))
console.log('usage:', JSON.stringify(snap.session?.usage ?? snap.usage ?? null))
const last = (snap.messages ?? []).filter((m) => m.role === 'assistant').at(-1)
console.log('reply:', String(last?.text ?? '').slice(0, 400))
await page.waitForTimeout(1500)
const nbs = await page.evaluate(() => window.__friday.scene.elements.filter((e) => e.type === 'notebook').map((e) => ({ id: e.id, path: e.path, title: e.title })))
console.log('notebooks on the board:', JSON.stringify(nbs))
for (const n of nbs) {
  const ipynb = JSON.parse(await readFile(n.path, 'utf8'))
  const code = ipynb.cells.filter((c) => c.cell_type === 'code')
  console.log(n.title + ':', ipynb.cells.length, 'cells,', code.length, 'code,', code.filter((c) => c.execution_count).length, 'run,', code.reduce((k, c) => k + c.outputs.filter((o) => o.output_type === 'error').length, 0), 'errors,', code.reduce((k, c) => k + c.outputs.filter((o) => o.data?.['image/png']).length, 0), 'plots')
}
if (nbs.length) {
  await page.evaluate((id) => { const f = window.__friday; f.select?.([id]); f.zoomToFit?.() }, nbs[0].id)
  await page.waitForTimeout(800)
  for (const t of ['light', 'dark']) { await page.evaluate((t) => window.__friday.setTheme(t), t); await page.waitForTimeout(500); await page.screenshot({ path: out + '/agent-' + t + '.png' }) }
}
await app.close()
process.exit(nbs.length ? 0 : 1)

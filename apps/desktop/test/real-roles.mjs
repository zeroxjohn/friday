// Two real turns on the model roles, in the real app with the person's own signed-in claude: John's 4-node fully
// connected graph, and the "Foundations" explainer (six concepts, each with a small picture). The coordinator (Opus,
// low) should hand both to draw: the planner (Opus, medium, fast), the drawer (Sonnet) and, when the layout check
// finds problems, the fixer (Haiku, at most 2 rounds). Manual, like real-self-check.mjs: it spends tokens, so it is not
// part of bun run e2e.
// Writes, per turn: <name>-light.png and <name>-dark.png (the board at fit zoom), <name>-card-light.png and
// <name>-card-dark.png (the agent card with its steps), and real-roles.json (per role: model, effort, fast, time, cost;
// the layout-check counts; the answer). Also settings-models-light.png and -dark.png.
// Run after a build: node test/real-roles.mjs <out-dir> [k4|foundations|gradient]
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-roles'
const only = process.argv[3]
const TURNS = [
  { name: 'k4', prompt: 'draw a 4-node fully connected graph' },
  { name: 'foundations', prompt: 'Explain the foundations under a language model: one "Foundations" section with six concepts (token, embedding, neural network layer, dot product, softmax, training), each with a small picture of the thing itself.' },
  { name: 'gradient', prompt: 'explain gradient descent with an interactive graph' },
].filter((t) => !only || t.name === only)

await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-roles-'))
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main] ' + s) })
const page = await app.firstWindow()
await page.setViewportSize({ width: 1440, height: 960 })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const theme = async (t) => { await page.evaluate((t) => window.__friday.setTheme(t), t); await page.waitForTimeout(400) }

async function newBoard() {
  const before = await page.evaluate(() => window.__fridayBoards.activeId())
  await page.click('.sidebar [aria-label="New board"]')
  await page.locator('[role=menu] button, [role=menuitem]').filter({ hasText: /^New board/ }).first().click()
  await page.waitForFunction((b) => window.__fridayBoards.activeId() !== b && window.__friday.scene.elements.length === 0, before)
  return page.evaluate(() => window.__fridayBoards.activeId())
}

// Settings → Models, as John sees it
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'))
await page.waitForSelector('.prov-roles .prov-role', { timeout: 10000 })
for (const t of ['light', 'dark']) { await theme(t); await page.locator('.dialog.providers').screenshot({ path: join(out, 'settings-models-' + t + '.png') }) }
await theme('light')
await page.keyboard.press('Escape')

const results = []
for (const turn of TURNS) {
  const boardId = await newBoard()
  const t0 = Date.now()
  const snap = await app.evaluate(async (_e, a) => {
    const agent = globalThis.__fridayAgent()
    await agent.send({ boardId: a.boardId, text: a.prompt })
    for (let i = 0; i < 12000; i++) {
      const s = agent.open(a.boardId)
      if (s.session && (s.session.status === 'idle' || s.session.status === 'error') && !s.runs.some((r) => r.status === 'running')) return s
      await new Promise((r) => setTimeout(r, 100))
    }
    return agent.open(a.boardId)
  }, { boardId, prompt: turn.prompt })
  const seconds = Math.round((Date.now() - t0) / 1000)
  const roles = snap.runs.map((r) => ({
    role: r.role, kind: r.kind, title: r.title, status: r.status, model: r.model, effort: r.effort, fast: r.fast,
    seconds: r.startedAt && r.endedAt ? Math.round((r.endedAt - r.startedAt) / 100) / 10 : null,
    costUsd: r.usage?.costUsd ?? null, tokens: r.usage ? { in: r.usage.inputTokens, out: r.usage.outputTokens, cacheRead: r.usage.cacheReadTokens, cacheWrite: r.usage.cacheWriteTokens } : null, error: r.error,
  }))
  const drawCall = snap.toolCalls.find((t) => t.name.endsWith('__draw'))
  let draw = null
  try { draw = drawCall ? JSON.parse(drawCall.output) : null } catch { draw = drawCall?.output ?? null }
  const calls = snap.toolCalls.map((t) => ({ run: snap.runs.find((r) => r.id === t.runId)?.role ?? null, name: t.name.replace(/^mcp__friday-board__/, ''), status: t.status }))
  await page.waitForTimeout(500)
  for (const t of ['light', 'dark']) {
    await theme(t)
    await page.keyboard.press('Shift+1')
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(out, turn.name + '-' + t + '.png') })
  }
  await theme('light')
  // the agent card, with every step's row
  await page.keyboard.press('Meta+j')
  await page.waitForSelector('.agent-card .ac-agent', { timeout: 5000 }).catch(() => {})
  for (const t of ['light', 'dark']) {
    await theme(t)
    const card = page.locator('.agent-card')
    if (await card.count()) await card.screenshot({ path: join(out, turn.name + '-card-' + t + '.png') })
  }
  const rows = await page.evaluate(() => [...document.querySelectorAll('.agent-card .ac-agent-title')].map((e) => e.textContent))
  await theme('light')
  await page.keyboard.press('Meta+j')
  const embeds = await page.evaluate(() => window.__friday.scene.elements.filter((e) => e.type === 'graph' || e.type === 'matrix').map((e) => ({ type: e.type, title: e.spec?.title ?? null })))
  const result = {
    name: turn.name, prompt: turn.prompt, status: snap.session?.status, seconds, roles, draw, calls, cardRows: rows, embeds,
    totalCostUsd: Math.round(roles.reduce((s, r) => s + (r.costUsd ?? 0), 0) * 10000) / 10000,
    answer: snap.messages.filter((m) => m.role === 'assistant').map((m) => m.text).join('\n'),
    errors: snap.messages.filter((m) => m.role === 'system').map((m) => m.text),
  }
  console.log(JSON.stringify(result, null, 2))
  results.push(result)
}
await writeFile(join(out, 'real-roles.json'), JSON.stringify(results, null, 2))
await app.evaluate(({ app }) => app.quit())

// The coordinator checks its own drawing (layout check + board_snapshot), with a real Claude turn on the cheapest model.
// Manual, like real-claude-smoke.mjs: it spends tokens, so it is not part of bun run e2e. It needs the person's own
// claude binary, signed in.
//   1. John's case without a model: four circles w1–w4, every pair joined centre to centre, through board_apply_patch.
//      Writes after-john.png (the canvas) and after-john-snapshot.png (what board_snapshot returns).
//   2. One Haiku turn on an empty board: "draw a small fully connected graph". Records every board tool call with its
//      layout result, whether the model looked (board_snapshot) and fixed (a second patch), the final layout check and
//      the cost. Writes haiku-canvas.png, haiku-snapshot.png and real-self-check.json.
// Run after a build: node test/real-self-check.mjs <out-dir> [prompt]
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-self-check'
/** argv[3]: another prompt, e.g. one that asks for a crowded layout so the fix loop runs. */
const prompt = process.argv[3] || 'Draw a small fully connected graph on the board: four circles labelled A, B, C and D, and an arrow between every pair.'
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-self-check-'))
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main] ' + s) })
const page = await app.firstWindow()
await page.setViewportSize({ width: 1280, height: 900 })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())

/** A new empty board, opened: the sidebar's New board menu. */
async function newBoard() {
  const before = await page.evaluate(() => window.__fridayBoards.activeId())
  await page.click('.sidebar [aria-label="New board"]')
  await page.locator('[role=menu] button, [role=menuitem]').filter({ hasText: /^New board/ }).first().click()
  await page.waitForFunction((b) => window.__fridayBoards.activeId() !== b && window.__friday.scene.elements.length === 0, before)
  return page.evaluate(() => window.__fridayBoards.activeId())
}

const tool = (boardId, name, args) => app.evaluate(async (_e, a) => globalThis.__fridayAgent().runOutsideTool(a.boardId, a.name, a.args), { boardId, name, args })
const savePng = (file, b64) => writeFile(join(out, file), Buffer.from(b64, 'base64'))
const fit = async (file) => {
  await page.keyboard.press('Shift+1')
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(out, file) })
}

// 1. John's case
const john = await newBoard()
const R = 130, at = { w1: [0, 0], w2: [620, 0], w3: [0, 620], w4: [620, 620] }
const c = (id) => [at[id][0] + R, at[id][1] + R]
const bind = (elementId) => ({ elementId, fixedPoint: [0.5, 0.5], mode: 'orbit' })
const pairs = [['w1', 'w2'], ['w1', 'w3'], ['w1', 'w4'], ['w2', 'w3'], ['w2', 'w4'], ['w3', 'w4']]
const put = [
  ...Object.keys(at).flatMap((id) => [
    { id, type: 'ellipse', x: at[id][0], y: at[id][1], width: 2 * R, height: 2 * R, backgroundColor: '#a5d8ff' },
    { id: id + 't', type: 'text', text: id, containerId: id, fontSize: 36 },
  ]),
  ...pairs.map(([a, b]) => ({ id: a + b, type: 'arrow', x: c(a)[0], y: c(a)[1], points: [[0, 0], [c(b)[0] - c(a)[0], c(b)[1] - c(a)[1]]], startBinding: bind(a), endBinding: bind(b) })),
]
const read = JSON.parse((await tool(john, 'board_read', {})).text)
const patched = await tool(john, 'board_apply_patch', { baseRev: read.rev, put, summary: 'w1–w4' })
console.log('john patch layout:', JSON.stringify(JSON.parse(patched.text).layout))
await page.waitForTimeout(300)
await fit('after-john.png')
const johnShot = await tool(john, 'board_snapshot', { ids: Object.keys(at) })
console.log('john snapshot:', johnShot.text, johnShot.images?.[0]?.data.length, 'base64 chars')
if (johnShot.images?.[0]) await savePng('after-john-snapshot.png', johnShot.images[0].data)

// 2. a real Haiku turn on a new board
const boardId = await newBoard()
const t0 = Date.now()
const snap = await app.evaluate(async (_e, a) => {
  const agent = globalThis.__fridayAgent()
  agent.configure({ boardId: a.boardId, model: 'haiku' })
  await agent.send({ boardId: a.boardId, text: a.prompt })
  for (let i = 0; i < 3000; i++) {
    const s = agent.open(a.boardId)
    if (s.session && (s.session.status === 'idle' || s.session.status === 'error')) return s
    await new Promise((r) => setTimeout(r, 100))
  }
  return agent.open(a.boardId)
}, { boardId, prompt })
const calls = snap.toolCalls.map((t) => {
  let layout = null
  try { layout = JSON.parse(t.output).layout ?? null } catch { /* not a patch */ }
  return { name: t.name, status: t.status, ...(layout ? { layout } : {}), ...(t.name.includes('snapshot') ? { output: t.output } : {}) }
})
const patches = calls.filter((t) => t.name.includes('apply_patch'))
const looked = calls.some((t) => t.name.includes('board_snapshot'))
const ids = await page.evaluate(() => window.__friday.scene.elements.filter((e) => e.type !== 'text' && e.type !== 'arrow').map((e) => e.id))
await page.waitForTimeout(300)
await fit('haiku-canvas.png')
const shot = await tool(boardId, 'board_snapshot', ids.length ? { ids } : {})
if (shot.images?.[0]) await savePng('haiku-snapshot.png', shot.images[0].data)
const usage = snap.runs.at(-1)?.usage ?? null
const summary = {
  status: snap.session?.status, seconds: Math.round((Date.now() - t0) / 1000), calls, patches: patches.length, looked,
  firstLayout: patches[0]?.layout ?? null, lastLayout: patches.at(-1)?.layout ?? null, usage,
  answer: snap.messages.filter((m) => m.role === 'assistant').map((m) => m.text).join('\n'), snapshot: shot.text,
}
console.log(JSON.stringify(summary, null, 2))
await writeFile(join(out, 'real-self-check.json'), JSON.stringify({ summary, snap }, null, 2))
await app.evaluate(({ app }) => app.quit())

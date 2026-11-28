// The Threads card (⌘J) in the real app, on the replay harness (FRIDAY_AGENT_FAKE=cards): it never runs a model. With
// many threads the card grows to 70% of the window and only the list scrolls; a thread with more than 3 replies starts
// folded with its count, folds and unfolds by click and by ← →, and keeps the fold when the card reopens; Delete asks in
// the row (Esc keeps it), then removes the thread's answer card and its turns from the board and from friday.db.
// node test/thread-sidebar-e2e.mjs [shots-dir]
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const out = process.argv[2] || join(homedir(), '.capy/work/thread-sidebar-e2e')
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-thread-sidebar-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const errors = []
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'cards' }
delete env.FRIDAY_ENABLE_CODEX

const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 150) => page.waitForTimeout(ms)
const menu = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)

await menu('new'); await settle(400)
const boardId = await ed(() => window.__fridayBoards.activeId())
/** A turn through the service, waited out (answer-cards-e2e drives the ask box itself). */
const send = (text, cardId) => app.evaluate(async (_e, a) => {
  const agent = globalThis.__fridayAgent()
  const sent = await agent.send({ boardId: a.boardId, text: a.text, ...(a.cardId ? { cardId: a.cardId } : {}) })
  for (let i = 0; i < 400; i++) {
    const s = agent.open(a.boardId)
    if (s.session && s.session.status === 'idle' && !s.runs.some((r) => r.status === 'running' || r.status === 'queued')) break
    await new Promise((r) => setTimeout(r, 50))
  }
  return sent.cardId
}, { boardId, text, cardId })
const stored = () => ed(async (id) => { const s = await window.fridayDesktop.coordinator.open(id); return { cards: s.cards.map((c) => c.id), runs: s.runs.map((r) => ({ id: r.id, cardId: r.cardId })), messages: s.messages.length } }, boardId)

// 20 threads, the oldest with 4 replies (folds by default) and the next with 1 (stays open)
const big = await send('why does it retry 3 times?')
for (const q of ['would 5 be safer?', 'what about backoff?', 'and jitter?', 'where is the DLQ?']) await send(q, big)
const small = await send('what does the consumer do?')
await send('and on failure?', small)
for (let i = 1; i <= 18; i++) await send('question number ' + i)

await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card .ac-agent'); await settle(600)
const box = (sel) => ed((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom } : null }, sel)
const card = await box('.agent-card')
const vh = await ed(() => innerHeight)
check('with many threads the card grows to about 70% of the window and no further', card && card.h > 0.68 * vh && card.h <= 0.7 * vh + 1, JSON.stringify({ h: card?.h, vh }))
const list = await ed(() => { const l = document.querySelector('.agent-card .ac-agents'); return { scroll: l.scrollHeight, client: l.clientHeight, overflow: getComputedStyle(l).overflowY } })
check('only the threads list scrolls', list.scroll > list.client && list.overflow === 'auto', JSON.stringify(list))
await ed(() => { document.querySelector('.agent-card .ac-agents').scrollTop = 1e6 })
await settle(200)
const head = await box('.agent-card .ac-where'), lastRow = await ed(() => { const rows = document.querySelectorAll('.agent-card .ac-agents > li'); return rows[rows.length - 1].getBoundingClientRect().bottom })
const head2 = await box('.agent-card .ac-where')
check('the header stays put while the list scrolls, and the last thread ends inside the card', head.y === head2.y && lastRow <= card.bottom + 0.5, JSON.stringify({ head: head.y, head2: head2.y, lastRow, bottom: card.bottom }))
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'tall-scrolled-' + t + '.png') }) }
await ed(() => { document.querySelector('.agent-card .ac-agents').scrollTop = 0 }); await settle(200)

// ---------- folding ----------
const thread = (id) => '.agent-card .ac-thread:has(> .ac-agent[data-id="' + id + '"])'
const runs0 = (await stored()).runs
const bigMain = runs0.find((r) => r.cardId === big).id, smallMain = runs0.filter((r) => r.cardId === small).map((r) => r.id)[0]
const foldState = (id) => ed((sel) => { const t = document.querySelector(sel); const f = t?.querySelector('.ac-replies-fold'); return t ? { folded: t.hasAttribute('data-folded'), n: t.querySelector('.ac-replies-n')?.textContent ?? null, h: f ? Math.round(f.getBoundingClientRect().height) : null, expanded: t.querySelector('.ac-fold')?.getAttribute('aria-expanded') } : null }, thread(id))
let f = await foldState(bigMain)
check('a thread with 4 replies starts folded, showing its reply count', f?.folded && f.n === '4' && f.h === 0 && f.expanded === 'false', JSON.stringify(f))
f = await foldState(smallMain)
check('a thread with 1 recent reply starts open', f && !f.folded && f.n === null && f.h > 0 && f.expanded === 'true', JSON.stringify(f))
await page.click(thread(bigMain) + ' .ac-fold'); await settle(400)
f = await foldState(bigMain)
check('a click on the chevron unfolds it', f && !f.folded && f.h > 100 && f.expanded === 'true', JSON.stringify(f))
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'unfolded-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))
await page.focus(thread(smallMain) + ' > .ac-agent'); await page.keyboard.press('ArrowLeft'); await settle(400)
f = await foldState(smallMain)
check('← on a thread row folds it', f?.folded && f.n === '1' && f.h === 0, JSON.stringify(f))
await page.keyboard.press('ArrowRight'); await settle(400)
check('→ unfolds it again', !(await foldState(smallMain)).folded)
await page.keyboard.press('ArrowLeft'); await settle(300)
await page.keyboard.press(M + '+KeyJ'); await settle(600)
await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card .ac-agent'); await settle(600)
const kept = [await foldState(bigMain), await foldState(smallMain)]
check('each thread keeps its fold when the card opens again', !kept[0].folded && kept[1].folded, JSON.stringify(kept))
await ed(() => { document.querySelector('.agent-card .ac-agents').scrollTop = 1e6 })
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'folded-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))

// ---------- delete ----------
const before = await stored()
const smallRuns = before.runs.filter((r) => r.cardId === small).map((r) => r.id)
const row = thread(smallMain) + ' > .ac-agent'
await page.hover(row); await settle(400)
await page.click(row + ' .ac-delete'); await settle(200)
const ask = await ed(() => { const c = document.querySelector('.agent-card .ac-confirm'); return c ? { text: c.querySelector('.ac-confirm-text').textContent, focus: document.activeElement?.textContent } : null })
check('Delete asks in the row first, with Cancel focused', ask?.text === 'Delete it and 1 reply?' && ask.focus === 'Cancel', JSON.stringify(ask))
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'confirm-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))
await page.keyboard.press('Escape'); await settle(200)
check('Esc keeps the thread', !(await ed(() => !!document.querySelector('.agent-card .ac-confirm'))) && (await stored()).cards.includes(small))
await page.hover(row); await settle(400)
await page.click(row + ' .ac-delete'); await settle(200)
await page.click('.agent-card .ac-delete-confirm'); await settle(600)
const after = await stored()
check('Delete removes the thread from friday.db: its card and every turn on it', !after.cards.includes(small) && !after.runs.some((r) => smallRuns.includes(r.id)) && after.cards.length === before.cards.length - 1, JSON.stringify({ before: before.cards.length, after: after.cards.length }))
check('the other threads stay', after.cards.includes(big) && after.runs.length === before.runs.length - smallRuns.length)
const ui = await ed((a) => ({ row: !!document.querySelector('.agent-card .ac-agent[data-id="' + a.id + '"]'), card: !!document.querySelector('.acard[data-card="' + a.card + '"]'), count: document.querySelector('.agent-card .ac-count')?.textContent }), { id: smallMain, card: small })
check('its row and its answer card leave the board', !ui.row && !ui.card && ui.count === String(after.cards.length), JSON.stringify(ui))
check('focus moves to the next thread', await ed(() => document.activeElement?.classList.contains('ac-agent')))

await app.close()
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (errors.length ? '; page errors: ' + errors.join(' | ') : ''))
process.exit(failed.length || errors.length ? 1 : 0)

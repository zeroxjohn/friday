// The Threads card (⌘J) in the real app, on the replay harness (FRIDAY_AGENT_FAKE=cards): it never runs a model. With
// many threads the card grows to 70% of the window and only the list scrolls; a thread with more than 3 replies starts
// folded with its count, folds and unfolds by click and by ← →, and keeps the fold when the card reopens. The threads hang
// on a rail that jogs in 45° beside replies and follows a fold while it animates; the picked row's stretch of the rail is
// blue and slides to the next pick (it jumps with reduced motion). The list never scrolls sideways: a long title ends in
// "…", the time is always last, and Hide and Delete come in before it. Delete asks in the row (Esc keeps it), then
// removes the thread's answer card and its turns from the board and from friday.db.
// The card resizes by its bottom edge (drag, ↑ ↓) between the height it had before #72 and 70% of the window, and keeps the height,
// with one thread (a list shorter than the card's room) and with many. The drags are real mouse input through CDP.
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

const box = (sel) => ed((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom } : null }, sel)
const sizes = () => ed(() => { const c = document.querySelector('.agent-card'), l = c.querySelector('.ac-agents'); return { card: c.getBoundingClientRect().height, list: l.getBoundingClientRect().height } })
/** A real mouse drag of the bottom edge: Input.dispatchMouseEvent through CDP, so hit testing, pointer capture and the cursor are the app's own. */
const dragEdge = async (dy) => { const g = await box('.agent-card .ac-resize'), x = g.x + g.w / 2, y = g.y + g.h / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + dy / 2, { steps: 4 }); await page.mouse.move(x, y + dy, { steps: 4 }); await page.mouse.up(); await settle(200) }

// 20 threads, the oldest with 4 replies (folds by default) and the next with 1 (stays open)
const big = await send('why does it retry 3 times?')
for (const q of ['would 5 be safer?', 'what about backoff?', 'and jitter?', 'where is the DLQ?']) await send(q, big)

// ---------- resizing with one thread: its list is shorter than the room the card gives it ----------
await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card .ac-resize'); await settle(600)
const vh1 = await ed(() => innerHeight), one0 = await sizes(), oneMin = one0.card - one0.list + 232
await dragEdge(3000)
const one1 = await sizes()
check('one thread: a drag far down makes the card 70% of the window', Math.abs(one1.card - Math.floor(0.7 * vh1)) < 1.5, JSON.stringify({ before: one0.card, after: one1.card, vh: vh1 }))
await dragEdge(-100)
const one2 = await sizes()
check('one thread: dragging the edge up by 100px makes the card 100px shorter', Math.abs(one2.card - (one1.card - 100)) < 1.5, JSON.stringify({ before: one1.card, after: one2.card }))
await dragEdge(-2000)
const one3 = await sizes()
check('one thread: it stops at the height before #72, the chrome plus a 232px list', Math.abs(one3.card - oneMin) < 1.5, JSON.stringify({ card: one3.card, oneMin }))
await dragEdge(60)
const one4 = await sizes()
check('one thread: dragging down by 60px makes it 60px taller', Math.abs(one4.card - (one3.card + 60)) < 1.5, JSON.stringify({ before: one3.card, after: one4.card }))
await page.mouse.move(10, 10)
await page.keyboard.press(M + '+KeyJ'); await settle(600)
await ed(() => localStorage.removeItem('friday.agentCard.height'))
const small = await send('what does the consumer do?')
await send('and on failure, does the consumer commit its offset before or after the handler throws and the retry kicks in?', small)
for (let i = 1; i <= 18; i++) await send('question number ' + i)
const long = await send('Why does the minimap lag behind the canvas when I zoom past 400% on a board with two hundred cards and three embeds?')

await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card .ac-agent'); await settle(600)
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

// ---------- resizing: the bottom edge ----------
const grip = await box('.agent-card .ac-resize')
check('the bottom edge is a thin handle with a resize cursor', grip && grip.h <= 10 && Math.abs(grip.bottom - card.bottom) < 1 && (await ed(() => getComputedStyle(document.querySelector('.agent-card .ac-resize')).cursor)) === 'ns-resize', JSON.stringify(grip))
const s0 = await sizes(), minH = s0.card - s0.list + 232
await dragEdge(-120)
const s1 = await sizes()
check('dragging the edge up by 120px makes the card 120px shorter', Math.abs(s1.card - (s0.card - 120)) < 1.5, JSON.stringify({ before: s0.card, after: s1.card }))
await dragEdge(-2000)
const s2 = await sizes()
check('it stops at the height before #72: the chrome plus a 232px list', Math.abs(s2.card - minH) < 1.5 && Math.abs(s2.list - 232) < 1.5, JSON.stringify({ card: s2.card, minH, list: s2.list }))
check('the list still scrolls at the minimum, and the header stays put', (await ed(() => { const l = document.querySelector('.agent-card .ac-agents'); return l.scrollHeight > l.clientHeight })) && (await box('.agent-card .ac-where')).y === head.y)
check('the height is kept for the next launch', (await ed(() => localStorage.getItem('friday.agentCard.height'))) === String(Math.round(s2.card)), await ed(() => localStorage.getItem('friday.agentCard.height')))
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'resize-min-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))
await page.keyboard.press(M + '+KeyJ'); await settle(600)
await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card .ac-agent'); await settle(600)
const s3 = await sizes()
check('a card opened again has the kept height', Math.abs(s3.card - s2.card) < 1.5, JSON.stringify(s3))
await page.focus('.agent-card .ac-resize'); await page.keyboard.press('ArrowDown'); await settle(100)
const s4 = await sizes()
check('↓ on the handle makes it 16px taller', Math.abs(s4.card - s3.card - 16) < 1.5, JSON.stringify({ s3: s3.card, s4: s4.card }))
await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); await settle(100)
check('↑ on the handle shortens it, and never below the minimum', Math.abs((await sizes()).card - minH) < 1.5)
await dragEdge(3000)
const s5 = await sizes()
check('a drag far down gives the height it had: 70% of the window', Math.abs(s5.card - card.h) < 1.5, JSON.stringify({ s5: s5.card, was: card.h }))
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'resize-max-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))
await page.focus('.agent-card .ac-resize'); await settle(300)
await page.locator('.agent-card').screenshot({ path: join(out, 'resize-handle-focus.png') })
await page.mouse.move(10, 10)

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

// ---------- the rail, the picked row and no sideways scroll ----------
const railD = () => ed(() => document.querySelector('.agent-card .ac-rail-base')?.getAttribute('d') ?? '')
const xs = (d) => [...new Set([...d.matchAll(/[ML](-?[\d.]+) /g)].map((m) => Number(m[1])))].sort((a, b) => a - b)
let d = await railD()
check('the rail is one path that steps in beside the open replies', xs(d).length === 2 && xs(d)[1] - xs(d)[0] === 12, JSON.stringify(xs(d)))
const jog = await ed(() => {
  const pts = [...document.querySelector('.agent-card .ac-rail-base').getAttribute('d').matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])])
  return pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]]).filter(([dx]) => dx !== 0)
})
check('a step in (and out, when more threads follow) is a 45° jog', jog.length >= 1 && jog.every(([dx, dy]) => Math.abs(Math.abs(dx) - dy) < 0.2), JSON.stringify(jog))
// the rail follows a fold while it animates: sample it during the fold, then after
const bigRow = thread(bigMain) + ' > .ac-agent'
const during = await ed(async (sel) => {
  document.querySelector(sel + ' .ac-fold').click()
  const seen = []
  for (let i = 0; i < 12; i++) { await new Promise((r) => requestAnimationFrame(r)); seen.push(document.querySelector('.agent-card .ac-rail-base').getAttribute('d')) }
  return seen
}, bigRow)
await settle(400)
d = await railD()
check('folding redraws the rail on the frames of the fold, ending straight', new Set(during).size >= 4 && xs(d).length === 1, JSON.stringify({ frames: new Set(during).size, xs: xs(d) }))
await page.click(bigRow + ' .ac-fold'); await settle(400)
const replyIds = await ed((sel) => [...document.querySelectorAll(sel + ' .ac-replies .ac-agent')].map((r) => r.dataset.id), thread(bigMain))
const accent = () => ed(() => {
  const s = document.querySelector('.agent-card .ac-rail svg'), rect = s.querySelector('rect'), sel = document.querySelector('.agent-card .ac-agent[data-sel]')
  const list = document.querySelector('.agent-card .ac-agents'), L = list.getBoundingClientRect(), r = sel?.getBoundingClientRect()
  return { shown: s.querySelector('.ac-rail-accent').style.display !== 'none', y: Number(rect.getAttribute('y')), h: Number(rect.getAttribute('height')),
    rowTop: r ? r.top - L.top + list.scrollTop : null, rowH: r?.height ?? null,
    title: sel ? getComputedStyle(sel.querySelector('.ac-agent-title')).color : null, time: sel ? getComputedStyle(sel.querySelector('.ac-agent-time')).color : null,
    blue: getComputedStyle(document.documentElement).getPropertyValue('--fd-blue-text').trim() }
})
await page.click('.agent-card .ac-agent[data-id="' + replyIds[1] + '"]', { position: { x: 60, y: 10 } }); await settle(500)
let a = await accent()
const rgb = (hex) => 'rgb(' + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')'
check('a picked reply lights its stretch of the rail, its title and its time in blue', a.shown && Math.abs(a.y - a.rowTop) < 0.5 && Math.abs(a.h - a.rowH) < 0.5 && a.title === rgb(a.blue) && a.time === rgb(a.blue), JSON.stringify(a))
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'rail-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))
const mid = await ed(async (id) => { document.querySelector('.agent-card .ac-agent[data-id="' + id + '"]').click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return Number(document.querySelector('.agent-card .ac-rail rect').getAttribute('y')) }, replyIds[3])
await settle(600)
a = await accent()
check('the accent slides to the next pick on a spring', mid < a.y - 1 && Math.abs(a.y - a.rowTop) < 0.5, JSON.stringify({ mid, end: a.y, rowTop: a.rowTop }))
await page.emulateMedia({ reducedMotion: 'reduce' })
const jump = await ed(async (id) => { document.querySelector('.agent-card .ac-agent[data-id="' + id + '"]').click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return Number(document.querySelector('.agent-card .ac-rail rect').getAttribute('y')) }, replyIds[0])
a = await accent()
check('with reduced motion the accent jumps', Math.abs(jump - a.rowTop) < 0.5, JSON.stringify({ jump, rowTop: a.rowTop }))
await page.emulateMedia({ reducedMotion: 'no-preference' })
await ed(() => { document.querySelector('.agent-card .ac-agents').scrollTop = 0 }); await settle(200)
const fit = await ed(() => {
  const l = document.querySelector('.agent-card .ac-agents')
  const rows = [...l.querySelectorAll('.ac-agent')].filter((r) => r.getBoundingClientRect().height > 0)
  const bad = rows.filter((r) => { const b = r.getBoundingClientRect(), t = r.querySelector('.ac-agent-time')?.getBoundingClientRect(); return b.right > l.getBoundingClientRect().right + 0.5 || (t && (t.right > b.right - 7 || r.lastElementChild.previousElementSibling !== r.querySelector('.ac-agent-time'))) })
  return { sx: l.scrollWidth - l.clientWidth, ox: getComputedStyle(l).overflowX, bad: bad.map((r) => r.dataset.id) }
})
check('the list never scrolls sideways and every time ends its row', fit.sx === 0 && fit.ox === 'hidden' && fit.bad.length === 0, JSON.stringify(fit))
const runs1 = (await stored()).runs, longId = runs1.find((r) => r.cardId === long).id
const longRow = thread(longId) + ' > .ac-agent'
const cut = await ed((sel) => { const t = document.querySelector(sel + ' .ac-agent-title'); return { over: t.scrollWidth > t.clientWidth, ell: getComputedStyle(t).textOverflow } }, longRow)
check('a long title is cut with "…"', cut.over && cut.ell === 'ellipsis', JSON.stringify(cut))
await page.click(thread(smallMain) + ' .ac-fold'); await settle(400)
const nested = await ed((sel) => {
  const t = document.querySelector(sel), top = t.querySelector(':scope > .ac-agent'), r = t.querySelector('.ac-replies .ac-agent'), l = document.querySelector('.agent-card .ac-agents')
  const title = r.querySelector('.ac-agent-title'), rb = r.getBoundingClientRect(), tb = top.getBoundingClientRect(), time = r.querySelector('.ac-agent-time').getBoundingClientRect(), topTime = top.querySelector('.ac-agent-time').getBoundingClientRect()
  return { ell: getComputedStyle(title).textOverflow, cut: title.scrollWidth > title.clientWidth, titleRight: Math.round(title.getBoundingClientRect().right), rowRight: Math.round(rb.right), topRight: Math.round(tb.right), listRight: Math.round(l.getBoundingClientRect().right), timeRight: Math.round(time.right), topTimeRight: Math.round(topTime.right), lines: Math.round(title.getBoundingClientRect().height) }
}, thread(smallMain))
check('a nested row with a long title ends inside its row: one line, "…", and the same right inset as a top-level row', nested.cut && nested.ell === 'ellipsis' && nested.rowRight === nested.topRight && nested.titleRight <= nested.timeRight && nested.timeRight === nested.topTimeRight && nested.lines <= 24, JSON.stringify(nested))
await ed((sel) => document.querySelector(sel + ' .ac-replies .ac-agent').scrollIntoView({ block: 'center' }), thread(smallMain)); await settle(200)
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'nested-long-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))
await page.hover(longRow); await settle(400)
const tools2 = await ed((sel) => { const r = document.querySelector(sel), tl = r.querySelector('.ac-tools').getBoundingClientRect(), tm = r.querySelector('.ac-agent-time').getBoundingClientRect(), b = r.getBoundingClientRect(); return { tools: tl.width, before: tl.right <= tm.left + 0.5, time: tm.width > 0 && tm.right <= b.right } }, longRow)
check('on hover Hide and Delete come in before the time, which stays', tools2.tools > 40 && tools2.before && tools2.time, JSON.stringify(tools2))
for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.locator('.agent-card').screenshot({ path: join(out, 'hover-' + t + '.png') }) }
await ed(() => window.__friday.setTheme('light'))
await page.click(thread(smallMain) + ' .ac-fold'); await settle(400)
await page.mouse.move(10, 10); await settle(300)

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

// End-to-end check of the answer cards (FRID-47) in the real app, on the replay harness (FRIDAY_AGENT_FAKE=cards,
// src/main/agents/fake.ts): it never runs a model and never spends a token. The story is the FRID-46 mock's: ask about
// Queue consumer, read the answer card, follow up, ask for an edit, find the card from the agent card, pin it, relaunch.
// node test/answer-cards-e2e.mjs [shots-dir]     FRIDAY_E2E_DPR=2: Retina.  FRIDAY_E2E_VIDEO=1: also record the flow (webm).
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const out = process.argv[2] || join(homedir(), '.capy/work/answer-cards-e2e')
await mkdir(out, { recursive: true })
const dpr = process.env.FRIDAY_E2E_DPR
const tag = '-dpr' + (dpr || '1')
const video = process.env.FRIDAY_E2E_VIDEO === '1'
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-answer-cards-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const errors = []
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'cards' }
delete env.FRIDAY_ENABLE_CODEX

let app, page
async function launch() {
  app = await electron.launch({
    args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env,
    ...(video ? { recordVideo: { dir: join(out, 'video'), size: { width: 1440, height: 900 } } } : {}),
  })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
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
const shot = async (name) => { await settle(700); if (!video) await page.screenshot({ path: join(out, name + tag + '.png') }) }
const both = async (name) => { for (const t of ['light', 'dark']) { if (video && t === 'dark') continue; await ed((t) => window.__friday.setTheme(t), t); await shot(name + '-' + t) } await ed(() => window.__friday.setTheme('light')); await settle() }
const rect = (sel) => ed((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null }, sel)
const ask = async (text) => {
  await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea')
  await page.keyboard.type(text, { delay: video ? 45 : 0 }); await settle(200)
  await page.keyboard.press('Enter')
}
const turnsDone = () => page.waitForFunction(() => document.querySelectorAll('.an-item').length && !document.querySelector('.an-item[data-status="working"]'), null, { timeout: 20000 })

// ---------- the board: Jobs queue → Queue consumer → Payments DB ----------
await menu('new'); await settle(400)
await ed(() => {
  const e = window.__friday
  const base = { angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: true, groupIds: [], locked: false }
  const box = (id, text, x, y, w, fill = 'transparent') => {
    e.scene.add({ ...base, id, type: 'rectangle', x, y, width: w, height: 72, backgroundColor: fill })
    e.scene.add({ ...base, id: id + '-label', type: 'text', x: x + 5, y: y + 23.5, width: w - 10, height: 25, text, fontSize: 20, fontFamily: 'hand', textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25, containerId: id })
  }
  const arrow = (id, from, to, x, y, w, h) => e.scene.add({ ...base, id, type: 'arrow', x, y, width: Math.abs(w), height: Math.abs(h), points: [[0, 0], [w, h]], startArrowhead: null, endArrowhead: 'arrow',
    startBinding: { elementId: from, fixedPoint: h ? [0.5, 1] : [1, 0.5], mode: 'orbit' }, endBinding: { elementId: to, fixedPoint: h ? [0.5, 0] : [0, 0.5], mode: 'orbit' } })
  const [ox, oy] = e.screenToWorld(240, 330)
  box('jobs', 'Jobs queue', ox, oy, 170, '#ffec99')
  box('consumer', 'Queue consumer', ox + 230, oy, 200, '#a5d8ff')
  box('db', 'Payments DB', ox + 244, oy + 224, 172)
  arrow('a1', 'jobs', 'consumer', ox + 176, oy + 36, 48, 0)
  arrow('a2', 'consumer', 'db', ox + 330, oy + 78, 0, 140)
  e.commit?.(); e.invalidate()
})
await ed(() => window.__fridayBoards.flush())

// ---------- 1. ask about a shape: the answer card ----------
await ed(() => window.__friday.setSelection(['consumer'])); await settle()
await ask('why does it retry 3 times?')
await page.waitForSelector('.acard', { timeout: 5000 }).catch(() => {})
const c1 = await ed(() => {
  const el = document.querySelector('.acard'), e = window.__friday, s = e.scene.get('consumer')
  const [rx] = e.worldToScreen(s.x + s.width, s.y), host = document.querySelector('.canvas-host').getBoundingClientRect(), r = el.getBoundingClientRect()
  return { label: el.querySelector('.an-label')?.textContent, q: el.querySelector('.an-q')?.textContent, gap: Math.round(r.left - host.left - rx), leader: document.querySelectorAll('.an-leaders line').length, dot: document.querySelectorAll('.an-leaders circle').length, boardEls: e.scene.elements.length }
})
check('a send opens a card beside Queue consumer, 48 px off, with its label, the question and a leader with a dot', c1.label === 'Queue consumer' && c1.q === 'why does it retry 3 times?' && c1.gap === 48 && c1.leader === 1 && c1.dot === 1, JSON.stringify(c1))
check('the card is not a board element', c1.boardEls === 8, String(c1.boardEls))
await page.waitForFunction(() => (document.querySelector('.an-a-in')?.textContent ?? '').length > 0, null, { timeout: 10000 }).catch(() => {})
const mid = await ed(() => ({ text: document.querySelector('.an-a-in')?.textContent.length ?? 0, working: !!document.querySelector('.an-item[data-status="working"]'), meta: document.querySelector('.an-meta [data-on]')?.textContent }))
check('the answer streams in while the turn works, under the finished step "Read the board · Ns"', mid.text > 0 && mid.working && /^Read the board · \d+s$/.test(mid.meta), JSON.stringify(mid))
await turnsDone(); await settle(500)
const clamped = await ed(() => { const a = document.querySelector('.an-a'); return { h: a.offsetHeight, clamped: a.hasAttribute('data-clamped'), more: !!document.querySelector('.an-more'), meta: document.querySelector('.an-meta [data-on]')?.textContent } })
check('the answer stops at 6 lines (120 px) with a fade and Show more; the line says "Read the board · Ns"', clamped.h === 120 && clamped.clamped && clamped.more && /^Read the board · \d+s$/.test(clamped.meta), JSON.stringify(clamped))
await ed(() => window.__friday.setSelection([])); await settle()
await both('01-answer-collapsed')
await page.click('.an-more'); await settle(700)
const open1 = await ed(() => { const a = document.querySelector('.an-a'); return { h: a.offsetHeight, full: a.firstElementChild.offsetHeight, clamped: a.hasAttribute('data-clamped'), more: !!document.querySelector('.an-more') } })
check('Show more expands the answer in place', open1.h === open1.full && open1.full > 120 && !open1.clamped && !open1.more, JSON.stringify(open1))
await both('02-answer-expanded')

// the card moves with the canvas and scales with the zoom, clamped to 80–120%
const before = await rect('.acard')
await ed(() => window.__friday.scrollBy(-40, 0)); await settle(200)
const panned = await rect('.acard')
check('a pan moves the card with the board', Math.round(before.x - panned.x) === 40, JSON.stringify({ before: before.x, after: panned.x }))
const scaleAt = async (z) => { await ed((z) => window.__friday.zoomAt(z), z); await settle(200); return Math.round(((await rect('.acard')).w / 300) * 100) / 100 }
const scales = [await scaleAt(0.5), await scaleAt(1.1), await scaleAt(2)]
check('the card scales with the zoom, clamped to 80–120%', JSON.stringify(scales) === '[0.8,1.1,1.2]', JSON.stringify(scales))
await ed(() => { window.__friday.zoomAt(1); window.__friday.scrollBy(40, 0) }); await settle(300)

// ---------- a whole-board answer sits at the bottom left ----------
const empty = await rect('.canvas-host')
await page.mouse.click(empty.x + 120, empty.y + empty.h - 160); await settle(200)
await ask('what is the riskiest part of this board?')
await page.waitForFunction(() => document.querySelectorAll('.acard').length === 2, null, { timeout: 5000 }).catch(() => {})
await turnsDone(); await settle(500)
const wb = await ed(() => { const el = document.querySelector('.acard[data-viewport]'); const r = el?.getBoundingClientRect(), host = document.querySelector('.canvas-host').getBoundingClientRect(); return el && { label: el.querySelector('.an-label').textContent, left: Math.round(r.left - host.left), bottom: Math.round(host.bottom - r.bottom), lines: document.querySelectorAll('.an-leaders line').length } })
check('a whole-board answer sits at the bottom left with no leader', wb && wb.label === 'Whole board' && wb.left === 12 && wb.bottom === 64 && wb.lines === 1, JSON.stringify(wb))
await both('03-whole-board')
await page.click('.acard[data-viewport] button[aria-label="Dismiss"]'); await settle(600)
check('× dismisses the card', (await ed(() => document.querySelectorAll('.acard').length)) === 1)

// ---------- 2. follow up in the same card ----------
const card1 = await rect('.acard')
await page.mouse.move(card1.x + 150, card1.y + 60); await settle(500)
const hover = await ed(() => { const r = document.querySelector('.an-reply'); return { h: Math.round(r.getBoundingClientRect().height), text: r.textContent } })
check('hovering the card shows a reply field', hover.h === 50 && hover.text === 'Reply…⌘E', JSON.stringify(hover))
await page.mouse.click(card1.x + 150, card1.y + 60); await settle(300)
await shot('04-reply-hover-light')
await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await settle(400)
const reply = await ed(() => { const b = document.querySelector('.ask-box'), c = document.querySelector('.acard'), br = b.getBoundingClientRect(), cr = c.getBoundingClientRect()
  return { head: b.querySelector('.ask-ctx').textContent, w: Math.round(br.width - cr.width), x: Math.round(br.left - cr.left), gap: Math.round(br.top - cr.bottom), hidden: c.hasAttribute('data-replying') } })
check('⌘E on the focused card opens the ask box under it, headed "Replying to: Queue consumer"', reply.head === 'Replying to: Queue consumer' && reply.w === 0 && reply.x === 0 && reply.gap === 8 && reply.hidden, JSON.stringify(reply))
await page.keyboard.type('would 5 be safer?', { delay: video ? 45 : 0 }); await settle(200)
await both('05-replying')
await page.keyboard.press('Enter')
await page.waitForFunction(() => document.querySelectorAll('.acard .an-item').length === 2, null, { timeout: 5000 }).catch(() => {})
await turnsDone(); await settle(600)
const thread = await ed(() => ({ cards: document.querySelectorAll('.acard').length, qs: [...document.querySelectorAll('.an-q')].map((q) => q.textContent), a2: document.querySelectorAll('.an-a-in')[1]?.textContent.slice(0, 13) }))
check('the follow-up and its answer stack in the same card', thread.cards === 1 && thread.qs.join(' | ') === 'why does it retry 3 times? | would 5 be safer?' && thread.a2 === 'Not by itself', JSON.stringify(thread))
const sameSession = await ed(async () => { const s = await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId()); const turns = s.runs.filter((r) => r.kind === 'turn'); return { cards: new Set(turns.slice(0, 1).concat(turns.slice(2)).map((r) => r.cardId)).size, sessions: new Set(turns.map((r) => r.sessionId)).size, sel: s.messages.filter((m) => m.role === 'user').at(-1).selection } })
check("the follow-up goes to the board's one coordinator session, with the card's shapes as context", sameSession.sessions === 1 && sameSession.sel.join() === 'consumer', JSON.stringify(sameSession))
await both('06-thread')

// a new ask about the shape slides left of the open card instead of covering it
await page.mouse.click(empty.x + 120, empty.y + empty.h - 160); await settle(200)
await ed(() => window.__friday.setSelection(['consumer'])); await settle(200)
await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await settle(600)
const aside = await ed(() => { const b = document.querySelector('.ask-box').getBoundingClientRect(), k = document.querySelector('.acard').getBoundingClientRect(); return { head: document.querySelector('.ask-ctx').textContent, clear: b.right <= k.left - 15, moved: document.querySelector('.ask-box').style.translate } })
check('⌘E after a press on the canvas asks about the selection, and the box slides left of the open card', aside.head === 'Queue consumer' && aside.clear && aside.moved !== '', JSON.stringify(aside))
await page.keyboard.press('Escape'); await ed(() => window.__friday.setSelection([])); await settle(300)

// ---------- 3. pin: the card becomes a note on the board that keeps the thread ----------
await page.mouse.click(empty.x + 120, empty.y + empty.h - 160); await settle(200)
const pinBtn = await rect('.acard button[aria-label="Pin as a note"]')
await page.mouse.move(pinBtn.x + pinBtn.w / 2, pinBtn.y + pinBtn.h / 2); await settle(900)
const tip = await ed(() => document.querySelector('.an-tools .fd-mt-tip')?.textContent ?? '')
check('the pin button says "Pin as a note"', tip.includes('Pin as a note'), tip)
await shot('07-pin-light')
const cardAt = await rect('.acard')
const els0 = await ed(() => window.__friday.scene.elements.length)
await page.mouse.click(pinBtn.x + pinBtn.w / 2, pinBtn.y + pinBtn.h / 2)
await page.waitForFunction(() => !document.querySelector('.acard') && document.querySelector('.an-chip'), null, { timeout: 5000 }).catch(() => {})
await settle(400)
const pinned = await ed(({ cardAt }) => {
  const e = window.__friday, els = e.scene.elements, note = els.find((x) => x.backgroundColor === '#fff3bf'), words = els.find((x) => x.containerId === note?.id), link = els.find((x) => x.type === 'arrow' && x.endBinding?.elementId === note?.id)
  const host = document.querySelector('.canvas-host').getBoundingClientRect(), [nx, ny] = e.worldToScreen(note.x, note.y)
  return { count: els.length, words: words?.text, dashed: link?.strokeStyle, heads: [link?.startArrowhead, link?.endArrowhead], from: link?.startBinding?.elementId, at: [Math.round(host.left + nx - cardAt.x), Math.round(host.top + ny - cardAt.y)], chip: document.querySelector('.an-chip')?.textContent }
}, { cardAt })
check('Pin puts a yellow note with the answer where the card stood, tied to Queue consumer by a dashed connector', pinned.count === els0 + 3 && /^The consumer reads maxAttempts = 3/.test(pinned.words) && pinned.dashed === 'dashed' && pinned.heads.join() === ',' && pinned.from === 'consumer' && pinned.at.every((d) => Math.abs(d) <= 1), JSON.stringify(pinned))
check('the note has a thread chip with the number of turns', pinned.chip === '2', String(pinned.chip))
await both('08-pinned-note')
await ed(() => window.__friday.scrollBy(-260, 0)); await settle(200)
const chipNow = await rect('.an-chip')
await page.mouse.click(chipNow.x + chipNow.w / 2, chipNow.y + chipNow.h / 2)
await page.waitForSelector('.acard', { timeout: 3000 }).catch(() => {})
await settle(500)
const th = await ed(() => { const c = document.querySelector('.acard'), e = window.__friday, note = e.scene.elements.find((x) => x.backgroundColor === '#fff3bf'), host = document.querySelector('.canvas-host').getBoundingClientRect(), [rx] = e.worldToScreen(note.x + note.width, note.y)
  return { label: c?.querySelector('.an-label').textContent, items: c?.querySelectorAll('.an-item').length, gap: Math.round(c.getBoundingClientRect().left - host.left - rx), pin: !!c.querySelector('button[aria-label="Pin as a note"]') } })
check('the chip opens the thread beside the note, without a second pin', th.label === 'Note on Queue consumer' && th.items === 2 && th.gap === 48 && !th.pin, JSON.stringify(th))
await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await settle(400)
check("you can still reply to the note's thread", (await ed(() => document.querySelector('.ask-ctx').textContent)) === 'Replying to: Queue consumer')
await page.keyboard.press('Escape'); await settle(300)
await both('09-note-thread')

// ---------- 4. an edit: the new shapes pulse once in the accent, and a caption with Reply fades out ----------
await page.click('.acard button[aria-label="Close the thread"]'); await settle(300)
await ed(() => window.__friday.scrollBy(260, 0)); await page.mouse.click(empty.x + 120, empty.y + empty.h - 160)
await ed(() => window.__friday.setSelection(['consumer'])); await settle(200)
await ask('add a dead-letter queue')
await ed(() => window.__friday.setSelection([]))
await page.waitForFunction(() => window.__friday.scene.elements.some((x) => x.id.startsWith('fake_box_')), null, { timeout: 10000 }).catch(() => {})
const glide = await ed(() => new Promise((done) => { const c = document.querySelector('.acard:last-of-type'), xs = [], t0 = performance.now()
  const tick = () => { const r = c.getBoundingClientRect(); xs.push(Math.round(r.left) + ',' + Math.round(r.top)); if (performance.now() - t0 < 700) requestAnimationFrame(tick); else done(xs) }; tick() }))
const steps = [...new Set(glide)]
check('the card glides out of the way of the new shapes (several frames between where it stood and where it lands)', steps.length >= 4, steps.length + ' positions: ' + steps.slice(0, 3).join(' → ') + ' … ' + steps.at(-1))
await page.waitForSelector('.an-cap-reply', { timeout: 10000 }).catch(() => {})
const pulse = await ed(() => { const p = window.__friday.pulsing; return p && { ids: p.ids, color: p.color } })
await page.waitForTimeout(450); if (!video) await page.screenshot({ path: join(out, '10-edit-pulse-light' + tag + '.png') })
check('the new box pulses once in the Square accent (#004BFF)', pulse && pulse.color.toUpperCase() === '#004BFF' && pulse.ids.some((id) => id.startsWith('fake_box_')), JSON.stringify(pulse))
const cap = await ed(() => { const c = document.querySelector('.an-caption'), e = window.__friday, box = e.scene.elements.find((x) => x.id.startsWith('fake_box_') && x.type === 'rectangle'), host = document.querySelector('.canvas-host').getBoundingClientRect()
  const [bx, by] = e.worldToScreen(box.x + box.width / 2, box.y + box.height), r = c.getBoundingClientRect()
  return { text: c.querySelector('[data-on]')?.textContent, reply: c.querySelector('.an-cap-reply')?.textContent, dx: Math.round(r.left + r.width / 2 - host.left - bx), dy: Math.round(r.top - host.top - by) } })
check('a caption under the new box says "Added Dead-letter queue", with Reply', cap.text === 'Added Dead-letter queue' && cap.reply === 'Reply' && Math.abs(cap.dx) <= 1 && cap.dy === 20, JSON.stringify(cap))
await settle(600)
const uncovered = await ed(() => { const e = window.__friday, host = document.querySelector('.canvas-host').getBoundingClientRect(), k = [...document.querySelectorAll('.acard')].map((c) => c.getBoundingClientRect())
  return e.scene.elements.filter((x) => x.id.startsWith('fake_')).map((x) => { const [x0, y0] = e.worldToScreen(x.x, x.y), [x1, y1] = e.worldToScreen(x.x + x.width, x.y + x.height)
    return k.some((r) => r.left - host.left < Math.max(x0, x1) && r.right - host.left > Math.min(x0, x1) && r.top - host.top < Math.max(y0, y1) && r.bottom - host.top > Math.min(y0, y1)) ? x.id : null }).filter(Boolean) })
check('after the edit, no card covers a shape the agent added (its card moved out of the way)', uncovered.length === 0, JSON.stringify(uncovered))
await page.hover('.an-caption'); await settle(300)
await both('11-edit-caption')
await page.click('.an-cap-reply'); await page.waitForSelector('.ask-box textarea'); await settle(300)
const capReply = await ed(() => ({ head: document.querySelector('.ask-ctx').textContent, ids: document.querySelector('.ask-box') && window.__fridayAskIds }))
const clear = await ed(() => { const k = document.querySelectorAll('.acard'), e = window.__friday, note = e.scene.elements.find((x) => x.backgroundColor === '#fff3bf'), host = document.querySelector('.canvas-host').getBoundingClientRect()
  const [x0, y0] = e.worldToScreen(note.x, note.y), [x1, y1] = e.worldToScreen(note.x + note.width, note.y + note.height), r = k[k.length - 1].getBoundingClientRect()
  return r.right - host.left <= x0 || r.left - host.left >= x1 || r.bottom - host.top <= y0 || r.top - host.top >= y1 })
check('a new card does not cover the pinned note', clear)
check("the caption's Reply opens a follow-up in the turn's card", capReply.head === 'Replying to: Queue consumer', JSON.stringify(capReply))
await page.keyboard.press('Escape'); await page.mouse.move(empty.x + 120, empty.y + 120)
await page.waitForFunction(() => !document.querySelector('.an-caption'), null, { timeout: 6000 }).catch(() => {})
check('the caption fades out by itself', !(await page.$('.an-caption')))

// ---------- 5. the agent card: a row flies the canvas so its turn's card lands left of the agent card ----------
await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card .ac-agent'); await settle(500)
await ed(() => window.__friday.scrollBy(-700, 0)); await settle(200)
const z0 = await ed(() => window.__friday.viewport.zoom)
const rows = await page.$$('.agent-card .ac-agent[data-kind="turn"]')
await rows[0].click()
const midZoom = await ed(() => new Promise((r) => setTimeout(() => r(window.__friday.viewport.zoom), 500)))
await settle(900)
const flew = await ed(() => { const c = document.querySelector('.acard[data-focus]'), p = document.querySelector('.agent-card').getBoundingClientRect(), e = window.__friday
  return c && { gap: Math.round(p.left - c.getBoundingClientRect().right), zoom: e.viewport.zoom, sel: document.querySelector('.ac-agent[data-sel] .ac-agent-title')?.textContent } })
check("a row click flies the canvas so that turn's card lands 36 px left of the agent card, at the same zoom", flew && flew.gap === 36 && flew.zoom === z0 && flew.sel === 'add a dead-letter queue', JSON.stringify(flew))
check('the flight dips the zoom mid-way', midZoom < z0 && midZoom >= z0 * 0.9 - 1e-6, JSON.stringify({ z0, midZoom }))
await page.mouse.move(420, 760); await settle(400)
await both('12-row-fly')
await ed(() => window.__friday.scrollBy(0, -600)); await settle(200)
await rows[rows.length - 1].click(); await settle(1400)
const toNote = await ed(() => { const e = window.__friday, note = e.scene.elements.find((x) => x.backgroundColor === '#fff3bf'), p = document.querySelector('.agent-card').getBoundingClientRect(), host = document.querySelector('.canvas-host').getBoundingClientRect()
  const [rx, ty] = e.worldToScreen(note.x + note.width, note.y), [, by] = e.worldToScreen(note.x, note.y + note.height)
  return { gap: Math.round(p.left - host.left - rx), mid: Math.round((ty + by) / 2 - host.height / 2) } })
check('the row of a pinned turn flies to its note instead, and brings it to the middle', toNote.gap === 36 && Math.abs(toNote.mid) <= 1, JSON.stringify(toNote))

// ---------- end ----------
await app.close()
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (errors.length ? '; page errors: ' + errors.join(' | ') : ''))
process.exit(failed.length || errors.length ? 1 : 0)

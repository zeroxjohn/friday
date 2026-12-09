// End-to-end check of the answer cards (FRID-47) in the real app, on the replay harness (FRIDAY_AGENT_FAKE=cards,
// src/main/agents/fake.ts): it never runs a model and never spends a token. The story is the FRID-46 mock's: ask about
// Queue consumer, read the answer card (design D: the question line, the headline, "Details", a width that follows the text), pan the board over it,
// follow up, ask for an edit, hide a card (×) and bring it back from the agent card, drag one (FRID-55: it stays
// where the person puts it, and no shape is added to the board), and hide a placed card and bring it back where it was.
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
  return { label: el.getAttribute('aria-label'), q: el.querySelector('.an-q')?.textContent, gap: Math.round(r.left - host.left - rx), leader: document.querySelectorAll('.an-leaders line').length, dot: document.querySelectorAll('.an-leaders circle').length, boardEls: e.scene.elements.length }
})
check('a send opens a card beside Queue consumer, 48 px off, named for it, with the question and a leader with a dot', c1.label === 'Answer about Queue consumer' && c1.q === 'why does it retry 3 times?' && c1.gap === 48 && c1.leader === 1 && c1.dot === 1, JSON.stringify(c1))
check('the card is not a board element', c1.boardEls === 8, String(c1.boardEls))
await page.waitForFunction(() => (document.querySelector('.an-hl')?.textContent ?? '').length > 0, null, { timeout: 10000 }).catch(() => {})
const mid = await ed(() => ({ text: document.querySelector('.an-hl')?.textContent.length ?? 0, working: !!document.querySelector('.an-item[data-status="working"]'), meta: document.querySelector('.an-meta [data-on]')?.textContent }))
check('the headline streams in while the turn works, under the finished step "Read the board · Ns"', mid.text > 0 && mid.working && /^Read the board · \d+s$/.test(mid.meta), JSON.stringify(mid))
await turnsDone(); await settle(500)
const first = await ed(() => {
  const c = document.querySelector('.acard'), hl = c.querySelector('.an-hl'), a = c.querySelector('.an-a')
  return { w: c.offsetWidth, hl: hl?.textContent, size: hl && getComputedStyle(hl).fontSize, q: getComputedStyle(c.querySelector('.an-q')).color !== getComputedStyle(hl).color,
    strong: [...hl.querySelectorAll('strong')].map((s) => s.textContent), code: hl.querySelector('code')?.textContent, raw: /\*\*|`/.test(hl.textContent),
    details: a?.offsetHeight, more: [...c.querySelectorAll('.an-more')].map((b) => b.textContent + ':' + b.getAttribute('aria-expanded')), meta: !!c.querySelector('.an-meta') }
})
// the fake's reply has no headline line, so friday falls back to its first sentence
check('a done turn shows a one-sentence headline in large type (16 px), as markdown with no raw ** or backticks, under a muted question line', first.hl === 'The consumer reads maxAttempts = 3 from the Jobs queue config.' && first.size === '16px' && first.q && first.strong.join() === 'Jobs queue' && first.code === 'maxAttempts = 3' && !first.raw, JSON.stringify(first))
check('everything else sits under a closed "Details", and the activity line is gone once the turn is done', first.details === 0 && first.more.join() === 'Details:false' && !first.meta, JSON.stringify(first))
await ed(() => window.__friday.setSelection([])); await settle()
await both('01-answer-collapsed')
await page.click('.an-more'); await settle(900)
const open1 = await ed(() => {
  const c = document.querySelector('.acard'), a = c.querySelector('.an-a'), md = a.querySelector('.an-md'), pre = a.querySelector('pre.an-code'), code = pre?.querySelector('code')
  return { w: c.offsetWidth, h: a.offsetHeight, full: a.firstElementChild.offsetHeight, more: c.querySelector('.an-more')?.textContent + ':' + c.querySelector('.an-more')?.getAttribute('aria-expanded'), lang: pre?.dataset.lang,
    mono: code && getComputedStyle(code).fontFamily, colours: new Set([...(code?.querySelectorAll('span[style]') ?? [])].map((s) => getComputedStyle(s).color)).size, raw: /\*\*|`/.test(md.textContent),
    rest: md.textContent.startsWith('A charge that fails'), strong: [...md.querySelectorAll('strong')].map((s) => s.textContent), steps: [...a.querySelectorAll('.an-steps li')].map((l) => l.textContent) }
})
check('Details opens the rest of the answer in place: the sentences after the headline, the list, and a monospace code block in several colours, without completed tool steps', open1.h === open1.full && open1.more === 'Hide details:true' && open1.rest && open1.strong.join() === 'Why 3:,After the third:' && open1.lang === 'ts' && /Mono|monospace/.test(open1.mono) && open1.colours >= 3 && !open1.raw && open1.steps.length === 0, JSON.stringify(open1))
check('the card widens for the longer text it shows, within 280–400 px', first.w >= 280 && open1.w > first.w && open1.w <= 400, JSON.stringify({ collapsed: first.w, open: open1.w }))
await both('02-answer-expanded')

// the card moves with the canvas and scales with the zoom exactly as a shape does, with no clamp
const before = await rect('.acard')
await ed(() => window.__friday.scrollBy(-40, 0)); await settle(200)
const panned = await rect('.acard')
check('a pan moves the card with the board', Math.round(before.x - panned.x) === 40, JSON.stringify({ before: before.x, after: panned.x }))

// the board moves wherever the pointer is: over a card, a wheel or trackpad pans it, a pinch zooms it, and a middle or
// Space drag pans it; the card never scrolls on its own
const vp = () => ed(() => ({ ...window.__friday.viewport }))
const over = await rect('.acard'), cx = over.x + over.w / 2, cy = over.y + Math.min(over.h / 2, 120)
await page.mouse.move(cx, cy); await settle(200)
const v0 = await vp()
await page.mouse.wheel(30, 50); await settle(200)
const v1 = await vp()
check('a wheel or trackpad scroll over a card pans the board', Math.round((v0.scrollX - v1.scrollX) * v0.zoom) === 30 && Math.round((v0.scrollY - v1.scrollY) * v0.zoom) === 50, JSON.stringify({ v0, v1 }))
await page.keyboard.down('Control'); await page.mouse.wheel(0, -40); await page.keyboard.up('Control'); await settle(200)
const v2 = await vp()
check('a pinch over a card zooms the board', v2.zoom > v1.zoom * 1.2, JSON.stringify({ before: v1.zoom, after: v2.zoom }))
await ed((z) => window.__friday.zoomAt(z), v0.zoom); await settle(200)
const drag = async (button, space) => {
  const r = await rect('.acard'), x = r.x + r.w / 2, y = r.y + Math.min(r.h / 2, 120), a = await vp()
  await page.mouse.move(x, y)
  if (space) await page.keyboard.down('Space')
  await page.mouse.down({ button }); await page.mouse.move(x + 60, y + 20, { steps: 5 }); await page.mouse.up({ button })
  if (space) await page.keyboard.up('Space')
  await settle(200)
  const b = await vp()
  return { dx: Math.round((b.scrollX - a.scrollX) * a.zoom), dy: Math.round((b.scrollY - a.scrollY) * a.zoom), focus: await ed(() => !!document.querySelector('.acard[data-focus]')) }
}
const mdrag = await drag('middle', false)
check('a middle drag over a card pans the board', mdrag.dx === 60 && mdrag.dy === 20, JSON.stringify(mdrag))
const sp = await drag('left', true)
check('a Space drag over a card pans the board', sp.dx === 60 && sp.dy === 20, JSON.stringify(sp))
const back = await rect('.acard')
await ed(([dx, dy]) => window.__friday.scrollBy(dx, dy), [before.x - 40 - back.x, before.y - back.y]); await settle(200)
// read in the first frame after the zoom: the card is redrawn in the frame the canvas draws, so it never lags behind
const zoomFrame = (z) => ed((z) => new Promise((done) => {
  const e = window.__friday
  e.zoomAt(z)
  requestAnimationFrame(() => {
    const c = document.querySelector('.acard'), s = e.scene.get('consumer')
    done({ zoom: e.viewport.zoom, card: c.getBoundingClientRect().width / c.offsetWidth, perShape: c.getBoundingClientRect().width / (s.width * e.viewport.zoom) })
  })
}), z)
const zs = [0.25, 0.5, 1.1, 2, 4], seen = []
for (const z of zs) seen.push(await zoomFrame(z))
const r3 = (v) => Math.round(v * 1000) / 1000
check('the card scales with the zoom exactly, with no clamp, in the same frame as the board', seen.every((s, i) => r3(s.card) === zs[i] && r3(s.zoom) === zs[i]), JSON.stringify(seen.map((s) => r3(s.card))))
check("the card keeps its size against Queue consumer at every zoom, as a shape does", seen.every((s) => r3(s.perShape) === r3(seen[0].perShape)), JSON.stringify(seen.map((s) => r3(s.perShape))))
await ed(() => { window.__friday.zoomAt(1); window.__friday.scrollBy(40, 0) }); await settle(300)

// ---------- a whole-board answer sits at the bottom left ----------
const empty = await rect('.canvas-host')
await page.mouse.click(empty.x + 120, empty.y + empty.h - 160); await settle(200)
await ask('what is the riskiest part of this board?')
await page.waitForFunction(() => document.querySelectorAll('.acard').length === 2, null, { timeout: 5000 }).catch(() => {})
await turnsDone(); await settle(500)
const wb = await ed(() => { const el = document.querySelector('.acard[data-viewport]'); const r = el?.getBoundingClientRect(), host = document.querySelector('.canvas-host').getBoundingClientRect(), side = document.querySelector('.sidebar').getBoundingClientRect(); return el && { label: el.getAttribute('aria-label'), clear: Math.round(r.left - side.right), sidebar: document.querySelector('.app').dataset.sidebar, bottom: Math.round(host.bottom - r.bottom), lines: document.querySelectorAll('.an-leaders line').length } })
check('a whole-board answer sits at the bottom left, 12 px clear of the open sidebar, with no leader', wb && wb.label === 'Answer about Whole board' && wb.sidebar === 'open' && wb.clear === 12 && wb.bottom === 64 && wb.lines === 1, JSON.stringify(wb))
await both('03-whole-board')
await page.click('.acard[data-viewport] button[aria-label="Hide"]'); await settle(600)
const hid = await ed(async () => { const s = await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId()); return { shown: document.querySelectorAll('.acard').length, stored: s.cards.map((c) => (c.anchor.length ? 'shape' : 'board') + ':' + c.dismissed).join() } })
check('× hides the card from the board, and it stays in friday.db', hid.shown === 1 && hid.stored === 'shape:false,board:true', JSON.stringify(hid))

// ---------- 2. follow up in the same card ----------
const card1 = await rect('.acard')
const rest1 = await ed(() => document.querySelector('.acard').offsetHeight)
await page.mouse.move(card1.x + 150, card1.y + 60); await settle(500)
const hover = await ed(() => { const c = document.querySelector('.acard'), r = c.querySelector('.an-reply'), b = r.getBoundingClientRect(), k = c.getBoundingClientRect()
  return { text: r.textContent, shown: getComputedStyle(r).opacity, h: c.offsetHeight, edge: Math.round(Math.min(k.right - b.right, k.bottom - b.bottom)), x: getComputedStyle(c.querySelector('.an-head')).opacity } })
check('hovering the card shows a small Reply (⌘E) and ×, inside the card, at least 8 px from its edges, and the card does not grow', hover.text === 'Reply⌘E' && hover.shown === '1' && hover.x === '1' && hover.h === rest1 && hover.edge >= 8, JSON.stringify({ rest1, hover }))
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
const thread = await ed(() => ({ cards: document.querySelectorAll('.acard').length, qs: [...document.querySelectorAll('.an-q')].map((q) => q.textContent), hls: [...document.querySelectorAll('.an-hl')].map((h) => h.textContent),
  open: [...document.querySelectorAll('.an-more')].map((b) => b.getAttribute('aria-expanded')), replies: document.querySelectorAll('.acard .an-reply').length,
  last: !!document.querySelector('.an-item:last-child .an-reply') }))
check('the follow-up and its headline stack in the same card, newest at the bottom', thread.cards === 1 && thread.qs.join(' | ') === 'why does it retry 3 times? | would 5 be safer?' && thread.hls[1] === 'Not by itself.', JSON.stringify(thread))
check("the follow-up collapses the earlier turn's open Details, and Reply sits on the newest turn only", thread.open.join() === 'false,false' && thread.replies === 1 && thread.last, JSON.stringify(thread))
const sameSession = await ed(async () => { const s = await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId()); const turns = s.runs.filter((r) => r.kind === 'turn'); return { cards: new Set(turns.slice(0, 1).concat(turns.slice(2)).map((r) => r.cardId)).size, sessions: new Set(turns.map((r) => r.sessionId)).size, sel: s.messages.filter((m) => m.role === 'user').at(-1).selection } })
check("the follow-up goes to the board's one coordinator session, with the card's shapes as context", sameSession.sessions === 1 && sameSession.sel.join() === 'consumer', JSON.stringify(sameSession))
await both('06-thread')

// a new ask about the shape slides left of the open card instead of covering it
await page.mouse.click(empty.x + 120, empty.y + empty.h - 160); await settle(200)
await ed(() => window.__friday.setSelection(['consumer'])); await settle(200)
await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await settle(600)
const aside = await ed(() => { const b = document.querySelector('.ask-box').getBoundingClientRect(), k = document.querySelector('.acard').getBoundingClientRect(); return { head: document.querySelector('.ask-ctx').textContent, clear: b.right <= k.left || b.left >= k.right || b.bottom <= k.top || b.top >= k.bottom, moved: document.querySelector('.ask-box').style.translate } })
check('⌘E after a press on the canvas asks about the selection, and the box does not cover the open card', aside.head === 'Queue consumer' && aside.clear, JSON.stringify(aside))
await page.keyboard.press('Escape'); await ed(() => window.__friday.setSelection([])); await settle(300)

// ---------- 3. drag (FRID-55): the card stays where the person puts it, in board units; no shape is added ----------
await page.mouse.click(empty.x + 120, empty.y + empty.h - 160); await settle(200)
const els0 = await ed(() => window.__friday.scene.elements.length)
const storedAt = () => ed(async () => (await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId())).cards.find((c) => !c.dismissed && c.anchor.length)?.at ?? null)
const worldOf = (r) => ed((r) => { const h = document.querySelector('.canvas-host').getBoundingClientRect(); return window.__friday.screenToWorld(r.x - h.left, r.y - h.top) }, r)
const near = (a, b, d = 1) => !!a && !!b && Math.abs(a[0] - b[0]) <= d && Math.abs(a[1] - b[1]) <= d
const hideBtn = await rect('.acard button[aria-label="Hide"]')
await page.mouse.move(hideBtn.x + hideBtn.w / 2, hideBtn.y + hideBtn.h / 2); await settle(900)
const tools3 = await ed(() => ({ tip: document.querySelector('.an-tools .fd-mt-tip')?.textContent ?? '', buttons: [...document.querySelector('.acard .an-tools').querySelectorAll('button')].map((b) => b.getAttribute('aria-label')), placed: document.querySelector('.acard').hasAttribute('data-placed') }))
check('the card has one tool, × (Hide), and no Pin or Unpin; friday still places it', tools3.tip.includes('Hide') && tools3.buttons.join() === 'Hide' && !tools3.placed && (await storedAt()) === null, JSON.stringify(tools3))

// once a click has focused the card, a press on the answer's text selects text, it does not move the card (#159; a drag on
// an unfocused card's text moves it, answer-card-pointer-e2e.mjs)
const q = await rect('.acard .an-hl'), still3 = await rect('.acard')
await page.mouse.click(q.x + 10, q.y + q.h / 2); await page.waitForSelector('.acard[data-focus]', { timeout: 5000 })
await page.mouse.move(q.x + 10, q.y + q.h / 2); await page.mouse.down(); await page.mouse.move(q.x + 90, q.y + 70, { steps: 6 }); await page.mouse.up(); await settle(300)
const after3 = await rect('.acard'), picked3 = await ed(() => window.getSelection().toString())
check("a drag on a focused card's headline selects its text and does not move it", picked3.length > 3 && Math.abs(after3.x - still3.x) < 1 && Math.abs(after3.y - still3.y) < 1 && (await storedAt()) === null, JSON.stringify({ picked3, still3, after3 }))
await ed(() => window.getSelection()?.removeAllRanges())

// a drag on the card's header (its top padding) moves it, and the drop saves the spot; the question line selects text (#49)
const head = { x: still3.x, y: still3.y, h: 10 }
// to the right of Queue consumer, clear of it, so the leader runs edge to edge
const DX = Math.round(await ed(() => { const e = window.__friday, s = e.scene.get('consumer'), host = document.querySelector('.canvas-host').getBoundingClientRect(); return host.left + e.worldToScreen(s.x + s.width, s.y)[0] + 60 - document.querySelector('.acard').getBoundingClientRect().left })), DY = -100
await page.mouse.move(head.x + 20, head.y + head.h / 2); await page.mouse.down()
await page.mouse.move(head.x + 60, head.y + head.h / 2 - 60, { steps: 4 })
const mid3 = await ed(() => !!document.querySelector('.acard[data-dragging]'))
await page.mouse.move(head.x + 20 + DX, head.y + head.h / 2 + DY, { steps: 6 }); await page.mouse.up(); await settle(600)
const moved = await rect('.acard'), at3 = await storedAt(), movedWorld = await worldOf(moved)
check('a drag on the header moves the card with the pointer', mid3 && Math.round(moved.x - still3.x) === DX && Math.round(moved.y - still3.y) === DY, JSON.stringify({ DX, DY, still3, moved, mid3 }))
check("the drop saves the card's top-left in board units in friday.db", near(at3, movedWorld), JSON.stringify({ at3, movedWorld }))
const leadOf = () => ed(() => {
  const e = window.__friday, s = e.scene.get('consumer'), host = document.querySelector('.canvas-host').getBoundingClientRect(), r = document.querySelector('.acard').getBoundingClientRect(), l = document.querySelector('.an-leaders line')
  const [x0, y0] = e.worldToScreen(s.x, s.y), [x1, y1] = e.worldToScreen(s.x + s.width, s.y + s.height)
  if (!l) return { svg: document.querySelector('.an-leaders').innerHTML, card: [r.left, r.top, r.right, r.bottom], shape: [x0, y0, x1, y1], placed: document.querySelector('.acard').hasAttribute('data-placed') }
  const x2 = +l.getAttribute('x2') + host.left, y2 = +l.getAttribute('y2') + host.top, ax = +l.getAttribute('x1'), ay = +l.getAttribute('y1')
  const onCard = (Math.abs(x2 - r.left) < 1 || Math.abs(x2 - r.right) < 1 || Math.abs(y2 - r.top) < 1 || Math.abs(y2 - r.bottom) < 1) && x2 >= r.left - 1 && x2 <= r.right + 1 && y2 >= r.top - 1 && y2 <= r.bottom + 1
  const dShape = Math.max(x0 - ax, ax - x1, 0) + Math.max(y0 - ay, ay - y1, 0)
  return { onCard, dShape: Math.round(dShape * 10) / 10, lines: document.querySelectorAll('.an-leaders line').length, count: e.scene.elements.length }
})
const lead = await leadOf()
check("the leader follows the card, from Queue consumer's nearest edge to the card's nearest edge, and the board has no new shape", lead.onCard && lead.dShape <= 4.5 && lead.count === els0, JSON.stringify(lead))
await both('07-dragged-card')

// the placed card moves with the board, keeps its board spot through a zoom, and friday never moves it
await ed(() => window.__friday.scrollBy(-40, 0)); await settle(200)
check('a pan moves the placed card with the board', Math.round(moved.x - (await rect('.acard')).x) === 40)
await ed(() => window.__friday.scrollBy(40, 0))
const placedAt = []
for (const z of [0.3, 1.5, 3]) {
  await ed((z) => window.__friday.zoomAt(z), z); await settle(300)
  const r = await rect('.acard'), w = await worldOf(r), l = await leadOf(), wide = await ed(() => document.querySelector('.acard').offsetWidth)
  placedAt.push({ z, world: w, scale: r3(r.w / wide), onCard: l.onCard, dShape: l.dShape })
  await both('08-placed-zoom-' + z)
}
check('through a zoom out and in, the placed card stays at its board spot, scales with the zoom, and its leader still runs edge to edge',
  placedAt.every((p) => near(p.world, at3, 1 / Math.min(1, p.z)) && p.scale === p.z && p.onCard && p.dShape <= 4.5), JSON.stringify({ at3, placedAt }))
await ed(() => window.__friday.zoomAt(1)); await settle(300)

// ---------- 3b. resize: a card resizes by a rectangle's handles; it keeps its size, its text reflows and scrolls ----------
const storedCard = () => ed(async () => { const c = [...(await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId())).cards].sort((a, b) => Number(!!b.at) - Number(!!a.at)).find((k) => !k.dismissed && k.anchor.length); return c && { at: c.at, size: c.size, scale: c.scale } })
// the card's right side is past the window's edge: bring it in view
await ed(() => window.__friday.scrollBy(-400, 0)); await settle(300)
const headR = await rect('.acard .an-q')
await page.mouse.click(headR.x + 20, headR.y + headR.h / 2); await settle(300)
const handleLook = (z) => ed((z) => {
  const c = document.querySelector('.acard'), g = c.querySelector('.an-grip[data-handle="se"]'), f = c.querySelector('.an-frame'), r = c.getBoundingClientRect(), gr = g.getBoundingClientRect(), fr = f.getBoundingClientRect(), a = getComputedStyle(g, '::after')
  const side = c.querySelector('.an-grip[data-handle="e"]').getBoundingClientRect()
  return { hit: [Math.round(gr.width * 10) / 10, Math.round(gr.height * 10) / 10], drawn: Math.round(parseFloat(a.width) * z * 10) / 10, radius: Math.round(parseFloat(a.borderTopLeftRadius) * z * 10) / 10,
    stroke: a.boxShadow.match(/^rgba?\([^)]*\)/)?.[0], fill: a.backgroundColor, shown: a.opacity, frame: getComputedStyle(f).opacity, pad: Math.round((r.left - fr.left) * 10) / 10,
    cx: Math.round((gr.left + gr.width / 2 - fr.right) * 10) / 10, band: Math.round(side.width * 10) / 10 }
}, z)
const look1 = await handleLook(1)
check("a focused card shows the rectangle's handles: the outline 4 px out (+½ px stroke), 8 px corner squares with a 2 px radius on the outline's corners, 8 px side bands", look1.hit.join() === '8,8' && Math.abs(look1.drawn - 9) < 0.2 && look1.radius === 2 && look1.shown === '1' && look1.frame === '1' && look1.pad === 4.5 && Math.abs(look1.cx + 0.5) <= 0.5 && look1.band === 8 && look1.stroke === 'rgb(0, 106, 255)' && look1.fill === 'rgb(255, 255, 255)', JSON.stringify(look1))
await ed(() => window.__friday.zoomAt(2)); await settle(300)
const look2 = await handleLook(2)
check('at 200% the handles keep their screen size, as a shape\'s do', look2.hit.join() === '8,8' && Math.abs(look2.drawn - 9) < 0.2 && look2.pad === 4.5 && look2.band === 8, JSON.stringify(look2))
await ed(() => window.__friday.zoomAt(1)); await settle(300)
await ed(() => window.__friday.setTheme('dark')); await settle(200)
const lookDark = await handleLook(1)
await ed(() => window.__friday.setTheme('light')); await settle(200)
check("in dark the handles take the board's dark accent and fill", lookDark.stroke === 'rgb(106, 168, 255)' && lookDark.fill === 'rgb(18, 18, 18)', JSON.stringify(lookDark))
await both('09-card-handles')

// the right edge resizes: the card widens, its left and top stay put, its height stays
const r0 = await rect('.acard'), vp0 = await vp()
await page.mouse.move(r0.x + r0.w + 4, r0.y + r0.h / 2)
const edgeCursor = await ed(() => { const h = document.querySelector('.acard .an-grip[data-handle="e"]'); return h.matches(':hover') && getComputedStyle(h).cursor })
await page.mouse.down(); await page.mouse.move(r0.x + r0.w + 4 + 120, r0.y + r0.h / 2 + 30, { steps: 6 }); await page.mouse.up(); await settle(500)
const r1 = await rect('.acard'), s1 = await storedCard(), w1 = await worldOf(r1)
check('a drag on the right edge resizes the card, with the ew-resize cursor; its left, top and height stay put', edgeCursor === 'ew-resize' && Math.round(r1.w - r0.w) === 120 && Math.abs(r1.x - r0.x) < 1 && Math.abs(r1.y - r0.y) < 1 && Math.abs(r1.h - r0.h) < 1, JSON.stringify({ edgeCursor, r0, r1 }))
check('the drop saves its size and top-left in board units in friday.db', s1 && near(s1.size, [r1.w, r1.h]) && near(s1.at, w1), JSON.stringify({ s1, r1, w1 }))
check('an edge drag does not pan the board', JSON.stringify(await vp()) === JSON.stringify(vp0))
const reflow = await ed(() => { const c = document.querySelector('.acard'); return { body: c.querySelector('.an-body').offsetWidth, card: c.offsetWidth } })
check('the text reflows to the new width', reflow.body === reflow.card, JSON.stringify(reflow))

// Shift on the bottom-left corner frees it: it shrinks the height below the text, the body scrolls, a wheel over it scrolls it, not the board
await page.mouse.move(r1.x - 4, r1.y + r1.h + 4); await page.keyboard.down('Shift'); await page.mouse.down()
await page.mouse.move(r1.x - 4 + 40, r1.y + 200 + 4, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Shift'); await settle(500)
const r2 = await rect('.acard'), s2 = await storedCard()
const sc = await ed(() => { const b = document.querySelector('.acard .an-body'); return { sh: b.scrollHeight, ch: b.clientHeight, overflow: getComputedStyle(b).overflowY } })
check('a Shift drag on the bottom-left corner moves the left and bottom sides; the right and top stay put', Math.abs(r2.x - (r1.x + 40)) < 1 && Math.abs(r2.x + r2.w - (r1.x + r1.w)) < 1 && Math.abs(r2.y - r1.y) < 1 && Math.abs(r2.h - 200) < 1, JSON.stringify({ r1, r2 }))
check('when the card is shorter than its text, the body scrolls', sc.sh > sc.ch && sc.overflow === 'auto' && near(s2.size, [r2.w, r2.h]), JSON.stringify({ sc, s2 }))
const vp1 = await vp()
const bodyR = await rect('.acard .an-body')
await page.mouse.move(bodyR.x + bodyR.w / 2, bodyR.y + bodyR.h / 2); await page.mouse.wheel(0, 60); await settle(300)
const scrolled = await ed(() => document.querySelector('.acard .an-body').scrollTop)
check('a wheel over the body scrolls the text, not the board', scrolled > 0 && JSON.stringify(await vp()) === JSON.stringify(vp1), JSON.stringify({ scrolled, vp1, vp: await vp() }))
const leadR = await leadOf()
check('the leader follows the resized card, edge to edge', leadR.onCard && leadR.dShape <= 4.5, JSON.stringify(leadR))
await both('10-resized-card-scrolls')

// the smallest size: a free (Shift) drag far past it stops at 240 × 140
const rs = await rect('.acard')
await page.mouse.move(rs.x + rs.w + 4, rs.y + rs.h + 4); await page.keyboard.down('Shift'); await page.mouse.down(); await page.mouse.move(rs.x - 400, rs.y - 400, { steps: 6 })
const tiny = await rect('.acard'); await page.mouse.move(rs.x + rs.w + 4, rs.y + rs.h + 4, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Shift'); await settle(400)
check('a card never gets smaller than 240 × 140 and never flips', Math.round(tiny.w) === 240 && Math.round(tiny.h) === 140 && Math.abs(tiny.x - rs.x) < 1 && Math.abs(tiny.y - rs.y) < 1, JSON.stringify({ rs, tiny }))

// a corner keeps the aspect ratio and scales the text with the box, as a text element scales
const ra = await rect('.acard')
await page.mouse.move(ra.x + ra.w + 4, ra.y + ra.h + 4); await page.mouse.down()
await page.mouse.move(ra.x + ra.w + 4 + 90, ra.y + ra.h + 4 + 10, { steps: 6 }); await page.mouse.up(); await settle(400)
const rb = await rect('.acard'), qb = await rect('.acard .an-q')
check('a corner keeps the aspect ratio and scales the text by the same factor', Math.abs(rb.w / rb.h - ra.w / ra.h) < 0.01 && Math.round(rb.w - ra.w) === 90 && Math.abs(qb.h - 18 * rb.w / ra.w) < 0.2, JSON.stringify({ ra, rb, q: qb.h }))

// a press on the body's padding still moves the card: only the edges resize
const rm = await rect('.acard')
await page.mouse.move(rm.x + 6, rm.y + 60); await page.mouse.down(); await page.mouse.move(rm.x + 6 - 30, rm.y + 60 + 20, { steps: 6 }); await page.mouse.up(); await settle(400)
const rn = await rect('.acard')
check('a drag on the body moves the card and keeps its size', Math.round(rn.x - rm.x) === -30 && Math.round(rn.y - rm.y) === 20 && Math.abs(rn.w - rm.w) < 1 && Math.abs(rn.h - rm.h) < 1, JSON.stringify({ rm, rn }))
const resized = await storedCard()

await ed(() => window.__friday.scrollBy(400, 0)); await settle(300)

// ---------- 4. an edit: the new shapes pulse once in the accent, and a caption with Reply fades out ----------
const placedBefore = await rect('.acard[data-placed]')
await page.mouse.click(empty.x + 120, empty.y + empty.h - 160)
await ed(() => window.__friday.setSelection(['consumer'])); await settle(200)
await ask('add a dead-letter queue')
await ed(() => window.__friday.setSelection([]))
await page.waitForFunction(() => window.__friday.scene.elements.some((x) => x.id.startsWith('fake_box_')), null, { timeout: 10000 }).catch(() => {})
const glide = await ed(() => new Promise((done) => { const c = document.querySelector('.acard:last-of-type'), xs = [], t0 = performance.now()
  const tick = () => { const r = c.getBoundingClientRect(); xs.push(Math.round(r.left) + ',' + Math.round(r.top)); if (performance.now() - t0 < 700) requestAnimationFrame(tick); else done(xs) }; tick() }))
const steps = [...new Set(glide)]
const [gx0, gy0] = glide[0].split(',').map(Number), [gx1, gy1] = glide.at(-1).split(',').map(Number)
check('a card that must move for the new shapes glides there (several frames between where it stood and where it lands)', Math.hypot(gx1 - gx0, gy1 - gy0) <= 8 || steps.length >= 4, steps.length + ' positions: ' + steps.slice(0, 3).join(' → ') + ' … ' + steps.at(-1))
await page.waitForSelector('.an-cap-reply', { timeout: 10000 }).catch(() => {})
const pulse = await ed(() => { const p = window.__friday.pulsing; return p && { ids: p.ids, color: p.color } })
await page.waitForTimeout(450); if (!video) await page.screenshot({ path: join(out, '10-edit-pulse-light' + tag + '.png') })
check('the new box pulses once in the Square accent (#004BFF)', pulse && pulse.color.toUpperCase() === '#004BFF' && pulse.ids.some((id) => id.startsWith('fake_box_')), JSON.stringify(pulse))
const cap = await ed(() => { const c = document.querySelector('.an-caption'), e = window.__friday, box = e.scene.elements.find((x) => x.id.startsWith('fake_box_') && x.type === 'rectangle'), host = document.querySelector('.canvas-host').getBoundingClientRect()
  const [bx, by] = e.worldToScreen(box.x + box.width / 2, box.y + box.height), r = c.getBoundingClientRect()
  return { text: c.querySelector('[data-on]')?.textContent, reply: c.querySelector('.an-cap-reply')?.textContent, dx: Math.round(r.left + r.width / 2 - host.left - bx), dy: Math.round(r.top - host.top - by) } })
check('a caption under the new box says "Added Dead-letter queue", with Reply', cap.text === 'Added Dead-letter queue' && cap.reply === 'Reply' && Math.abs(cap.dx) <= 1 && cap.dy === 20, JSON.stringify(cap))
await settle(600)
const uncovered = await ed(() => { const e = window.__friday, host = document.querySelector('.canvas-host').getBoundingClientRect(), k = [...document.querySelectorAll('.acard:not([data-placed])')].map((c) => c.getBoundingClientRect())
  return e.scene.elements.filter((x) => x.id.startsWith('fake_')).map((x) => { const [x0, y0] = e.worldToScreen(x.x, x.y), [x1, y1] = e.worldToScreen(x.x + x.width, x.y + x.height)
    return k.some((r) => r.left - host.left < Math.max(x0, x1) && r.right - host.left > Math.min(x0, x1) && r.top - host.top < Math.max(y0, y1) && r.bottom - host.top > Math.min(y0, y1)) ? x.id : null }).filter(Boolean) })
check('after the edit, no card covers a shape the agent added (its card moved out of the way)', uncovered.length === 0, JSON.stringify(uncovered))
const placedAfter = await rect('.acard[data-placed]')
check("the agent's edit does not move or resize the card the person placed", Math.abs(placedAfter.x - placedBefore.x) < 1 && Math.abs(placedAfter.y - placedBefore.y) < 1 && Math.abs(placedAfter.w - placedBefore.w) < 1 && Math.abs(placedAfter.h - placedBefore.h) < 1, JSON.stringify({ placedBefore, placedAfter }))
await page.hover('.an-caption'); await settle(300)
await both('11-edit-caption')
await page.click('.an-cap-reply'); await page.waitForSelector('.ask-box textarea'); await settle(300)
const capReply = await ed(() => ({ head: document.querySelector('.ask-ctx').textContent, ids: document.querySelector('.ask-box') && window.__fridayAskIds }))
const clear = await ed(() => { const k = [...document.querySelectorAll('.acard')], a = k.find((c) => c.hasAttribute('data-placed')).getBoundingClientRect(), r = k.find((c) => c.querySelector('.an-q')?.textContent === 'add a dead-letter queue').getBoundingClientRect()
  return r.right <= a.left || r.left >= a.right || r.bottom <= a.top || r.top >= a.bottom })
check('a new card does not cover the card the person placed', clear)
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

// the list is Threads: a card's first ask is a thread, and its replies are indented under it; a reply's click opens its Details
const tree = await ed(() => ({ head: document.querySelector('.agent-card .ac-head-label')?.textContent,
  threads: [...document.querySelectorAll('.agent-card .ac-thread')].map((t) => ({ main: t.querySelector(':scope > .ac-agent .ac-agent-title').textContent, replies: [...t.querySelectorAll('.ac-replies .ac-agent-title')].map((x) => x.textContent), indent: (() => { const m = t.querySelector(':scope > .ac-agent .ac-agent-title'), r = t.querySelector('.ac-replies .ac-agent-title'); return r ? Math.round(r.getBoundingClientRect().left - m.getBoundingClientRect().left) : 0 })() })) }))
const withReply = tree.threads.find((t) => t.replies.length)
check('the list is headed Threads, and a follow-up is indented under its card\'s first ask, not a thread of its own', tree.head === 'Threads' && withReply && withReply.indent >= 12 && !tree.threads.some((t) => withReply.replies.includes(t.main)), JSON.stringify(tree))
const openOf = () => ed((q) => { const c = [...document.querySelectorAll('.acard')].find((k) => k.querySelector('.an-q')?.textContent === q), b = c?.querySelector('.an-body'), last = c?.querySelector('.an-item:last-child')
  return c && { focus: c.hasAttribute('data-focus'), scrolls: b.scrollHeight > b.clientHeight + 1, top: Math.round(last.getBoundingClientRect().top - b.getBoundingClientRect().top), scrollTop: b.scrollTop, max: b.scrollHeight - b.clientHeight, open: [...c.querySelectorAll('.an-item')].map((i) => i.querySelector('.an-more')?.getAttribute('aria-expanded') ?? 'none') } }, withReply?.main)
await ed(() => [...document.querySelectorAll('.agent-card .ac-replies .ac-agent')][0]?.click()); await settle(1400)
const viaReply = await openOf()
check("a reply's row opens its card with only that reply's Details open", viaReply && viaReply.focus && viaReply.open.at(-1) === 'true' && viaReply.open.slice(0, -1).every((o) => o !== 'true') && (!viaReply.scrolls || Math.abs(viaReply.top) <= 2 || Math.abs(viaReply.scrollTop - viaReply.max) <= 1), JSON.stringify(viaReply))
await page.mouse.move(420, 760); await settle(400)
await both('12b-reply-details')
await ed((q) => [...document.querySelectorAll('.agent-card .ac-thread > .ac-agent')].find((r) => r.querySelector('.ac-agent-title').textContent === q)?.click(), withReply?.main); await settle(1400)
const viaMain = await openOf()
check("the thread's row opens the whole card with no Details open", viaMain && viaMain.focus && viaMain.open.every((o) => o !== 'true') && viaMain.scrollTop === 0, JSON.stringify(viaMain))

// ---------- 6. × hides a card; its row shows that, and a click brings the card back and flies to it ----------
await ed(() => [...document.querySelectorAll('.acard')].find((k) => k.querySelector('.an-q')?.textContent === 'add a dead-letter queue')?.querySelector('button[aria-label="Hide"]').click()); await settle(700)
const hr = await ed(() => {
  const rows = [...document.querySelectorAll('.agent-card .ac-agent[data-kind="turn"]')], title = (r) => r.querySelector('.ac-agent-title')
  const hidden = rows.filter((r) => r.hasAttribute('data-hidden')), shown = rows.find((r) => !r.hasAttribute('data-hidden'))
  return { hidden: hidden.map((r) => title(r).textContent), mark: hidden.every((r) => r.querySelector('.ac-agent-hidden svg')), color: hidden[0] && getComputedStyle(title(hidden[0])).color, other: shown && getComputedStyle(title(shown)).color, cards: document.querySelectorAll('.acard').length }
})
check('the rows of hidden turns show a subtle hidden state: a muted title and an eye-off mark', hr.hidden.join(' | ') === 'add a dead-letter queue | what is the riskiest part of this board?' && hr.mark && hr.color !== hr.other && hr.cards === 1, JSON.stringify(hr))
await page.mouse.move(420, 760); await settle(300)
await both('13-hidden-rows')
await ed(() => window.__friday.scrollBy(600, -300)); await settle(200)
await page.click('.agent-card .ac-agent[data-hidden] >> nth=0')
await page.waitForSelector('.acard', { timeout: 5000 }).catch(() => {})
await settle(1400)
const shownAgain = await ed(async () => {
  const c = document.querySelector('.acard[data-focus]'), p = document.querySelector('.agent-card').getBoundingClientRect(), s = await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId())
  return c && { q: c.querySelector('.an-q')?.textContent, gap: Math.round(p.left - c.getBoundingClientRect().right), rowHidden: [...document.querySelectorAll('.ac-agent[data-hidden] .ac-agent-title')].map((t) => t.textContent), stored: s.cards.filter((k) => k.dismissed).length }
})
check("a click on a hidden turn's row brings its card back and flies to it, 36 px left of the agent card", shownAgain && shownAgain.q === 'add a dead-letter queue' && shownAgain.gap === 36 && shownAgain.rowHidden.join() === 'what is the riskiest part of this board?' && shownAgain.stored === 1, JSON.stringify(shownAgain))
await page.mouse.move(420, 760); await settle(300)
await both('14-shown-again')

// × hides the placed, resized card; a click on its row in the agent card brings it back at its spot and size
const beforeHide = await rect('.acard[data-placed]'), q3 = await ed(() => document.querySelector('.acard[data-placed] .an-q').textContent)
await ed(() => document.querySelector('.acard[data-placed] button[aria-label="Hide"]').click()); await settle(700)
const gone3 = await ed(() => !document.querySelector('.acard[data-placed]'))
const row3 = await ed((q) => { const r = [...document.querySelectorAll('.agent-card .ac-agent[data-hidden]')].find((x) => x.querySelector('.ac-agent-title')?.textContent === q); r?.click(); return !!r }, q3)
await page.waitForSelector('.acard[data-placed]', { timeout: 5000 }).catch(() => {}); await settle(1400)
const back3 = await rect('.acard[data-placed]'), stored3 = await storedCard()
await ed(([dx, dy]) => window.__friday.scrollBy(dx, dy), [beforeHide.x - back3.x, beforeHide.y - back3.y]); await settle(300)
const home3 = await rect('.acard[data-placed]')
check("× hides the placed card, and its row brings it back at its last spot and size", gone3 && row3 && near(stored3?.at, resized.at, 0.01) && near(stored3?.size, resized.size, 0.01) && near([home3.x, home3.y], [beforeHide.x, beforeHide.y]) && near([home3.w, home3.h], [beforeHide.w, beforeHide.h]), JSON.stringify({ gone3, row3, stored3, resized, beforeHide, home3 }))

// ---------- 7. the card holds still under the pointer (John's recording 2026-11-25): an agent's box just under the card, ----------
// hovering, pressing and double-clicking it must not move it
const still = await ed(() => { const c = document.querySelector('.acard:not([data-placed])'), r = c.getBoundingClientRect(), rest = r.height
  const e = window.__friday, host = document.querySelector('.canvas-host').getBoundingClientRect(), box = e.scene.elements.find((x) => x.id.startsWith('fake_box_') && x.type === 'rectangle')
  const [wx, wy] = e.screenToWorld(r.left - host.left, r.top + rest + 12 - host.top)
  e.moveElements([box.id], wx - box.x, wy - box.y)
  return { top: r.top, x: r.left + r.width / 2, y: r.top + 30, count: e.scene.elements.length } })
await settle(900)
const top0 = (await rect('.acard:not([data-placed])')).y
const tops = []
for (let i = 0; i < 8; i++) { await page.mouse.move(still.x + (i % 2 ? 6 : -6), still.y + i, { steps: 3 }); await settle(120); tops.push(Math.round((await rect('.acard:not([data-placed])')).y)) }
await page.mouse.down(); await settle(400); tops.push(Math.round((await rect('.acard:not([data-placed])')).y)); await page.mouse.up()
await page.mouse.dblclick(still.x, still.y); await settle(400)
const after = await ed(() => ({ count: window.__friday.scene.elements.length, editing: [...document.querySelectorAll('textarea')].some((t) => !t.closest('.ask-box')) }))
check('a card beside an agent\'s box holds still while the pointer rests on it, presses and double-clicks it, and the double-click adds nothing to the board',
  tops.every((t) => Math.abs(t - Math.round(top0)) <= 1) && after.count === still.count && !after.editing, JSON.stringify({ top0: Math.round(top0), tops, before: still.count, after }))


// ---------- 7b. the cards are on the board: every piece of chrome is drawn over them (John, 2026-11-25) ----------
const placedId = await ed(() => document.querySelector('.acard[data-placed]').dataset.card)
const cover = async () => {
  await ed(async (id) => {
    const e = window.__friday, h = document.querySelector('.canvas-host').getBoundingClientRect(), z = e.viewport.zoom
    await window.fridayDesktop.coordinator.resizeCard({ cardId: id, at: e.screenToWorld(-20, -20), size: [(h.width + 40) / z, (h.height + 40) / z], scale: 1 })
  }, placedId)
  await settle(500)
}
const under = (sels) => ed((sels) => sels.map((sel) => {
  const el = document.querySelector(sel)
  if (!el) return sel + ': missing'
  // a tooltip takes no pointer: let it take one while the point is read, to see what is drawn there
  const pe = el.style.pointerEvents
  el.style.pointerEvents = 'auto'
  const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  el.style.pointerEvents = pe
  return hit && el.contains(hit) && !hit.closest('.acard') ? null : sel + ': ' + (hit?.closest('.acard') ? 'card on top' : hit?.className)
}).filter(Boolean), sels)
await page.mouse.move(700, 450); await settle(200)
if (!(await page.$('.minimap[data-open]'))) await page.keyboard.press('Shift+KeyM')
if (await page.$('.agent-card')) await page.keyboard.press(M + '+KeyJ')
await settle(400)
await cover()
const chrome = ['.toolbar-wrap', '.bottom-left .pill-group[aria-label="Zoom"]', '.bottom-left .pill-group[aria-label="History"]', '.minimap', '.sidebar-toggle', '.ap-toggles']
const zc = {}
const sidebar = async (open) => { if (((await page.getAttribute('.app', 'data-sidebar')) === 'open') !== open) { await page.keyboard.press(M + '+KeyB'); await settle(700) } await cover() }
for (const t of ['light', 'dark']) {
  await ed((t) => window.__friday.setTheme(t), t); await settle(300)
  await sidebar(false)
  zc[t + '-closed'] = await under(chrome)
  await shot('17-under-chrome-sidebar-closed-' + t)
  await sidebar(true)
  zc[t + '-open'] = await under([...chrome, '.sidebar'])
  await shot('17-under-chrome-sidebar-open-' + t)
}
await sidebar(false)
await ed(() => window.__friday.setTheme('light')); await settle(200)
check('a card under the chrome is drawn under the toolbar, zoom and history controls, minimap, sidebar and its toggle, and the agents toggle, in light and dark, sidebar open and closed',
  Object.values(zc).every((v) => v.length === 0), JSON.stringify(zc))
await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card'); await settle(500)
const tb = await rect('.toolbar-wrap button')
await page.mouse.move(tb.x + tb.w / 2, tb.y + tb.h / 2); await settle(900)
const over2 = await under(['.agent-card', '.toolbar-wrap .fd-mt-tip'])
await shot('18-under-agent-card-and-tooltip-light')
await page.mouse.move(700, 450)
await ed(() => window.__friday.setSelection(['consumer'])); await settle(200)
await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await settle(500)
const over3 = await under(['.ask-box'])
await shot('18-under-ask-box-light')
await page.keyboard.press('Escape'); await ed(() => window.__friday.setSelection([])); await page.keyboard.press(M + '+KeyJ'); await settle(500)
check('the agent card, a toolbar tooltip and the ask box are drawn over a card too', over2.length === 0 && over3.length === 0, JSON.stringify({ over2, over3 }))
// ---------- 7c. a corner scales the card and its text; a side reflows it (John, 2026-11-25) ----------
// the placed card, 360 × 240 at scale 1, at the top left of the canvas at 100%, so every drag stays inside the window
await ed(() => window.__friday.zoomAt(1)); await settle(200)
const host0 = await rect('.canvas-host')
const reset = (size, scale) => ed(async ([id, size, scale]) => window.fridayDesktop.coordinator.resizeCard({ cardId: id, at: window.__friday.screenToWorld(200, 90), size, scale }), [placedId, size, scale]).then(() => settle(500))
await reset([360, 240], 1)
const P = '.acard[data-placed]'
const look = () => ed((P) => {
  const c = document.querySelector(P), z = window.__friday.viewport.zoom, r = c.getBoundingClientRect(), q = c.querySelector('.an-q').getBoundingClientRect(), hl = c.querySelector('.an-hl').getBoundingClientRect()
  return { k: parseFloat(c.style.getPropertyValue('--an-k')) || 1, w: r.width / z, h: r.height / z, q: q.height / z, hlW: hl.width / z, hlH: hl.height / z, z }
}, P)
const corner = async (dx, dy, shift = false) => {
  const r = await rect(P)
  await page.mouse.move(r.x + r.w + 4, r.y + r.h + 4); if (shift) await page.keyboard.down('Shift'); await page.mouse.down()
  await page.mouse.move(r.x + r.w + 4 + dx, r.y + r.h + 4 + dy, { steps: 8 }); await page.mouse.up(); if (shift) await page.keyboard.up('Shift'); await settle(500)
}
const side = async (dx) => {
  const r = await rect(P)
  await page.mouse.move(r.x + r.w + 4, r.y + r.h / 2); await page.mouse.down(); await page.mouse.move(r.x + r.w + 4 + dx, r.y + r.h / 2, { steps: 6 }); await page.mouse.up(); await settle(500)
}
const k0 = await look()
await corner(k0.w * 0.25, 0)
const k1 = await look(), s1k = await storedCard()
check('a corner drag scales the card and its text together: the box and the 18 px question line grow by the same factor, and the scale is saved', Math.abs(k1.k - k0.k * 1.25) < 0.01 && Math.abs(k1.w / k0.w - 1.25) < 0.01 && Math.abs(k1.h / k0.h - 1.25) < 0.01 && Math.abs(k1.q - 18 * k1.k) < 0.2 && Math.abs(s1k.scale - k1.k) < 1e-6, JSON.stringify({ k0, k1, s1k }))
await both('19-scaled-up')
await side(120)
const k2 = await look()
check('a side drag reflows instead: the box widens, the text keeps its size and the headline takes the new width', Math.abs(k2.k - k1.k) < 1e-6 && Math.abs(k2.w - k1.w - 120) <= 1 && Math.abs(k2.q - k1.q) < 0.1 && k2.hlW > k1.hlW + 100, JSON.stringify({ k1, k2 }))
// right at the largest scale: the font stops at 6× and the box keeps growing, the text reflowing into it (zoomed out: at 6× the box is wider than the window)
await ed(() => window.__friday.zoomAt(0.25)); await settle(400)
const k2z = await look()
await corner(k2z.w * k2z.z * (6 / k2z.k - 1), 0)
const atMax = await look()
check('a corner drag to exactly 6× puts the text at the largest scale', Math.abs(atMax.k - 6) < 1e-6 && Math.abs(atMax.q - 108) < 0.5, JSON.stringify(atMax))
await corner(80, 0)
const pastMax = await look()
check('past 6× the box keeps growing, the text stays at 6× and reflows into the extra width', pastMax.k === 6 && pastMax.w > atMax.w + 150 && Math.abs(pastMax.q - 108) < 0.5 && pastMax.hlW > atMax.hlW + 150, JSON.stringify({ atMax, pastMax }))
await both('20-scaled-max')
// a long answer with Details open, and its code block, at the largest scale: the code wraps, the card never scrolls sideways
await ed((P) => document.querySelector(P + ' .an-more').click(), P); await settle(900)
const codeAt = await ed((P) => { const pre = document.querySelector(P + ' pre.an-code'), b = document.querySelector(P + ' .an-body'); return pre && { wraps: getComputedStyle(pre).whiteSpace, fits: pre.scrollWidth <= pre.clientWidth + 1, body: b.scrollWidth <= b.clientWidth + 1 } }, P)
check('at 6× a code block wraps inside the card (no sideways scroll), and the body scrolls down past the height', codeAt && codeAt.wraps === 'pre-wrap' && codeAt.fits && codeAt.body, JSON.stringify(codeAt))
await both('21-scaled-max-details-code')
// a board zoom multiplies the card's scale, as it does a shape's font
await ed(() => window.__friday.zoomAt(0.5)); await settle(400)
const zoomed = await look()
check('a board zoom multiplies the scale: at 50% the 6× question line is 54 screen px', Math.abs(zoomed.q - 108) < 0.5 && Math.abs(zoomed.q * zoomed.z - 54) < 0.5, JSON.stringify(zoomed))
await both('22-scaled-and-zoomed-50')
await reset([720, 480], 2)
await ed(() => window.__friday.zoomAt(1)); await settle(300)
const pr1 = await rect(P)
await ed(([dx, dy]) => window.__friday.scrollBy(dx, dy), [host0.x + 200 - pr1.x, host0.y + 90 - pr1.y]); await settle(300)
await ed((P) => document.querySelector(P + ' .an-more[data-open]')?.click(), P); await settle(700)
// the smallest scale: a corner drag far inwards (still inside the window) stops at 0.75×
const big = await look()
await corner(-big.w * 0.85, -big.h * 0.85)
const atMin = await look()
check('a corner drag far inwards stops at the smallest scale, 0.75× (the headline at 12 px), the box scaled with it', Math.abs(atMin.k - 0.75) < 1e-6 && Math.abs(atMin.w / big.w - 0.75 / big.k) < 0.01 && Math.abs(atMin.q - 13.5) < 0.2, JSON.stringify({ big, atMin }))
const hits = await ed((P) => {
  const c = document.querySelector(P), at = (b, dy) => { const r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + dy)?.closest('button') === b }
  const more = c.querySelector('.an-more'), x = c.querySelector('button[aria-label="Hide"]').getBoundingClientRect()
  return { more: [at(more, -11.5), at(more, 11.5)], moreH: more.getBoundingClientRect().height, x: [x.width, x.height] }
}, P)
// Reply is in the newest turn's footer: this small card scrolls, so bring its end into view first, then go back up
await ed((P) => { const b = document.querySelector(P + ' .an-body'); b.scrollTop = b.scrollHeight }, P)
await page.mouse.move((await rect(P)).x + 40, (await rect(P)).y + 30); await settle(400)
const replyHit = await ed((P) => { const b = document.querySelector(P + ' .an-reply'), r = b.getBoundingClientRect(); return [-11.5, 11.5].map((dy) => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + dy)?.closest('button') === b) }, P)
await ed((P) => { document.querySelector(P + ' .an-body').scrollTop = 0 }, P)
check('at 0.75× × stays 26 px, and Details and Reply keep a 24 px hit height though they draw at 18 px', hits.x.join() === '26,26' && Math.abs(hits.moreH - 18) < 0.2 && hits.more.every(Boolean) && replyHit.every(Boolean), JSON.stringify({ hits, replyHit }))
await both('23-scaled-min')
// the reply field under the smallest card, at 50%: still wide enough to type in
await ed(() => window.__friday.zoomAt(0.5)); await settle(400)
const qr = await rect(P + ' .an-q'); await page.mouse.click(qr.x + 10, qr.y + qr.h / 2); await settle(300)
await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await settle(500)
const field = await ed((P) => { const b = document.querySelector('.ask-box').getBoundingClientRect(), c = document.querySelector(P).getBoundingClientRect(); return { box: b.width, card: c.width, left: Math.round(b.left - c.left) } }, P)
check('the reply field under a small card is still 280 px wide, at the card\'s left edge', field.card < 280 && field.box === 280 && field.left === 0, JSON.stringify(field))
await both('24-scaled-min-reply')
await page.keyboard.press('Escape'); await ed(() => window.__friday.zoomAt(1)); await settle(400)
const pr2 = await rect(P)
await ed(([dx, dy]) => window.__friday.scrollBy(dx, dy), [host0.x + 200 - pr2.x, host0.y + 90 - pr2.y]); await settle(300)
// Shift frees a corner: both sides move, the text reflows at the same scale
await corner(200, 0)
const midK = await look()
await corner(80, 60, true)
const freed = await look()
check('Shift frees a corner: the box takes the pointer on both axes and the scale stays', Math.abs(freed.k - midK.k) < 1e-6 && Math.abs(freed.w - midK.w - 80) <= 1 && Math.abs(freed.h - midK.h - 60) <= 1, JSON.stringify({ midK, freed }))
const scaled = await storedCard()

// ---------- 8. a relaunch: the scaled card comes back at its size, its scale and its spot ----------
await ed(() => window.__fridayBoards.flush())
await app.close()
await launch()
await page.waitForSelector('.acard[data-sized]', { timeout: 10000 }).catch(() => {})
await settle(800)
const relaunched = await ed(async () => { const c = document.querySelector('.acard[data-sized]'), s = await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId()), k = s.cards.find((x) => x.id === c?.dataset.card)
  return c && { w: c.offsetWidth, h: c.offsetHeight, size: k?.size, at: k?.at, scale: k?.scale, k: parseFloat(c.style.getPropertyValue('--an-k')), q: c.querySelector('.an-q').getBoundingClientRect().height / window.__friday.viewport.zoom } })
check('after a relaunch the scaled card has its saved size, scale and spot, and its text at that scale', relaunched && near(relaunched.size, scaled.size) && near(relaunched.at, scaled.at) && Math.abs(relaunched.w - scaled.size[0]) <= 1 && Math.abs(relaunched.h - scaled.size[1]) <= 1 && relaunched.scale === scaled.scale && relaunched.k === scaled.scale && Math.abs(relaunched.q - 18 * scaled.scale) < 0.2, JSON.stringify({ relaunched, scaled }))

// ---------- end ----------
await app.close()
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (errors.length ? '; page errors: ' + errors.join(' | ') : ''))
process.exit(failed.length || errors.length ? 1 : 0)

// The pointer reaches an answer card on a board whose live maths layer has loaded (FRID: #27 lifted the canvas
// overlay to z-index 2, over the answer layer at 1, and every press went to the board). Real mouse events only:
// click Details, select and copy its text, drag the card by its header, resize it by its right edge, Reply, and the
// chrome still draws over the card.
// node test/answer-card-pointer-e2e.mjs     FRIDAY_E2E_DPR=2: Retina.
import { _electron as electron } from 'playwright-core'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const dpr = process.env.FRIDAY_E2E_DPR
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-card-pointer-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'cards' }
delete env.FRIDAY_ENABLE_CODEX
const M = process.platform === 'darwin' ? 'Meta' : 'Control'

const app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
const errors = []
try {
  const page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  const ed = (fn, arg) => page.evaluate(fn, arg)
  const settle = (ms = 200) => page.waitForTimeout(ms)
  const rect = (sel) => ed((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null }, sel)
  const mid = (r) => [r.x + r.w / 2, r.y + r.h / 2]
  const drag = async ([x, y], dx, dy) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 6 }); await page.mouse.up(); await settle(400) }

  // a shape to ask about, and a board text with maths in it, so the live maths layer (embeds.css) loads
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(400)
  await ed(() => {
    const e = window.__friday, [x, y] = e.screenToWorld(240, 330)
    const base = { angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], locked: false }
    e.scene.add({ ...base, id: 'consumer', type: 'rectangle', x, y, width: 200, height: 72, rounded: true })
    e.scene.add({ ...base, id: 'note', type: 'text', x, y: y + 400, width: 300, height: 25, text: 'the slope of $e^x$ is $e^x$', fontSize: 20, fontFamily: 'hand', textAlign: 'left', verticalAlign: 'top', lineHeight: 1.25, containerId: null, rounded: false })
    e.commit?.(); e.invalidate(); e.setSelection(['consumer'])
  })
  await settle()
  const maths = await page.waitForSelector('.board-embeds', { state: 'attached', timeout: 10000 }).then(() => true, () => false)
  check('the board has its live maths layer', maths)

  await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await page.keyboard.type('why does it retry 3 times?'); await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('.an-item').length && !document.querySelector('.an-item[data-status="working"]'), null, { timeout: 20000 }); await settle(800)

  const q0 = await rect('.an-q')
  const hit = await ed(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.acard'), mid(q0))
  check('the pointer over the card reaches the card, not the canvas', hit)

  await page.mouse.click(...mid(await rect('.an-more'))); await settle(900)
  const details = await ed(() => ({ open: document.querySelector('.an-more')?.getAttribute('aria-expanded'), h: document.querySelector('.an-a')?.offsetHeight ?? 0 }))
  check('a click on Details opens the rest of the answer', details.open === 'true' && details.h > 0, JSON.stringify(details))
  // every open Details shows whole: it has its full height, and it sits inside the card's body, none of it scrolled out
  // of sight. A resized card is its saved height (Details closed) plus the open Details at the card's scale, exactly.
  const fit = () => ed(() => {
    const c = document.querySelector('.acard'), body = c.querySelector('.an-body').getBoundingClientRect(), k = parseFloat(c.style.getPropertyValue('--an-k')) || 1
    const open = [...c.querySelectorAll('.an-a[data-open]')], base = parseFloat(c.style.getPropertyValue('--an-base'))
    const whole = open.every((a) => { const r = a.getBoundingClientRect(); return a.offsetHeight === a.scrollHeight && r.top >= body.top - 0.5 && r.bottom <= body.bottom + 0.5 })
    const sum = open.reduce((s, a) => s + a.scrollHeight, 0)
    return { n: open.length, whole, k, h: c.offsetHeight, exact: c.hasAttribute('data-sized') ? Math.abs(c.offsetHeight - (base + sum * k)) <= 1 : c.offsetHeight >= c.querySelector('.an-body').scrollHeight * k - 1 }
  })
  const shown = await fit()
  check('the card grows to show the whole of the open Details (a short card)', shown.n === 1 && shown.whole && shown.exact, JSON.stringify(shown))

  // the card's text selects and copies when focused, while the asked-about shape stays selected on the board
  const clip = () => app.evaluate(({ clipboard }) => clipboard.readText())
  const picked = () => ed(() => window.getSelection().toString())
  const isFocused = () => ed(() => document.querySelector('.acard')?.hasAttribute('data-focus'))
  const hl0 = await rect('.acard')
  const hl = await rect('.an-hl p')
  await drag([hl.x + 2, hl.y + 4], Math.min(hl.w - 4, 160), 0)
  const sel1 = await picked(), hlAfter = await rect('.acard')
  await page.keyboard.press(M + '+KeyC'); await settle()
  const clip1 = await clip()
  check('a drag across the headline of a focused card selects it without moving the card, and ⌘C copies that text', sel1.length > 3 && clip1 === sel1 && Math.abs(hlAfter.x - hl0.x) < 1 && Math.abs(hlAfter.y - hl0.y) < 1 && (await ed(() => window.__friday.selected().length)) === 1, JSON.stringify({ sel1, clip1, hl0, hlAfter }))
  const code = await rect('.an-a pre')
  await drag([code.x + 12, code.y + 12], Math.min(code.w - 24, 140), 0)
  const sel2 = await picked(), codeAfter = await rect('.acard')
  await page.keyboard.press(M + '+KeyC'); await settle()
  check('a code block on a focused card selects and copies without moving the card', sel2.length > 3 && (await clip()) === sel2 && Math.abs(codeAfter.x - hl0.x) < 1 && Math.abs(codeAfter.y - hl0.y) < 1, JSON.stringify({ sel2, hl0, codeAfter }))
  const q = await rect('.an-q')
  await page.mouse.dblclick(q.x + 12, q.y + q.h / 2); await settle()
  const word = await picked()
  check('a double-click on the question selects a word', /^\w+\s?$/.test(word), JSON.stringify(word))
  await page.mouse.click(160, 820); await settle()
  check('a press on the board clears focus and lets go of the text', !(await isFocused()) && (await picked()) === '')

  // unfocused card: dragging over text (.an-a or .an-hl) moves the card and selects no text
  const u0 = await rect('.acard'), ua = await rect('.an-a pre')
  await drag([ua.x + 12, ua.y + 12], 45, 25)
  const u1 = await rect('.acard')
  check('dragging on .an-a of an unfocused card moves it and selects no text', Math.round(u1.x - u0.x) === 45 && Math.round(u1.y - u0.y) === 25 && (await picked()) === '', JSON.stringify({ u0, u1, sel: await picked() }))
  await page.mouse.click(160, 820); await settle()
  const u2 = await rect('.acard'), uhl = await rect('.an-hl p')
  await drag([uhl.x + 12, uhl.y + 6], -45, -25)
  const u3 = await rect('.acard')
  check('clicking outside returns to drag-anywhere mode; dragging on .an-hl moves it and selects no text', Math.round(u3.x - u2.x) === -45 && Math.round(u3.y - u2.y) === -25 && (await picked()) === '', JSON.stringify({ u2, u3, sel: await picked() }))

  // clicking an unfocused card without dragging focuses it, so the next drag on text selects without moving
  await page.mouse.click(160, 820); await settle()
  const f0 = await rect('.acard'), fhl = await rect('.an-hl p')
  await page.mouse.click(fhl.x + 12, fhl.y + 6); await settle()
  await drag([fhl.x + 2, fhl.y + 4], Math.min(fhl.w - 4, 140), 0)
  const f1 = await rect('.acard'), fsel = await picked()
  check('clicking to focus then dragging on .an-hl selects text and does not move the card', (await isFocused()) && fsel.length > 3 && Math.abs(f1.x - f0.x) < 1 && Math.abs(f1.y - f0.y) < 1, JSON.stringify({ fsel, f0, f1 }))
  await page.mouse.click(160, 820); await settle()

  const c0 = await rect('.acard')
  await drag([c0.x + c0.w / 2, c0.y + 5], 60, 40)
  const c1 = await rect('.acard')
  check('a drag on the header moves the card with the pointer', Math.round(c1.x - c0.x) === 60 && Math.round(c1.y - c0.y) === 40, JSON.stringify({ c0, c1 }))

  await drag([c1.x + c1.w + 4, c1.y + c1.h / 2], 80, 0)
  const c2 = await rect('.acard')
  check('a drag on the right edge resizes the card; its left and top stay put', Math.round(c2.w - c1.w) === 80 && Math.abs(c2.x - c1.x) < 1 && Math.abs(c2.y - c1.y) < 1, JSON.stringify({ c1, c2 }))
  const sized = await fit()
  check('a resized card still shows the whole of its open Details', sized.n === 1 && sized.whole && sized.exact, JSON.stringify(sized))

  // a corner drag scales the card and its text (k): the open Details count at that scale, so they show whole, and the
  // card shrinks back to its saved height when they close and grows to fit again when they open (John, 2026-11-27)
  await drag([c2.x + c2.w / 2, c2.y + 5], 560 - c2.x, 120 - c2.y)
  const c3 = await rect('.acard')
  await drag([c3.x + c3.w + 4, c3.y + c3.h + 4], c3.w * 0.3, 0)
  const scaled = await fit()
  check('a card scaled up by its corner shows the whole of its open Details', scaled.k > 1.2 && scaled.n === 1 && scaled.whole && scaled.exact, JSON.stringify(scaled))
  const more = () => ed(() => document.querySelector('.acard .an-more').getBoundingClientRect()).then((r) => [r.x + r.width / 2, r.y + r.height / 2])
  await page.mouse.click(...await more()); await settle(900)
  const shut = await ed(() => { const c = document.querySelector('.acard'); return { h: c.offsetHeight, base: parseFloat(c.style.getPropertyValue('--an-base')) } })
  check('closing Details shrinks the scaled card back to its saved height', shut.base > 0 && Math.abs(shut.h - shut.base) <= 1, JSON.stringify(shut))
  await page.mouse.click(...await more()); await settle(900)
  const again = await fit()
  check('opening Details again grows the scaled card to fit them', again.n === 1 && again.whole && again.exact, JSON.stringify(again))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.mouse.click(...await more()); await settle(80); await page.mouse.click(...await more()); await settle(80)
  const instant = await fit()
  check('with reduced motion Details open and the card fits them at once, without the spring', instant.n === 1 && instant.whole && instant.exact, JSON.stringify(instant))
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  // John's card: a long thread of follow-ups in the scaled card, its body scrolled; Details on the newest turn shows whole
  for (const q of ['would 5 be safer?', 'and with jitter?']) {
    const n = await ed(() => document.querySelectorAll('.acard .an-item').length)
    const lastQ = await ed(() => { const r = [...document.querySelectorAll('.acard .an-q')].at(-1).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })
    await page.mouse.click(...lastQ); await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea')
    await page.keyboard.type(q); await page.keyboard.press('Enter')
    await page.waitForFunction((n) => document.querySelectorAll('.acard .an-item').length === n + 1 && !document.querySelector('.an-item[data-status="working"]'), n, { timeout: 20000 }); await settle(800)
  }
  await ed(() => { const b = document.querySelector('.acard .an-body'); b.scrollTop = b.scrollHeight }); await settle(200)
  const last = () => ed(() => [...document.querySelectorAll('.acard .an-more')].at(-1).getBoundingClientRect()).then((r) => [r.x + r.width / 2, r.y + r.height / 2])
  await page.mouse.click(...await last()); await settle(900)
  const long = await fit()
  check('in a long thread of follow-ups, Details on the newest turn shows whole', long.n === 1 && long.whole && long.exact && (await ed(() => document.querySelectorAll('.acard .an-item').length)) === 3, JSON.stringify(long))
  await page.mouse.click(...await last()); await settle(900)
  // this card is resized and scaled, so any turn's pill can scroll level with the tools: every pill leaves them their lane
  const lanes = await ed(() => {
    const c = document.querySelector('.acard'), tools = c.querySelector('.an-head').getBoundingClientRect()
    return { sized: c.hasAttribute('data-sized'), tools: tools.left, pills: [...c.querySelectorAll('.an-prompt')].map((p) => p.getBoundingClientRect().right), lines: [...c.querySelectorAll('.an-item')].map((i) => getComputedStyle(i).boxShadow !== 'none') }
  })
  check('in a resized, scaled thread no turn\'s prompt pill reaches under the tools, and a line sets each follow-up apart', lanes.sized && lanes.pills.length === 3 && lanes.pills.every((r) => r <= lanes.tools) && lanes.lines.join() === 'false,true,true', JSON.stringify(lanes))

  await page.mouse.click(...mid(await rect('.acard .an-reply')))
  const reply = await page.waitForSelector('.ask-box textarea', { timeout: 3000 }).then(() => true, () => false)
  check('a click on Reply opens the reply box', reply)
  await page.keyboard.press('Escape'); await settle(400)

  // drag the card under the zoom pill: the chrome draws over it and takes the pointer there
  const pill = mid(await rect('.bottom-left .zoom-value')), q2 = await rect('.acard')
  await drag([q2.x + 20, q2.y + 5], pill[0] - q2.x - 10, pill[1] - q2.y - 15)
  const under = await ed(([x, y]) => {
    const card = document.querySelector('.acard').getBoundingClientRect(), el = document.elementFromPoint(x, y)
    return { covered: x > card.left && x < card.right && y > card.top && y < card.bottom, chrome: !!el?.closest('.bottom-left') }
  }, pill)
  check('the chrome still draws over a card under it', under.covered && under.chrome, JSON.stringify(under))

  // whole-board card and ⌘E ask popover stay clear of the open floating sidebar and track collapse/reopen
  if ((await page.getAttribute('.app', 'data-sidebar')) !== 'open') { await page.keyboard.press(M + '+KeyB'); await settle(300) }
  await page.mouse.click(900, 200); await settle(200)
  await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await settle(150)
  const askClear = await ed(() => {
    const sb = document.querySelector('.sidebar').getBoundingClientRect(), box = document.querySelector('.ask-box').getBoundingClientRect()
    return { sbRight: Math.round(sb.right), boxLeft: Math.round(box.left) }
  })
  check('whole-board ⌘E popover opens clear of the open floating sidebar', askClear.boxLeft >= askClear.sbRight + 12, JSON.stringify(askClear))
  await page.keyboard.type('what is the riskiest part of this board?'); await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.acard[data-viewport]') && !document.querySelector('.acard[data-viewport] .an-item[data-status="working"]'), null, { timeout: 20000 }); await settle(500)
  const wbPos = () => ed(() => {
    const c = document.querySelector('.acard[data-viewport]').getBoundingClientRect()
    const bl = document.querySelector('.bottom-left').getBoundingClientRect()
    const sb = document.querySelector('.sidebar').getBoundingClientRect()
    return { cardLeft: Math.round(c.left), pillsLeft: Math.round(bl.left), sbRight: Math.round(sb.right) }
  })
  const wbOpen = await wbPos()
  check('whole-board card sits clear of the open floating sidebar, aligned with bottom-left pills', wbOpen.cardLeft === wbOpen.pillsLeft && wbOpen.cardLeft >= wbOpen.sbRight + 12, JSON.stringify(wbOpen))
  await page.keyboard.press(M + '+KeyB'); await settle(300)
  const wbShut = await wbPos()
  check('whole-board card shifts back to the left edge when the sidebar collapses', wbShut.cardLeft === 12 && wbShut.cardLeft === wbShut.pillsLeft, JSON.stringify(wbShut))
  await page.click('.sidebar-toggle'); await settle(600)
  const wbSpring = await wbPos()
  check('whole-board card follows the animated sidebar reopen', wbSpring.cardLeft === wbSpring.pillsLeft && wbSpring.cardLeft >= wbSpring.sbRight + 12, JSON.stringify(wbSpring))

  // panning an agent-drawn shape (in avoid) across the whole-board card's leftEdge never moves or teleports the card
  await ed(() => window.__friday.setSelection(['consumer'])); await settle(150)
  const nBefore = await ed(() => document.querySelectorAll('.an-item').length)
  await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea')
  await page.keyboard.type('add a dead-letter queue'); await page.keyboard.press('Enter')
  await page.waitForFunction((n) => document.querySelectorAll('.an-item').length > n && !document.querySelector('.an-item[data-status="working"]'), nBefore, { timeout: 20000 }); await settle(500)
  const panCheck = await ed(async () => {
    const e = window.__friday
    const drawn = e.scene.elements.find((el) => el.type === 'rectangle' && el.id !== 'consumer')
    if (!drawn) return { ok: false, reason: 'no drawn shape' }
    const card = () => { const r = document.querySelector('.acard[data-viewport]').getBoundingClientRect(); return { left: r.left, top: r.top } }
    const start = card()
    const layerLeft = document.querySelector('.answer-layer').getBoundingClientRect().left
    const leftEdge = start.left - layerLeft
    const samples = []
    for (const dx of [-2, -0.3, 0, 0.3, 2]) {
      const z = e.viewport.zoom
      e.viewport = { zoom: z, scrollX: (leftEdge + dx) / z - drawn.x, scrollY: 150 / z - drawn.y }
      e.invalidate()
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const now = card()
      samples.push({ dx, dLeft: Math.abs(now.left - start.left), dTop: Math.abs(now.top - start.top) })
    }
    return { ok: samples.every((s) => s.dLeft < 0.5 && s.dTop < 0.5), start, samples }
  })
  check('panning an agent-drawn shape across leftEdge keeps the whole-board card completely fixed', panCheck.ok, JSON.stringify(panCheck))

  // ---------- what a zoom frame costs, on a fresh board with two cards beside their shapes ----------
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(600)
  await ed(() => {
    const e = window.__friday
    e.viewport = { zoom: 1, scrollX: 0, scrollY: 0 }
    const base = { angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], locked: false, type: 'rectangle', width: 160, height: 64, rounded: true }
    // q leaves room under its card, at 120% too, for the reply box: at the window's bottom the box moves up over the card
    for (const [id, y] of [['p', 160], ['q', 470]]) { const [x, wy] = e.screenToWorld(360, y); e.scene.add({ ...base, id, x, y: wy }) }
    e.commit?.(); e.invalidate()
  })
  for (const [i, id] of ['p', 'q'].entries()) {
    await ed((id) => window.__friday.setSelection([id]), id); await settle(150)
    await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await page.keyboard.type('what does ' + id + ' do?'); await page.keyboard.press('Enter')
    await page.waitForFunction((n) => document.querySelectorAll('.acard').length === n && !document.querySelector('.an-item[data-status="working"]'), i + 1, { timeout: 20000 }); await settle(600)
  }
  await ed(() => window.__friday.setSelection([])); await settle(800)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'LayoutCount').value
  await ed(() => { window.__leaders = [...document.querySelector('.an-leaders').children] })
  const l0 = await layouts()
  await ed(async () => {
    const e = window.__friday
    for (let f = 1; f <= 30; f++) { e.viewport = { ...e.viewport, zoom: 1 - f / 200 }; e.invalidate(); await new Promise((r) => requestAnimationFrame(r)) }
  })
  const laid = (await layouts()) - l0
  check('30 zoom frames with two cards lay the page out about once a frame, not once per card', laid <= 40, laid + ' layouts')
  const same = await ed(() => { const now = [...document.querySelector('.an-leaders').children]; return { n: now.length, same: now.every((el, i) => el === window.__leaders[i]) } })
  check('each card keeps its leader line and dot, changed in place', same.n === 4 && same.same, JSON.stringify(same))

  await settle(400)
  await page.mouse.click(...mid(await rect('.acard .an-q'))); await settle(200)
  const handles = await ed(async () => {
    const e = window.__friday, frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const [a, b] = document.querySelectorAll('.acard'), z = (el) => Number(el.style.getPropertyValue('--an-z'))
    const to = async (zoom) => { e.viewport = { ...e.viewport, zoom }; e.invalidate(); await frames() }
    await to(0.7)
    const during = { zoom: 0.7, focused: z(a), other: z(b) }
    await new Promise((r) => setTimeout(r, 300))
    const rested = z(b)
    await to(0.6)
    // button 2: it focuses the card without starting a drag
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 })); await frames()
    return { during, rested, gained: z(b) }
  })
  check('a zoom sizes the focused card\'s handles on its frame, and the other card\'s once it rests', handles.during.focused === 0.7 && handles.during.other !== 0.7 && handles.rested === 0.7, JSON.stringify(handles))
  check('a card that gains focus gets its handle size at once', handles.gained === 0.6, JSON.stringify(handles))

  // the reply box sits under its card at the card's width (at least 280 px), and stays there through a zoom
  await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await settle(500)
  const under2 = () => ed(() => {
    const c = document.querySelector('.acard[data-focus]').getBoundingClientRect(), b = document.querySelector('.ask-box')
    const stage = b.offsetParent.getBoundingClientRect()
    return { dx: Math.round(b.offsetLeft - (c.left - stage.left)), dy: Math.round(b.offsetTop - (c.bottom - stage.top)), dw: Math.round(b.offsetWidth - Math.max(c.width, 280)), room: Math.round(stage.height - 12 - b.offsetHeight - (b.offsetTop)) }
  })
  const opened = await under2()
  await ed(() => { const e = window.__friday; e.viewport = { ...e.viewport, zoom: 1.2 }; e.invalidate() }); await settle(500)
  const zoomed = await under2()
  check('the reply box sits under its card at its width, and follows it through a zoom', [opened, zoomed].every((r) => Math.abs(r.dx) <= 1 && Math.abs(r.dy - 8) <= 1 && Math.abs(r.dw) <= 1), JSON.stringify({ opened, zoomed }))
  await page.keyboard.press('Escape'); await settle(300)

  // reduced motion: a shape now in a card's way moves the card there at once (it once recursed until the stack ran out)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await ed(() => { const e = window.__friday; e.viewport = { zoom: 1, scrollX: 0, scrollY: 0 }; e.invalidate() }); await settle(300)
  const before = await rect('.acard')
  await ed(() => {
    const e = window.__friday, s = e.scene.get('p')
    e.scene.add({ ...s, id: 'in-the-way', x: s.x + s.width + 16, y: s.y + s.height / 2 - 8, width: 16, height: 16 }); e.commit?.(); e.invalidate()
  })
  await settle(400)
  const after = await rect('.acard')
  check('with reduced motion a card moves out of a new shape\'s way at once', !!after && Math.hypot(after.x - before.x, after.y - before.y) > 40 && !errors.length, JSON.stringify({ before, after, errors }))
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  // ---------- a long question: two lines with "more", its own zone, and the footer under the whole answer ----------
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(600)
  await ed(() => {
    const e = window.__friday
    e.viewport = { zoom: 1, scrollX: 0, scrollY: 0 }
    const [x, y] = e.screenToWorld(360, 200)
    e.scene.add({ angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], locked: false, type: 'rectangle', id: 'long', x, y, width: 160, height: 64, rounded: true })
    e.commit?.(); e.invalidate(); e.setSelection(['long'])
  })
  await settle()
  const LONG = 'Walk me through why the consumer retries a failed charge three times before it drops the job, what happens to the payload after the last attempt, whether the backoff between the attempts is exponential or fixed, and what we would have to change so that nothing is silently lost in production.'
  await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await page.keyboard.type(LONG); await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('.acard .an-item').length === 1 && !document.querySelector('.an-item[data-status="working"]'), null, { timeout: 20000 }); await settle(800)
  const blank = () => page.mouse.click(900, 840).then(() => settle(300))
  await ed(() => window.__friday.setSelection([])); await blank()
  const prompt = () => ed(() => {
    const c = document.querySelector('.acard'), q = c.querySelector('.an-q'), b = c.querySelector('.an-expand'), r = c.getBoundingClientRect()
    return { lines: Math.round(q.clientHeight / 18), cut: q.scrollHeight > q.clientHeight + 1, button: b?.textContent ?? null, expanded: b?.getAttribute('aria-expanded') ?? null,
      focus: c.hasAttribute('data-focus'), x: Math.round(r.x), y: Math.round(r.y), details: c.querySelector('.an-more')?.getAttribute('aria-expanded') }
  })
  const clamped = await prompt()
  check('a long question is cut at two lines, with "more"', clamped.lines === 2 && clamped.cut && clamped.button === 'more' && clamped.expanded === 'false' && !clamped.focus, JSON.stringify(clamped))
  // the tools have a lane of their own beside the prompt pill: neither the pill, the question nor "more" reaches under them
  const lane = await ed(() => {
    const c = document.querySelector('.acard'), r = (s) => c.querySelector(s).getBoundingClientRect(), pill = r('.an-prompt'), tools = r('.an-head'), card = c.getBoundingClientRect()
    return { q: r('.an-q').right, more: r('.an-expand').right, pill: pill.right, tools: tools.left, left: pill.left - card.left, top: pill.top - card.top, right: card.right - tools.right, radius: getComputedStyle(c.querySelector('.an-prompt')).borderTopLeftRadius }
  })
  check('the card\'s tools never overlap the prompt pill, the question or "more": 8 px between pill and tools', lane.q <= lane.tools && lane.more <= lane.tools && Math.abs(lane.tools - lane.pill - 8) < 0.5, JSON.stringify(lane))
  check('the prompt is a rounded pill, 14 px under the card\'s top and 16 px in from its sides', lane.radius === '11px' && Math.abs(lane.top - 14) < 0.5 && Math.abs(lane.left - 16) < 0.5 && Math.abs(lane.right - 16) < 0.5, JSON.stringify(lane))
  // the button follows the last words that show: px from their end (and the 10 px ellipsis of a cut line) to the button
  const tuck = () => ed(() => {
    const q = document.querySelector('.acard .an-q'), b = document.querySelector('.acard .an-expand').getBoundingClientRect(), box = q.getBoundingClientRect(), text = document.createRange()
    text.selectNodeContents(q)
    const line = [...text.getClientRects()].filter((r) => r.bottom > box.bottom - 12 && r.top < box.bottom - 6)
    const cut = !q.hasAttribute('data-full')
    return { gap: b.left - Math.max(...line.map((r) => r.right)) - (cut ? 10 : 0), onLine: Math.abs(b.bottom - box.bottom) < 1 }
  })
  const near = (t) => t.onLine && t.gap >= 4 && t.gap <= 10
  const moreAt = await tuck()
  check('"more" sits right after the cut text, at most 10 px from it', near(moreAt), JSON.stringify(moreAt))

  await page.mouse.click(...mid(await rect('.acard .an-expand'))); await settle(500)
  const full = await prompt()
  check('"more" on an unfocused card shows the whole question, without moving or focusing the card', full.lines > 2 && !full.cut && full.button === 'less' && full.expanded === 'true' && !full.focus && full.x === clamped.x && full.y === clamped.y, JSON.stringify(full))
  const lessAt = await tuck()
  check('"less" sits right after the end of the whole question, at most 10 px from it', near(lessAt), JSON.stringify(lessAt))
  await drag(mid(await rect('.acard .an-expand')), 40, 30)
  const held = await prompt()
  check('a drag that starts on "less" does not move the card', held.x === clamped.x && held.y === clamped.y, JSON.stringify(held))

  // the footer sits under the whole answer, closed and open
  const zones = () => ed(() => {
    const c = document.querySelector('.acard'), r = (s) => c.querySelector(s).getBoundingClientRect(), res = c.querySelector('.an-res')
    return { gap: res.getBoundingClientRect().top - r('.an-prompt').bottom, last: res.lastElementChild.className, hl: r('.an-hl').bottom, a: r('.an-a').height, aTop: r('.an-a').top, aBottom: r('.an-a').bottom, row: r('.an-row').top, more: r('.an-more').left, reply: r('.an-reply').left }
  })
  const shutZones = await zones()
  check('the answer is its own zone 14 px under the prompt pill, and its footer is last: Details left, Reply right', Math.abs(shutZones.gap - 14) < 0.5 && shutZones.last === 'an-row' && shutZones.row >= shutZones.hl && shutZones.more < shutZones.reply, JSON.stringify(shutZones))
  await page.mouse.click(...mid(await rect('.acard .an-more'))); await settle(900)
  const openZones = await zones()
  check('open Details sit right under the headline, and the footer moves below them', openZones.a > 0 && Math.abs(openZones.aTop - openZones.hl) < 1 && openZones.row >= openZones.aBottom - 0.5, JSON.stringify(openZones))

  // focused: the same button, and the card keeps its state
  const qr = await rect('.acard .an-q')
  await page.mouse.click(qr.x + 12, qr.y + 9); await settle(300)
  await page.mouse.click(...mid(await rect('.acard .an-expand'))); await settle(500)
  const recut = await prompt()
  check('"less" on a focused card cuts the question again; the card stays focused, in place, its Details open', recut.lines === 2 && recut.button === 'more' && recut.focus && recut.x === clamped.x && recut.y === clamped.y && recut.details === 'true', JSON.stringify(recut))

  const againAt = await tuck()
  check('cut again, "more" is back beside the text', near(againAt), JSON.stringify(againAt))

  await blank()
  const g0 = await prompt(), gq = await rect('.acard .an-q')
  await drag([gq.x + 12, gq.y + 9], 45, 25)
  const g1 = await prompt()
  check('a drag on the question of an unfocused card moves it', g1.x - g0.x === 45 && g1.y - g0.y === 25, JSON.stringify({ g0, g1 }))

  // ---------- "more" and "less" slide the question's height, and a second press turns it around ----------
  // presses the button in the page and reads the height on every frame until it rests; turnAt presses it again mid-way
  const slide = (turnAt) => ed(async (turnAt) => {
    const q = document.querySelector('.acard .an-q'), b = () => document.querySelector('.acard .an-expand')
    const h = () => parseFloat(getComputedStyle(q).height)
    const start = h(), seen = [], t0 = performance.now()
    let turn = null
    b().click()
    while (performance.now() - t0 < 700) {
      await new Promise(requestAnimationFrame)
      seen.push({ h: h(), full: q.hasAttribute('data-full') })
      if (turnAt && !turn && performance.now() - t0 >= turnAt) {
        const before = h()
        b().click()
        await Promise.resolve()
        turn = { before, after: h(), at: seen.length }
      }
    }
    return { start, seen, turn, end: h(), inline: q.style.height, full: q.hasAttribute('data-full'), label: b().textContent }
  }, turnAt)
  const between = (s, lo, hi) => s.seen.filter((f) => f.h > lo + 0.5 && f.h < hi - 0.5)
  const steady = (hs, dir) => hs.every((x, i) => i === 0 || (x - hs[i - 1]) * dir >= -0.1)
  const brief = (s) => JSON.stringify({ ...s, seen: s.seen.map((f) => Math.round(f.h * 10) / 10).slice(0, 24) })

  const opening = await slide()
  const fullH = opening.end
  check('"more" slides the question open through the heights between, and settles at the whole of it', opening.start === 36 && fullH > 36 && between(opening, 36, fullH).length >= 3 && steady(opening.seen.map((f) => f.h), 1) && opening.inline === '' && opening.full && opening.label === 'less', brief(opening))
  const closing = await slide()
  const shrinking = between(closing, 36, fullH)
  check('"less" slides it closed with the text unclamped on the way, and settles at two lines', closing.start === fullH && closing.end === 36 && shrinking.length >= 3 && shrinking.every((f) => f.full) && steady(closing.seen.map((f) => f.h), -1) && closing.inline === '' && !closing.full && closing.label === 'more', brief(closing))
  await settle(100)
  const slidAt = await tuck(), slid = await prompt()
  check('after the slide closed, "more" is back beside the cut text', slid.lines === 2 && slid.cut && near(slidAt), JSON.stringify({ slid, slidAt }))
  const turned = await slide(40)
  const rest = turned.seen.slice(turned.turn?.at ?? 0).map((f) => f.h)
  check('a press mid-slide turns it around from where it is, without a jump', turned.turn && turned.turn.before > 36.5 && turned.turn.before < fullH - 0.5 && Math.abs(turned.turn.after - turned.turn.before) < 0.5 && steady(rest, -1) && rest[0] <= turned.turn.before + 0.1 && turned.end === 36 && turned.inline === '' && !turned.full && turned.label === 'more', brief(turned))

  await page.emulateMedia({ reducedMotion: 'reduce' })
  const still = await slide()
  const stillShut = await slide()
  check('with reduced motion the question opens and closes at once', between(still, 36, still.end).length === 0 && still.seen[0].h === fullH && still.inline === '' && stillShut.seen[0].h === 36 && !stillShut.full, brief(still))
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  const w0 = await rect('.acard')
  await drag([w0.x + w0.w + 4, w0.y + w0.h / 2], -30, 0)
  // this width's cut line can fill its box, so compare "more" with where it sat before the slide, not with the text
  const place = () => ed(() => {
    const q = document.querySelector('.acard .an-q').getBoundingClientRect(), b = document.querySelector('.acard .an-expand').getBoundingClientRect()
    return { x: Math.round((b.left - q.left) * 10) / 10, y: Math.round((b.bottom - q.bottom) * 10) / 10 }
  })
  const placed = await place()
  const wide = await slide()
  const wideShut = await slide()
  await settle(100)
  const replaced = await place(), isSized = await ed(() => document.querySelector('.acard').hasAttribute('data-sized'))
  check('in a resized card the question slides open and closed too, and "more" returns beside the text', isSized && wide.end > 36 && between(wide, 36, wide.end).length >= 3 && wide.inline === '' && wideShut.end === 36 && !wideShut.full && replaced.x === placed.x && replaced.y === placed.y, JSON.stringify({ isSized, open: wide.end, shut: wideShut.end, placed, replaced }))

  // the card keeps its blur on every frame of a zoom and a pan
  const glass = await ed(async () => {
    const e = window.__friday, c = document.querySelector('.acard'), seen = new Set()
    for (let i = 0; i < 20; i++) {
      e.viewport = { zoom: 1 - i * 0.01, scrollX: i * 4, scrollY: i * 2 }; e.invalidate()
      await new Promise(requestAnimationFrame)
      seen.add(getComputedStyle(c).backdropFilter)
    }
    return [...seen]
  })
  check('the card keeps its glass blur all through a zoom and pan', glass.length === 1 && glass[0].includes('blur(12px)'), JSON.stringify(glass))

  check('no page errors', errors.length === 0, errors.join(' | '))
} finally { await app.close() }
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)

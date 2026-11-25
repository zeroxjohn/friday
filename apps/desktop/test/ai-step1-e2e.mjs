// End-to-end check of AI step 1's UI in the real app: the ask popover (⌘K and the button at the selection), the
// floating agent panel (⌘J), a streamed reply, subagents with a status and a live time, a subagent's log, and the
// agent's edit on the board. The harness is the replay fake (FRIDAY_AGENT_FAKE=step1-ui, src/main/agents/fake.ts):
// it never runs a model and never spends a token; its board tool calls go through friday's real friday-board server.
// Detection only finds the fake `claude` in test/fake-cli.mjs (FRIDAY_PROVIDER_PATH), never the person's own.
// node test/ai-step1-e2e.mjs [shots-dir]     FRIDAY_E2E_DPR=2: Retina.  FRIDAY_E2E_VIDEO=1: also record the flow (webm).
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const out = process.argv[2] || join(homedir(), '.capy/work/ai-step1-e2e')
await mkdir(out, { recursive: true })
const dpr = process.env.FRIDAY_E2E_DPR
const tag = '-dpr' + (dpr || '1')
const video = process.env.FRIDAY_E2E_VIDEO === '1'
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-ai-step1-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const errors = []
const M = process.platform === 'darwin' ? 'Meta' : 'Control'

const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'step1-ui' }
delete env.FRIDAY_ENABLE_CODEX
const app = await electron.launch({
  args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env,
  ...(video ? { recordVideo: { dir: join(out, 'video'), size: { width: 1440, height: 900 } } } : {}),
})
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 150) => page.waitForTimeout(ms)
const menu = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)
// a recording is the light flow at reading pace: no screenshots and no theme flips
const shot = async (name) => { await settle(700); if (!video) await page.screenshot({ path: join(out, name + tag + '.png') }) }
const theme = async (t) => { if (video) return; await ed((t) => window.__friday.setTheme(t), t); await settle() }
const panelHidden = () => ed(() => document.querySelector('.agent-panel')?.hasAttribute('data-hidden'))

// ---------- ⌘K and ⌘J are free ----------
const accels = await app.evaluate(({ Menu }) => {
  const walk = (items) => items.flatMap((i) => [i.accelerator ?? '', ...(i.submenu ? walk(i.submenu.items) : [])])
  return walk(Menu.getApplicationMenu()?.items ?? [])
})
check('no menu item takes ⌘K or ⌘J', !accels.some((a) => /^(CmdOrCtrl|Cmd|Command)\+[KJ]$/i.test(a)), accels.filter(Boolean).join(' '))
const bridge = await ed(() => ({ v: window.fridayDesktop.version, f: [...window.fridayDesktop.features] }))
check('the bridge is v8 with the coordinator feature', bridge.v === 8 && bridge.f.includes('coordinator'), JSON.stringify(bridge))

// ---------- a board with Producer → Queue consumer ----------
await menu('new'); await settle(400)
await ed(() => {
  const e = window.__friday
  const base = { angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: true, groupIds: [], locked: false }
  const label = (id, containerId, text, x, y, w) => ({ ...base, id, type: 'text', x, y, width: w, height: 25, text, fontSize: 20, fontFamily: 'hand', textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25, containerId })
  const [ox, oy] = e.screenToWorld(260, 300)
  e.scene.add({ ...base, id: 'producer', type: 'rectangle', x: ox, y: oy, width: 200, height: 90 })
  e.scene.add(label('producer-label', 'producer', 'Producer', ox + 10, oy + 32, 180))
  e.scene.add({ ...base, id: 'consumer', type: 'rectangle', x: ox + 320, y: oy, width: 220, height: 90, backgroundColor: '#a5d8ff', fillStyle: 'solid' })
  e.scene.add(label('consumer-label', 'consumer', 'Queue consumer', ox + 330, oy + 32, 200))
  e.scene.add({ ...base, id: 'flow', type: 'arrow', x: ox + 208, y: oy + 45, width: 104, height: 0, points: [[0, 0], [104, 0]], startArrowhead: null, endArrowhead: 'arrow',
    startBinding: { elementId: 'producer', fixedPoint: [1, 0.5], mode: 'orbit' }, endBinding: { elementId: 'consumer', fixedPoint: [0, 0.5], mode: 'orbit' } })
  e.commit?.(); e.invalidate()
})
await ed(() => window.__fridayBoards.flush())
const count0 = await ed(() => window.__friday.scene.elements.length)
check('the test board has five elements', count0 === 5, String(count0))

// ---------- the button at the selection ----------
await ed(() => window.__friday.setSelection(['producer', 'consumer'])); await settle()
const btn = await ed(() => {
  const b = document.querySelector('.ask-btn'), r = b.getBoundingClientRect(), host = document.querySelector('.canvas-host').getBoundingClientRect()
  const e = window.__friday, c = e.scene.get('consumer'), [rx, ry] = e.worldToScreen(c.x + c.width, c.y)
  return { visible: b.hasAttribute('data-visible'), dx: r.left - host.left - rx, dy: host.top + ry - r.bottom }
})
check('the ask button shows at the top right of the selection', btn.visible && btn.dx >= 0 && btn.dx < 20 && btn.dy >= 0 && btn.dy < 20, JSON.stringify(btn))

// ---------- ⌘K: the popover with chips ----------
check('the agent panel starts hidden', await panelHidden())
await page.keyboard.press(M + '+k')
await page.waitForSelector('.ask-pop')
const pop = await ed(() => {
  const p = document.querySelector('.ask-pop'), r = p.getBoundingClientRect(), host = document.querySelector('.canvas-host').getBoundingClientRect()
  const e = window.__friday, c = e.scene.get('consumer'), [, by] = e.worldToScreen(0, c.y + c.height)
  return {
    chips: [...p.querySelectorAll('.ap-chip-text')].map((c) => c.textContent), focused: document.activeElement === p.querySelector('textarea'),
    placeholder: p.querySelector('textarea').placeholder, below: r.top - host.top >= by, inside: r.left >= host.left && r.right <= host.right && r.bottom <= host.bottom,
  }
})
check('⌘K opens the popover with the selection as chips and the input focused', pop.chips.join() === 'Producer,Queue consumer' && pop.focused, JSON.stringify(pop))
check('the popover sits below the selection, inside the canvas', pop.below && pop.inside, JSON.stringify(pop))
check('one placeholder covers asking and editing', /ask/i.test(pop.placeholder) && /add|change|draw/i.test(pop.placeholder), pop.placeholder)
await shot('01-ask-popover-light')
await theme('dark'); await shot('01-ask-popover-dark'); await theme('light')
await page.keyboard.press('Escape')
await page.waitForSelector('.ask-pop', { state: 'detached' })
check('Escape closes the popover', true)
// a real press: the button must stay under the pointer while it is pressed (John's recording: the press scale moved it away, so no click)
await ed(() => window.__friday.setSelection(['producer', 'consumer'])); await settle()
const centre = () => ed(() => { const r = document.querySelector('.ask-btn').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
const c0 = await centre()
await page.mouse.move(c0.x, c0.y, { steps: 4 }); await page.mouse.down(); await settle(120)
const c1 = await centre()
await page.mouse.up()
await page.waitForSelector('.ask-pop', { timeout: 2000 }).catch(() => {})
check('pressing the ask button keeps it under the pointer, and the press opens the popover', Math.hypot(c1.x - c0.x, c1.y - c0.y) < 1 && !!(await page.$('.ask-pop')), JSON.stringify({ c0, c1 }))
await page.keyboard.press('Escape')
await page.waitForSelector('.ask-pop', { state: 'detached' })
// remove a chip: the click on the button opens it; × drops Producer from the context
await page.click('.ask-btn')
await page.waitForSelector('.ask-pop')
await page.click('.ask-pop .ap-chip-x[aria-label="Remove Producer from the context"]')
const left = await ed(() => [...document.querySelectorAll('.ask-pop .ap-chip-text')].map((c) => c.textContent))
check('the button opens the popover; removing a chip drops it from the context', left.join() === 'Queue consumer', left.join())
check('the canvas selection keeps both shapes', (await ed(() => [...window.__friday.selection].sort().join())) === 'consumer,producer')
await page.focus('.ask-pop textarea')
await page.keyboard.type('What does this do?')
await page.keyboard.press('Shift+Enter')
await page.keyboard.type('Add a note with its retry policy.')
check('⇧Enter is a new line', (await page.inputValue('.ask-pop textarea')) === 'What does this do?\nAdd a note with its retry policy.')
await page.keyboard.press('Enter')

// ---------- the reply streams inline, under the input; the popover stays open ----------
await page.waitForSelector('.ask-pop .ask-text[data-streaming]', { timeout: 10000 })
const asked = await ed(() => ({ q: document.querySelector('.ask-pop .ask-q')?.textContent, input: document.querySelector('.ask-pop textarea').value, focused: document.activeElement === document.querySelector('.ask-pop textarea') }))
check('sending keeps the popover open: the input clears and keeps focus, the question sits over the reply', asked.q === 'What does this do?\nAdd a note with its retry policy.' && asked.input === '' && asked.focused, JSON.stringify(asked))
const s1 = await ed(() => document.querySelector('.ask-pop .ask-text[data-streaming]').textContent.length)
await settle(300)
const s2 = await ed(() => document.querySelector('.ask-pop .ask-text').textContent.length)
check('the reply streams in the popover (its text grows) with a caret', s2 > s1 && !!(await page.$('.ask-pop .ap-caret')), s1 + ' → ' + s2)
check('the panel stays closed while the coordinator only talks', await panelHidden())
await shot('02-popover-streaming-light')

// ---------- [panel] a new turn opens the panel on its activity: the newest turn on top, open, its steps live ----------
await page.waitForFunction(() => !document.querySelector('.agent-panel')?.hasAttribute('data-hidden'), null, { timeout: 10000 })
check('a new turn opens the panel on its activity', (await ed(() => document.querySelector('.agent-panel').dataset.view)) === 'overview')
check('the panel has no input: asking stays in ⌘K', await ed(() => !document.querySelector('.agent-panel .ap-composer, .agent-panel textarea')))
check('the header says Working and offers Stop', (await ed(() => document.querySelector('.ap-state').textContent)) === 'Working' && !!(await page.$('.ap-stop')))
await page.waitForSelector('.ap-turn[data-open] .as-step[data-status="running"] .as-open', { timeout: 10000 })
const t1 = await ed(() => document.querySelector('.ap-turn .ap-turn-time')?.textContent)
await settle(1500)
const live = await ed(() => {
  const t = document.querySelector('.ap-turns > .ap-turn')
  return t && { open: t.hasAttribute('data-open'), q: t.querySelector('.ap-turn-q').textContent, time: t.querySelector('.ap-turn-time')?.textContent, wave: !!t.querySelector('.ap-turn-line .as-wave'),
    steps: [...t.querySelectorAll('.as-step')].map((s) => s.dataset.status + ':' + s.querySelector('.as-label').textContent.replace(/\s+/g, ' ')) }
})
check('the newest turn is open at the top, its steps live and in words, with a live time', !!live && live.open && live.q.startsWith('What does this do?') && live.wave && /^\d+s$/.test(live.time ?? '') && live.time !== t1 &&
  live.steps[0] === 'done:Read the board' && live.steps.some((s) => /^running:Started subagent “Check the retry policy/.test(s)), JSON.stringify({ t1, live }))
check('the popover stays open beside the panel', !!(await page.$('.ask-pop')))
await shot('04-panel-running-light')

// ---------- the finished reply: one quiet activity line and the answer ----------
await page.waitForFunction(() => document.querySelector('.ap-state')?.dataset.state === 'idle', null, { timeout: 20000 })
await settle(300)
const fin = await ed(() => ({
  activity: document.querySelector('.ask-pop .ask-activity-text')?.textContent, agents: document.querySelector('.ask-pop .ask-agents')?.textContent,
  reply: [...document.querySelectorAll('.ask-pop .ask-text')].map((m) => m.textContent).at(-1), caret: !!document.querySelector('.ask-pop .ap-caret'),
}))
check('the tool calls fold into one quiet line in words', fin.activity === 'Read the board · Edited the board' && fin.agents === '2 subagents', JSON.stringify(fin))
check('the final reply is complete, with no caret left', /dead-letter queue/.test(fin.reply) && !fin.caret, fin.reply)
const done = await ed(() => [...document.querySelectorAll('.ap-turns > .ap-turn:first-child .as-step')].map((s) => s.dataset.status + ':' + s.querySelector('.as-label').textContent + ' ' + (s.querySelector('.as-time')?.textContent ?? '')))
check('[panel] the turn finishes: read, two subagents and the edit, each done with its time', done.length === 4 && done.every((d) => /^done:.+ \d+(\.\d)?s$/.test(d)) && /Edited the board/.test(done[3]), JSON.stringify(done))
await shot('03-popover-reply-light')

// ---------- the board got the edit ----------
await page.waitForFunction(() => window.__friday.scene.elements.some((e) => e.type === 'text' && /Dead-letter queue/.test(e.text ?? '')), null, { timeout: 5000 }).catch(() => {})
const drawn = await ed(() => { const t = window.__friday.scene.elements.find((e) => e.type === 'text' && /Dead-letter queue/.test(e.text ?? '')); const box = t && window.__friday.scene.elements.find((e) => e.id === t.containerId); return { text: !!t, box: box?.type ?? null } })
check("the agent's edit (board_apply_patch) is on the canvas: a box with its bound label", drawn.text && drawn.box === 'rectangle', JSON.stringify(drawn))

// ---------- dismissed, then ⌘K shows the last reply again ----------
await page.keyboard.press('Escape')
await page.waitForSelector('.ask-pop', { state: 'detached' })
await page.keyboard.press(M + '+k')
await page.waitForSelector('.ask-pop')
check('⌘K on the same board shows the last reply again', /dead-letter queue/.test(await ed(() => document.querySelector('.ask-pop .ask-reply')?.textContent ?? '')))
await page.click('.ask-pop .ask-close')
await page.waitForSelector('.ask-pop', { state: 'detached' })
check('the × closes the popover', true)

// ======================================================================================================================
// Track B: the agent panel. Full height; one Activity section with every turn; a turn row opens its steps and its
// answer; a subagent's step opens its log; closing morphs it into its toggle, opening grows it out; closed, the right
// edge peeks it. Keep the popover checks out of this block.
// ======================================================================================================================
const ov = await ed(() => {
  const p = document.querySelector('.agent-panel').getBoundingClientRect()
  return {
    code: document.querySelectorAll('.ap-row, .ap-soon').length + (/(Branch|Diff and pull request|Open in editor|Coming with code)/.test(document.querySelector('.agent-panel').textContent) ? 1 : 0),
    toggles: [...document.querySelectorAll('.ap-toggles .fd-mt-tool')].map((b) => b.getAttribute('aria-label')),
    full: p.top === 0 && Math.round(p.bottom) === innerHeight && Math.round(p.right) === innerWidth,
    sections: [...document.querySelectorAll('.agent-panel .ap-sec-head')].map((h) => h.textContent + ':' + h.getAttribute('aria-expanded')),
    turns: [...document.querySelectorAll('.ap-turns > .ap-turn')].map((t) => t.querySelector('.ap-turn-line').textContent),
  }
})
check('[panel] no code rows (Branch, Diff, Open in editor, Coming with code)', ov.code === 0, JSON.stringify(ov))
check('[panel] no sparkle button: the top right has only the panel toggle', ov.toggles.join() === 'Show agent panel' || ov.toggles.join() === 'Hide agent panel', JSON.stringify(ov.toggles))
check('[panel] full height, at the right edge', ov.full, JSON.stringify(ov))
check('[panel] one section, Activity, expanded, with the turn', ov.sections.join() === 'Activity1:true' && ov.turns.length === 1 && /^Worked for \d+s · 4 steps$/.test(ov.turns[0]), JSON.stringify(ov))
// a turn row closes and opens its steps and its answer
const turnState = () => ed(() => { const t = document.querySelector('.ap-turns > .ap-turn'), b = t.querySelector('.ap-turn-body').getBoundingClientRect()
  return { open: t.hasAttribute('data-open'), h: Math.round(b.height), steps: t.querySelectorAll('.as-step').length, answer: t.querySelector('.ap-answer')?.textContent ?? '' } })
await page.click('.ap-turns > .ap-turn .ap-turn-head'); await settle(400)
const closedTurn = await turnState()
await page.click('.ap-turns > .ap-turn .ap-turn-head'); await settle(400)
const openTurn = await turnState()
check('[panel] a turn row opens its steps and the final answer (and closes them)', !closedTurn.open && closedTurn.h === 0 && openTurn.open && openTurn.h > 100 && openTurn.steps === 4 &&
  /dead-letter queue/.test(openTurn.answer) && /^Queue consumer retries a failed job three times/.test(openTurn.answer), JSON.stringify({ closedTurn, openTurn }))
await shot('03-panel-answer-light')
const openLog = async () => {
  await page.click('.ap-turns > .ap-turn:first-child .as-open:has-text("Check the retry policy")')
  await page.waitForFunction(() => document.querySelector('.agent-panel').dataset.view === 'log')
  await settle(500)
}
await openLog()
const log = await ed(() => ({
  title: document.querySelector('.ap-bar .ap-agent-title')?.textContent, status: document.querySelector('.ap-bar .ap-run')?.textContent,
  tools: [...document.querySelectorAll('.ap-log .ap-tool')].map((t) => t.querySelector('.ap-tool-title').textContent + ': ' + t.querySelector('.ap-tool-sum')?.textContent),
  text: [...document.querySelectorAll('.ap-log .ap-msg')].map((m) => m.textContent),
}))
check('[panel] a subagent row opens its log: its tool calls and its answer only', log.title.startsWith('Check the retry policy') && /^Done · \d+s$/.test(log.status) &&
  log.tools.length >= 1 && log.tools.every((t) => t.startsWith('Read the board')) && log.text.join(' ').includes('retries a job three times, 500 ms apart'), JSON.stringify(log))
await shot('05-subagent-log-light')
await page.click('.ap-back')
await page.waitForFunction(() => document.querySelector('.agent-panel').dataset.view === 'overview')
check('[panel] Back returns to the activity', true)

// collapse: the panel morphs into its toggle button (clip-path closing in on the button), and the canvas is under it
const pr = await ed(() => { const r = document.querySelector('.agent-panel').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left } })
const btnBox = await ed(() => { const p = document.querySelector('.agent-panel').getBoundingClientRect(), b = document.querySelector('.ap-toggles .fd-mt-tool').getBoundingClientRect(); return { t: b.top - p.top, r: p.right - b.right, b: p.bottom - b.bottom, l: b.left - p.left } })
/** The panel's clip inset in px (top right bottom left), sampled every frame until it rests closed or open. */
const sampleMorph = (to) => ed((to) => new Promise((done) => {
  const el = document.querySelector('.agent-panel'), out = []
  const tick = () => {
    const m = /inset\(([-\d.]+)px ([-\d.]+)px ([-\d.]+)px ([-\d.]+)px/.exec(el.style.clipPath)
    out.push(m ? m.slice(1).map(Number) : null)
    if (out.length > 240 || (to === 'closed' ? el.hasAttribute('data-hidden') : el.style.clipPath === '')) return done({ out, hidden: el.hasAttribute('data-hidden'), clip: el.style.clipPath })
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}), to)
const [closing] = await Promise.all([sampleMorph('closed'), page.click('.ap-toggles .fd-mt-tool')])
const mids = closing.out.filter(Boolean)
const last = mids.at(-1) ?? []
const near = (a, b) => Math.abs(a - b) < 1.5
check('[panel] collapse morphs into the toggle: the clip closes in on the button over several frames, then the panel hides',
  closing.hidden && mids.length >= 5 && mids.every((m, i) => i === 0 || m[3] >= mids[i - 1][3] - 0.01) && near(last[0], btnBox.t) && near(last[1], btnBox.r) && near(last[2], btnBox.b) && near(last[3], btnBox.l),
  JSON.stringify({ frames: mids.length, first: mids[0], last, btnBox }))
const under = await ed((p) => document.elementFromPoint(p.x, p.y)?.tagName + '.' + document.elementFromPoint(p.x, p.y)?.className, pr)
check('[panel] collapsed, the canvas is under it again', /^CANVAS/.test(under), under)
await shot('06-panel-collapsed-light')

// peek: closed, the right edge shows the panel floating over the canvas until the pointer leaves it
const peekState = () => ed(() => { const el = document.querySelector('.agent-panel'), r = el.getBoundingClientRect(); return { peek: el.dataset.peek ?? null, visible: getComputedStyle(el).visibility === 'visible', inert: el.inert, right: Math.round(innerWidth - r.right), top: Math.round(r.top) } })
const vw = await ed(() => innerWidth)
await page.mouse.move(vw - 400, 500)
await page.mouse.move(vw - 3, 500, { steps: 6 }); await settle(400)
const peeked = await peekState()
check('[panel] closed, hovering the right edge peeks the panel, floating and usable', peeked.peek === 'open' && peeked.visible && !peeked.inert && peeked.right === 8 && peeked.top === 8, JSON.stringify(peeked))
await shot('07-panel-peek-light')
await page.mouse.move(vw - 200, 500, { steps: 4 }); await settle(150)
const stays = await peekState()
await page.mouse.move(vw / 2, 500, { steps: 4 }); await settle(700)
const gone = await peekState()
check('[panel] the peek stays while the pointer is over it and goes once it leaves', stays.peek === 'open' && gone.peek === null && !gone.visible, JSON.stringify({ stays, gone }))

// expand: a click grows it back out of the button
const [opening] = await Promise.all([sampleMorph('open'), page.click('.ap-toggles .fd-mt-tool')])
const omids = opening.out.filter(Boolean).slice(1)
check('[panel] expand grows it out of the button: the clip opens from the button over several frames, then clears',
  !opening.hidden && opening.clip === '' && omids.length >= 5 && omids[0][3] > btnBox.l * 0.8 && omids.every((m, i) => i === 0 || m[3] <= omids[i - 1][3] + 0.01), JSON.stringify({ frames: omids.length, first: omids[0], last: omids.at(-1) }))
await page.keyboard.press(M + '+j'); await settle(50)
check('[panel] ⌘J hides it at once', await panelHidden())
await page.keyboard.press(M + '+j'); await settle(50)
check('[panel] ⌘J shows it again, at once', !(await panelHidden()) && (await ed(() => document.querySelector('.agent-panel').style.clipPath)) === '')
const outside = await ed((left) => document.elementFromPoint(left - 40, 500)?.tagName, pr.left)
check('[panel] the canvas left of the panel stays usable', outside === 'CANVAS', outside)
const mm = await ed(() => { const m = document.querySelector('.minimap').getBoundingClientRect(), p = document.querySelector('.agent-panel').getBoundingClientRect(); return { mRight: m.right, pLeft: p.left } })
check('[panel] the minimap stays clear of the panel', mm.mRight <= mm.pLeft, JSON.stringify(mm))
// ======================================================================================================================


// ---------- dark, and a follow-up from the same input ----------
await theme('dark')
await ed(() => window.__friday.setSelection(['consumer'])); await settle()
await page.keyboard.press(M + '+k')
await page.waitForSelector('.ask-pop')
await page.keyboard.type('Where should failed jobs go instead?')
await page.keyboard.press('Enter')
await page.waitForFunction(() => document.querySelector('.ask-pop .ask-q')?.textContent === 'Where should failed jobs go instead?', null, { timeout: 5000 }).catch(() => {})
await page.waitForSelector('.ask-pop .ask-text[data-streaming]', { timeout: 10000 })
check('a follow-up replaces the shown exchange with the new question and its reply', (await ed(() => document.querySelector('.ask-pop .ask-q')?.textContent)) === 'Where should failed jobs go instead?')
await shot('02-popover-streaming-dark')
await page.waitForSelector('.ap-turns > .ap-turn:first-child .as-step[data-status="running"]', { timeout: 10000 })
await settle(900)
await shot('04-panel-running-dark')
await page.waitForFunction(() => document.querySelector('.ap-state')?.dataset.state === 'idle', null, { timeout: 20000 })
await settle(300)
check('the follow-up finishes in the popover; the panel lists both turns, the follow-up on top and open', /dead-letter queue/.test(await ed(() => [...document.querySelectorAll('.ask-pop .ask-text')].map((m) => m.textContent).at(-1) ?? '')) &&
  (await ed(() => document.querySelector('.ap-activity .ap-count')?.textContent)) === '2' && (await ed(() => document.querySelector('.ap-turns > .ap-turn:first-child[data-open] .ap-turn-q')?.textContent)) === 'Where should failed jobs go instead?')
await shot('03-popover-reply-dark')
await page.keyboard.press('Escape')
await openLog()
await shot('05-subagent-log-dark')
await page.click('.ap-back')
await page.keyboard.press(M + '+j'); await settle(50)
await shot('06-panel-collapsed-dark')

// ---------- Help lists the shortcuts ----------
await page.keyboard.press(M + '+j'); await settle(50)
await ed(() => document.activeElement?.blur())
await page.keyboard.press('?')
await page.waitForSelector('.dialog')
const help = await ed(() => document.querySelector('.dialog').textContent)
check('the shortcut sheet lists ⌘K and ⌘J', help.includes('⌘K') && help.includes('⌘J'))
await page.keyboard.press('Escape')

check('no page errors', errors.length === 0, errors.join(' | '))
const v = video ? page.video() : null
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
if (v) console.log('video: ' + (await v.path()))
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (failed.length ? '; failed: ' + failed.map((f) => f.name).join('; ') : ''))
process.exit(failed.length ? 1 : 0)

// End-to-end check of AI step 1's UI in the real app: the ask box (⌘E and the button at the selection) with its
// suggestion; the box closing and the agent card opening on a send, with Stop on the running turn; and the agent's
// edit on the board. The harness is the replay fake (FRIDAY_AGENT_FAKE=step1-ui, src/main/agents/fake.ts):
// it never runs a model and never spends a token; its board tool calls go through friday's real friday-board server.
// Detection only finds the fake `claude` in test/fake-cli.mjs (FRIDAY_PROVIDER_PATH), never the person's own.
// node test/ai-step1-e2e.mjs [shots-dir]     FRIDAY_E2E_DPR=2: Retina.  FRIDAY_E2E_VIDEO=1: also record the flow (webm).
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { BRIDGE_VERSION } from '../src/bridge/version.mjs'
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
const panelHidden = () => ed(() => !document.querySelector('.agent-card'))

// ---------- ⌘E and ⌘J are free ----------
const accels = await app.evaluate(({ Menu }) => {
  const walk = (items) => items.flatMap((i) => [i.accelerator ?? '', ...(i.submenu ? walk(i.submenu.items) : [])])
  return walk(Menu.getApplicationMenu()?.items ?? [])
})
check('no menu item takes ⌘E or ⌘J', !accels.some((a) => /^(CmdOrCtrl|Cmd|Command)\+[EJ]$/i.test(a)), accels.filter(Boolean).join(' '))
const bridge = await ed(() => ({ v: window.fridayDesktop.version, f: [...window.fridayDesktop.features] }))
check('the bridge is at the version in src/bridge/version.mjs, with the coordinator feature', bridge.v === BRIDGE_VERSION && bridge.f.includes('coordinator'), JSON.stringify(bridge))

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

// ---------- ⌘E: the ask box, with a suggestion drawn from the selection ----------
check('the agent panel starts hidden', await panelHidden())
const box = () => ed(() => {
  const p = document.querySelector('.ask-box'), r = p.getBoundingClientRect(), host = document.querySelector('.canvas-host').getBoundingClientRect()
  const e = window.__friday, c = e.scene.get('consumer'), [, by] = e.worldToScreen(0, c.y + c.height)
  return {
    ctx: p.querySelector('.ask-ctx-text')?.textContent, ghost: p.querySelector('.ask-ghost')?.firstChild ? [...p.querySelector('.ask-ghost').childNodes].filter((n) => !n.matches?.('.ask-tab')).map((n) => n.textContent).join('') : '',
    tab: !!p.querySelector('.ask-tab'), focused: document.activeElement === p.querySelector('textarea'), value: p.querySelector('textarea').value,
    chips: p.querySelectorAll('.ap-chip, .ap-chips').length, hints: /new line|send/i.test(p.textContent) || !!p.querySelector('kbd:not(.ask-tab)'),
    below: r.top - host.top >= by, inside: r.left >= host.left && r.right <= host.right && r.bottom <= host.bottom, h: Math.round(r.height),
  }
})
await page.keyboard.press(M + '+e')
await page.waitForSelector('.ask-box')
await settle(600)
const b1 = await box()
check('⌘E opens the box: the context is "2 shapes", the input is focused', b1.ctx === '2 shapes' && b1.focused, JSON.stringify(b1))
check('no chips row and no send / new line hints', b1.chips === 0 && !b1.hints, JSON.stringify(b1))
check('the empty field offers a suggestion from the selection, with a Tab key', b1.ghost === 'Explain how these 2 shapes connect' && b1.tab, b1.ghost)
check('the box sits below the selection, inside the canvas, one line high', b1.below && b1.inside && b1.h < 90, JSON.stringify(b1))
await shot('01-ask-suggestion-light')
await theme('dark'); await shot('01-ask-suggestion-dark'); await theme('light')
await page.keyboard.press('Escape')
await page.waitForSelector('.ask-box', { state: 'detached' })
check('Escape closes the box', true)
// a real press: the button must stay under the pointer while it is pressed (John's recording: the press scale moved it away, so no click)
await ed(() => window.__friday.setSelection(['producer', 'consumer'])); await settle()
const centre = () => ed(() => { const r = document.querySelector('.ask-btn').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
const c0 = await centre()
await page.mouse.move(c0.x, c0.y, { steps: 4 }); await page.mouse.down(); await settle(120)
const c1 = await centre()
await page.mouse.up()
await page.waitForSelector('.ask-box', { timeout: 2000 }).catch(() => {})
check('pressing the ask button keeps it under the pointer, and the press opens the box', Math.hypot(c1.x - c0.x, c1.y - c0.y) < 1 && !!(await page.$('.ask-box')), JSON.stringify({ c0, c1 }))
await page.mouse.click(700, 760)
await page.waitForSelector('.ask-box', { state: 'detached', timeout: 2000 }).catch(() => {})
check('a press outside closes the box', !(await page.$('.ask-box')))

// ---------- one shape: its words, and Tab accepts the suggestion ----------
await ed(() => window.__friday.setSelection(['consumer'])); await settle()
await page.click('.ask-btn')
await page.waitForSelector('.ask-box')
await settle(400)
const b2 = await box()
check('with one shape the box names it and suggests about it', b2.ctx === 'Queue consumer' && b2.ghost === 'Explain what Queue consumer does', JSON.stringify(b2))
await page.keyboard.press('Tab')
await settle(80)
const hop = await ed(() => ({ ok: document.querySelectorAll('.ask-box .ask-g.ok').length, focused: document.activeElement?.tagName }))
await page.waitForSelector('.ask-box .ask-ghost', { state: 'detached', timeout: 3000 })
const b3 = await box()
check('Tab accepts it: the letters turn bright, then the text is in the field with the focus kept', hop.ok > 0 && b3.value === 'Explain what Queue consumer does' && b3.focused, JSON.stringify({ hop, b3 }))
await page.keyboard.press('Shift+Enter')
await page.keyboard.type('Add a note with its retry policy.')
check('⇧Enter is a new line, and the field grows', (await page.inputValue('.ask-box textarea')) === 'Explain what Queue consumer does\nAdd a note with its retry policy.' &&
  (await ed(() => new Promise((r) => setTimeout(() => r(document.querySelector('.ask-box textarea').offsetHeight), 500)))) >= 40)
await shot('02-ask-typed-light')

// ---------- Enter sends: the box closes on its spring and the agent card opens; Stop is on the turn's row ----------
// (The card's own checks wait for John's decision on what a row click does; the card is unit-tested in agent-card.test.ts.)
await page.keyboard.press('Enter')
await page.waitForSelector('.ask-box', { state: 'detached', timeout: 5000 })
check('after Enter the box closes and an answer card opens; the agent card stays closed', !!(await page.$('.acard')) && (await panelHidden()))
await page.keyboard.press(M + '+KeyJ'); await settle(400)
await page.waitForSelector('.agent-card .ac-agent[data-kind="turn"][data-status="working"] .ac-stop', { timeout: 10000 }).catch(() => {})
check('the running turn has Stop on its row', !!(await page.$('.agent-card .ac-agent[data-kind="turn"][data-status="working"] .ac-stop')))
await page.waitForFunction(() => !document.querySelector('.agent-card .ac-agent[data-status="working"]'), null, { timeout: 20000 }).catch(() => {})
check('no streaming caret is left anywhere after the turn', (await ed(() => document.querySelectorAll('[data-streaming]').length)) === 0)

// ---------- the board got the edit ----------
await page.waitForFunction(() => window.__friday.scene.elements.some((e) => e.type === 'text' && /Dead-letter queue/.test(e.text ?? '')), null, { timeout: 5000 }).catch(() => {})
const drawn = await ed(() => { const t = window.__friday.scene.elements.find((e) => e.type === 'text' && /Dead-letter queue/.test(e.text ?? '')); const box = t && window.__friday.scene.elements.find((e) => e.id === t.containerId); return { text: !!t, box: box?.type ?? null } })
check("the agent's edit (board_apply_patch) is on the canvas: a box with its bound label", drawn.text && drawn.box === 'rectangle', JSON.stringify(drawn))

// ---------- Help lists the shortcuts ----------
await ed(() => document.activeElement?.blur())
await page.keyboard.press('Meta+?')
await page.waitForSelector('.dialog')
const help = await ed(() => document.querySelector('.dialog').textContent)
check('the shortcut sheet lists ⌘E and ⌘J', help.includes('⌘E') && help.includes('⌘J'))
await page.keyboard.press('Escape')

check('no page errors', errors.length === 0, errors.join(' | '))
const v = video ? page.video() : null
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
if (v) console.log('video: ' + (await v.path()))
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed' + (failed.length ? '; failed: ' + failed.map((f) => f.name).join('; ') : ''))
process.exit(failed.length ? 1 : 0)

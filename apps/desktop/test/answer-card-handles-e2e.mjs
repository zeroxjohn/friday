// An answer card's selection frame and resize handles keep the board's on-screen size at every zoom, as a shape's do
// (render.ts: SELECTION_PAD 4 px, 8 px handles, a 1 px outline). A whole-board card does not zoom with the board, so its
// frame must not be divided by the zoom either: at 15% it was 1/0.15 too big (the frame 27 px out, 53 px handles,
// FRID-142). Also: the agent card's usage numbers show whole ("100%", not "100…").
// node test/answer-card-handles-e2e.mjs [shots-dir]     FRIDAY_E2E_DPR=2: Retina.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const out = process.argv[2] || join(homedir(), '.capy/work/answer-card-handles-e2e')
await mkdir(out, { recursive: true })
const dpr = process.env.FRIDAY_E2E_DPR
const tag = '-dpr' + (dpr || '1')
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-card-handles-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com', usage: { five: 0, seven: 16 } } })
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
  const shot = async (name) => {
    for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(500); await page.screenshot({ path: join(out, name + '-' + t + tag + '.png') }) }
    await ed(() => window.__friday.setTheme('light')); await settle()
  }
  const focus = async (sel) => { const b = await page.locator(sel + ' .an-q').boundingBox(); await page.mouse.click(b.x + Math.min(20, b.width / 2), b.y + b.height / 2); await settle(400) }
  const ask = async (text) => {
    const n = await ed(() => document.querySelectorAll('.acard').length)
    await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await page.keyboard.type(text); await page.keyboard.press('Enter')
    await page.waitForFunction((n) => document.querySelectorAll('.acard').length === n + 1 && !document.querySelector('.an-item[data-status="working"]'), n, { timeout: 20000 }); await settle(800)
  }
  // a card's frame and corner handle on screen: how far the frame stands out, its stroke, the handle's size, and whether
  // the card, its frame or its handle touches the bottom-left zoom and undo pills
  const measure = (sel) => ed((sel) => {
    const c = document.querySelector(sel), r = c.getBoundingClientRect(), fe = c.querySelector('.an-frame'), f = fe.getBoundingClientRect()
    const g = c.querySelector('.an-grip[data-handle="sw"]'), gr = g.getBoundingClientRect()
    const after = getComputedStyle(g, '::after'), k = r.width / c.offsetWidth
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    const pills = [...document.querySelectorAll('.bottom-left .pill-group')].map((p) => p.getBoundingClientRect())
    const r1 = (n) => Math.round(n * 10) / 10
    return { zoom: r1(window.__friday.viewport.zoom * 100) / 100, out: r1(r.left - f.left), stroke: r1(parseFloat(getComputedStyle(fe).boxShadow.match(/([\d.]+)px inset/)?.[1] ?? '0') * k), handle: r1(parseFloat(after.width) * k), overPills: pills.some((p) => hit(f, p) || hit(gr, p) || hit(r, p)) }
  }, sel)

  // a large shape at the bottom left of the board, as in John's screenshot
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(400)
  await ed(() => {
    const e = window.__friday, [x, y] = e.screenToWorld(60, 300)
    e.scene.add({ id: 'big', type: 'rectangle', x, y, width: 900, height: 560, angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], locked: false, rounded: true })
    e.commit?.(); e.invalidate(); e.setSelection([])
  })
  await settle()

  // a whole-board answer, focused so its frame and handles show, at 15% with the large shape selected
  await ask('testing something')
  const wb = '.acard[data-viewport]'
  check('a whole-board card is on the board', !!(await page.$(wb)))
  await ed(() => window.__friday.zoomAt(0.15)); await settle(400)
  await focus(wb)
  await ed(() => window.__friday.setSelection(['big'])); await settle(300)
  await shot('whole-board-15')
  const zooms = [0.15, 0.5, 1, 2]
  const ok = (s) => Math.abs(s.out - 4.5) <= 0.6 && Math.abs(s.handle - 9) <= 0.6 && Math.abs(s.stroke - 1) <= 0.1
  const seen = []
  for (const z of zooms) { await ed((z) => window.__friday.zoomAt(z), z); await settle(300); seen.push(await measure(wb)) }
  check("a whole-board card's frame (4.5 px out, 1 px stroke) and corner handles (8 px + stroke) keep their screen size at every zoom", seen.every(ok), JSON.stringify(seen))
  check('a whole-board card, its frame and its handles never touch the zoom and undo pills', seen.every((s) => !s.overPills), JSON.stringify(seen.map((s) => s.overPills)))

  // a card about a shape zooms with the board; its frame and handles keep their screen size all the same
  await ed(() => window.__friday.zoomAt(1)); await settle(300)
  await page.mouse.click(1300, 160); await settle(300)
  await ed(() => window.__friday.setSelection(['big'])); await settle(200)
  await ask('what is this box?')
  const sh = '.acard:not([data-viewport])'
  await focus(sh)
  const seen2 = []
  for (const z of zooms) { await ed((z) => window.__friday.zoomAt(z), z); await settle(300); seen2.push(await measure(sh)) }
  check("a shape's card keeps its frame and handles' screen size at every zoom", seen2.every(ok), JSON.stringify(seen2))

  // the agent card's usage: a full session reads 100%, whole
  await page.keyboard.press(M + '+KeyJ'); await page.waitForSelector('.agent-card .ac-usage-num', { timeout: 10000 }); await settle(800)
  const nums = await ed(() => [...document.querySelectorAll('.agent-card .ac-usage-num')].map((n) => ({ text: n.textContent, whole: n.scrollWidth <= n.clientWidth })))
  check('the agent card\'s usage numbers show whole ("Session left 100%")', nums.length >= 2 && nums[0].text === '100%' && nums.every((n) => n.whole), JSON.stringify(nums))
  const labels = await ed(() => [...document.querySelectorAll('.agent-card .ac-usage-label')].map((n) => ({ need: n.scrollWidth, has: n.clientWidth, row: n.parentElement.clientWidth, num: n.nextElementSibling.offsetWidth })))
  check("the agent card's usage labels show whole", labels.every((l) => l.need <= l.has), JSON.stringify(labels))
  await ed(() => window.__friday.zoomAt(0.15)); await settle(400)
  await focus(wb)
  await shot('agent-card-usage-15')

  check('no page errors', errors.length === 0, errors.join(' | '))
} finally {
  await app.close()
}
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

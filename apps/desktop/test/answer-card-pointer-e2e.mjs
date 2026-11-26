// The pointer reaches an answer card on a board whose live maths layer has loaded (FRID: #27 lifted the canvas
// overlay to z-index 2, over the answer layer at 1, and every press went to the board). Real mouse events only:
// click Details, drag the card, resize it by its right edge, Reply, and the chrome still draws over the card.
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

  await page.mouse.click(...mid(await rect('.an-more'))); await settle(700)
  const details = await ed(() => ({ open: document.querySelector('.an-more')?.getAttribute('aria-expanded'), h: document.querySelector('.an-a')?.offsetHeight ?? 0 }))
  check('a click on Details opens the rest of the answer', details.open === 'true' && details.h > 0, JSON.stringify(details))

  const c0 = await rect('.acard'), q1 = await rect('.an-q')
  await drag([q1.x + 20, q1.y + q1.h / 2], 60, 40)
  const c1 = await rect('.acard')
  check('a drag on the question line moves the card with the pointer', Math.round(c1.x - c0.x) === 60 && Math.round(c1.y - c0.y) === 40, JSON.stringify({ c0, c1 }))

  await drag([c1.x + c1.w + 4, c1.y + c1.h / 2], 80, 0)
  const c2 = await rect('.acard')
  check('a drag on the right edge resizes the card; its left and top stay put', Math.round(c2.w - c1.w) === 80 && Math.abs(c2.x - c1.x) < 1 && Math.abs(c2.y - c1.y) < 1, JSON.stringify({ c1, c2 }))

  await page.mouse.click(...mid(await rect('.acard .an-reply')))
  const reply = await page.waitForSelector('.ask-box textarea', { timeout: 3000 }).then(() => true, () => false)
  check('a click on Reply opens the reply box', reply)
  await page.keyboard.press('Escape'); await settle(400)

  // drag the card under the zoom pill: the chrome draws over it and takes the pointer there
  const pill = mid(await rect('.bottom-left .zoom-value')), q2 = await rect('.an-q')
  await drag([q2.x + 20, q2.y + q2.h / 2], pill[0] - q2.x - 10, pill[1] - q2.y - q2.h / 2)
  const under = await ed(([x, y]) => {
    const card = document.querySelector('.acard').getBoundingClientRect(), el = document.elementFromPoint(x, y)
    return { covered: x > card.left && x < card.right && y > card.top && y < card.bottom, chrome: !!el?.closest('.bottom-left') }
  }, pill)
  check('the chrome still draws over a card under it', under.covered && under.chrome, JSON.stringify(under))
  check('no page errors', errors.length === 0, errors.join(' | '))
} finally { await app.close() }
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)

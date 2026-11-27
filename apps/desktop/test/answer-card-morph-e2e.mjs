// The answer card morphs with its Details (FRID: John, 2026-11-27, "collapsing this doesn't have the right container
// behaviour"): on every frame of a collapse and an expand, the card's bottom edge stays at the content's bottom (within
// two frames), for a card friday sized and for one the person resized; it ends tight; reduced motion jumps in one frame.
// node test/answer-card-morph-e2e.mjs     FRIDAY_MORPH_SHOTS=<dir>: also saves frames of the resized card collapsing.
import { _electron as electron } from 'playwright-core'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const shots = process.env.FRIDAY_MORPH_SHOTS
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-card-morph-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'cards' }
delete env.FRIDAY_ENABLE_CODEX
const M = process.platform === 'darwin' ? 'Meta' : 'Control'

const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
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

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(400)
  await ed(() => {
    const e = window.__friday, [x, y] = e.screenToWorld(240, 330)
    e.scene.add({ angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], locked: false, id: 'consumer', type: 'rectangle', x, y, width: 200, height: 72, rounded: true })
    e.commit?.(); e.invalidate(); e.setSelection(['consumer'])
  })
  await settle()
  await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await page.keyboard.type('why does it retry 3 times?'); await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('.an-item').length && !document.querySelector('.an-item[data-status="working"]'), null, { timeout: 20000 }); await settle(800)

  // a click on Details, then every frame until the card rests: the gap from the content's bottom to the card's bottom
  const toggle = async (name, motion = true) => {
    await ed(() => {
      const c = document.querySelector('.acard'), items = c.querySelectorAll('.an-item'), last = items[items.length - 1]
      const z = c.getBoundingClientRect().height / c.offsetHeight
      window.__morph = []
      const t0 = performance.now(), frame = () => {
        const k = c.getBoundingClientRect(), b = last.getBoundingClientRect()
        window.__morph.push({ t: Math.round(performance.now() - t0), h: +(k.height / z).toFixed(1), w: +(k.width / z).toFixed(1), gap: +((k.bottom - b.bottom) / z).toFixed(1) })
        if (performance.now() - t0 < 900) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    const caps = []
    await page.mouse.click(...mid(await rect('.an-more')))
    if (shots && name.startsWith('resized collapse')) for (let i = 0; i < 4; i++) { const r = await rect('.acard'); caps.push(page.screenshot({ path: join(shots, 'after-' + i + '.png'), clip: { x: r.x - 16, y: r.y - 16, width: r.w + 32, height: 560 } })); await caps[caps.length - 1] }
    await settle(1000)
    const f = await ed(() => window.__morph)
    const rest = f[f.length - 1], start = f[0]
    const off = f.slice(2).filter((x) => Math.abs(x.gap - rest.gap) > 2)
    const heights = new Set(f.map((x) => Math.round(x.h))).size
    check(name + ': the card follows the content on every frame (from the 3rd), ends tight, and ' + (motion ? 'morphs (no jump)' : 'jumps in one step'),
      off.length === 0 && rest.gap < 24 && (motion ? heights > 4 : heights === 2), JSON.stringify({ frames: f.length, start, rest, heights, off: off.slice(0, 4) }))
    return f
  }

  await toggle('auto-sized expand')
  await toggle('auto-sized collapse')
  // the person resizes the card by its right edge with Details open (which saves a height too), as John's card
  await toggle('auto-sized expand again')
  const c1 = await rect('.acard'), z = await ed(() => window.__friday.viewport.zoom)
  await page.mouse.move(c1.x + c1.w + 4, c1.y + c1.h / 2); await page.mouse.down(); await page.mouse.move(c1.x + c1.w + 64, c1.y + c1.h / 2, { steps: 6 }); await page.mouse.up(); await settle(600)
  const sized = await ed(() => !!document.querySelector('.acard[data-sized]'))
  const c2 = await rect('.acard')
  check('the right edge resizes the card: it keeps the new width', sized && Math.round(c2.w - c1.w) === 60, JSON.stringify({ c1, c2, z }))
  if (shots) { await mkdir(shots, { recursive: true }); const r = await rect('.acard'); await page.screenshot({ path: join(shots, 'expanded-light.png'), clip: { x: r.x - 16, y: r.y - 16, width: r.w + 32, height: r.h + 32 } }) }
  const fc = await toggle('resized collapse')
  check('the resized card keeps its width through the collapse', fc.every((x) => Math.abs(x.w - fc[0].w) < 0.5), JSON.stringify([fc[0].w, fc[fc.length - 1].w]))
  if (shots) for (const t of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), t); await settle(300); const r = await rect('.acard'); await page.screenshot({ path: join(shots, 'collapsed-' + t + '.png'), clip: { x: r.x - 16, y: r.y - 16, width: r.w + 32, height: r.h + 32 } }) }
  await ed(() => window.__friday.setTheme('light'))
  await toggle('resized expand')

  // reduced motion: the card and its content land in one step
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await toggle('reduced motion collapse', false)
  check('no page errors', errors.length === 0, errors.join(' | '))
} finally { await app.close() }
const failed = results.filter((r) => !r.ok).length
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed')
process.exit(failed ? 1 : 0)

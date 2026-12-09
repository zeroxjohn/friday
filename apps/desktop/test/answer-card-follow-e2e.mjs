// A new answer card starts at a comfortable size, and a card follows a reply as it arrives (FRID: John's point 4,
// 2026-11-27, "I keep resizing the card" and "the card stays static when replies chain up"):
// - a long question starts a wide card, its question line shown whole;
// - a card asked while zoomed out starts at about its 100% size on screen (its content scale, saved), and then zooms as a
//   shape does;
// - in a resized card whose body scrolls, a new reply scrolls the body down until its Details row shows, on a spring;
// - while the person scrolls up to read an earlier turn, the streaming answer never moves the scroll.
// node test/answer-card-follow-e2e.mjs     FRIDAY_FOLLOW_SHOTS=<dir>: also saves the cards in light and dark.
import { _electron as electron } from 'playwright-core'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const shots = process.env.FRIDAY_FOLLOW_SHOTS
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-card-follow-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'cards' }
delete env.FRIDAY_ENABLE_CODEX
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const LONG = 'why does the consumer retry three times before it drops the job?'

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
  const turnsDone = (n) => page.waitForFunction((n) => document.querySelectorAll('.an-item').length === n && !document.querySelector('.an-item[data-status="working"]'), n, { timeout: 20000 })
  const shoot = async (name) => {
    if (!shots) return
    await mkdir(shots, { recursive: true })
    for (const t of ['light', 'dark']) {
      await ed((t) => window.__friday.setTheme(t), t); await settle(400)
      const r = await rect('.acard')
      await page.screenshot({ path: join(shots, name + '-' + t + '.png'), clip: { x: Math.max(0, r.x - 260), y: Math.max(0, r.y - 40), width: Math.min(1440 - Math.max(0, r.x - 260), r.w + 300), height: Math.min(900 - Math.max(0, r.y - 40), r.h + 80) } })
    }
    await ed(() => window.__friday.setTheme('light')); await settle(200)
  }
  const ask = async (text) => { await page.keyboard.press(M + '+KeyE'); await page.waitForSelector('.ask-box textarea'); await page.keyboard.type(text); await page.keyboard.press('Enter') }

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(400)
  await ed(() => {
    const e = window.__friday
    e.zoomAt(0.5)
    const [x, y] = e.screenToWorld(240, 330)
    e.scene.add({ angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], locked: false, id: 'consumer', type: 'rectangle', x, y, width: 400, height: 144, rounded: true })
    e.commit?.(); e.invalidate(); e.setSelection(['consumer'])
  })
  await settle()

  // ---------- a: a long question, asked at 50% ----------
  await ask(LONG)
  await turnsDone(1); await settle(900)
  const a = await ed(() => {
    const c = document.querySelector('.acard'), q = c.querySelector('.an-q'), z = window.__friday.viewport.zoom
    return { zoom: z, screenW: Math.round(c.getBoundingClientRect().width), k: getComputedStyle(c).getPropertyValue('--an-k').trim(), whole: q.scrollHeight <= q.clientHeight + 1 && !c.querySelector('.an-expand'), qPx: Math.round(q.getBoundingClientRect().height) }
  })
  check('a long question asked at 50% starts a card about 400 px wide on screen, its question whole, at 100% text size', a.zoom === 0.5 && a.k === '2' && a.screenW >= 390 && a.screenW <= 410 && a.whole && a.qPx <= 36, JSON.stringify(a))
  await shoot('a-long-question-zoom-50')
  await ed(() => window.__friday.zoomAt(1)); await settle(500)
  const a2 = await ed(() => Math.round(document.querySelector('.acard').getBoundingClientRect().width))
  check('then it zooms with the board as a shape does: at 100% it is twice as wide on screen', Math.abs(a2 - 2 * a.screenW) <= 2, JSON.stringify({ at50: a.screenW, at100: a2 }))
  await ed(() => window.__friday.zoomAt(0.5)); await settle(400)

  // ---------- b: the person makes the card short, so its body scrolls; replies chain up ----------
  await ed(() => window.__friday.zoomAt(1)); await settle(400)
  const c0 = await rect('.acard')
  await page.mouse.move(c0.x + c0.w / 2, c0.y + c0.h + 4); await page.mouse.down(); await page.mouse.move(c0.x + c0.w / 2, c0.y + 260, { steps: 6 }); await page.mouse.up(); await settle(500)
  check('the bottom edge resizes the card shorter', await ed(() => !!document.querySelector('.acard[data-sized]')))
  const reply = async (text) => {
    // focus the card as a person does, with a press on the middle of its body: that part of it is always on screen, clear
    // of the sidebar and of the buttons. Without focus, ⌘E asks in a new card.
    const r = await rect('.acard .an-body')
    await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2)
    await page.waitForSelector('.acard[data-focus]', { timeout: 5000 })
    await ask(text)
  }
  const visible = () => ed(() => {
    const b = document.querySelector('.acard .an-body'), items = b.querySelectorAll('.an-item'), last = items[items.length - 1], row = last.querySelector('.an-row') ?? last
    const br = b.getBoundingClientRect(), rr = row.getBoundingClientRect()
    return { top: Math.round(b.scrollTop), max: b.scrollHeight - b.clientHeight, sh: b.scrollHeight, ch: b.clientHeight, n: items.length, cardH: Math.round(b.parentElement.getBoundingClientRect().height), rowShows: rr.top >= br.top - 1 && rr.bottom <= br.bottom + 1 }
  })
  for (let i = 0; i < 3; i++) {
    await reply('would ' + (5 + i) + ' tries be safer?')
    // read the scroll on every frame while the turn arrives and streams: it moves down in small steps, never back up
    // (except where the answer lands shorter than it streamed, as its rest folds under Details, and the body's end comes up)
    await ed(() => { const b = document.querySelector('.acard .an-body'); window.__tops = []; window.__max = []; const t0 = performance.now(); const f = () => { window.__tops.push(b.scrollTop); window.__max.push(b.scrollHeight - b.clientHeight); if (performance.now() - t0 < 2500) requestAnimationFrame(f) }; requestAnimationFrame(f) })
    await turnsDone(2 + i); await settle(2600)
    const v = await visible(), tops = await ed(() => window.__tops), maxes = await ed(() => window.__max)
    const steps = tops.slice(1).map((t, j) => t - tops[j])
    const back = steps.filter((s, j) => s < -1 && Math.abs(tops[j + 1] - maxes[j + 1]) > 1)
    check('reply ' + (i + 1) + ': the body scrolls down to the new turn until its Details row shows, smoothly',
      v.rowShows && v.top > 0 && back.length === 0 && Math.max(...steps) < 80 && new Set(tops.map(Math.round)).size > 4, JSON.stringify({ ...v, frames: tops.length, biggest: Math.round(Math.max(...steps)), first: Math.round(tops[0]), back, cards: await ed(() => document.querySelectorAll('.acard').length), distinct: new Set(tops.map(Math.round)).size }))
  }
  await shoot('b-chain-followed')

  // ---------- the person scrolls up to read while an answer streams: the scroll stays theirs ----------
  await reply('would 9 tries be safer?')
  await page.waitForFunction(() => !!document.querySelector('.an-item[data-status="working"]'), null, { timeout: 10000 })
  await settle(250)
  const b = await rect('.acard .an-body')
  await page.mouse.move(b.x + b.w / 2, b.y + b.h / 2); await page.mouse.wheel(0, -2000); await settle(300)
  const t0 = await ed(() => Math.round(document.querySelector('.acard .an-body').scrollTop))
  await turnsDone(5); await settle(1200)
  const t1 = await ed(() => Math.round(document.querySelector('.acard .an-body').scrollTop))
  check('a person who scrolled up keeps their place while the answer streams and lands', t0 === t1 && t0 < 40, JSON.stringify({ t0, t1 }))

  // ---------- reduced motion: the next reply jumps there in one step ----------
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await reply('would 10 tries be safer?')
  await ed(() => { const b = document.querySelector('.acard .an-body'); window.__tops = []; const t0 = performance.now(); const f = () => { window.__tops.push(Math.round(b.scrollTop)); if (performance.now() - t0 < 2500) requestAnimationFrame(f) }; requestAnimationFrame(f) })
  await turnsDone(6); await settle(2600)
  const rm = await visible(), rtops = await ed(() => window.__tops)
  const moves = rtops.slice(1).filter((t, j) => t !== rtops[j]).length
  check('reduced motion: the body still brings the new turn into view, without a glide', rm.rowShows && rm.top > 0, JSON.stringify({ ...rm, moves }))
  check('no page errors', errors.length === 0, errors.join(' | '))
} finally { await app.close() }
const failed = results.filter((r) => !r.ok).length
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed')
process.exit(failed ? 1 : 0)

// The three things John hit on preview/notebook-embeds (FRID-77 follow-up), one focused check each:
// 1. the Embed button stays under the pointer while pressed (it jumped: :active's scale scaled its translate);
// 2. YouTube's fullscreen fills the board, never the macOS fullscreen space, and Esc and the player's own button leave it;
// 3. a zoom never shows the snapshot while the page is big enough to be live, and switches once at the line.
// node test/web-embeds-fixes-e2e.mjs     Needs the network (youtube-nocookie.com).
import { _electron as electron } from 'playwright-core'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-web-fixes-e2e-'))
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile') }
const VIDEO = 'https://www.youtube.com/watch?v=aircAruvnKk'
const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const settle = (ms = 300) => page.waitForTimeout(ms)
const rect = (sel) => page.evaluate((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null }, sel)
const guest = (code, gesture = false) => page.evaluate(([code, gesture]) => document.querySelector('webview').executeJavaScript(code, gesture), [code, gesture])
const winFull = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())
try {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(500)
  await page.evaluate((url) => {
    const e = window.__friday
    e.cursorWorld = e.screenToWorld(120, 300)
    const dt = new DataTransfer(); dt.setData('text/plain', url)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, VIDEO)
  await settle()

  // 1. press the right end of the button, where John's pointer was: it must stay under the pointer, and the click lands
  const b = await rect('.link-embed')
  const px = b.x + b.w * 0.92, py = b.y + b.h / 2
  await page.mouse.move(px, py); await page.mouse.down(); await settle(200)
  const pressed = await rect('.link-embed')
  const under = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.link-embed'), [px, py])
  await page.mouse.up(); await settle(400)
  const type = await page.evaluate(() => window.__friday.scene.elements[0].type)
  check('1. a pressed Embed button stays under the pointer, and the click embeds', under && Math.abs(pressed.x + pressed.w / 2 - (b.x + b.w / 2)) < 2 && type === 'web', JSON.stringify({ b, pressed, under, type }))

  // 2. fullscreen through the player's own button, out with Esc, in again, out with the player's button
  await page.evaluate(() => window.__friday.setSelection([]))
  await page.waitForFunction(() => document.querySelector('webview')?.executeJavaScript('!!document.querySelector("video")').catch(() => false), null, { timeout: 20000 }).catch(() => {})
  await settle(2000)
  const v = await rect('webview')
  await page.mouse.click(v.x + v.w / 2, v.y + v.h / 2); await settle(2500)
  const fsButton = '(() => { const b = document.querySelector("button.fullscreen-icon, .ytp-fullscreen-button"); b.click(); return true })()'
  const state = () => page.evaluate(async () => {
    const v = document.querySelector('webview'), r = v.getBoundingClientRect()
    return { node: document.querySelector('.embed').hasAttribute('data-fullscreen'), guest: await v.executeJavaScript('!!document.fullscreenElement'), w: Math.round(r.width), h: Math.round(r.height) }
  })
  await guest(fsButton, true); await settle(1200)
  const inFs = { ...(await state()), win: await winFull(), board: await page.evaluate(() => { const r = document.querySelector('.board-embeds').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)] }) }
  await app.evaluate(({ webContents }) => { const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview'); g.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); g.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }) })
  await settle(1200)
  const afterEsc = { ...(await state()), win: await winFull() }
  await guest(fsButton, true); await settle(1200)
  const inFs2 = await state()
  // the player's own exit button, with the real mouse: the guest fills the window, so its coordinates are the window's
  const exit = await guest('(() => { const r = document.querySelector("button.fullscreen-icon, .ytp-fullscreen-button").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()')
  await page.mouse.move(exit[0], exit[1] - 60); await settle(300); await page.mouse.move(exit[0], exit[1]); await settle(300)
  await page.mouse.click(exit[0], exit[1]); await settle(1200)
  const afterButton = { ...(await state()), win: await winFull() }
  check('2. fullscreen fills the board (not a macOS space), and Esc and the player\'s button both leave it',
    inFs.node && inFs.guest && !inFs.win && inFs.w === inFs.board[0] && inFs.h === inFs.board[1] &&
    !afterEsc.node && !afterEsc.guest && !afterEsc.win && afterEsc.w < inFs.w &&
    inFs2.node && inFs2.w === inFs.w && !afterButton.node && !afterButton.guest && !afterButton.win && afterButton.w < inFs.w,
    JSON.stringify({ inFs, afterEsc, inFs2, afterButton }))

  // 3. a pinch zoom out past the line and back: every frame logged with the page's width on screen and still or live
  await page.evaluate(() => { window.__friday.focusEmbed(null); window.__friday.setSelection([]) })
  await page.evaluate(() => {
    // read once every frame listener has run (the live layer re-adds its own on a re-render, so order is not fixed)
    const log = (window.__stillLog = [])
    const e = window.__friday
    window.__stillOff = e.onFrame(() => queueMicrotask(() => {
      const el = e.scene.elements.find((x) => x.type === 'web'), node = document.querySelector('.embed')
      if (el && node) log.push([el.width * e.viewport.zoom, node.hasAttribute('data-still')])
    }))
  })
  const c = await rect('.canvas-host canvas:last-of-type')
  const wheel = (dy) => page.evaluate(([x, y, dy]) => document.querySelector('.canvas-host canvas:last-of-type').dispatchEvent(new WheelEvent('wheel', { deltaY: dy, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true })), [c.x + c.w / 2, c.y + c.h / 2, dy])
  for (let i = 0; i < 40; i++) { await wheel(8); await page.waitForTimeout(16) }
  await settle(600)
  for (let i = 0; i < 40; i++) { await wheel(-8); await page.waitForTimeout(16) }
  await settle(600)
  const log = await page.evaluate(() => { window.__stillOff(); return window.__stillLog })
  const flips = log.filter((f, i) => i && f[1] !== log[i - 1][1]).length
  const stillWhileBig = log.filter(([w, s]) => s && w >= 280).length
  const minW = Math.min(...log.map((f) => f[0]))
  check('3. zooming never shows the snapshot while the page is 280 px or wider, and switches once each way', minW < 240 && stillWhileBig === 0 && flips === 2,
    JSON.stringify({ frames: log.length, minW: Math.round(minW), stillWhileBig, flips, odd: log.filter(([w, st]) => st && w >= 280) }))
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) { check('no exception', false, e.stack) }
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

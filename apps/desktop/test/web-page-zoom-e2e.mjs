// A web element's own zoom (John, 2026-11-27): while a page has control, ⌘+, ⌘-, ⌘0 and a ⌘-wheel or pinch zoom that
// page only, never the board; the header shows the zoom % for a moment, with Reset; the zoom is the element's own (a
// second page from the same site keeps 100%) and comes back after a relaunch. With the board in control, ⌘+ zooms the
// board as before. Two local pages, no network.
// node test/web-page-zoom-e2e.mjs
import { _electron as electron } from 'playwright-core'
import { createServer } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-page-zoom-e2e-'))
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile') }
const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<title>' + req.url + '</title><body style="margin:0;font:16px sans-serif"><p>page ' + req.url + '</p></body>') })
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = 'http://127.0.0.1:' + server.address().port
const A = base + '/a', B = base + '/b'
const errors = []

const launch = async () => {
  const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  return { app, page }
}
const settle = (page, ms = 300) => page.waitForTimeout(ms)
const bothLive = (page) => page.waitForFunction(() => [...document.querySelectorAll('webview')].filter((v) => { try { return v.getURL().includes('127.0.0.1') } catch { return false } }).length === 2, null, { timeout: 15000 })
// each guest's zoom %, read in main, by the page's path
const zooms = (app) => app.evaluate(({ webContents }) => Object.fromEntries(webContents.getAllWebContents().filter((w) => w.getType() === 'webview').map((w) => [new URL(w.getURL()).pathname, Math.round(w.getZoomFactor() * 100)])))
const send = (app, path, events) => app.evaluate(({ webContents }, [path, events]) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && new URL(w.getURL()).pathname === path)
  for (const e of events) g.sendInputEvent(e)
}, [path, events])
const key = (keyCode) => [{ type: 'keyDown', keyCode, modifiers: ['meta'] }, { type: 'keyUp', keyCode, modifiers: ['meta'] }]
const state = (page) => page.evaluate(() => {
  const e = window.__friday, pill = document.querySelector('.embed[data-focused] .web-zoom')
  return { board: e.viewport.zoom, saved: Object.fromEntries(e.scene.elements.filter((x) => x.type === 'web').map((x) => [new URL(x.url).pathname, x.pageZoom ?? 1])), pill: pill?.hasAttribute('data-shown') ? pill.querySelector('.web-zoom-value').textContent : null }
})

let { app, page } = await launch()
try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(page, 500)
  // two pages from one site, side by side, each turned from a pasted link into a live page
  for (const [url, at] of [[A, [120, 260]], [B, [760, 260]]]) {
    await page.evaluate(([url, at]) => {
      const e = window.__friday
      e.cursorWorld = e.screenToWorld(at[0], at[1])
      const dt = new DataTransfer(); dt.setData('text/plain', url)
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, [url, at])
    await settle(page)
    await page.evaluate(() => { const e = window.__friday; e.toggleEmbed(e.scene.elements.at(-1).id) })
    await settle(page, 400)
  }
  await page.evaluate(() => { window.__friday.focusEmbed(null); window.__friday.setSelection([]) })
  await bothLive(page)
  await settle(page, 800)
  const board0 = (await state(page)).board

  // the board has control: ⌘+ zooms the board, and no page
  await page.keyboard.press('Meta+Equal'); await settle(page)
  const boardIn = { ...(await state(page)), z: await zooms(app) }
  check('with the board in control, ⌘+ zooms the board and no page', boardIn.board > board0 && Object.values(boardIn.z).every((z) => z === 100), JSON.stringify({ board0, boardIn }))
  await page.keyboard.press('Meta+0'); await settle(page)
  const board1 = (await state(page)).board

  // a click into page A gives it control; ⌘+ in its guest zooms A only, and the pill shows 110%
  const r = await page.evaluate((A) => { const id = window.__friday.scene.elements.find((x) => x.url === A).id, b = document.querySelector('[data-embed="' + id + '"] .web-body').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] }, A)
  await page.mouse.click(r[0], r[1]); await settle(page, 400)
  await send(app, '/a', key('=')); await settle(page)
  const in1 = { ...(await state(page)), z: await zooms(app) }
  check('in a focused page, ⌘+ zooms that page to 110%, not the board nor the other page, and the pill shows 110%',
    in1.z['/a'] === 110 && in1.z['/b'] === 100 && in1.board === board1 && in1.saved['/a'] === 1.1 && in1.saved['/b'] === 1 && in1.pill === '110%', JSON.stringify(in1))
  await send(app, '/a', [...key('-'), ...key('-')]); await settle(page)
  const out2 = { ...(await state(page)), z: await zooms(app) }
  await send(app, '/a', key('0')); await settle(page)
  const reset = { ...(await state(page)), z: await zooms(app) }
  check('⌘- twice steps to 90%, ⌘0 back to 100%, and the board never moves', out2.z['/a'] === 90 && out2.pill === '90%' && reset.z['/a'] === 100 && reset.saved['/a'] === 1 && out2.board === board1 && reset.board === board1, JSON.stringify({ out2, reset }))

  // a ⌘-wheel (what a pinch sends) over the page zooms the page; sendInputEvent's deltaY is the DOM's, negated
  await send(app, '/a', [{ type: 'mouseWheel', x: 200, y: 150, deltaX: 0, deltaY: 120, wheelTicksY: 1, canScroll: true, modifiers: ['control'] }]); await settle(page)
  const wheel = { ...(await state(page)), z: await zooms(app) }
  check('a ctrl-wheel (a pinch) over the focused page zooms the page, not the board', wheel.z['/a'] === 110 && wheel.pill === '110%' && wheel.board === board1, JSON.stringify(wheel))
  await send(app, '/a', key('0')); await settle(page)

  // Reset in the pill puts the page back at 100%, and the pill hides after a moment
  await send(app, '/a', key('=')); await settle(page, 250)
  const rb = await page.evaluate(() => { const b = document.querySelector('.embed[data-focused] .web-zoom[data-shown] .web-zoom-reset').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] })
  await page.mouse.click(rb[0], rb[1]); await settle(page)
  const afterReset = { ...(await state(page)), z: await zooms(app) }
  await settle(page, 1900)
  const hidden = (await state(page)).pill
  check('the pill\'s Reset puts the page at 100%, and the pill hides after a moment', afterReset.z['/a'] === 100 && afterReset.saved['/a'] === 1 && hidden === null, JSON.stringify({ afterReset, hidden }))

  // leave the page at 125% and give the board back with Esc: ⌘+ zooms the board again
  await send(app, '/a', [...key('='), ...key('=')]); await settle(page)
  await send(app, '/a', [{ type: 'keyDown', keyCode: 'Escape' }, { type: 'keyUp', keyCode: 'Escape' }]); await settle(page)
  const before = (await state(page)).board
  await page.keyboard.press('Meta+Equal'); await settle(page)
  const back = { ...(await state(page)), z: await zooms(app) }
  check('after Esc, ⌘+ zooms the board again and the page keeps 125%', back.board > before && back.z['/a'] === 125, JSON.stringify({ before, back }))
  await page.evaluate(() => window.__fridayBoards.flush()); await settle(page, 1000)
} catch (e) { check('no exception', false, e.stack) }
await app.close()

// a relaunch: page A opens at 125% again, page B at 100%
;({ app, page } = await launch())
try {
  await bothLive(page)
  await settle(page, 1200)
  const z = await zooms(app), s = await state(page)
  check('after a relaunch page A is at 125% and page B at 100%', z['/a'] === 125 && z['/b'] === 100 && s.saved['/a'] === 1.25, JSON.stringify({ z, s }))
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) { check('no exception after relaunch', false, e.stack) }
await app.close()
server.close()
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

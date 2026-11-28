// A live view always sits on its element (John, 2026-11-28: a pasted YouTube video embedded one card height above its
// own frame, and a click on it did nothing). The live layer was an overflow: hidden box, which is still a scroll box: a
// notebook cell that took focus or was revealed below the view's edge scrolled the layer, and from then on every live
// view, a new one too, was drawn off its element while the board's presses went to the element. Runs no cell, so no
// kernel is needed; needs the network for the video (youtube-nocookie.com).
// node test/embed-layer-e2e.mjs
import { _electron as electron } from 'playwright-core'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-embed-layer-e2e-'))
const VIDEO = 'https://www.youtube.com/watch?v=aircAruvnKk'
const errors = []
const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
const settle = (ms = 300) => page.waitForTimeout(ms)
const ed = (fn, arg) => page.evaluate(fn, arg)
// each live view against its element on screen, and how far the layer is scrolled
const layout = () => ed(() => {
  const e = window.__friday, host = document.querySelector('.canvas-host').getBoundingClientRect()
  const views = e.scene.elements.filter((el) => document.querySelector('[data-embed="' + el.id + '"]')).map((el) => {
    const [sx, sy] = e.worldToScreen(el.x, el.y), r = document.querySelector('[data-embed="' + el.id + '"]').getBoundingClientRect()
    return { type: el.type, dx: Math.round(r.x - host.x - sx), dy: Math.round(r.y - host.y - sy) }
  })
  return { scroll: document.querySelector('.board-embeds').scrollTop, views }
})
const onElements = (l) => l.scroll === 0 && l.views.length > 0 && l.views.every((v) => Math.abs(v.dx) <= 1 && Math.abs(v.dy) <= 1)
try {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(500)

  // a notebook whose top shows at the bottom of the view, the rest of it below the edge
  await page.mouse.move(10, 10)
  await page.keyboard.press('n')
  await page.mouse.click(800, 450)
  await page.waitForSelector('.nb-card .cm-editor', { timeout: 15_000 }); await settle(400)
  await page.keyboard.press('Escape'); await settle(); await page.keyboard.press('Escape'); await settle()
  await ed(() => window.__friday.scrollBy(0, 550)); await settle(400)
  const nb = await ed(() => window.__friday.scene.elements.find((x) => x.type === 'notebook').id)
  await ed((id) => window.__friday.focusEmbed(id), nb); await settle(400)
  await page.keyboard.press('Enter'); await settle(400)
  await page.keyboard.press('Escape'); await settle(); await page.keyboard.press('b'); await settle(500)
  let l = await layout()
  check('a notebook cell focused and added below the view\'s edge leaves the live layer where it is', onElements(l), JSON.stringify(l))
  await ed(() => document.querySelector('.nb-card').scrollIntoView()); await settle(300)
  l = await layout()
  check('a scrollIntoView on a card never scrolls the live layer', onElements(l), JSON.stringify(l))
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await settle()
  await ed(() => { const e = window.__friday; e.focusEmbed(null); e.setSelection([]) }); await settle(400)

  // then a YouTube link, embedded as John did, with the notebook still below the edge: its live view sits on its frame,
  // and one click on it plays it
  await ed((url) => {
    const e = window.__friday
    e.cursorWorld = e.screenToWorld(120, 120)
    const dt = new DataTransfer(); dt.setData('text/plain', url)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, VIDEO); await settle()
  const b = await ed(() => { const r = document.querySelector('.link-embed').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  await page.mouse.click(b.x, b.y); await settle(600)
  await ed(() => window.__friday.setSelection([]))
  await page.waitForFunction(() => document.querySelector('webview')?.executeJavaScript('!!document.querySelector("video")'), null, { timeout: 15_000 }).catch(() => {})
  await settle(2500)
  l = await layout()
  check('an embedded video sits on its own frame, as does the notebook', onElements(l) && l.views.some((v) => v.type === 'web'), JSON.stringify(l))
  const v = await ed(() => { const r = document.querySelector('webview').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  await page.mouse.click(v.x, v.y); await settle(3000)
  const vid = await ed(() => window.__friday.scene.elements.find((x) => x.type === 'web').id)
  const playing = (await ed(() => document.querySelector('webview').executeJavaScript('document.querySelector("video")?.paused'))) === false
  check('one click on the video gives it the pointer and plays it', (await ed(() => window.__friday.getUI().focusedEmbed)) === vid && playing)
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) { check('no exception', false, e.stack) }
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

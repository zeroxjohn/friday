// Web elements (docs/embeds.md), with real mouse events: a pasted link stays text; its Embed button turns it into a live
// YouTube player in place (one undo step); one click plays it; Esc gives the board back; the header drags it; zoomed
// out it shows a snapshot and keeps playing; Show as link turns it back; a page follows a click; a relaunch restores
// the address and the video time. Needs the network for the video (youtube-nocookie.com); the page is a local fixture.
// node test/web-embeds-e2e.mjs     SHOTS=<dir>: also write light and dark screenshots there.
import { _electron as electron } from 'playwright-core'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'

const shots = process.env.SHOTS
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-web-e2e-'))
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile') }
const VIDEO = 'https://www.youtube.com/watch?v=aircAruvnKk&t=30'
const pages = {
  '/neural-network': '<title>Neural network</title><body style="margin:0;font:16px sans-serif;padding:16px"><h1>Neural network</h1><p>A neural network is a model made of <a href="/neuron">neurons</a> that pass weighted signals to each other.</p><p>More text follows here, with no link at all.</p></body>',
  '/neuron': '<title>Neuron</title><body style="margin:0;font:16px sans-serif;padding:16px"><h1>Neuron</h1><p>A neuron is a cell that sends and receives signals.</p></body>',
}
const server = createServer((req, res) => { const html = pages[req.url]; res.writeHead(html ? 200 : 404, { 'content-type': 'text/html' }); res.end(html ?? 'not found') })
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = 'http://127.0.0.1:' + server.address().port
const PAGE = base + '/neural-network'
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
const ed = (page, fn, arg) => page.evaluate(fn, arg)
const rect = (page, sel) => ed(page, (sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null }, sel)
const guest = (page, code) => page.evaluate((code) => document.querySelector('webview').executeJavaScript(code), code)
const els = (page) => ed(page, () => window.__friday.scene.elements.map((e) => ({ id: e.id, type: e.type, x: Math.round(e.x), y: Math.round(e.y), url: e.url, text: e.text, videoTime: e.videoTime })))
const paste = (page, text, at) => ed(page, ([text, at]) => {
  const e = window.__friday
  e.cursorWorld = e.screenToWorld(at[0], at[1])
  const dt = new DataTransfer(); dt.setData('text/plain', text)
  document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
}, [text, at])
const escInGuest = (app) => app.evaluate(({ webContents }) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')
  g.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); g.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
})
const playing = async (page) => (await guest(page, 'document.querySelector("video")?.paused')) === false

let { app, page } = await launch()
try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(page, 500)

  await paste(page, VIDEO, [420, 300]); await settle(page)
  let all = await els(page)
  check('a pasted YouTube link is plain text, with nothing embedded', all.length === 1 && all[0].type === 'text' && all[0].text === VIDEO, JSON.stringify(all))
  const text = all[0]
  const btn = await rect(page, '.link-embed')
  if (shots) {
    await page.screenshot({ path: shots + '/link-light.png', clip: { x: 500, y: 200, width: 940, height: 200 } })
    await ed(page, () => window.__friday.setTheme('dark')); await settle(page, 500)
    await page.screenshot({ path: shots + '/link-dark.png', clip: { x: 500, y: 200, width: 940, height: 200 } })
    await ed(page, () => window.__friday.setTheme('light')); await settle(page, 300)
  }
  check('a selected link shows an Embed video button next to it', !!btn && (await ed(page, () => document.querySelector('.link-embed').textContent)) === 'Embed video')

  await page.mouse.click(btn.x + btn.w / 2, btn.y + btn.h / 2); await settle(page, 600)
  all = await els(page)
  check('Embed turns the link into a video in place: same id and top-left', all.length === 1 && all[0].type === 'web' && all[0].id === text.id && all[0].x === text.x && all[0].y === text.y, JSON.stringify(all))
  await ed(page, () => window.__friday.undo()); await settle(page)
  all = await els(page)
  check('one undo turns it back into the link', all.length === 1 && all[0].type === 'text' && all[0].text === VIDEO)
  await ed(page, () => window.__friday.redo()); await settle(page)
  await ed(page, () => window.__friday.setSelection([]))
  await page.waitForFunction(() => document.querySelector('webview')?.getURL?.().includes('youtube-nocookie.com/embed/aircAruvnKk'), null, { timeout: 15000 }).catch(() => {})
  await page.waitForFunction(() => document.querySelector('webview')?.executeJavaScript('!!document.querySelector("video")'), null, { timeout: 15000 }).catch(() => {})
  await settle(page, 2500)
  if (shots) await page.screenshot({ path: shots + '/video-light.png' })

  const v = await rect(page, 'webview')
  await page.mouse.click(v.x + v.w / 2, v.y + v.h / 2); await settle(page, 3000)
  check('one click on the video gives it the pointer and plays it', (await ed(page, () => window.__friday.getUI().focusedEmbed)) === text.id && await playing(page))
  await escInGuest(app); await settle(page, 500)
  check('Esc inside the player gives the board back', (await ed(page, () => window.__friday.getUI().focusedEmbed)) === null)

  const h = await rect(page, '.web-head')
  await page.mouse.move(h.x + h.w / 2, h.y + 20); await page.mouse.down(); await page.mouse.move(h.x + h.w / 2 + 80, h.y + 60, { steps: 8 }); await page.mouse.up(); await settle(page, 400)
  all = await els(page)
  check('a drag on the header moves the video, which keeps playing', all[0].x === text.x + 80 && all[0].y === text.y + 40 && await playing(page), JSON.stringify(all[0]))

  for (let i = 0; i < 8; i++) await ed(page, () => window.__friday.zoomStep(-1))
  await settle(page, 600)
  const still = await ed(page, () => ({ still: document.querySelector('.embed').hasAttribute('data-still'), img: !!document.querySelector('.web-still')?.getAttribute('src') }))
  check('zoomed out, the page shows its snapshot, and the video keeps playing', still.still && still.img && await playing(page), JSON.stringify(still))
  await ed(page, () => window.__friday.resetZoom()); await settle(page, 11000)
  const vt = (await els(page))[0].videoTime
  check('the video time is saved with the element', vt > 30, String(vt))
  await ed(page, () => window.__fridayBoards.flush()); await settle(page, 500)

  // a web page next to it: a click on a link in it follows the link, and the new address is saved
  await paste(page, PAGE, [560, 90]); await settle(page)
  const pb = await rect(page, '.link-embed')
  check('a page link shows Embed page', (await ed(page, () => document.querySelector('.link-embed').textContent)) === 'Embed page')
  await page.mouse.click(pb.x + pb.w / 2, pb.y + pb.h / 2); await settle(page, 500)
  await page.waitForFunction((url) => [...document.querySelectorAll('webview')].some((w) => w.getURL?.() === url && !w.isLoading()), PAGE, { timeout: 20000 }).catch(() => {})
  await settle(page, 1500)
  const FIND = "(() => { const a = document.querySelector('p a'); const r = a.getBoundingClientRect(); return { href: a.href, x: r.x + 4, y: r.y + r.height / 2 } })()"
  const link = await page.evaluate(([code, PAGE]) => {
    const w = [...document.querySelectorAll('webview')].find((w) => w.getURL() === PAGE)
    return w.executeJavaScript(code).then((a) => { const r = w.getBoundingClientRect(); const k = r.width / w.offsetWidth; return { href: a.href, x: r.x + a.x * k, y: r.y + a.y * k } })
  }, [FIND, PAGE])
  await page.mouse.click(link.x, link.y); await settle(page, 4000)
  const pageEl = (await els(page)).find((e) => e.type === 'web' && e.url.startsWith(base))
  check('one click on a link in the page follows it, and the address is saved', !!pageEl && pageEl.url === link.href && pageEl.url === base + '/neuron', JSON.stringify({ want: link.href, got: pageEl?.url }))
  await page.mouse.click(1380, 840); await settle(page, 300)

  // the video and the page side by side: the page was pasted over the video's header, so a press there went to the page
  await ed(page, () => {
    const e = window.__friday, [x0, y0] = e.screenToWorld(40, 110)
    e.focusEmbed(null)
    const webs = e.scene.elements.filter((el) => el.type === 'web')
    const vid = webs.find((w) => w.kind === 'youtube'), pg = webs.find((w) => w.kind === 'page')
    e.scene.update(vid.id, { x: x0, y: y0 + 60, width: 520, height: 333 })
    e.scene.update(pg.id, { x: x0 + 580, y: y0, width: 540, height: 620 })
    e.commit(); e.setSelection([]); e.invalidate()
  })
  await settle(page, 600)

  if (shots) {
    // a composed board for the report: a note and an arrow on the board too
    await ed(page, () => {
      const e = window.__friday, [x0, y0] = e.screenToWorld(40, 110)
      const base = { angle: 0, seed: 3, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], locked: false, rounded: true }
      e.scene.add({ ...base, id: 'note', type: 'text', x: x0 + 20, y: y0 + 470, width: 330, height: 25, text: 'weights = how much each input counts', fontSize: 20, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25, containerId: null })
      e.scene.add({ ...base, id: 'arr', type: 'arrow', x: x0 + 180, y: y0 + 460, width: 0, height: 60, points: [[0, 0], [40, -60]], startArrowhead: null, endArrowhead: 'arrow' })
      e.commit(); e.setSelection([]); e.invalidate()
    })
    await settle(page, 6000)
    await page.screenshot({ path: shots + '/board-light.png' })
    await ed(page, () => window.__friday.setTheme('dark')); await settle(page, 800)
    await page.screenshot({ path: shots + '/board-dark.png' })
    await ed(page, () => window.__friday.setTheme('light')); await settle(page, 300)
    await ed(page, () => { const e = window.__friday; e.scene.remove(['note', 'arr']); e.commit(); e.invalidate() })
  }

  // Show as link, pressed through the board on the video's header
  const vid = (await els(page)).find((e) => e.type === 'web' && e.url === VIDEO)
  const back = await ed(page, (id) => { const b = document.querySelector('[data-embed="' + id + '"] .web-tools button[aria-label="Show as link"]') ?? [...document.querySelectorAll('[data-embed="' + id + '"] .web-tools button')].at(-2); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }, vid.id)
  await page.mouse.click(back.x, back.y); await settle(page, 500)
  const asLink = (await els(page)).find((e) => e.id === vid.id)
  check('Show as link turns the video back into its link in place', asLink.type === 'text' && asLink.text === VIDEO && asLink.x === vid.x && asLink.y === vid.y, JSON.stringify(asLink))
  await ed(page, () => window.__friday.undo()); await settle(page, 300)
  await ed(page, () => window.__fridayBoards.flush()); await settle(page, 800)
} catch (e) { check('no exception', false, e.stack) }
await app.close()

;({ app, page } = await launch())
try {
  await page.waitForFunction(() => document.querySelectorAll('webview').length === 2, null, { timeout: 15000 }).catch(() => {})
  const all = await els(page)
  const vid = all.find((e) => e.type === 'web' && e.url === VIDEO)
  const src = await ed(page, () => [...document.querySelectorAll('webview')].map((w) => w.getAttribute('src')))
  check('after a relaunch both embeds are back, and the video starts where it was', !!vid && all.filter((e) => e.type === 'web').length === 2 && src.some((s) => s.includes('start=' + vid.videoTime)), JSON.stringify({ all, src }))
  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (e) { check('no exception after relaunch', false, e.stack) }
await app.close()
server.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

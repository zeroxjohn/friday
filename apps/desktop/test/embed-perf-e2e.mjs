// What a zoom costs the board's embeds. After it settles, the views on screen are drawn again a few a frame and the ones
// off screen wait until they come into view, every view at its element's size all along. Under a live view the canvas
// draws a small copy of the picture, which the sidebar thumbnail still shows. A web page off screen keeps its scale, so
// its guest is not drawn again. One local page, no network.
// node scripts/build.mjs && node test/embed-perf-e2e.mjs
import { _electron as electron } from 'playwright-core'
import { createServer } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<title>page</title><p>page</p>') })
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const URL_ = 'http://127.0.0.1:' + server.address().port + '/a'
const profile = await mkdtemp(join(tmpdir(), 'friday-embed-perf-e2e-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []
const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = (ms = 700) => page.waitForTimeout(ms)
const view = (vp) => ed((vp) => window.__friday.load(window.__friday.scene.elements, vp), vp)
// each view: the zoom it is drawn at, and its width on screen against its element's
const views = () => ed(() => {
  const f = window.__friday, z = f.viewport.zoom
  return f.scene.elements.filter((e) => e.type === 'matrix').map((e) => {
    const n = document.querySelector('.embed[data-embed="' + e.id + '"]')
    return { far: e.x > 4000, rz: Number(n.dataset.rz), z, off: getComputedStyle(n).visibility === 'hidden', size: n.getBoundingClientRect().width / (e.width * z) }
  })
})

try {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
  await page.waitForFunction(() => document.querySelector('.canvas-host').getBoundingClientRect().x === 0)
  await ed(() => {
    const base = { type: 'matrix', width: 300, height: 300, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false, spec: { values: [[1, 1], [1, 1]], showValues: false } }
    const at = [...Array.from({ length: 8 }, (_, i) => [300 + 400 * (i % 4), 300 + 400 * Math.floor(i / 4)]), [6000, 300], [6000, 700]]
    window.__friday.load(at.map(([x, y], i) => ({ ...base, id: 'm' + i, x, y })), { scrollX: 0, scrollY: 0, zoom: 0.5 })
  })
  await page.waitForFunction(() => document.querySelectorAll('.matrix-card').length === 10, null, { timeout: 15_000 })
  await settle()

  // the canvas under a live view: still the picture (the sidebar thumbnail is cut from this canvas)
  await ed(() => window.__friday.invalidate())
  await settle(200)
  const px = await ed(() => {
    const f = window.__friday, e = f.scene.elements[0], c = document.querySelector('.canvas-static')
    const [sx, sy] = f.worldToScreen(e.x + 90, e.y + 90), k = c.width / c.getBoundingClientRect().width
    return [...c.getContext('2d').getImageData(Math.round(sx * k), Math.round(sy * k), 1, 1).data]
  })
  check('under a live view the canvas still holds the picture', px[3] === 255 && px[2] > 200 && px[0] < 60, JSON.stringify(px))

  // and it is the copy that is drawn there, one drawImage per view on screen, with no cell filled again
  const drawn = await ed(async () => {
    const proto = CanvasRenderingContext2D.prototype, { drawImage, fillRect } = proto, n = { images: 0, cells: 0 }
    proto.drawImage = function (...a) { if (this.canvas.classList.contains('canvas-static')) n.images++; return drawImage.apply(this, a) }
    proto.fillRect = function (...a) { if (this.canvas.classList.contains('canvas-static')) n.cells++; return fillRect.apply(this, a) }
    window.__friday.invalidate()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    Object.assign(proto, { drawImage, fillRect })
    return n
  })
  check('a redraw copies each covered picture instead of drawing it again', drawn.images === 8 && drawn.cells === 0, JSON.stringify(drawn))

  // zoom, and count how many views are drawn again between one frame and the next
  await ed(() => {
    const s = (window.__perf = { on: true, batches: [], sizes: [] })
    let last = new Map()
    const frame = () => {
      if (!s.on) return
      const now = new Map([...document.querySelectorAll('.embed')].map((n) => [n.dataset.embed, n.dataset.rz]))
      const changed = [...now].filter(([id, rz]) => last.has(id) && last.get(id) !== rz).length
      if (changed) s.batches.push(changed)
      last = now
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
    new MutationObserver(() => {
      const f = window.__friday
      for (const e of f.scene.elements) {
        const n = document.querySelector('.embed[data-embed="' + e.id + '"]')
        if (n) s.sizes.push(n.getBoundingClientRect().width / (e.width * f.viewport.zoom))
      }
    }).observe(document.querySelector('.board-embeds'), { subtree: true, attributes: true, attributeFilter: ['style'], childList: true })
  })
  await view({ scrollX: 0, scrollY: 0, zoom: 0.6 })
  await settle()
  let v = await views()
  const seen = v.filter((x) => !x.far), far = v.filter((x) => x.far)
  check('after a zoom the views on screen are drawn at the new zoom', seen.every((x) => !x.off && x.rz === 0.6), JSON.stringify(seen.map((x) => x.rz)))
  check('the views off screen are not drawn again', far.every((x) => x.off && x.rz === 0.5), JSON.stringify(far))
  const batches = await ed(() => window.__perf.batches)
  check('the views are drawn again a few a frame', batches.length >= 3 && Math.max(...batches) <= 3, JSON.stringify(batches))

  await view({ scrollX: -5000, scrollY: 0, zoom: 0.6 })
  await settle()
  v = await views()
  check('a view that comes into view is drawn at the zoom', v.filter((x) => x.far).every((x) => !x.off && x.rz === 0.6), JSON.stringify(v.filter((x) => x.far)))
  const sizes = await ed(() => { window.__perf.on = false; return window.__perf.sizes })
  check('every view is at its element\'s size all along', sizes.length > 20 && sizes.every((s) => Math.abs(s - 1) < 0.01), sizes.length + ' samples')

  // a web page: off screen its guest keeps its scale through a zoom
  await view({ scrollX: 0, scrollY: 0, zoom: 1 })
  await ed((url) => {
    const e = window.__friday
    e.load([], { scrollX: 0, scrollY: 0, zoom: 1 })
    e.cursorWorld = [200, 200]
    const dt = new DataTransfer(); dt.setData('text/plain', url)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, URL_)
  await settle(300)
  await ed(() => { const e = window.__friday; e.toggleEmbed(e.scene.elements.at(-1).id); e.focusEmbed(null); e.setSelection([]) })
  await page.waitForSelector('webview', { timeout: 15_000 })
  await settle(1500)
  const guest = () => ed(() => {
    const e = window.__friday.scene.elements.find((x) => x.type === 'web'), frame = document.querySelector('.web-frame')
    return { scale: frame.getBoundingClientRect().width / e.width, hold: frame.style.getPropertyValue('--hold') }
  })
  await view({ scrollX: -5000, scrollY: 0, zoom: 1 })
  await settle(300)
  const gone = await guest()
  await view({ scrollX: -5000, scrollY: 0, zoom: 1.7 })
  await settle()
  const zoomed = await guest()
  check('off screen, a zoom does not change the scale of a web page\'s guest', Math.abs(gone.scale - 1) < 0.01 && Math.abs(zoomed.scale - 1) < 0.01, JSON.stringify([gone, zoomed]))
  await view({ scrollX: 0, scrollY: 0, zoom: 1.2 })
  await settle()
  const back = await guest()
  check('back on screen, the page is at the board\'s zoom', back.hold === '' && Math.abs(back.scale - 1.2) < 0.01, JSON.stringify(back))
  check('no page errors', !errors.length, errors.join(' | '))
} catch (e) { check('no exception', false, e.stack) }
await app.close()
server.close()
const failed = results.filter((r) => !r.ok).length
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed')
process.exit(failed ? 1 : 0)

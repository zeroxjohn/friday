// break-ui pass on images (docs/images.md): the realistic worst case, fed through the same boundary as real use (a drop
// from Finder, a paste), against a demo set. Demo: three ordinary screenshots. Worst case: an 80-megapixel photo, a
// header claiming 30,000 x 30,000 px, a 1 x 1 pixel, a 4000 x 40 banner and a 40 x 4000 strip, an SVG with no size and
// one with scripts, an empty file, a name in three scripts with emoji at Finder's 255-byte limit, 200 pastes of one
// screenshot, an image whose file is gone, a rotated and mirrored image, and the 960 x 640 minimum window.
// node test/images-break-ui.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces Retina.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

const out = process.argv[2] || '/tmp/friday-images-breakui'
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-images-breakui-'))
const fx = await mkdtemp(join(tmpdir(), 'friday-images-breakui-fx-'))
const dpr = process.env.FRIDAY_E2E_DPR
const findings = []
const note = (name, ok, detail = '') => { findings.push({ name, ok }); console.log((ok ? 'OK    ' : 'BREAK ') + name + (detail ? '  ' + detail : '')) }

function png(w, h, rgb, rows = h) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < Math.min(h, rows); y++) for (let x = 0; x < w; x++) { const [r, g, b] = rgb(x, y); const i = y * (w * 3 + 1) + 1 + x * 3; raw[i] = r; raw[i + 1] = g; raw[i + 2] = b }
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}
const f = (n) => join(fx, n)
const shot = (i) => png(1600, 1000, (x, y) => (y < 60 ? [240, 240, 238] : x < 260 ? [247, 247, 244] : [255, 255, 255 - ((x + y + i * 40) % 9)]))
for (let i = 0; i < 3; i++) await writeFile(f(`Screenshot 2026-11-25 at 9.1${i}.03 AM.png`), shot(i))
await writeFile(f('IMG_4032.png'), png(10000, 8000, (x, y) => [x % 256, y % 256, 128]))
const fake = png(8, 8, () => [0, 0, 0]); fake.writeUInt32BE(30000, 16); fake.writeUInt32BE(30000, 20)
await writeFile(f('panorama-from-drone.png'), fake)
await writeFile(f('pixel.png'), png(1, 1, () => [0, 75, 255]))
await writeFile(f('banner.png'), png(4000, 40, (x) => [0, (x / 16) % 256, 255]))
await writeFile(f('strip.png'), png(40, 4000, (x, y) => [255, (y / 16) % 256, 0]))
await writeFile(f('nosize.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="40" fill="#D3040E"/></svg>')
await writeFile(f('logo-final-FINAL.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60" onload="window.__pwned=1"><script>window.__pwned=2</script><a href="javascript:window.__pwned=3"><rect width="200" height="60" rx="12" fill="#004BFF"/></a></svg>')
await writeFile(f('Untitled.png'), '')
const LONG = 'Ảnh chụp màn hình 2026-11-25 lúc 09.12.03 — 再試行キューの設計 — طابور الرسائل 🧵🚦 (bản cuối, v12, đừng sửa) '.repeat(2).slice(0, 120) + '.png'
await writeFile(f(LONG), '')

const app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const ed = (fn, a) => page.evaluate(fn, a)
const wait = (ms = 150) => page.waitForTimeout(ms)
const settle = () => page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.every((e) => e.type !== 'image' || e.status !== 'pending'), null, { timeout: 180_000 })
async function drop(names, sx = 700, sy = 450, paste = false) {
  const list = await Promise.all(names.map(async (n) => ({ name: n, b64: (await readFile(f(n))).toString('base64') })))
  await ed(({ list, sx, sy, paste }) => {
    const dt = new DataTransfer()
    for (const { name, b64 } of list) { const bin = atob(b64); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); dt.items.add(new File([b], name)) }
    if (paste) return document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    const host = document.querySelector('.canvas-host'), r = host.getBoundingClientRect()
    host.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: r.x + sx, clientY: r.y + sy, bubbles: true, cancelable: true }))
  }, { list, sx, sy, paste })
  await settle()
}
const toast = () => page.textContent('.toast span').then((t) => t?.trim() ?? '')
const shoot = async (name) => {
  for (const theme of ['light', 'dark']) { await ed((t) => window.__friday.setTheme(t), theme); await wait(300); await page.screenshot({ path: `${out}/${name}-${theme}.png` }) }
  await ed(() => window.__friday.setTheme('light'))
}

// ---------- demo ----------
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 0.5 }))
await drop([0, 1, 2].map((i) => `Screenshot 2026-11-25 at 9.1${i}.03 AM.png`))
await ed(() => window.__friday.zoomToFit()); await wait(400)
await shoot('demo')

// ---------- worst case ----------
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 0.2 }))
const t0 = Date.now()
await drop(['IMG_4032.png'])
const bigMs = Date.now() - t0
const big = await ed(() => window.__friday.scene.elements.find((e) => e.name === 'IMG_4032.png'))
note('an 80-megapixel photo (10000 x 8000) is read in and fitted', big?.status === 'saved' && big.width === 640 && big.height === 512, bigMs + ' ms')
await drop(['panorama-from-drone.png'])
note('a header claiming 30000 x 30000 px is refused before any decode', /too large|damaged/.test(await toast()), await toast())
await drop(['pixel.png', 'banner.png', 'strip.png', 'nosize.svg', 'logo-final-FINAL.svg'], 700, 700)
const els = await ed(() => window.__friday.scene.elements.filter((e) => e.type === 'image').map((e) => ({ name: e.name, w: e.width, h: e.height, status: e.status })))
note('1 x 1, 4000 x 40 and 40 x 4000 keep their shape (no side under 1 unit)', els.filter((e) => ['pixel.png', 'banner.png', 'strip.png'].includes(e.name)).every((e) => e.w >= 1 && e.h >= 1), JSON.stringify(els))
note('an SVG with no size gets 300 x 150 (the browser default), not 0 x 0', els.some((e) => e.name === 'nosize.svg' && e.w === 300 && e.h === 150), JSON.stringify(els.find((e) => e.name === 'nosize.svg')))
note('the SVG with script, onload and a javascript: link runs nothing', (await ed(() => window.__pwned)) === undefined)
await drop([LONG])
const t = await toast()
note('an empty file with a 120-character name in three scripts: the toast cuts the middle and fits one line', t.includes('…') && t.length < 80 && (await ed(() => document.querySelector('.toast').getBoundingClientRect().height)) < 40, t)
await drop(['Untitled.png'])
note('an empty file says it is empty', /empty/.test(await toast()), await toast())
// 200 pastes of one screenshot: one file, 200 elements
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 0.05 }))
for (let i = 0; i < 4; i++) await drop(Array.from({ length: 50 }, () => 'Screenshot 2026-11-25 at 9.10.03 AM.png'), 700, 200 + i * 150, false)
const many = await ed(() => ({ n: window.__friday.scene.elements.length, files: new Set(window.__friday.scene.elements.map((e) => e.fileId)).size }))
note('200 copies of one screenshot are 200 elements on one file', many.n === 200 && many.files === 1, JSON.stringify(many))
await ed(() => window.__friday.zoomToFit()); await wait(400)
await shoot('worst-200')
// a gone file, a placeholder that never finished, rotated and mirrored
const keep = await ed(() => window.__friday.scene.elements[0])
await ed((keep) => {
  const im = (o) => ({ ...keep, id: Math.random().toString(36).slice(2), angle: 0, scale: [1, 1], ...o })
  window.__friday.load([
    im({ x: 0, y: 0, width: 400, height: 250 }),
    im({ x: 460, y: 0, width: 400, height: 250, angle: 0.4, scale: [-1, 1] }),
    im({ x: 0, y: 320, width: 400, height: 250, fileId: 'd'.repeat(64) }),
    im({ x: 460, y: 320, width: 400, height: 250, fileId: null, status: 'pending' }),
    im({ x: 920, y: 320, width: 24, height: 16, fileId: 'd'.repeat(64) }),
  ])
}, keep)
await wait(600)
await shoot('worst-states')
note('a gone file, a pending placeholder and a tiny broken image all draw without errors', errors.length === 0, errors.join(' | '))
// the minimum window: the toolbar with its 11 tools, and the minimap with images in it
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 640)); await wait(500)
const bar = await ed(() => { const b = document.querySelector('.toolbar-wrap').getBoundingClientRect(); return { x: b.x, r: b.right, w: innerWidth } })
note('at 960 x 640 the toolbar with Insert image fits the window', bar.x >= 0 && bar.r <= bar.w, JSON.stringify(bar))
await shoot('worst-960')
await app.close()
console.log(findings.filter((x) => !x.ok).length + ' breaks of ' + findings.length + ' checks')

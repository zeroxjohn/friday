// break-ui pass on the toolbar and the properties panel: demo vs worst case, 1440x900 and the
// 960x640 minimum window, light and dark, and 200% page zoom. node test/break-ui.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
const out = process.argv[2] || '/tmp/friday-breakui'
await mkdir(out, { recursive: true })
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_BREAKUI: '1' } })
const page = await app.firstWindow()
await page.waitForFunction(() => window.__friday)
const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
const zoom = (z) => app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(z), z)
const pick = (label) => page.click('.dev-toggle button:text("' + label + '")')
const facts = async () => page.evaluate(() => {
  const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), sw: e.scrollWidth, sh: e.scrollHeight, cw: e.clientWidth, ch: e.clientHeight } }
  return { win: [innerWidth, innerHeight], panel: r('.properties'), toolbar: r('.toolbar-wrap'), title: r('.doc-title'), topRight: r('.top-right'), pressed: [...document.querySelectorAll('.properties [aria-pressed=true]')].map((b) => b.getAttribute('aria-label') || b.title) }
})
const shots = [
  ['demo', 1440, 900, 'light', 1], ['worst', 1440, 900, 'light', 1], ['worst', 960, 640, 'light', 1], ['worst', 960, 640, 'dark', 1], ['worst', 1440, 900, 'light', 2], ['empty', 960, 640, 'light', 1],
]
for (const [data, w, h, theme, z] of shots) {
  await size(w, h); await zoom(z)
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  await pick(data === 'demo' ? 'Demo data' : data === 'worst' ? 'Worst case' : 'Empty')
  await page.waitForTimeout(250)
  const name = [data, w + 'x' + h, theme, z + 'x'].join('-')
  await page.screenshot({ path: out + '/' + name + '.png' })
  console.log(name, JSON.stringify(await facts()))
  // hover the toolbar so the morph tooltip shows next to the window edge
  if (data === 'worst' && z === 1 && theme === 'light') {
    const b = await page.locator('.fd-mt-tool').last().boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(700)
    await page.screenshot({ path: out + '/' + name + '-tooltip.png' })
    await page.mouse.move(5, h - 5)
  }
}
await zoom(1); await size(1440, 900)
await app.close()

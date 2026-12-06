// break-ui pass on the toolbar, the properties panel and the boards sidebar: demo vs worst case (plus empty and
// 500 boards for the sidebar), 1440x900 and the 960x640 minimum window, light and dark, and 200% page zoom.
// Runs in a throwaway profile. node scripts/build.mjs --dev-tools && node test/break-ui.mjs <shots-dir>   (bun run break-ui builds it)
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = process.argv[2] || '/tmp/friday-breakui'
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-breakui-'))
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_BREAKUI: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
await page.waitForFunction(() => window.__friday)
const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
const zoom = (z) => app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(z), z)
const pick = (label) => page.click('.dev-toggle button:text("' + label + '")')
const LABEL = { demo: 'Demo data', worst: 'Worst case', empty: 'Empty', huge: '500 boards' }
const facts = async () => page.evaluate(() => {
  const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), sw: e.scrollWidth, sh: e.scrollHeight, cw: e.clientWidth, ch: e.clientHeight } }
  // a row breaks when anything in it leaves the row box, or the time is squeezed
  const rows = [...document.querySelectorAll('.board-row')].slice(0, 12).map((row) => {
    const rb = row.getBoundingClientRect()
    const spill = [...row.querySelectorAll('*')].filter((c) => { const b = c.getBoundingClientRect(); return b.width && (b.right > rb.right + 0.5 || b.left < rb.left - 0.5) }).map((c) => c.className)
    const time = row.querySelector('.board-time')?.getBoundingClientRect()
    const title = row.querySelector('.board-title')
    return { title: title?.textContent.slice(0, 24), truncated: title ? title.scrollWidth > title.clientWidth : null, h: Math.round(rb.height), timeW: time ? Math.round(time.width) : null, spill }
  })
  const overlap = (a, b) => a && b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  const title = r('.doc-title'), toolbar = r('.toolbar-wrap'), toggle = r('.sidebar-toggle')
  return { win: [innerWidth, innerHeight], sidebar: r('.sidebar'), list: r('.sb-list'), rows: rows.length, rowFacts: rows, titleOverToolbar: overlap(title, toolbar), toggleOverTitle: overlap(toggle, title), panel: r('.properties'), toolbar, title }
})
const shots = [
  ['demo', 1440, 900, 'light', 1], ['worst', 1440, 900, 'light', 1], ['worst', 960, 640, 'light', 1], ['worst', 960, 640, 'dark', 1],
  ['worst', 1440, 900, 'light', 2], ['empty', 960, 640, 'light', 1], ['huge', 1440, 900, 'dark', 1],
]
for (const [data, w, h, theme, z] of shots) {
  await size(w, h); await zoom(z)
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  const t0 = Date.now()
  await pick(LABEL[data])
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const ms = Date.now() - t0
  await page.waitForTimeout(250)
  const name = [data, w + 'x' + h, theme, z + 'x'].join('-')
  await page.screenshot({ path: out + '/' + name + '.png' })
  console.log(name, 'render+2 frames ' + ms + ' ms', JSON.stringify(await facts()))
  if (data === 'worst' && z === 1 && theme === 'light') {
    const b = await page.locator('.fd-mt-tool').last().boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(700)
    await page.screenshot({ path: out + '/' + name + '-tooltip.png' })
    await page.mouse.move(5, h - 5)
  }
  if (data === 'worst' && w === 1440 && z === 1) {
    // the context menu on the longest title, and inline rename of it
    await page.locator('.board-row').first().click({ button: 'right' })
    await page.waitForTimeout(200)
    await page.screenshot({ path: out + '/' + name + '-menu.png' })
    await page.keyboard.press('Escape')
    await page.locator('.board-row .board-title').first().dblclick()
    await page.waitForTimeout(150)
    await page.screenshot({ path: out + '/' + name + '-rename.png' })
    await page.keyboard.press('Escape')
    // search with no match: the empty state
    await page.click('button[aria-label="Search boards"]')
    await page.keyboard.type('Wiśniewska-Kowalczyk-Northwind-Industries-Holdings')
    await page.waitForTimeout(150)
    await page.screenshot({ path: out + '/' + name + '-search-nomatch.png' })
    await page.keyboard.press('Escape')
    // trash with 128 boards, opened
    await page.click('.trash-toggle')
    await page.locator('.sb-list').evaluate((e) => (e.scrollTop = e.scrollHeight))
    await page.waitForTimeout(150)
    await page.screenshot({ path: out + '/' + name + '-trash.png' })
    await page.click('.trash-toggle')
  }
  if (data === 'huge') {
    // scroll the 500-row list and time the frames
    const frames = await page.evaluate(async () => {
      const list = document.querySelector('.sb-list')
      const times = []
      let last = await new Promise((r) => requestAnimationFrame(r))
      for (let i = 0; i < 120; i++) { list.scrollTop += 120; const t = await new Promise((r) => requestAnimationFrame(r)); times.push(t - last); last = t }
      times.sort((a, b) => a - b)
      return { p50: times[60].toFixed(1), p95: times[114].toFixed(1), max: times[119].toFixed(1) }
    })
    console.log('500 rows scroll frame interval ms', JSON.stringify(frames))
    await page.screenshot({ path: out + '/' + name + '-scrolled.png' })
  }
}
await zoom(1); await size(1440, 900)
await app.close()
await rm(profile, { recursive: true, force: true })

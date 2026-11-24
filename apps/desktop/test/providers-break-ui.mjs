// break-ui pass on Settings → Providers: live, demo, worst case and never-checked data, at 1440x900 and the
// 960x640 minimum window, light and dark, and 200% page zoom. Reports any text that leaves its row, buttons that
// wrap, and rows that collide. Runs in a throwaway profile with no CLI on the search path.
// node test/providers-break-ui.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || join(tmpdir(), 'friday-providers-breakui')
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-providers-breakui-'))
const empty = await mkdtemp(join(tmpdir(), 'friday-providers-empty-'))
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_ENABLE_CODEX: '1', FRIDAY_E2E: '1', FRIDAY_BREAKUI: '1', FRIDAY_USER_DATA: profile, FRIDAY_PROVIDER_PATH: empty } })
const page = await app.firstWindow()
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true))
const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
const zoom = (z) => app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(z), z)
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'))
await page.waitForSelector('.dialog.providers')
// the whole window as the person sees it; page.screenshot crops a zoomed page to its top-left corner
const capture = async (path) => writeFile(path, Buffer.from(await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')), 'base64'))
const LABEL = { live: 'Live', demo: 'Demo data', worst: 'Worst case', fresh: 'Never checked' }
const facts = () => page.evaluate(() => {
  const d = document.querySelector('.dialog.providers').getBoundingClientRect()
  const rows = [...document.querySelectorAll('.prov-row')].map((row) => {
    const rb = row.getBoundingClientRect()
    const spill = [...row.querySelectorAll('*')].filter((c) => { const b = c.getBoundingClientRect(); return b.width && (b.right > rb.right + 0.5 || b.left < rb.left - 0.5) }).map((c) => c.className || c.tagName)
    const wrapped = [...row.querySelectorAll('.prov-actions .btn, .prov-actions button')].filter((b) => b.getBoundingClientRect().height > 31).map((b) => b.textContent)
    const truncated = [...row.querySelectorAll('.prov-who, .prov-status, .prov-pct, .prov-reset, .prov-install code')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName)
    const titled = truncated.every((cls) => { const e = row.querySelector('.' + String(cls).split(' ')[0]); return !e || e.title || e.closest('[title]') })
    return { name: row.querySelector('.prov-who')?.textContent.slice(0, 28), h: Math.round(rb.height), spill, wrapped, truncated, titled }
  })
  return { dialog: [Math.round(d.width), Math.round(d.height)], scrolls: document.querySelector('.dialog.providers').scrollHeight > document.querySelector('.dialog.providers').clientHeight, rows }
})
const shots = [
  ['live', 1440, 900, 'light', 1], ['fresh', 1440, 900, 'light', 1], ['demo', 1440, 900, 'light', 1], ['worst', 1440, 900, 'light', 1],
  ['worst', 960, 640, 'light', 1], ['worst', 960, 640, 'dark', 1], ['worst', 1440, 900, 'light', 2], ['demo', 960, 640, 'dark', 2],
]
let broken = 0
for (const [data, w, h, theme, z] of shots) {
  await size(w, h); await zoom(z)
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  await page.click('.dialog.providers ~ .dev-toggle button:text("' + LABEL[data] + '"), .scrim > .dev-toggle button:text("' + LABEL[data] + '")')
  if (data === 'live') await page.waitForFunction(() => [...document.querySelectorAll('.prov-status')].every((e) => e.textContent !== 'Checking…'))
  await page.waitForTimeout(250)
  const name = ['providers', data, w + 'x' + h, theme, z + 'x'].join('-')
  await capture(join(out, name + '.png'))
  const f = await facts()
  const bad = f.rows.filter((r) => r.spill.length || r.wrapped.length || !r.titled)
  broken += bad.length
  console.log(name, JSON.stringify(f))
}
// the "Sign out of …?" confirm, for the longest name and email, an account with no email, small window, dark, 200%
const confirmFacts = () => page.evaluate(() => {
  const d = document.querySelector('.prov-confirm'), db = d.getBoundingClientRect()
  const spill = [...d.querySelectorAll('*')].filter((c) => { const b = c.getBoundingClientRect(); return b.width && (b.right > db.right + 0.5 || b.left < db.left - 0.5) }).map((c) => c.className || c.tagName)
  const wrapped = [...d.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().height > 31).map((b) => b.textContent)
  const offscreen = db.top < 0 || db.left < 0 || db.bottom > innerHeight + 0.5 || db.right > innerWidth + 0.5
  return { box: [Math.round(db.width), Math.round(db.height)], scrolls: d.scrollHeight > d.clientHeight, spill, wrapped, offscreen, focus: document.activeElement?.textContent }
})
const confirms = [['claude-northwind', 960, 640, 'light', 1], ['claude-northwind', 960, 640, 'dark', 2], ['claude', 1440, 900, 'light', 1], ['codex-key', 960, 640, 'dark', 1]]
await page.click('.scrim > .dev-toggle button:text("Worst case")')
for (const [binding, w, h, theme, z] of confirms) {
  await size(w, h); await zoom(z)
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  await page.locator('.prov-row').nth(['claude', 'codex-work', 'codex-key', 'claude-de', 'codex-missing', 'claude-northwind'].indexOf(binding)).locator('.prov-more').click()
  await page.click('.menu [role=menuitem]:has-text("Sign out")')
  await page.waitForSelector('.prov-confirm')
  await page.waitForTimeout(250)
  const name = ['confirm', binding, w + 'x' + h, theme, z + 'x'].join('-')
  await capture(join(out, name + '.png'))
  const f = await confirmFacts()
  const bad = f.spill.length || f.wrapped.length || f.offscreen || f.focus !== 'Cancel'
  if (bad) broken++
  console.log(name, JSON.stringify(f))
  await page.keyboard.press('Escape')
  await page.waitForSelector('.prov-confirm', { state: 'detached' })
}
console.log('\nproviders break-ui: ' + (broken ? broken + ' broken' : 'nothing spilled, wrapped or truncated without a title'))
await app.evaluate(({ app }) => app.quit())

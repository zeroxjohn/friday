import { _electron as electron } from 'playwright-core'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const profile = await mkdtemp(join(tmpdir(), 'probe2-'))
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
const errs = []
page.on('pageerror', (e) => errs.push(String(e)))
page.on('console', (m) => m.type() === 'error' && errs.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center() })
await page.waitForFunction(() => window.__fridayBoards?.ready())
await page.waitForTimeout(300)
console.log(JSON.stringify(await page.evaluate(() => {
  const t = document.querySelector('.chat-toggle')
  const r = t?.getBoundingClientRect()
  const sheets = [...document.styleSheets].map((s) => s.href?.split('/').pop()).filter(Boolean)
  return { has: !!t, rect: r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null, pos: t ? getComputedStyle(t).position : null, sheets: sheets.slice(0, 8) }
})))
console.log('errors:', JSON.stringify(errs.slice(0, 4)))
await app.evaluate(({ app }) => app.quit())

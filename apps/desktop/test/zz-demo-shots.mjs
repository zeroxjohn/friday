import { _electron as electron } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = process.argv[2]
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-demo-shots-'))
const M = 'Meta'
const errors = []
let app, page
async function launch() {
  app = await electron.launch({ args: ['--force-device-scale-factor=2', '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
}
async function quit() { await app.evaluate(({ app }) => app.quit()); await app.waitForEvent('close').catch(() => {}) }
await launch(); await quit()
console.log(execFileSync(process.execPath, ['scripts/math-demo-board.mjs', '--db', join(profile, 'friday.db'), '--backup', join(profile, 'bk'), '--open']).toString())
await launch()
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
await page.waitForFunction(() => window.__friday.scene.elements.some((e) => e.type === 'graph'))
await page.waitForTimeout(800)
const shot = async (name, ids) => {
  await page.evaluate((ids) => { const e = window.__friday; if (ids) ids = e.scene.elements.map((x) => x.id).filter((id) => ids.some((s) => id.endsWith('_' + s.slice(2)))); e.setSelection(ids ?? []); e.zoomToFit(!!ids); e.setSelection([]) }, ids)
  await page.waitForTimeout(900)
  await page.screenshot({ path: join(out, name) })
}
await page.evaluate(() => window.__friday.setTool('selection'))
const embeds = await page.evaluate(() => [...document.querySelectorAll('.embed')].length)
const katex = await page.evaluate(() => document.querySelectorAll('.embed .katex').length)
for (const theme of ['light', 'dark']) {
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  await shot('demo-' + theme + '.png')
  await shot('demo-slope-act-' + theme + '.png', ['m_exp', 'm_exp-graph', 'm_sigmoid', 'm_sigmoid-graph', 'm_tanh-graph', 'm_relu-graph'])
  await shot('demo-descent-' + theme + '.png', ['m_gd1', 'm_gd1-graph', 'm_gd2-graph'])
  await shot('demo-attn-loss-' + theme + '.png', ['m_softmax', 'm_softmax-graph', 'm_heat-matrix', 'm_loss-graph'])
}
console.log(JSON.stringify({ embeds, katex, errors }))
await quit()

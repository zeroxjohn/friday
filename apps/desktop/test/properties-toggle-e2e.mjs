// End-to-end check of the style (properties) panel's toggle: the × on the panel and the sliders button close and open it,
// ⌥P does the same, it stays closed for every tool and selection, the choice is kept after a restart, and the lock (Q)
// is a separate thing. node test/properties-toggle-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces Retina.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-properties-toggle-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const profile = await mkdtemp(join(tmpdir(), 'friday-properties-toggle-e2e-'))
const errors = []

const launch = () => electron.launch({
  args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
  env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile },
})
let app = await launch()
let page
async function open() {
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
}
await open()

const ed = (fn, arg) => page.evaluate(fn, arg)
const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
const shown = async () => { await frame(); return page.locator('aside.properties').isVisible() }
const pressed = () => page.getAttribute('.props-btn', 'aria-pressed')
const stored = () => ed(() => localStorage.getItem('friday:properties'))
const shot = async (name) => { await page.mouse.move(700, 600); await page.waitForTimeout(450); return page.screenshot({ path: out + '/' + name + '.png', clip: { x: 0, y: 0, width: 1440, height: 900 } }) }
const rect = { id: 'r1', type: 'rectangle', x: 200, y: 200, width: 200, height: 120, angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: '#a5d8ff', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false }
const prime = () => ed((r) => { window.__friday.load([r]); window.__friday.setTool('rectangle') }, rect)

// ---------- open by default: a tool is active ----------
await prime()
check('the panel shows for a tool by default', await shown())
check('the sliders button is pressed while the panel is open', (await pressed()) === 'true')
const lock = await page.locator('.lock-btn').boundingBox(), btn = await page.locator('.props-btn').boundingBox()
check('the sliders button sits next to the lock in the sidebar\'s bottom bar', btn.x > lock.x && btn.x - (lock.x + lock.width) <= 8 && Math.abs(btn.y - lock.y) <= 1, JSON.stringify({ lock, btn }))
await shot('1-open-light')

// ---------- the × closes it, for every tool and selection ----------
const lock0 = await ed(() => window.__friday.getUI().locked)
await page.click('.properties-close')
check('the × hides the panel', !(await shown()))
check('and un-presses the sliders button', (await pressed()) === 'false')
check('and saves the choice', (await stored()) === 'hidden')
const toolNow = await ed(() => window.__friday.getUI().tool)
check('the tool is still the rectangle', toolNow === 'rectangle', toolNow)
check('the lock is not touched', (await ed(() => window.__friday.getUI().locked)) === lock0)
await shot('2-closed-light')
let leaked = []
for (const tool of ['ellipse', 'arrow', 'text', 'freedraw']) {
  await ed((t) => window.__friday.setTool(t), tool)
  if (await shown()) leaked.push(tool)
}
check('closed stays closed for every drawing tool', leaked.length === 0, leaked.join(' '))
await ed(() => { window.__friday.setTool('selection'); window.__friday.selectAll() })
check('closed stays closed with a selection', !(await shown()) && (await ed(() => window.__friday.getUI().selectionCount)) === 1)

// ---------- the lock (Q) is a different thing ----------
await page.keyboard.press('q')
await frame()
check('Q flips the lock', (await ed(() => window.__friday.getUI().locked)) === !lock0, JSON.stringify({ lock0, now: await ed(() => window.__friday.getUI().locked), active: await ed(() => document.activeElement?.tagName) }))
check('and does not bring the panel back', !(await shown()))
await page.keyboard.press('q')

// ---------- the sliders button opens it on demand ----------
await page.click('.props-btn')
check('the sliders button shows the panel for the selection', await shown())
check('the button is pressed again', (await pressed()) === 'true')
check('and the choice is saved', (await stored()) === 'shown')
await shot('3-reopened-light')

// ---------- ⌥P ----------
await page.keyboard.press('Alt+KeyP')
check('⌥P hides it', !(await shown()) && (await pressed()) === 'false')
await page.keyboard.press('Alt+KeyP')
check('⌥P shows it', (await shown()) && (await pressed()) === 'true')
check('⌥P does not change the tool', (await ed(() => window.__friday.getUI().tool)) === 'selection')

// ---------- help lists the shortcut ----------
await page.click('button[aria-label="Keyboard shortcuts"]')
await page.waitForSelector('.help-grid')
check('the shortcut sheet lists ⌥P', (await page.locator('.help-row:has(dt:text("Show / hide properties")) kbd:text("⌥P")').count()) === 1)
await page.keyboard.press('Escape')
await ed(() => window.__friday.selectAll())

// ---------- the choice survives a restart ----------
await page.waitForSelector('.properties-close')
await page.click('.properties-close')
await app.close()
app = await launch()
await open()
await prime()
check('hidden stays hidden after a restart', !(await shown()) && (await pressed()) === 'false')
await page.click('.props-btn')
check('and the button still opens it on demand', await shown())
await app.close()
app = await launch()
await open()
await prime()
check('shown stays shown after a restart', (await shown()) && (await pressed()) === 'true')

// ---------- dark ----------
await ed(() => window.__friday.setTheme('dark'))
await frame()
await shot('4-open-dark')
await page.click('.properties-close')
await shot('5-closed-dark')
await page.click('.props-btn')
await shot('6-reopened-dark')

check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(results.length - failed.length + '/' + results.length + ' passed' + (dpr ? ' at dpr ' + dpr : ''))
process.exit(failed.length ? 1 : 0)

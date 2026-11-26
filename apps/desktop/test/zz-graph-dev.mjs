import { _electron as electron } from 'playwright-core'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = process.argv[2] || '/tmp/g'
const profile = await mkdtemp(join(tmpdir(), 'friday-graph-dev-'))
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() !== 'log' && errors.push(m.type() + ': ' + m.text().slice(0, 400)))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
if (process.env.CSP) { await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.warn('CSP ' + [e.violatedDirective, e.blockedURI, e.sourceFile, e.lineNumber, e.columnNumber, e.sample].join(' | ')))); await page.reload() }
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const base = { angle: 0, seed: 1, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false }
const g1 = { ...base, id: 'g1', type: 'graph', x: -500, y: -250, width: 480, height: 396, spec: {
  title: 'The exponential $y = e^x$', x: [-3, 3], y: [-1, 6],
  plots: [{ kind: 'function', id: 'exp', y: 'e^x', label: 'e^x', derivative: { label: "\\frac{d}{dx}e^x" } , tangentAt: 'p' }],
  points: [{ id: 'a', x: 0, on: 'exp', label: '(0, 1)' }, { id: 'p', x: 1, on: 'exp', label: '(1, e)', draggable: true, color: 'blue' }],
  lines: [{ y: 0, style: 'dashed', label: 'y = 0' }] } }
const g2 = { ...base, id: 'g2', type: 'graph', x: 60, y: -250, width: 480, height: 432, spec: {
  title: 'Gradient descent', x: [-3, 3], y: [-0.5, 5],
  params: [{ name: 'lr', label: '\\eta', min: 0.01, max: 1.1, value: 0.2 }],
  plots: [{ kind: 'function', id: 'L', y: 'x^2/2 + sin(2x)/4 + 0.6', label: 'L(x)' }],
  points: [{ id: 's', x: -2.5, on: 'L', draggable: true, label: 'x_0', color: 'blue' }],
  descents: [{ f: 'x^2/2 + sin(2x)/4 + 0.6', from: 's', rate: 'lr', steps: 12 }] } }
await page.evaluate((els) => window.__friday.load(els), [g1, g2])
await page.waitForTimeout(800)
await page.screenshot({ path: out + '-light.png' })
await page.evaluate(() => window.__friday.setTheme('dark'))
await page.waitForTimeout(400)
await page.screenshot({ path: out + '-dark.png' })

const g = (sel) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height } }, sel)
const card = await g('[data-embed="g2"]')
console.log('card', JSON.stringify(card))
// focus by double-click
await page.mouse.dblclick(card.x + card.w / 2, card.y + 150)
await page.waitForTimeout(200)
console.log('focused', await page.evaluate(() => window.__friday.getUI().focusedEmbed))
const vb0 = await page.evaluate(() => document.querySelector('[data-embed="g2"] svg').getAttribute('viewBox'))
const vp0 = await page.evaluate(() => ({ ...window.__friday.viewport }))
await page.mouse.move(card.x + 300, card.y + 200); await page.mouse.down(); await page.mouse.move(card.x + 360, card.y + 230, { steps: 6 }); await page.mouse.up()
await page.waitForTimeout(200)
const vb1 = await page.evaluate(() => document.querySelector('[data-embed="g2"] svg').getAttribute('viewBox'))
const vp1 = await page.evaluate(() => ({ ...window.__friday.viewport }))
console.log('viewBox', vb0, '->', vb1, 'board', JSON.stringify(vp0), JSON.stringify(vp1))
// slider
const sl = await g('[data-embed="g2"] input[type=range]')
await page.mouse.click(sl.x + sl.w * 0.8, sl.y + sl.h / 2)
await page.waitForTimeout(300)
console.log('state', JSON.stringify(await page.evaluate(() => window.__friday.scene.get('g2').state)))
await page.screenshot({ path: out + '-focused.png' })
await page.keyboard.press('Escape')
await page.waitForTimeout(100)
console.log('after esc', await page.evaluate(() => window.__friday.getUI().focusedEmbed))
await page.evaluate(() => window.__friday.undo())
await page.waitForTimeout(200)
console.log('after undo', JSON.stringify(await page.evaluate(() => window.__friday.scene.get('g2').state)), await page.evaluate(() => document.querySelector('[data-embed="g2"] .graph-slider-value').textContent))

console.log('errors', JSON.stringify(errors.slice(0, 5), null, 1))
await app.close()

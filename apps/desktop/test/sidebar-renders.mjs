// Screenshots of the boards sidebar with real boards (renders for the PR). Throwaway profile.
// node test/sidebar-renders.mjs . <out-dir> [dpr]
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const cwd = process.argv[2], out = process.argv[3], dpr = process.argv[4] || '2'
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-renders-'))
const app = await electron.launch({ args: ['--force-device-scale-factor=' + dpr, '.'], cwd, env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const base = { angle: 0, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: true, groupIds: [], locked: false }
let n = 0
const id = () => 'e' + (n++)
const rect = (x, y, w, h, extra = {}) => ({ ...base, id: id(), seed: n * 7, type: 'rectangle', x, y, width: w, height: h, ...extra })
const ell = (x, y, w, h, extra = {}) => ({ ...base, id: id(), seed: n * 7, type: 'ellipse', x, y, width: w, height: h, ...extra })
const text = (x, y, t, size = 20) => ({ ...base, id: id(), seed: n * 7, type: 'text', x, y, width: t.length * size * 0.55, height: size * 1.25, text: t, fontSize: size, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25 })
const arrow = (x, y, dx, dy) => ({ ...base, id: id(), seed: n * 7, type: 'arrow', x, y, width: Math.abs(dx), height: Math.abs(dy), points: [[0, 0], [dx, dy]], startArrowhead: null, endArrowhead: 'arrow' })
const boards = [
  ['Retro, week 47', [rect(0, 0, 220, 140, { backgroundColor: '#b2f2bb' }), rect(260, 0, 220, 140, { backgroundColor: '#ffc9c9' }), rect(520, 0, 220, 140, { backgroundColor: '#a5d8ff' }), text(20, 20, 'Went well'), text(280, 20, 'Went badly'), text(540, 20, 'Try next')]],
  ['Pricing page', [rect(0, 0, 200, 260), rect(240, -20, 200, 300, { backgroundColor: '#ffec99' }), rect(480, 0, 200, 260), text(30, 30, 'Free'), text(270, 10, 'Pro'), text(510, 30, 'Team')]],
  ['Onboarding flow', [ell(0, 0, 140, 80), arrow(150, 40, 120, 0), rect(280, 0, 160, 80), arrow(450, 40, 120, 0), rect(580, 0, 160, 80, { backgroundColor: '#a5d8ff' }), text(30, 25, 'Sign up'), text(300, 25, 'Workspace'), text(600, 25, 'Invite')]],
  ['Queue design', [rect(0, 0, 200, 110), rect(380, 0, 200, 110, { backgroundColor: '#a5d8ff' }), arrow(210, 55, 160, 0), ell(160, 220, 260, 120, { backgroundColor: '#ffc9c9' }), text(30, 40, 'Producer'), text(410, 40, 'Consumer'), text(200, 265, 'Dead letters'), text(380, 140, 'Queue consumer: retries?', 16)]],
]
for (const [title, elements] of boards) {
  await page.evaluate(async ([title, elements]) => {
    const b = await window.fridayDesktop.boards.create({ title, elements })
    await window.fridayDesktop.boards.open(b.id)
  }, [title, elements])
}
// open each through the sidebar so each gets its thumbnail, newest last
await page.evaluate(() => window.__fridayBoards.refresh())
await page.waitForTimeout(300)
for (const title of ['Retro, week 47', 'Pricing page', 'Onboarding flow', 'friday architecture', 'Queue design']) {
  await page.locator('.board-row', { has: page.locator('.board-title', { hasText: title }) }).first().click()
  await page.waitForTimeout(900)
  await page.evaluate(() => window.__fridayBoards.flush())
}
await page.evaluate(() => window.__fridayBoards.refresh())
await page.mouse.click(1200, 760)
await page.waitForTimeout(400)
await page.screenshot({ path: out + '/01-sidebar-light.png' })
await page.locator('.board-row').nth(1).hover()
await page.waitForTimeout(200)
await page.screenshot({ path: out + '/02-row-hover.png' })
await page.locator('.board-row').nth(1).click({ button: 'right' })
await page.waitForTimeout(250)
await page.screenshot({ path: out + '/03-context-menu.png' })
await page.keyboard.press('Escape')
await page.locator('.board-row .board-title').nth(2).dblclick()
await page.waitForTimeout(150)
await page.screenshot({ path: out + '/04-inline-rename.png' })
await page.keyboard.press('Escape')
await page.mouse.click(1200, 760)
await page.keyboard.press('Meta+f')
await page.keyboard.type('flo')
await page.waitForTimeout(200)
await page.screenshot({ path: out + '/05-search.png' })
await page.keyboard.press('Escape')
await page.evaluate(() => window.__friday.setTheme('dark'))
await page.mouse.click(1200, 760)
await page.waitForTimeout(400)
await page.screenshot({ path: out + '/06-sidebar-dark.png' })
await page.evaluate(() => window.__friday.setTheme('light'))
// a click on the toggle collapses with a spring; the keyboard (Cmd+B) is instant
await page.evaluate(() => document.querySelector('.sidebar-toggle').click())
await page.waitForTimeout(700)
await page.screenshot({ path: out + '/07-collapsed.png' })
// collapsed, the left edge shows the sidebar floating over the canvas
await page.mouse.move(600, 400)
await page.mouse.move(3, 400, { steps: 6 })
await page.waitForTimeout(450)
await page.mouse.move(120, 400, { steps: 4 })
await page.waitForTimeout(200)
await page.screenshot({ path: out + '/07b-peek.png' })
await page.mouse.move(900, 400, { steps: 4 })
await page.waitForTimeout(700)
await page.keyboard.press('Meta+b')
await page.waitForTimeout(200)
const del = page.locator('.board-row').nth(3)
await del.click({ button: 'right' })
await page.click('.menu [role=menuitem]:has-text("Delete")')
await page.waitForTimeout(300)
await page.screenshot({ path: out + '/08-deleted-undo-toast.png' })
// the built-in architecture board at the zoom it opens with
await page.locator('.board-row', { has: page.locator('.board-title', { hasText: 'friday architecture' }) }).first().click()
await page.click('.toast button:has-text("Undo")').catch(() => {})
await page.locator('.board-row', { has: page.locator('.board-title', { hasText: 'friday architecture' }) }).first().click()
await page.evaluate(() => { window.__friday.setTool('selection'); window.__friday.zoomToFit() })
await page.mouse.move(1200, 880)
await page.waitForTimeout(800)
await page.screenshot({ path: out + '/09-architecture.png' })
await page.evaluate(() => window.__friday.setTheme('dark'))
await page.waitForTimeout(400)
await page.screenshot({ path: out + '/10-architecture-dark.png' })
await page.evaluate(() => window.__friday.setTheme('light'))
await app.close()
await rm(profile, { recursive: true, force: true })

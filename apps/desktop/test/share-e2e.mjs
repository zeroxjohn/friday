// Snapshot links end to end (docs/share.md): the real app signs in to the real Worker (wrangler dev), shares a board
// from the Share dialog, a real Chrome opens the link, the board changes and Update link freezes it again behind the
// same link, Import a copy makes a new board from it, and Revoke stops it. It needs wrangler, so it is not in the e2e
// list in package.json (like sync-e2e.mjs).
// node scripts/build.mjs && node test/share-e2e.mjs <shots-dir>
import { _electron as electron, chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-share-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(what, fn, ms = 15000) {
  const end = Date.now() + ms
  let last
  for (;;) {
    try { last = await fn(); if (last) return last } catch (err) { last = String(err?.message ?? err) }
    if (Date.now() > end) throw new Error('timed out waiting for ' + what + '; last: ' + JSON.stringify(last))
    await sleep(100)
  }
}
const root = await mkdtemp(join(tmpdir(), 'friday-share-e2e-'))
const api = join(import.meta.dirname, '../../api')
const freePort = () => new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

// ---------- the Worker, on its own port and its own local D1 and R2 (wrangler dev builds the viewer first) ----------
const port = await freePort()
const BASE = 'http://localhost:' + port
const persist = join(root, 'wrangler')
const wrangler = (args) => new Promise((resolve, reject) => {
  const p = spawn('npx', ['wrangler', ...args], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  p.stdout.on('data', (d) => (text += d)); p.stderr.on('data', (d) => (text += d))
  p.on('exit', (code) => (code === 0 ? resolve(text) : reject(new Error(text))))
})
await wrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--env', 'dev', '--persist-to', persist])
let workerLog = ''
const worker = spawn('npx', ['wrangler', 'dev', '--env', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', persist, '--var', 'BASE_URL:' + BASE, '--var', 'R2_S3_ENDPOINT:' + BASE + '/__r2', '--show-interactive-dev-session=false'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
worker.stdout.on('data', (d) => (workerLog += d)); worker.stderr.on('data', (d) => (workerLog += d))
const stopWorker = () => { try { process.kill(-worker.pid, 'SIGTERM') } catch { /* gone */ } }
process.on('exit', stopWorker)
await waitFor('wrangler dev', () => workerLog.includes('Ready on'), 60000)
const otpFor = (email) => waitFor('the sign-in code for ' + email, () => [...workerLog.matchAll(/to=(\S+) subject=(\d{6}) is your friday code/g)].filter((x) => x[1] === email).pop()?.[2], 4000)

// ---------- the app ----------
const errors = []
const app = await electron.launch({ args: ['--use-mock-keychain', '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FRIDAY_API_URL: BASE, FRIDAY_AUTH_REDIRECT: 'scheme' } })
app.process().stderr.on('data', (s) => { const t = String(s); if (!/Debugger|debugger|ExperimentalWarning/.test(t)) process.stdout.write('[main:err] ' + t) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
await page.waitForSelector('.sidebar')
const main = (fn, arg) => app.evaluate(fn, arg)
const themed = async (name, clip) => {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => window.__friday.setTheme(t), theme)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(out, name + '-' + theme + '.png'), ...(clip ? { clip } : {}) })
  }
  await page.evaluate(() => window.__friday.setTheme('light'))
}
const card = () => page.evaluate(() => {
  const c = document.querySelector('.share-card')
  return c && { url: c.querySelector('.share-url')?.getAttribute('title') ?? null, changed: !!c.querySelector('.share-changed'), error: c.querySelector('.share-error')?.textContent ?? null,
    lede: c.querySelector('.share-lede')?.textContent ?? null, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent.trim()) }
})
const shareButton = page.locator('.ap-toggles .fd-mt-tool[aria-label="Share"]')
const toggleShare = () => shareButton.click()

// ---------- 1. the Share toggle: an icon button like the agents toggle, with a Share tooltip ----------
const toggles = await page.evaluate(() => [...document.querySelectorAll('.ap-toggles .fd-mt-tool')].map((b) => {
  const r = b.getBoundingClientRect(), s = getComputedStyle(b)
  return { label: b.getAttribute('aria-label'), w: r.width, h: r.height, color: s.color, radius: s.borderRadius, right: Math.round(innerWidth - r.right) }
}))
const share = toggles.find((t) => t.label === 'Share'), panel = toggles.find((t) => t.label !== 'Share')
check('the Share toggle is first in the top-right toggles, the same size, colour and radius as the agents toggle', toggles[0]?.label === 'Share' && share.w === 30 && share.h === 30 &&
  (!panel || (panel.w === share.w && panel.color === share.color && panel.radius === share.radius)), JSON.stringify(toggles))
for (const theme of ['light', 'dark']) {
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  await page.mouse.move(700, 500)
  await page.waitForTimeout(400)
  await shareButton.hover()
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.ap-toggles .fd-mt-tip')).opacity) > 0.99, null, { timeout: 4000 })
  await page.waitForTimeout(300)
  if (theme === 'light') check('hovering it shows the Share tooltip', (await page.textContent('.ap-toggles .fd-mt-tip'))?.includes('Share'))
  await page.screenshot({ path: join(out, '01-share-button-' + theme + '.png'), clip: { x: 1440 - 420, y: 0, width: 420, height: 120 } })
}
await page.evaluate(() => window.__friday.setTheme('light'))
await page.mouse.move(700, 500)

// ---------- 2. signed out: the dialog asks for the account; Live board says Soon ----------
await toggleShare()
await page.waitForSelector('.share-card[data-open]')
const out1 = await card()
check('signed out, the Snapshot tab asks to sign in', /Sign in/.test(out1.lede ?? '') && out1.buttons.includes('Sign in'), JSON.stringify(out1))
check('the Live board tab is disabled and marked Soon', await page.evaluate(() => { const t = document.querySelectorAll('.share-tab')[1]; return t.getAttribute('aria-disabled') === 'true' && t.textContent.includes('Soon') }))
await themed('02-share-signed-out')
await page.keyboard.press('Escape')
await page.waitForSelector('.share-card', { state: 'detached' })
check('Esc closes the dialog', true)

// ---------- 3. sign in (an email code in a real Chrome), and draw a board ----------
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const email = 'share-' + Date.now() + '@example.com'
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'))
await page.click('.set-nav-item[data-section="account"]')
await page.waitForSelector('.acct')
await main(() => { globalThis.__fridayAuthOpened = null })
await page.click('.acct-row button:has-text("Sign in")')
const opened = new URL(await waitFor('the sign-in URL', () => main(() => globalThis.__fridayAuthOpened ?? null), 5000))
{
  const ctx = await browser.newContext()
  const web = await ctx.newPage()
  await web.goto(BASE + opened.pathname + opened.search)
  await web.waitForSelector('section[data-view=start]:not([hidden])')
  await web.fill('#email', email)
  await web.click('#email-form button[type=submit]')
  await web.waitForSelector('section[data-view=code]:not([hidden])')
  await web.fill('#code', await otpFor(email))
  await web.click('#code-form button[type=submit]')
  await web.waitForSelector('section[data-view=passkey-offer]:not([hidden]), section[data-view=done]:not([hidden])')
  if (await web.locator('section[data-view=passkey-offer]:not([hidden])').count()) await web.click('#skip-passkey')
  await web.waitForSelector('section[data-view=done]:not([hidden])')
  const link = await web.getAttribute('#open-app', 'href')
  await ctx.close()
  await main(({ app }, l) => app.emit('open-url', { preventDefault() {} }, l), link)
}
await page.waitForFunction(() => document.querySelector('.acct')?.dataset.state === 'signed-in', null, { timeout: 15000 })
await page.click('.set-close')

const before = await page.evaluate(() => window.__fridayBoards.activeId())
await page.click('.sidebar [aria-label="New board"]')
await page.locator('[role=menu] button, [role=menuitem]').filter({ hasText: /^New board/ }).first().click()
await page.waitForFunction((b) => window.__fridayBoards.activeId() !== b, before)
const boardId = await page.evaluate(() => window.__fridayBoards.activeId())
const host = await page.locator('.canvas-host').boundingBox()
const draw = async (key, x0, y0, x1, y1) => {
  await page.keyboard.press(key)
  await page.mouse.move(host.x + x0, host.y + y0); await page.mouse.down(); await page.mouse.move(host.x + x1, host.y + y1, { steps: 8 }); await page.mouse.up()
  await page.keyboard.press('Escape')
}
await draw('r', 420, 300, 640, 420)
await draw('o', 760, 300, 980, 420)
await page.evaluate(() => window.__fridayBoards.flush())
const token = () => main(() => globalThis.__fridayAuth().getAccessToken())
const get = async (path, auth = true) => {
  const r = await fetch(BASE + path, { headers: auth ? { authorization: 'Bearer ' + (await token()), 'x-friday-protocol': '1' } : {} })
  return { status: r.status, body: await r.json().catch(() => null) }
}
await waitFor('the board in the library', async () => (await get('/v1/library')).body?.boards?.some((b) => b.id === boardId && b.rev > 0), 20000)

// ---------- 4. create a link ----------
await toggleShare()
await page.waitForSelector('.share-card[data-open] button:has-text("Create snapshot link"):not([disabled])')
await themed('03-share-create')
await page.click('.share-card button:has-text("Create snapshot link")')
const created = await waitFor('the link in the dialog', async () => (await card())?.url, 20000)
const id = created.split('/s/')[1]
check('Create makes a link at /s/<12 characters>', created === BASE + '/s/' + id && /^[0-9A-Za-z]{12}$/.test(id), created)
const first = await get('/v1/s/' + id, false)
check('anyone can read the link: the two shapes, in order', first.status === 200 && first.body.elements.length === 2, JSON.stringify(first.body?.elements?.length))
await themed('04-share-link')

// ---------- 5. the link in a real Chrome ----------
const viewer = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
const v = await viewer.newPage()
v.on('pageerror', (e) => errors.push('viewer: ' + e.message))
await v.goto(created)
await v.waitForSelector('.vw-canvas')
await v.waitForTimeout(800)
const drawn = await v.evaluate(() => {
  const c = document.querySelector('.vw-canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  let ink = 0
  for (let i = 3; i < d.length; i += 4) if (d[i] > 0) ink++
  return { ink, title: document.title, heading: document.querySelector('.vw-title')?.textContent, imp: !!document.querySelector('.vw-btn[href^="friday://import"]') }
})
check('Chrome shows the frozen board: drawn pixels, the title, Import a copy', drawn.ink > 500 && drawn.heading && drawn.title.endsWith('· friday') && drawn.imp, JSON.stringify(drawn))
await v.screenshot({ path: join(out, '05-viewer-light.png') })
await v.emulateMedia({ colorScheme: 'dark' })
await v.waitForTimeout(300)
await v.screenshot({ path: join(out, '05-viewer-dark.png') })
await v.emulateMedia({ colorScheme: 'light' })

// ---------- 6. the board changes; Update link freezes it again behind the same link ----------
await page.keyboard.press('Escape')
await draw('r', 420, 520, 640, 640)
await page.evaluate(() => window.__fridayBoards.flush())
await waitFor('the library rev past the link', async () => {
  const lib = (await get('/v1/library')).body.boards.find((b) => b.id === boardId).rev
  const link = (await get('/v1/snapshots?board=' + boardId)).body.snapshots[0].rev
  return lib > link
}, 20000)
await toggleShare()
await waitFor('"The board changed since" in the dialog', async () => (await card())?.changed, 10000)
check('the dialog says the board changed since the link was frozen', true)
await themed('06-share-changed')
await page.click('.share-card button:has-text("Update link")')
await waitFor('the changed note to go', async () => (await card())?.changed === false, 20000)
const second = await get('/v1/s/' + id, false)
check('Update link keeps the same link and shows the new shape', (await card()).url === created && second.body.elements.length === 3, String(second.body?.elements?.length))
await v.reload()
await v.waitForSelector('.vw-canvas')
check('the viewer shows the updated board after a reload', (await v.evaluate(() => document.querySelector('.vw-title')?.textContent)) !== null)

// ---------- 7. expiry and import ----------
await page.selectOption('.share-card select[aria-label="Expires"]', '7')
const expiring = await waitFor('the expiry on the server', async () => (await get('/v1/snapshots?board=' + boardId)).body.snapshots[0].expiresAt, 10000)
check('Expires: In 7 days sets the link to stop in 7 days', Math.abs(expiring - Date.now() - 7 * 86_400_000) < 120_000, new Date(expiring).toISOString())

await page.keyboard.press('Escape')
const boards = await page.evaluate(() => document.querySelectorAll('.board-row').length)
await main(({ app }, l) => app.emit('open-url', { preventDefault() {} }, l), 'friday://import?snapshot=' + id)
await waitFor('a new board from Import a copy', async () => (await page.evaluate(() => document.querySelectorAll('.board-row').length)) === boards + 1, 15000)
const copy = await page.evaluate(() => ({ id: window.__fridayBoards.activeId(), n: window.__friday.scene.elements.length }))
check('Import a copy opens a new board with the three shapes', copy.id !== boardId && copy.n === 3, JSON.stringify(copy))
await page.click('.board-row[data-id="' + boardId + '"]')
await page.waitForFunction((b) => window.__fridayBoards.activeId() === b, boardId)

// ---------- 8. revoke ----------
await toggleShare()
await page.waitForSelector('.share-card[data-open] button:has-text("Revoke")')
await page.click('.share-card button:has-text("Revoke")')
await page.waitForSelector('.share-card button:has-text("Revoke link?")')
await page.click('.share-card button:has-text("Revoke link?")')
await waitFor('the create button again', async () => (await card())?.buttons.some((b) => b.includes('Create snapshot link')), 10000)
const gone = await get('/v1/s/' + id, false)
check('Revoke stops the link at once', gone.status === 404, JSON.stringify(gone))
await v.reload()
await v.waitForSelector('.vw-gone')
check('the viewer says the link was revoked', /revoked/.test(await v.textContent('.vw-gone h1')))
await v.screenshot({ path: join(out, '07-viewer-revoked.png') })

check('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
stopWorker()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed. Shots in ${out}`)
process.exit(failed.length ? 1 : 0)

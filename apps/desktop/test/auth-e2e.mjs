// End-to-end check of the friday account: the real app, the real Worker under wrangler dev (services/api) and a real
// Chrome with a virtual passkey authenticator. The app never opens the person's browser (FRIDAY_E2E records the URL),
// uses a mock keychain (--use-mock-keychain), its own profile and its own local D1, so nothing touches John's data.
// The friday:// link is delivered the two ways an OS does it: macOS open-url, and a second instance's argv.
// node test/auth-e2e.mjs [shots-dir]
import { _electron as electron, chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || join(homedir(), '.capy/work/auth-e2e')
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-auth-e2e-'))
const api = join(import.meta.dirname, '../../api')
const freePort = () => new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

// ---------- the Worker, on its own port and its own local D1 ----------
const port = await freePort()
const BASE = 'http://localhost:' + port
const persist = join(root, 'wrangler')
const run = (args) => new Promise((resolve, reject) => {
  const p = spawn('npx', ['wrangler', ...args], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  p.stdout.on('data', (d) => (text += d)); p.stderr.on('data', (d) => (text += d))
  p.on('exit', (code) => (code === 0 ? resolve(text) : reject(new Error(text))))
})
await run(['d1', 'migrations', 'apply', 'DB', '--local', '--env', 'dev', '--persist-to', persist])
let workerLog = ''
const worker = spawn('npx', ['wrangler', 'dev', '--env', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', persist, '--var', 'BASE_URL:' + BASE, '--show-interactive-dev-session=false'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
worker.stdout.on('data', (d) => (workerLog += d)); worker.stderr.on('data', (d) => (workerLog += d))
const stopWorker = () => { try { process.kill(-worker.pid, 'SIGTERM') } catch { /* gone */ } }
process.on('exit', stopWorker)
for (let i = 0; i < 120 && !workerLog.includes('Ready on'); i++) await new Promise((r) => setTimeout(r, 250))
check('wrangler dev serves the Worker', (await fetch(BASE + '/api/health').then((r) => r.json(), () => null))?.ok === true)

const otpFor = async (email) => {
  for (let i = 0; i < 40; i++) {
    const m = [...workerLog.matchAll(/to=(\S+) subject=(\d{6}) is your friday code/g)].filter((x) => x[1] === email).pop()
    if (m) return m[2]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('no code for ' + email)
}

// ---------- the app ----------
const profile = join(root, 'profile')
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FRIDAY_API_URL: BASE, FRIDAY_AUTH_REDIRECT: 'scheme' }
const args = ['--use-mock-keychain', '.']
let app, page
const errors = []
async function launch() {
  app = await electron.launch({ args, cwd: process.cwd(), env })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
}
async function quit() { await app.evaluate(({ app }) => app.quit()); await app.waitForEvent('close').catch(() => {}) }
const openSettings = async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'))
  await page.waitForSelector('.acct')
}
const acct = () => page.evaluate(() => {
  const a = document.querySelector('.acct')
  return { state: a?.dataset.state, who: a?.querySelector('.acct-row .prov-who')?.textContent, status: a?.querySelector('.acct-row .prov-status')?.textContent,
    buttons: [...(a?.querySelector('.acct-row')?.querySelectorAll('button') ?? [])].map((b) => b.textContent),
    devices: [...(a?.querySelectorAll('.acct-device') ?? [])].map((d) => d.querySelector('.prov-who')?.textContent), error: a?.querySelector('.acct-error')?.textContent ?? null }
})
const waitState = (state) => page.waitForFunction((s) => document.querySelector('.acct')?.dataset.state === s, state, { timeout: 15000 })
const waitDevices = (n) => page.waitForFunction((n) => document.querySelectorAll('.acct-device').length === n, n, { timeout: 15000 })
const shot = async (name) => {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => window.__friday.setTheme(t), theme)
    await page.waitForTimeout(250)
    await page.locator('.acct').screenshot({ path: join(out, name + '-' + theme + '.png') })
  }
  await page.evaluate(() => window.__friday.setTheme('light'))
}
const opened = () => app.evaluate(() => globalThis.__fridayAuthOpened ?? null)
const mainAuth = (method) => app.evaluate(async (_e, method) => { const a = globalThis.__fridayAuth(); try { return { ok: true, v: await a[method]() } } catch (err) { return { ok: false, v: String(err) } } }, method)

// ---------- a browser with a passkey authenticator ----------
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const ctx = await browser.newContext({ colorScheme: 'light' })
// headless Chrome stops taking input in a tab that tried to open friday://, so every page visit gets a fresh tab;
// the passkeys move with it, the way they stay in a person's keychain
let web, cdp, authenticatorId
async function freshWeb() {
  const credentials = web ? (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials : []
  await web?.close()
  web = await ctx.newPage()
  web.on('pageerror', (e) => errors.push('web: ' + e.message))
  cdp = await ctx.newCDPSession(web)
  await cdp.send('WebAuthn.enable')
  ;({ authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true } }))
  for (const credential of credentials) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential })
}
/** The page hands the app its friday:// link; the done view's "Open friday" button holds the same link. */
const doneLink = async () => {
  await web.waitForSelector('section[data-view=done]:not([hidden]), #error:not([hidden])')
  const err = await web.evaluate(() => { const e = document.querySelector('#error'); return e && !e.hidden ? e.textContent : null })
  if (err) throw new Error('sign-in page: ' + err)
  return web.getAttribute('#open-app', 'href')
}
const webShot = async (name) => {
  for (const scheme of ['light', 'dark']) { await web.emulateMedia({ colorScheme: scheme }); await web.waitForTimeout(150); await web.screenshot({ path: join(out, 'web-' + name + '-' + scheme + '.png') }) }
  await web.emulateMedia({ colorScheme: 'light' })
}

try {
  await launch()
  await openSettings()
  let a = await acct()
  check('signed out by default: Settings shows "Local only" and one Sign in button', a.state === 'signed-out' && a.who === 'Local only' && a.buttons.join() === 'Sign in', JSON.stringify(a))
  check('signed out touches nothing: no auth.bin and no device id yet', !existsSync(join(profile, 'auth.bin')) && !existsSync(join(profile, 'device-id')))
  await shot('account-signed-out')

  // 1. Sign in with an email code, save a passkey, back through macOS open-url
  await page.click('.acct-row button:has-text("Sign in")')
  await waitState('signing-in')
  const url = new URL(await opened())
  check('Sign in opens BASE/desktop with challenge, state, device and redirect friday://auth', url.origin === BASE && url.pathname === '/desktop' && url.searchParams.get('challenge')?.length === 43 && url.searchParams.get('redirect_uri') === 'friday://auth' && !!url.searchParams.get('device'), url.toString())
  await shot('account-signing-in')
  await freshWeb()
  await web.goto(url.toString())
  await web.waitForSelector('section[data-view=start]:not([hidden])')
  await webShot('start')
  const email = 'ada.' + Date.now() + '@example.com'
  await web.fill('#email', email)
  await web.click('#email-form button[type=submit]')
  await web.waitForSelector('section[data-view=code]:not([hidden])')
  await webShot('code')
  await web.fill('#code', await otpFor(email))
  await web.click('#code-form button[type=submit]')
  await web.waitForSelector('section[data-view=passkey-offer]:not([hidden])')
  check('a new account is offered a passkey after the email code', true)
  await webShot('passkey-offer')
  await web.click('#add-passkey')
  const link1 = await doneLink()
  await webShot('done')
  check('the page sends the browser to friday://auth with a code and the same state', link1.startsWith('friday://auth?') && new URL(link1).searchParams.get('state') === url.searchParams.get('state'), link1)
  await app.evaluate(({ app }, link) => app.emit('open-url', { preventDefault() {} }, link), link1)
  await waitState('signed-in')
  await waitDevices(1)
  a = await acct()
  check('open-url signs the app in: the email, Sign out, and this device in the list', a.who === email && a.buttons.join() === 'Sign out' && a.devices.length === 1 && a.devices[0].includes('This device'), JSON.stringify(a))
  check('the refresh token is on disk, encrypted', existsSync(join(profile, 'auth.bin')))
  const tok = await mainAuth('getAccessToken')
  const me = await fetch(BASE + '/api/me', { headers: { authorization: 'Bearer ' + tok.v } }).then((r) => r.json())
  check('main hands sync a working access token (/api/me answers with the user)', me.user?.email === email, JSON.stringify(me))
  await shot('account-signed-in')

  // 2. A restart keeps the sign-in
  await quit()
  await launch()
  await openSettings()
  await waitState('signed-in')
  check('after a restart the app is still signed in', (await acct()).who === email)

  // 3. Another device signs in (the same browser session, another device id), and this Mac signs it out
  const { createHash, randomBytes } = await import('node:crypto')
  const otherVerifier = randomBytes(32).toString('base64url')
  const otherDevice = '11111111-2222-3333-4444-555555555555'
  await freshWeb()
  await web.goto(BASE + '/desktop?' + new URLSearchParams({ challenge: createHash('sha256').update(otherVerifier).digest('base64url'), state: randomBytes(16).toString('base64url'), device: otherDevice, redirect_uri: 'friday://auth' }))
  await web.waitForSelector('section[data-view=continue]:not([hidden])')
  await webShot('continue')
  await web.click('#continue')
  const otherCode = new URL(await doneLink()).searchParams.get('code')
  const other = await fetch(BASE + '/api/desktop/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: otherCode, verifier: otherVerifier, deviceId: otherDevice, deviceName: 'Studio PC', platform: 'win32' }) }).then((r) => r.json())
  check('a second device gets its own tokens', !!other.refreshToken)
  await page.click('.prov-close')
  await openSettings()
  await waitDevices(2)
  a = await acct()
  check('Settings lists both devices, this one first', a.devices.length === 2 && a.devices[0].includes('This device') && a.devices[1] === 'Studio PC', JSON.stringify(a.devices))
  await shot('account-two-devices')
  await page.click('button[aria-label="Sign out Studio PC"]')
  await waitDevices(1)
  const otherRefresh = await fetch(BASE + '/api/desktop/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: other.refreshToken }) })
  check('signing out the other device revokes its session (its refresh gets 401)', otherRefresh.status === 401)

  // 4. Sign out here: local only again, token gone, session revoked
  const saved = await mainAuth('status')
  await page.click('.acct-row button:has-text("Sign out")')
  await waitState('signed-out')
  check('Sign out returns to "Local only" and deletes auth.bin', (await acct()).who === 'Local only' && !existsSync(join(profile, 'auth.bin')), JSON.stringify(saved.v?.state))
  check('signing out keeps the boards', (await page.evaluate(() => window.__fridayBoards?.ready())) === true)

  // 5. Sign in again with the passkey only, back through a second instance's argv (Windows and Linux)
  await page.click('.acct-row button:has-text("Sign in")')
  await waitState('signing-in')
  await freshWeb()
  await web.goto(await opened())
  await web.waitForSelector('section[data-view=continue]:not([hidden])')
  await web.click('#switch')
  await web.waitForSelector('section[data-view=start]:not([hidden])')
  await web.click('#passkey')
  const link2 = await doneLink()
  const second = spawn(join(process.cwd(), 'node_modules/.bin/electron'), [...args, link2], { cwd: process.cwd(), env, stdio: 'ignore' })
  const secondExit = await new Promise((resolve) => second.on('exit', resolve))
  await waitState('signed-in')
  a = await acct()
  check('a passkey sign-in delivered by a second instance signs the first one in; the second quits', a.who === email && secondExit !== null, JSON.stringify({ a, secondExit }))
  await waitDevices(1)
  check('signing in again on the same device keeps one session for it', (await acct()).devices.length === 1)

  // 6. A device revoked elsewhere notices at its next refresh and shows why
  const sid = JSON.parse(Buffer.from((await mainAuth('getAccessToken')).v.split('.')[1], 'base64url')).sid
  const web2Token = await fetch(BASE + '/api/desktop/token', { method: 'POST' }).then((r) => r.status)
  void web2Token
  const otherV = randomBytes(32).toString('base64url')
  await freshWeb()
  await web.goto(BASE + '/desktop?' + new URLSearchParams({ challenge: createHash('sha256').update(otherV).digest('base64url'), state: randomBytes(16).toString('base64url'), device: otherDevice, redirect_uri: 'friday://auth' }))
  await web.waitForSelector('section[data-view=continue]:not([hidden])')
  await web.click('#continue')
  const c3 = new URL(await doneLink()).searchParams.get('code')
  const pc = await fetch(BASE + '/api/desktop/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c3, verifier: otherV, deviceId: otherDevice, deviceName: 'Studio PC', platform: 'win32' }) }).then((r) => r.json())
  const del = await fetch(BASE + '/api/devices/' + sid, { method: 'DELETE', headers: { authorization: 'Bearer ' + pc.accessToken } })
  check('another device can sign this Mac out', del.status === 200)
  await mainAuth('devices')
  await waitState('signed-out')
  a = await acct()
  check('this Mac then shows signed out, with the reason', a.who === 'Local only' && /signed out/i.test(a.error ?? ''), JSON.stringify(a))
  await shot('account-revoked')

  check('no page errors', errors.length === 0, errors.join(' | '))
} catch (err) {
  check('the run finished', false, String(err?.stack ?? err))
  console.log(workerLog.split('\n').filter((l) => !l.includes('dev email')).slice(-12).join('\n'))
} finally {
  await browser.close().catch(() => {})
  await quit().catch(() => {})
  stopWorker()
}
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed. Screenshots: ${out}`)
process.exit(failed.length ? 1 : 0)

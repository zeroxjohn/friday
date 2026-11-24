// End-to-end check of Settings → Providers in the real app, against fake `claude` and `codex` binaries
// (test/fake-cli.mjs). FRIDAY_PROVIDER_PATH points detection at the fakes only, so the person's real CLIs are never
// found, never run, and no test spends a token: the fakes refuse every command that would run a model.
// node test/providers-e2e.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { calls, installFakes, setFake } from './fake-cli.mjs'

const out = process.argv[2] || '/tmp/friday-providers-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const tag = dpr ? '-' + dpr + 'x' : ''
const root = await mkdtemp(join(tmpdir(), 'friday-providers-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state'), empty = join(root, 'empty')
await mkdir(empty)
installFakes(bin, state, {
  claude: { version: '2.1.331', loggedIn: false, email: 'jo@acme.com' },
  codex: { version: '0.172.0', loggedIn: true, email: 'jo@acme.com' },
})
const errors = []
const M = process.platform === 'darwin' ? 'Meta' : 'Control'

let app, page, profile
async function launch(extra) {
  profile = await mkdtemp(join(tmpdir(), 'friday-providers-profile-'))
  app = await electron.launch({
    args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
    env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, ...extra },
  })
  app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
}
async function quit() {
  await app.evaluate(({ app }) => app.quit())
  await app.waitForEvent('close').catch(() => {})
}
const send = (id) => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', id), id)
const row = (id) => page.locator(`.prov-row[data-provider="${id}"]`).first()
const rowFacts = (id) => row(id).evaluate((r) => ({
  state: r.querySelector('.prov-status')?.textContent, plan: r.querySelector('.prov-plan')?.textContent ?? null,
  version: r.querySelector('.prov-version')?.textContent ?? null, path: r.querySelector('.prov-path')?.textContent ?? null,
  install: r.querySelector('.prov-install code')?.textContent ?? null, buttons: [...r.querySelectorAll('.prov-actions button')].map((b) => b.textContent),
  dot: r.querySelector('.prov-dot')?.dataset.state,
}))
const waitState = (id, label, timeout = 10000) => page.waitForFunction(([id, label]) => document.querySelector(`.prov-row[data-provider="${id}"] .prov-status`)?.textContent.startsWith(label), [id, label], { timeout })
const termText = () => page.evaluate(() => document.querySelector('.prov-term .xterm-rows')?.textContent ?? '')
const shot = (name) => page.screenshot({ path: join(out, name + tag + '.png') })
const dialogShot = (name) => page.locator('.dialog.providers').screenshot({ path: join(out, name + tag + '.png') })

// ---------- nothing installed ----------
await launch({ FRIDAY_PROVIDER_PATH: empty })
{
  await send('settings')
  await page.waitForSelector('.dialog.providers')
  await waitState('claude', 'Not installed')
  await waitState('codex', 'Not installed')
  const c = await rowFacts('claude'), x = await rowFacts('codex')
  check('⌘, opens Providers; with no CLI on the path both rows say Not installed', c.dot === 'missing' && x.dot === 'missing', JSON.stringify([c.state, x.state]))
  check('a missing CLI shows its install command and no Sign in', c.install?.includes('claude.ai/install.sh') && x.install === 'npm install -g @openai/codex' && !c.buttons.includes('Sign in') && !x.buttons.includes('Sign in'), JSON.stringify([c.install, x.install, c.buttons]))
  await dialogShot('01-not-installed')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.dialog.providers', { state: 'detached' })
  check('Escape closes Providers', true)
}
await quit()

// ---------- installed: Claude signed out, Codex signed in ----------
await launch({})
{
  if ((await page.getAttribute('.app', 'data-sidebar')) !== 'open') await page.keyboard.press(M + '+b')
  await page.click('.sb-bottom .providers-btn')
  await page.waitForSelector('.dialog.providers')
  await waitState('claude', 'Signed out')
  await waitState('codex', 'Signed in')
  const c = await rowFacts('claude'), x = await rowFacts('codex')
  check('the sidebar button opens Providers', true)
  check('detected: versions and paths from the fake CLIs', c.version === '2.1.331' && x.version === '0.172.0' && c.path?.endsWith('/bin/claude') && x.path?.endsWith('/bin/codex'), JSON.stringify([c.version, x.version, c.path, x.path]))
  check('signed out: amber dot, Sign in and Re-check', c.dot === 'out' && c.buttons.join() === 'Re-check,Sign in', JSON.stringify(c))
  check('signed in: green dot, the account and plan, no Sign in', x.dot === 'ok' && x.state === 'Signed in as jo@acme.com' && x.plan === 'Pro' && x.buttons.join() === 'Re-check', JSON.stringify(x))
  await dialogShot('02-signed-out')

  // sign in to Claude Code through its own login command, in the terminal inside friday
  await row('claude').locator('button', { hasText: 'Sign in' }).click()
  await page.waitForSelector('.prov-term .xterm-rows')
  await page.waitForFunction(() => document.querySelector('.prov-term .xterm-rows')?.textContent.includes('Paste the code here'), null, { timeout: 10000 })
  const head = await page.textContent('.prov-term-head code')
  check('Sign in runs `claude auth login` in a terminal inside friday', head === '$ claude auth login' && (await termText()).includes('https://claude.ai/oauth/authorize'), head)
  await page.waitForTimeout(150)
  await dialogShot('03-sign-in-terminal')
  await page.keyboard.type('fake-code')
  await page.keyboard.press('Enter')
  await waitState('claude', 'Signed in')
  check('typing the code into the terminal signs in; the row re-checks by itself', (await rowFacts('claude')).state === 'Signed in as jo@acme.com' && (await rowFacts('claude')).plan === 'Max 5x', JSON.stringify(await rowFacts('claude')))
  await page.waitForSelector('.prov-term', { state: 'detached', timeout: 5000 }).catch(() => {})
  check('the terminal closes after a successful sign-in', !(await page.$('.prov-term')))
  await dialogShot('04-signed-in')

  // Codex signs out behind friday's back: Re-check sees it
  setFake(state, 'codex', { version: '0.172.0', loggedIn: false })
  await row('codex').locator('button', { hasText: 'Re-check' }).click()
  await waitState('codex', 'Signed out')
  check('Re-check reads the new state', (await rowFacts('codex')).dot === 'out')

  // a sign-in can be cancelled
  await row('codex').locator('button', { hasText: 'Sign in' }).click()
  await page.waitForFunction(() => document.querySelector('.prov-term .xterm-rows')?.textContent.includes('auth.openai.com'), null, { timeout: 10000 })
  check('Codex sign-in runs `codex login`', (await page.textContent('.prov-term-head code')) === '$ codex login')
  await page.click('.prov-term-head button')
  await page.waitForSelector('.prov-term', { state: 'detached' })
  await page.waitForTimeout(400)
  check('Cancel stops the sign-in; Codex stays signed out', (await rowFacts('codex')).state === 'Signed out')

  // the bridge validates its input
  const bad = await page.evaluate(async () => {
    const p = window.fridayDesktop.providers
    const r = await Promise.allSettled([p.login({ id: 'bash', cols: 80, rows: 20 }), p.check('rm -rf /'), p.login({ id: 'claude', cols: 1e9, rows: 20 })])
    return r.map((x) => x.status)
  })
  check('the providers bridge rejects unknown providers and bad sizes', bad.every((s) => s === 'rejected'), JSON.stringify(bad))

  await page.evaluate(() => window.__friday.setTheme('dark'))
  await page.waitForTimeout(100)
  await dialogShot('05-dark')
  await page.evaluate(() => window.__friday.setTheme('light'))
  await send('settings')
  await page.waitForSelector('.dialog.providers', { state: 'detached' })
  check('⌘, again closes Providers', true)
}
await quit()
{
  const db = new DatabaseSync(join(profile, 'friday.db'), { readOnly: true })
  const rows = db.prepare('SELECT id, provider, label, executable, config_dir, settings FROM provider_bindings ORDER BY id').all()
  db.close()
  const s = rows.map((r) => JSON.parse(r.settings))
  check('provider_bindings keeps path, version, config folder and label', rows.length === 2 && rows[0].executable === join(bin, 'claude') && rows[0].label === 'Claude Code' && s[0].version === '2.1.331' && !!rows[0].config_dir && s[0].auth === 'signed-in', JSON.stringify(rows.map((r) => [r.id, r.executable, r.config_dir])))
  check('no token, key or password in the library', !/token|secret|password|sk-|refresh|fake-code/i.test(JSON.stringify(rows)))
}

// ---------- no node-pty: Terminal.app fallback ----------
setFake(state, 'claude', { version: '2.1.331', loggedIn: false })
await launch({ FRIDAY_PTY_DISABLED: '1' })
{
  await send('settings')
  await waitState('claude', 'Signed out')
  await row('claude').locator('button', { hasText: 'Sign in' }).click()
  await page.waitForSelector('.prov-term[data-phase="external"]')
  const note = await page.textContent('.prov-term-note')
  const script = join(tmpdir(), 'friday-claude-sign-in.command')
  const text = existsSync(script) ? readFileSync(script, 'utf8') : ''
  check('without node-pty, sign-in falls back to a Terminal.app script', note.includes('opened in Terminal') && text.includes(`exec '${join(bin, 'claude')}' 'auth' 'login'`), note)
  await dialogShot('06-terminal-fallback')
}
await quit()

const log = calls(state)
const allowed = (c) => c.args[0] === '--version' || (c.name === 'claude' && c.args[0] === 'auth' && ['status', 'login'].includes(c.args[1])) ||
  (c.name === 'codex' && (c.args[0] === 'app-server' || c.args[0] === 'login'))
check('the fakes only ever saw version, status and sign-in commands (no prompt, no tokens)', log.length > 0 && log.every((c) => !c.forbidden && allowed(c)), JSON.stringify(log.filter((c) => c.forbidden || !allowed(c))))
check('no page errors', errors.length === 0, errors.join(' | '))

await rm(root, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(`\nproviders e2e${tag}: ${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

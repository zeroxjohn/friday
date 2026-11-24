// End-to-end check of Settings → Providers in the real app, against fake `claude` and `codex` binaries
// (test/fake-cli.mjs). FRIDAY_PROVIDER_PATH points detection at the fakes only, so the person's real CLIs are never
// found, never run, and no test spends a token or signs anyone out: the fakes refuse every command that would run a model.
// node test/providers-e2e.mjs [shots-dir]    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { calls, installFakes, setFake } from './fake-cli.mjs'

const out = process.argv[2] || join(homedir(), '.capy/work/providers-e2e')
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const tag = '-dpr' + (dpr || '1')
const root = await mkdtemp(join(tmpdir(), 'friday-providers-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state'), empty = join(root, 'empty')
await mkdir(empty)
installFakes(bin, state, {
  claude: { version: '2.1.331', loggedIn: false, email: 'jo@acme.com' },
  codex: { version: '0.172.0', loggedIn: true, email: 'jo@acme.com' },
})
const errors = []
const M = process.platform === 'darwin' ? 'Meta' : 'Control'

let app, page
async function launch(extra = {}) {
  const profile = await mkdtemp(join(root, 'profile-'))
  const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, ...extra }
  if (!extra.FRIDAY_ENABLE_CODEX) delete env.FRIDAY_ENABLE_CODEX
  app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(), env })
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
  state: r.dataset.state, status: r.querySelector('.prov-status')?.textContent, plan: r.querySelector('.prov-plan')?.textContent.replace(/^ · /, '') ?? null,
  version: r.querySelector('.prov-version')?.textContent ?? null, versionTitle: r.querySelector('.prov-version')?.title ?? null,
  install: r.querySelector('.prov-install code')?.textContent ?? null,
  buttons: [...r.querySelectorAll('.prov-actions button')].map((b) => b.textContent.trim() || b.getAttribute('aria-label')),
}))
const waitStatus = (id, label, timeout = 10000) => page.waitForFunction(([id, label]) => document.querySelector(`.prov-row[data-provider="${id}"] .prov-status`)?.textContent.startsWith(label), [id, label], { timeout })
const termText = () => page.evaluate(() => document.querySelector('.prov-term .xterm-rows')?.textContent ?? '')
const logouts = () => calls(state).filter((c) => c.args.includes('logout')).map((c) => c.name + ' ' + c.args.join(' '))
const confirmFacts = () => page.evaluate(() => {
  const d = document.querySelector('.prov-confirm')
  return { role: d.getAttribute('role'), title: d.querySelector('h2').textContent, body: d.querySelector('#prov-confirm-body').textContent, focus: document.activeElement?.textContent, buttons: [...d.querySelectorAll('button')].map((b) => b.textContent) }
})
const recheck = (id) => row(id).locator('.prov-recheck button').click()
const askSignOut = async (id) => { await row(id).locator('button', { hasText: 'Sign out' }).click(); await page.waitForSelector('.prov-confirm') }
const dialogShot = async (name) => { await page.waitForTimeout(250); await page.locator('.dialog.providers').screenshot({ path: join(out, name + tag + '.png') }) }
const open = async () => { await send('settings'); await page.waitForSelector('.dialog.providers') }

/** The panel's geometry: every alignment John asked for, measured. */
const layout = () => page.evaluate(() => {
  const r = (el) => el.getBoundingClientRect()
  const mid = (b) => b.top + b.height / 2
  const d = document.querySelector('.dialog.providers')
  const title = d.querySelector('#providers-title'), close = d.querySelector('.prov-close'), intro = d.querySelector('.prov-intro')
  const range = document.createRange(); range.selectNodeContents(title)
  const titleInk = range.getBoundingClientRect()
  const rows = [...d.querySelectorAll('.prov-row')].map((row) => {
    const name = row.querySelector('.prov-name'), btns = [...row.querySelectorAll('.prov-actions button')]
    return {
      nameMid: mid(r(name)), buttonMids: btns.map((b) => mid(r(b))), heights: btns.map((b) => r(b).height),
      fontSizes: [...new Set([...row.querySelectorAll('.prov-title *, .prov-status, .prov-status *')].filter((e) => e.textContent.trim()).map((e) => getComputedStyle(e).fontSize))],
      borderTop: getComputedStyle(row).borderTopWidth, borderBottom: getComputedStyle(row).borderBottomWidth,
      chips: row.querySelectorAll('.prov-plan[style], .prov-version[style]').length,
      pathOnScreen: /\/bin\//.test(row.innerText),
    }
  })
  const lh = parseFloat(getComputedStyle(intro).lineHeight)
  return {
    closeMid: mid(r(close)), titleMid: mid(titleInk), closeSize: r(close).width,
    introLines: Math.round(r(intro).height / lh), gapUnderIntro: rows.length ? r(d.querySelector('.prov-row')).top - r(intro).bottom : null,
    listBorder: getComputedStyle(d.querySelector('.prov-list')).borderTopWidth, rows,
  }
})

/** Hover Re-check and measure its tooltip: the bubble, the tail and the word, against the button. */
async function tooltipFacts(id) {
  const btn = row(id).locator('.prov-recheck button')
  await btn.hover()
  await page.waitForFunction((id) => Number(getComputedStyle(document.querySelector(`.prov-row[data-provider="${id}"] .fd-mt-tip`)).opacity) > 0.5, id, { timeout: 4000 }).catch(() => {})
  await page.waitForTimeout(500)
  return row(id).evaluate((r) => {
    const b = r.querySelector('.prov-recheck button').getBoundingClientRect(), tip = r.querySelector('.fd-mt-tip').getBoundingClientRect()
    const tail = r.querySelector('.fd-mt-tail').getBoundingClientRect()
    const label = [...r.querySelectorAll('.fd-mt-label')].find((l) => Number(getComputedStyle(l).opacity) > 0.5)
    const range = document.createRange(); range.selectNodeContents(label.firstChild)
    const ink = range.getBoundingClientRect()
    const cx = (x) => x.left + x.width / 2
    return { button: cx(b), bubble: cx(tip), tail: cx(tail), word: cx(ink), text: label.textContent, opacity: Number(getComputedStyle(r.querySelector('.fd-mt-tip')).opacity) }
  })
}

// ---------- not installed (Claude Code only by default; Codex only with the flag) ----------
await launch({ FRIDAY_PROVIDER_PATH: empty })
{
  // ⌘, is the app menu's accelerator, which a synthetic key press cannot reach: check the item, then fire its command
  const item = await app.evaluate(({ Menu }) => {
    const walk = (items) => items.flatMap((i) => [i, ...(i.submenu ? walk(i.submenu.items) : [])])
    const s = walk(Menu.getApplicationMenu()?.items ?? []).find((i) => /^Settings/.test(i.label))
    return s ? { label: s.label, accel: s.accelerator } : null
  })
  check('the app menu has Settings… on ⌘,', item?.label === 'Settings…' && item.accel === 'CmdOrCtrl+,', JSON.stringify(item))
  await open()
  await waitStatus('claude', 'Not installed')
  const c = await rowFacts('claude')
  const ids = await page.$$eval('.prov-row', (rs) => rs.map((r) => r.dataset.provider))
  check('⌘, opens Providers with one row: Claude Code, no Codex without the flag', ids.join() === 'claude', ids.join())
  check('not installed: says so, shows the install command, and offers no Sign in', c.state === 'missing' && c.status === 'Not installed' && c.install?.includes('claude.ai/install.sh') && c.buttons.join() === 'Re-check Claude Code', JSON.stringify(c))
  const intro = await page.textContent('.prov-intro')
  check('the intro names Claude Code only', intro === 'friday runs your own Claude Code and its sign-in. It stores no keys or tokens.', intro)
  await dialogShot('01-not-installed')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.dialog.providers', { state: 'detached' })
  check('Escape closes Providers', true)
}
await quit()
await launch({ FRIDAY_ENABLE_CODEX: '1' })
{
  await open()
  await waitStatus('claude', 'Signed out'); await waitStatus('codex', 'Signed in')
  const ids = await page.$$eval('.prov-row', (rs) => rs.map((r) => r.dataset.provider))
  const l = await layout()
  check('with Codex the intro still fits one line', l.introLines === 1, String(l.introLines))
  check('FRIDAY_ENABLE_CODEX=1 adds the Codex row, with one divider between the two rows', ids.join() === 'claude,codex' && l.rows[0].borderTop === '0px' && l.rows[1].borderTop === '1px' && l.rows.every((r) => r.borderBottom === '0px'), JSON.stringify([ids, l.rows.map((r) => [r.borderTop, r.borderBottom])]))
  await dialogShot('09-codex-flag')
}
await quit()

// ---------- installed: signed out, then sign in, signed in, sign out ----------
await launch()
{
  if ((await page.getAttribute('.app', 'data-sidebar')) !== 'open') await page.keyboard.press(M + '+b')
  const foot = await page.$$eval('.sb-bottom button', (bs) => bs.map((b) => b.getAttribute('aria-label')))
  check('the plug button sits in the sidebar bottom bar, right group, before the theme toggle', foot.indexOf('Providers') === foot.length - 2, foot.join(' | '))
  await page.click('.sb-bottom .providers-btn')
  await page.waitForSelector('.dialog.providers')
  await waitStatus('claude', 'Signed out')
  const c = await rowFacts('claude')
  check('the sidebar button opens Providers', true)
  check('signed out: version, "Signed out", Re-check and Sign in', c.state === 'out' && c.status === 'Signed out' && c.version === '2.1.331' && c.buttons.join() === 'Re-check Claude Code,Sign in', JSON.stringify(c))
  check('the binary path is off screen, in the version tooltip', c.versionTitle?.includes('/bin/claude') && !(await layout()).rows[0].pathOnScreen, c.versionTitle)
  await dialogShot('02-signed-out')

  // Re-check: an icon button with the MorphTooltip; Tab reaches it; the arrow turns while the check runs
  const rc = await row('claude').locator('.prov-recheck button').evaluate((b) => ({ text: b.textContent.trim(), label: b.getAttribute('aria-label'), tab: b.tabIndex, pressed: b.getAttribute('aria-pressed'), tip: b.closest('.fd-mt').querySelector('.fd-mt-tip').textContent }))
  check('Re-check is an icon-only button: an aria-label, a tab stop, no pressed state, tooltip "Re-check"', rc.text === '' && rc.label === 'Re-check Claude Code' && rc.tab === 0 && rc.pressed === null && rc.tip === 'Re-check', JSON.stringify(rc))
  const tip = await tooltipFacts('claude')
  check('the Re-check tooltip bubble is centred on its button within 1 px', tip.opacity > 0.5 && Math.abs(tip.bubble - tip.button) <= 1, JSON.stringify(tip))
  check('the tooltip tail and the word "Re-check" are centred on the button within 1 px', Math.abs(tip.tail - tip.button) <= 1 && Math.abs(tip.word - tip.button) <= 1, JSON.stringify(tip))
  await page.waitForTimeout(100)
  await page.locator('.dialog.providers').screenshot({ path: join(out, '03-re-check-tooltip' + tag + '.png') })
  await page.mouse.move(5, 5)
  setFake(state, 'claude', { version: '2.1.331', loggedIn: false, email: 'jo@acme.com', statusDelayMs: 1500 })
  const onRecheck = () => page.evaluate(() => !!document.activeElement?.closest('.prov-row[data-provider="claude"] .prov-recheck'))
  await page.focus('.dialog.providers')
  for (let i = 0; i < 6 && !(await onRecheck()); i++) await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.prov-row[data-provider="claude"] .prov-recheck.is-checking')
  const spin = await page.evaluate(() => { const r = document.querySelector('.prov-row[data-provider="claude"] .prov-recheck'), b = r.querySelector('button'); return { anim: getComputedStyle(r.querySelector('svg')).animationName, disabled: b.getAttribute('aria-disabled'), focused: document.activeElement === b } })
  check('Tab and Enter start a check: the icon spins, the button says aria-disabled and keeps its focus', spin.anim === 'prov-spin' && spin.disabled === 'true' && spin.focused, JSON.stringify(spin))
  await page.waitForFunction(() => !document.querySelector('.prov-row[data-provider="claude"] .prov-recheck.is-checking'), null, { timeout: 10000 })
  setFake(state, 'claude', { version: '2.1.331', loggedIn: false, email: 'jo@acme.com' })

  // sign in through the CLI's own login, in the terminal inside friday
  await row('claude').locator('button', { hasText: 'Sign in' }).click()
  await page.waitForFunction(() => document.querySelector('.prov-term .xterm-rows')?.textContent.includes('Paste the code here'), null, { timeout: 10000 })
  const head = await page.textContent('.prov-term-head code')
  check('Sign in runs `claude auth login` in a terminal inside friday', head === '$ claude auth login' && (await termText()).includes('https://claude.ai/oauth/authorize'), head)
  await dialogShot('04-sign-in-terminal')
  await page.keyboard.type('fake-code')
  await page.keyboard.press('Enter')
  await waitStatus('claude', 'Signed in')
  await page.waitForSelector('.prov-term', { state: 'detached', timeout: 5000 }).catch(() => {})
  const s = await rowFacts('claude')
  check('signed in: account and plan on one line, Sign out instead of Sign in, the terminal closed', s.state === 'ok' && s.status === 'Signed in as jo@acme.com · Max 5x' && s.plan === 'Max 5x' && s.buttons.join() === 'Re-check Claude Code,Sign out' && !(await page.$('.prov-term')), JSON.stringify(s))

  // the layout John asked for
  const l = await layout()
  const r0 = l.rows[0]
  check('the intro is one line, with no big gap under it', l.introLines === 1 && l.gapUnderIntro <= 24, JSON.stringify({ lines: l.introLines, gap: l.gapUnderIntro }))
  check('the close button is the sidebar icon size (30 px) and centred on the title within 1 px', l.closeSize === 30 && Math.abs(l.closeMid - l.titleMid) <= 1, JSON.stringify({ size: l.closeSize, close: l.closeMid, title: l.titleMid }))
  check('Re-check and Sign out are centred on the name line within 1 px, at one height', r0.buttonMids.every((m) => Math.abs(m - r0.nameMid) <= 1) && new Set(r0.heights).size === 1, JSON.stringify(r0))
  check('a row uses two type sizes (name 14, the rest 13)', r0.fontSizes.sort().join() === '13px,14px', r0.fontSizes.join())
  check('no divider above or below a single row', r0.borderTop === '0px' && r0.borderBottom === '0px' && l.listBorder === '0px', JSON.stringify([r0.borderTop, r0.borderBottom, l.listBorder]))
  await dialogShot('05-signed-in')
  await page.evaluate(() => window.__friday.setTheme('dark'))
  await dialogShot('05-signed-in-dark')
  await page.evaluate(() => window.__friday.setTheme('light'))

  // sign out: a confirm first, in plain words
  await askSignOut('claude')
  const ask = await confirmFacts()
  check('Sign out asks first, in plain words: signed out everywhere, terminal use included', ask.role === 'alertdialog' && ask.title === 'Sign out of Claude Code?' &&
    ask.body.includes('everywhere on this computer, not only in friday') && ask.body.includes('When you use claude in a terminal, it is signed out too') &&
    ask.body.includes('friday runs claude auth logout') && ask.body.includes('jo@acme.com') && ask.buttons.join() === 'Cancel,Sign out' && ask.focus === 'Cancel', JSON.stringify(ask))
  await page.waitForTimeout(250)
  await page.locator('.dialog.prov-confirm').screenshot({ path: join(out, '06-sign-out-confirm' + tag + '.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.prov-confirm', { state: 'detached' })
  check('refused with Escape: Providers stays open, nothing ran, still signed in', !!(await page.$('.dialog.providers')) && logouts().length === 0 && (await rowFacts('claude')).state === 'ok', JSON.stringify(logouts()))
  await askSignOut('claude')
  await page.click('.prov-confirm button:text-is("Cancel")')
  await page.waitForSelector('.prov-confirm', { state: 'detached' })
  check('refused with Cancel: nothing ran', logouts().length === 0 && (await rowFacts('claude')).state === 'ok')
  await askSignOut('claude')
  await page.mouse.click(8, 8)
  await page.waitForSelector('.prov-confirm', { state: 'detached' })
  check('refused with a click outside: nothing ran', logouts().length === 0 && (await rowFacts('claude')).state === 'ok')

  // the CLI refuses the sign-out: its own words under the row, and the row stays signed in
  setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com', logoutFails: true })
  await askSignOut('claude')
  await page.click('.prov-confirm button:text-is("Sign out")')
  await page.waitForSelector('.prov-row[data-provider="claude"] .prov-problem[role="alert"]', { timeout: 10000 })
  const failed = await row('claude').locator('.prov-problem[role="alert"]').textContent()
  check('a refused sign-out shows why, and the row stays signed in', failed.includes('Claude Code is still signed in') && failed.includes('permission denied') && (await rowFacts('claude')).state === 'ok', failed)
  await dialogShot('07-sign-out-refused')
  setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' })
  await recheck('claude')
  await page.waitForFunction(() => !document.querySelector('.prov-row[data-provider="claude"] .prov-problem'), null, { timeout: 10000 })
  check('Re-check clears the sign-out error', (await rowFacts('claude')).state === 'ok')

  // confirmed: the fake's logout runs, then the row re-checks
  await askSignOut('claude')
  await page.click('.prov-confirm button:text-is("Sign out")')
  await waitStatus('claude', 'Signed out')
  const o = await rowFacts('claude')
  check('confirming runs `claude auth logout` (the fake), then the row re-checks: Signed out, Sign in back', logouts().at(-1) === 'claude auth logout' && o.state === 'out' && !o.plan && o.buttons.join() === 'Re-check Claude Code,Sign in', JSON.stringify([logouts(), o]))
  await dialogShot('08-signed-out-again')

  // the bridge validates its input, and Codex is unknown without the flag
  const bad = await page.evaluate(async () => {
    const p = window.fridayDesktop.providers
    const r = await Promise.allSettled([p.login({ id: 'bash', cols: 80, rows: 20 }), p.check('rm -rf /'), p.login({ id: 'claude', cols: 1e9, rows: 20 }), p.logout('all'), p.logout({ id: 'claude' }), p.logout('codex'), p.cancel('../x')])
    return r.map((x) => x.status)
  })
  check('the providers bridge rejects unknown providers, Codex without the flag, bad sizes and bad ids', bad.every((s) => s === 'rejected'), JSON.stringify(bad))
  const bridge = await page.evaluate(() => ({ version: window.fridayDesktop.version, features: [...window.fridayDesktop.features], keys: Object.keys(window.fridayDesktop.providers) }))
  check("bridge v6: features ['boards', 'providers'] and the providers namespace", bridge.version === 6 && bridge.features.join() === 'boards,providers' && bridge.keys.length === 10, JSON.stringify(bridge))
  // a frame from another origin is refused by the sender check
  const foreign = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return w.webContents.executeJavaScript(`new Promise((resolve) => { const f = document.createElement('iframe'); f.srcdoc = '<p>x</p>'; f.onload = () => resolve(typeof f.contentWindow.fridayDesktop); document.body.appendChild(f) })`)
  })
  check('a foreign frame gets no bridge', foreign === 'undefined', foreign)

  await send('settings')
  await page.waitForSelector('.dialog.providers', { state: 'detached' })
  check('⌘, (the Settings command) again closes Providers', true)
}
await quit()

const log = calls(state)
const allowed = (c) => c.args[0] === '--version' || (c.name === 'claude' && c.args[0] === 'auth' && ['status', 'login', 'logout'].includes(c.args[1])) ||
  (c.name === 'codex' && ['app-server', 'login', 'logout'].includes(c.args[0]))
check('the fakes only ever saw version, status, sign-in and sign-out commands (no prompt, no tokens)', log.length > 0 && log.every((c) => !c.forbidden && allowed(c)), JSON.stringify(log.filter((c) => c.forbidden || !allowed(c))))
check('no page errors', errors.length === 0, errors.join(' | '))

await rm(root, { recursive: true, force: true })
const failedN = results.filter((r) => !r.ok)
console.log(`\nproviders e2e${tag}: ${results.length - failedN.length}/${results.length} passed  (shots in ${out})`)
process.exit(failedN.length ? 1 : 0)

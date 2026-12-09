// End-to-end check of Settings (General: Providers) and the Usage popover in the real app, against fake `claude` and `codex` binaries
// (test/fake-cli.mjs). FRIDAY_PROVIDER_PATH points detection at the fakes only, so the person's real CLIs are never
// found, never run, and no test spends a token or signs anyone out: the fakes refuse every command that would run a model.
// node test/providers-e2e.mjs [shots-dir]    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { BRIDGE_FEATURES, BRIDGE_VERSION } from '../src/bridge/version.mjs'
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
  state: r.dataset.state, who: r.querySelector('.prov-who')?.textContent, status: r.querySelector('.prov-status')?.textContent,
  left: [...r.querySelectorAll('.prov-meter[role=meter]')].map((m) => Number(m.getAttribute('aria-valuenow'))),
  levels: [...r.querySelectorAll('.prov-meter[role=meter]')].map((m) => m.dataset.level ?? null),
  reset: r.querySelector('.prov-reset')?.lastChild?.textContent ?? null, cta: [...r.querySelectorAll('.prov-actions .btn')].map((b) => b.textContent),
  actions: [...r.querySelectorAll('.prov-actions button, .prov-actions a')].map((b) => b.getAttribute('aria-label') || b.textContent),
  more: !!r.querySelector('.prov-more'), expanded: r.querySelector('.prov-expand')?.getAttribute('aria-expanded'),
  version: r.querySelector('.prov-details .prov-version')?.textContent ?? null, path: r.querySelector('.prov-details .prov-path')?.textContent ?? null,
  install: r.querySelector('.prov-install code')?.textContent ?? null, note: r.querySelector('.prov-note')?.textContent ?? null,
}))
const waitUsage = (id, timeout = 15000) => page.waitForFunction((id) => { const r = document.querySelector(`.prov-row[data-provider="${id}"]`); return r && r.querySelectorAll('.prov-meter[role=meter]').length === 2 && !r.querySelector('.prov-recheck.is-checking') }, id, { timeout })
const waitStatus = (id, label, timeout = 10000) => page.waitForFunction(([id, label]) => document.querySelector(`.prov-row[data-provider="${id}"] .prov-status`)?.textContent.startsWith(label), [id, label], { timeout })
const termText = () => page.evaluate(() => document.querySelector('.prov-term .xterm-rows')?.textContent ?? '')
const logouts = () => calls(state).filter((c) => c.args.includes('logout')).map((c) => c.name + ' ' + c.args.join(' '))
const confirmFacts = () => page.evaluate(() => {
  const d = document.querySelector('.prov-confirm')
  return { role: d.getAttribute('role'), title: d.querySelector('h2').textContent, body: d.querySelector('#prov-confirm-body').textContent, focus: document.activeElement?.textContent, buttons: [...d.querySelectorAll('button')].map((b) => b.textContent) }
})
const recheck = (id) => row(id).locator('.prov-recheck button').click()
const askSignOut = async (id) => {
  await row(id).locator('.prov-more').click()
  await page.waitForSelector('.menu [role=menuitem]')
  await page.click('.menu [role=menuitem]:has-text("Sign out")')
  await page.waitForSelector('.prov-confirm')
}
const dialogShot = async (name) => { await page.waitForTimeout(250); await page.locator('.dialog.settings').screenshot({ path: join(out, name + tag + '.png') }) }
const open = async () => { await send('settings'); await page.waitForSelector('.dialog.settings') }

/** The panel's geometry, measured: centring, column alignment, type sizes. */
const layout = () => page.evaluate(() => {
  const r = (el) => el.getBoundingClientRect()
  const mid = (b) => b.top + b.height / 2
  const d = document.querySelector('.dialog.settings')
  const title = d.querySelector('.set-crumbs [aria-current]'), close = d.querySelector('.set-close'), intro = d.querySelector('.prov-intro')
  const range = document.createRange(); range.selectNodeContents(title)
  const cols = [...d.querySelectorAll('.prov-cols > span')].map((s) => r(s).left)
  const resetsLabel = d.querySelector('.prov-cols > span:nth-child(5)'), resetsMid = resetsLabel ? r(resetsLabel).left + r(resetsLabel).width / 2 : null
  const rows = [...d.querySelectorAll('.prov-row')].map((row) => {
    const account = row.querySelector('.prov-account')
    const lane = [...row.querySelectorAll('.prov-mark, .prov-meter, .prov-reset, .prov-actions .btn, .prov-actions .fd-mt-tool, .prov-more, .prov-expand')]
    return {
      accountMid: mid(r(account)), mids: lane.map((e) => [e.className.split(' ')[0], Math.round(mid(r(e)) * 10) / 10]),
      lefts: [r(row.querySelector('.prov-account')).left, ...[...row.querySelectorAll('.prov-meter')].map((e) => r(e).left)],
      resetMid: (() => { const el = row.querySelector('.prov-reset'); if (!el) return null; const b = r(el); return b.left + b.width / 2 })(),
      fontSizes: [...new Set([...row.querySelectorAll('.prov-who, .prov-status, .prov-pct, .prov-reset')].filter((e) => e.textContent.trim()).map((e) => getComputedStyle(e).fontSize))].sort(),
      pathOnScreen: /\/bin\//.test(row.innerText),
    }
  })
  const lh = parseFloat(getComputedStyle(intro).lineHeight)
  return { closeMid: mid(r(close)), titleMid: mid(range.getBoundingClientRect()), closeSize: r(close).width, introLines: Math.round(r(intro).height / lh), cols, resetsMid, rows }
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
  const head = await page.textContent('.prov-card-head')
  check('Settings opens Providers with one row: Claude Code, no Codex without the flag; the card says "1 connection"', ids.join() === 'claude' && head === '1 connection', JSON.stringify([ids, head]))
  check('not installed: no columns, just Re-check and Install guide, and the install command under the account',
    c.state === 'missing' && c.status === 'Not installed' && c.actions.join() === 'Re-check Claude Code,Install guide' && c.left.length === 0 && c.install?.includes('claude.ai/install.sh') && !(await page.$('.prov-cols')), JSON.stringify(c))
  const intro = await page.textContent('.prov-intro')
  check('the intro names Claude Code only', intro === 'friday runs your own Claude Code and its sign-in. It stores no keys or tokens.', intro)
  await dialogShot('01-not-installed')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.dialog.settings', { state: 'detached' })
  check('Escape closes Settings', true)
}
await quit()
await launch({ FRIDAY_ENABLE_CODEX: '1' })
{
  await open()
  await waitStatus('claude', 'Signed out'); await waitStatus('codex', 'Codex')
  const ids = await page.$$eval('.prov-row', (rs) => rs.map((r) => r.dataset.provider))
  const x = await rowFacts('codex')
  const l = await layout()
  check('FRIDAY_ENABLE_CODEX=1 adds the Codex row; "2 connections"', ids.join() === 'claude,codex' && (await page.textContent('.prov-card-head')) === '2 connections', ids.join())
  check('with Codex the intro still fits one line', l.introLines === 1, String(l.introLines))
  check('Codex reports no plan usage: its meters say — and it has no meter role', x.state === 'ok' && x.left.length === 0 && (await row('codex').locator('.prov-pct').allTextContents()).join() === '—,—', JSON.stringify(x))
  await dialogShot('09-codex-flag')
}
await quit()

// ---------- installed: signed out, then sign in, signed in with usage, sign out ----------
setFake(state, 'claude', { version: '2.1.331', loggedIn: false, email: 'jo@acme.com' })
await launch()
{
  if ((await page.getAttribute('.app', 'data-sidebar')) !== 'open') await page.keyboard.press(M + '+b')
  const foot = await page.$$eval('.sb-bottom button', (bs) => bs.map((b) => b.getAttribute('aria-label')))
  const gear = await page.$eval('.sb-bottom', (b) => b.firstElementChild.getAttribute('aria-label') + ' ' + Math.round(b.firstElementChild.getBoundingClientRect().left - b.getBoundingClientRect().left))
  check('the gear sits alone at the left of the sidebar bottom bar; Usage is right before the theme toggle, which is last', gear === 'Settings 8' && foot.indexOf('Usage') === foot.length - 2, gear + ' | ' + foot.join(' | '))
  await page.click('.sb-bottom .settings-btn')
  await page.waitForSelector('.dialog.settings')
  await waitStatus('claude', 'Signed out')
  const c = await rowFacts('claude')
  check('the gear opens Settings on General', (await page.textContent('.set-crumbs [aria-current]')) === 'General')
  const nav = await page.$$eval('.set-nav-item', (bs) => bs.map((b) => b.textContent))
  check('the nav lists General, Account, Usage, What’s new, About', nav.join() === 'General,Account,Usage,What’s new,About', nav.join())
  const geo = await row('claude').evaluate((r) => { const b = (s) => r.querySelector(s).getBoundingClientRect(); return { recheck: b('.prov-recheck button').right, signIn: b('.prov-actions .btn').left, rowRight: r.getBoundingClientRect().right, signInRight: b('.prov-actions .btn').right } })
  check('signed out: no columns, just two buttons on the right, Re-check then Sign in', c.state === 'out' && c.who === 'Claude Code' && c.actions.join() === 'Re-check Claude Code,Sign in to Claude Code' && c.left.length === 0 && !(await page.$('.prov-cols')) && geo.recheck < geo.signIn && geo.rowRight - geo.signInRight <= 17, JSON.stringify([c, geo]))
  check('no usage read for a signed-out CLI', !calls(state).some((x) => x.args[0] === '<sdk>'))
  await dialogShot('02-signed-out')

  // Re-check: an icon button with the MorphTooltip; Tab reaches it; the arrow turns while the check runs
  const rc = await row('claude').locator('.prov-recheck button').evaluate((b) => ({ text: b.textContent.trim(), label: b.getAttribute('aria-label'), tab: b.tabIndex, pressed: b.getAttribute('aria-pressed'), tip: b.closest('.fd-mt').querySelector('.fd-mt-tip').textContent }))
  check('Re-check is an icon-only button: an aria-label, a tab stop, no pressed state, tooltip "Re-check"', rc.text === '' && rc.label === 'Re-check Claude Code' && rc.tab === 0 && rc.pressed === null && rc.tip === 'Re-check', JSON.stringify(rc))
  const tip = await tooltipFacts('claude')
  check('the Re-check tooltip bubble is centred on its button within 1 px', tip.opacity > 0.5 && Math.abs(tip.bubble - tip.button) <= 1, JSON.stringify(tip))
  check('the tooltip tail and the word "Re-check" are centred on the button within 1 px', Math.abs(tip.tail - tip.button) <= 1 && Math.abs(tip.word - tip.button) <= 1, JSON.stringify(tip))
  await page.waitForTimeout(100)
  await page.locator('.dialog.settings').screenshot({ path: join(out, '03-re-check-tooltip' + tag + '.png') })
  await page.mouse.move(5, 5)
  setFake(state, 'claude', { version: '2.1.331', loggedIn: false, email: 'jo@acme.com', statusDelayMs: 1500 })
  const onRecheck = () => page.evaluate(() => !!document.activeElement?.closest('.prov-row[data-provider="claude"] .prov-recheck'))
  await page.focus('.dialog.settings')
  for (let i = 0; i < 8 && !(await onRecheck()); i++) await page.keyboard.press('Tab')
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
  await waitUsage('claude')
  await page.waitForSelector('.prov-term', { state: 'detached', timeout: 5000 }).catch(() => {})
  const s = await rowFacts('claude')
  check('signed in: the column labels appear', !!(await page.$('.prov-cols')))
  check('signed in: the account, then "Claude Code · Max 5x"; the terminal closed', s.state === 'ok' && s.who === 'jo@acme.com' && s.status === 'Claude Code · Max 5x' && s.more && !(await page.$('.prov-term')), JSON.stringify(s))
  check('plan usage from the CLI: 76% of the 5-hour and 72% of the 7-day window left, the 5-hour window resets in 1h', s.left.join() === '76,72' && s.levels.every((x) => x === null) && s.reset === '1h', JSON.stringify(s))
  const sdk = calls(state).filter((x) => x.args[0] === '<sdk>').map((x) => x.args[1])
  check('the usage read sent initialize and get_usage only, never a prompt', sdk.includes('initialize') && sdk.includes('get_usage') && !calls(state).some((x) => x.args[0] === '<prompt>'), sdk.join())

  // the details: version, plan, path, behind the chevron
  check('the binary path is not on screen until the details open', !(await layout()).rows[0].pathOnScreen && s.expanded === 'false')
  await row('claude').locator('.prov-expand').click()
  const dd = await rowFacts('claude')
  check('the chevron opens the details: version, plan, path', dd.expanded === 'true' && dd.version === '2.1.331' && dd.path?.endsWith('/bin/claude'), JSON.stringify(dd))
  await dialogShot('05b-details')
  await row('claude').locator('.prov-expand').click()

  // the layout
  const l = await layout()
  const r0 = l.rows[0]
  check('the intro is one line', l.introLines === 1, String(l.introLines))
  check('the close button is the sidebar icon size (30 px) and centred on the breadcrumb within 1 px', l.closeSize === 30 && Math.abs(l.closeMid - l.titleMid) <= 1, JSON.stringify({ size: l.closeSize, close: l.closeMid, title: l.titleMid }))
  check('mark, meters, reset and the three icon buttons are centred on the account within 1 px', r0.mids.length === 7 && r0.mids.every(([, m]) => Math.abs(m - r0.accountMid) <= 1), JSON.stringify(r0))
  check('Account, 5h left and 7d left line up with their columns, and the reset centres under Resets, within 1 px', [0, 1, 2].every((i) => Math.abs(l.cols[i + 1] - r0.lefts[i]) <= 1) && Math.abs(l.resetsMid - r0.resetMid) <= 1, JSON.stringify({ cols: l.cols, row: r0.lefts, resets: [l.resetsMid, r0.resetMid] }))
  check('a row uses two type sizes (account 14, the rest 13)', r0.fontSizes.join() === '13px,14px', r0.fontSizes.join())
  await dialogShot('05-signed-in')
  await page.evaluate(() => window.__friday.setTheme('dark'))
  await dialogShot('05-signed-in-dark')
  await page.evaluate(() => window.__friday.setTheme('light'))

  // a window running low: the warning hue at 20% or less, danger at 5% or less
  setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com', usage: { five: 97, seven: 82 } })
  await recheck('claude')
  await page.waitForFunction(() => document.querySelector('.prov-row[data-provider="claude"] .prov-meter[role=meter]')?.getAttribute('aria-valuenow') === '3', null, { timeout: 15000 })
  const low = await rowFacts('claude')
  check('Re-check reads usage again: 3% left is danger, 18% left is warning', low.left.join() === '3,18' && low.levels.join() === 'empty,low', JSON.stringify(low))
  await dialogShot('05c-usage-low')
  setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' })
  await recheck('claude'); await waitUsage('claude')

  // sign out: the … menu, then a confirm in plain words
  await askSignOut('claude')
  const ask = await confirmFacts()
  check('Sign out (in the … menu) asks first, in plain words: signed out everywhere, terminal use included', ask.role === 'alertdialog' && ask.title === 'Sign out of Claude Code?' &&
    ask.body.includes('everywhere on this computer, not only in friday') && ask.body.includes('When you use claude in a terminal, it is signed out too') &&
    ask.body.includes('friday runs claude auth logout') && ask.body.includes('jo@acme.com') && ask.buttons.join() === 'Cancel,Sign out' && ask.focus === 'Cancel', JSON.stringify(ask))
  await page.waitForTimeout(250)
  await page.locator('.dialog.prov-confirm').screenshot({ path: join(out, '06-sign-out-confirm' + tag + '.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.prov-confirm', { state: 'detached' })
  check('refused with Escape: Providers stays open, nothing ran, still signed in', !!(await page.$('.dialog.settings')) && logouts().length === 0 && (await rowFacts('claude')).state === 'ok', JSON.stringify(logouts()))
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
  await waitUsage('claude')
  await askSignOut('claude')
  await page.click('.prov-confirm button:text-is("Sign out")')
  await waitStatus('claude', 'Signed out')
  const o = await rowFacts('claude')
  check('confirming runs `claude auth logout` (the fake), then the row re-checks: Signed out, Sign in back, no meters', logouts().at(-1) === 'claude auth logout' && o.state === 'out' && o.actions.join() === 'Re-check Claude Code,Sign in to Claude Code' && o.left.length === 0 && !(await page.$('.prov-cols')), JSON.stringify([logouts(), o]))
  await dialogShot('08-signed-out-again')

  // the bridge validates its input, and Codex is unknown without the flag
  const bad = await page.evaluate(async () => {
    const p = window.fridayDesktop.providers
    const r = await Promise.allSettled([p.login({ id: 'bash', cols: 80, rows: 20 }), p.check('rm -rf /'), p.login({ id: 'claude', cols: 1e9, rows: 20 }), p.logout('all'), p.logout({ id: 'claude' }), p.logout('codex'), p.cancel('../x')])
    return r.map((x) => x.status)
  })
  check('the providers bridge rejects unknown providers, Codex without the flag, bad sizes and bad ids', bad.every((s) => s === 'rejected'), JSON.stringify(bad))
  const bridge = await page.evaluate(() => ({ version: window.fridayDesktop.version, features: [...window.fridayDesktop.features], keys: Object.keys(window.fridayDesktop.providers) }))
  check('the bridge reports the version and features in src/bridge/version.mjs, and the providers namespace has 12 members', bridge.version === BRIDGE_VERSION && bridge.features.join() === BRIDGE_FEATURES.join() && bridge.keys.length === 12, JSON.stringify(bridge))
  const foreign = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return w.webContents.executeJavaScript(`new Promise((resolve) => { const f = document.createElement('iframe'); f.srcdoc = '<p>x</p>'; f.onload = () => resolve(typeof f.contentWindow.fridayDesktop); document.body.appendChild(f) })`)
  })
  check('a foreign frame gets no bridge', foreign === 'undefined', foreign)

  // signed in again, for the usage numbers
  setFake(state, 'claude', { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' })
  await recheck('claude'); await waitUsage('claude')
  await page.click('.set-nav-item[data-section="usage"]')
  await page.waitForSelector('.set-page .usage-row')
  const inSettings = await page.$$eval('.set-page .usage-row', (rs) => rs.map((r) => r.querySelector('.usage-label').textContent + ' ' + r.querySelector('.usage-num').textContent))
  await page.click('.set-close')
  await page.waitForSelector('.dialog.settings', { state: 'detached' })
  await page.click('.sb-bottom .usage-btn')
  await page.waitForSelector('.usage-pop .usage-row')
  const inPopover = await page.$$eval('.usage-pop .usage-row', (rs) => rs.map((r) => r.querySelector('.usage-label').textContent + ' ' + r.querySelector('.usage-num').textContent))
  check('× closes Settings; Settings → Usage and the Usage popover show the same Session and Weekly numbers', inSettings.length === 2 && inSettings.join() === inPopover.join(), JSON.stringify([inSettings, inPopover]))
  await page.keyboard.press('Escape')
  await page.waitForSelector('.usage-pop', { state: 'detached' })
  check('Escape closes the Usage popover', true)
  await send('settings')
  await page.waitForSelector('.dialog.settings')
  await page.click('.set-nav-item[data-section="whats-new"]')
  await page.waitForSelector('.set-page .wn-rel')
  const released = [...(await readFile(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8')).matchAll(/^## \[([^\]]+)\].* - \d{4}-\d{2}-\d{2}/gm)].map((m) => m[1])
  const whatsNew = await page.$$eval('.set-page .wn-ver', (vs) => vs.map((v) => v.textContent))
  check('Settings → What’s new lists every release in CHANGELOG.md, newest first', whatsNew.length === released.length && whatsNew[0] === 'v' + released[0], JSON.stringify([whatsNew.length, released.length, whatsNew[0]]))
  await send('settings')
  await page.waitForSelector('.dialog.settings', { state: 'detached' })
  check('⌘, (the Settings command) again closes Settings', true)
}
await quit()

const log = calls(state)
const allowed = (c) => c.args[0] === '--version' || (c.name === 'claude' && c.args[0] === 'auth' && ['status', 'login', 'logout'].includes(c.args[1])) ||
  (c.name === 'claude' && (c.args[0] === '<sdk>' ? ['initialize', 'get_usage'].includes(c.args[1]) : c.args.includes('--input-format'))) ||
  (c.name === 'codex' && ['app-server', 'login', 'logout'].includes(c.args[0]))
check('the fakes only ever saw version, status, usage, sign-in and sign-out (no prompt, no tokens)', log.length > 0 && log.every((c) => !c.forbidden && allowed(c)), JSON.stringify(log.filter((c) => c.forbidden || !allowed(c))))
check('no page errors', errors.length === 0, errors.join(' | '))

await rm(root, { recursive: true, force: true })
const failedN = results.filter((r) => !r.ok)
console.log(`\nproviders e2e${tag}: ${results.length - failedN.length}/${results.length} passed  (shots in ${out})`)
process.exit(failedN.length ? 1 : 0)

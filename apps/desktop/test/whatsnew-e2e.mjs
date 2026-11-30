// End-to-end check of What's new in the real app: the sidebar's version chip (a dot while this build's notes are unread, a popover
// with the newest release) and Settings → What's new (every release of CHANGELOG.md). Screenshots go to [shots-dir] in light and dark.
// node test/whatsnew-e2e.mjs [shots-dir]    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || join(homedir(), '.capy/work/whatsnew-e2e')
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const root = await mkdtemp(join(tmpdir(), 'friday-whatsnew-e2e-'))
const errors = []

const app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: root } })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
const ready = () => page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
await ready()

// a first launch starts read: no dot
await page.waitForSelector('.wn-chip')
const version = (await page.textContent('.wn-chip')).trim()
check('the chip shows this build version', /^\d+\.\d+\.\d+$/.test(version), version)
check('a first launch has no dot', (await page.locator('.wn-chip[data-unread]').count()) === 0)

// an update: the stored version is older than the build
await page.evaluate(() => localStorage.setItem('friday:whatsnew:seen', '0.0.1'))
await page.reload()
await ready()
await page.waitForSelector('.wn-chip[data-unread] .wn-dot')
check('an older seen version puts a dot on the chip', true)
const shot = async (name, locator) => { await page.waitForTimeout(300); await (locator ?? page).screenshot({ path: join(out, name + '.png') }) }

const sidebarArea = async (name) => {
  const b = await page.locator('.sidebar').boundingBox()
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(out, name + '.png'), clip: { x: 0, y: Math.max(0, b.y + b.height - 640), width: 440, height: 640 } })
}

for (const theme of ['light', 'dark']) {
  const dark = theme === 'dark'
  const name = theme
  await page.evaluate(() => localStorage.setItem('friday:whatsnew:seen', '0.0.1'))
  await page.reload()
  await ready()
  await page.waitForSelector('.wn-chip[data-unread]')
  if ((await page.evaluate(() => document.documentElement.dataset.theme ?? 'light')) !== theme) await page.click(dark ? '[aria-label="Switch to dark mode"]' : '[aria-label="Switch to light mode"]')
  await page.waitForFunction((t) => (document.documentElement.dataset.theme ?? 'light') === t, theme)
  await sidebarArea('chip-dot-' + theme)

  await page.click('.wn-chip')
  await page.waitForSelector('.wn-pop')
  const pop = await page.locator('.wn-pop').textContent()
  check(name + ': the popover shows the newest version and its headline', pop.includes(version) && pop.includes('Sign-in and sync'), pop.slice(0, 60))
  check(name + ': opening the popover clears the dot', (await page.locator('.wn-chip[data-unread]').count()) === 0)
  await sidebarArea('popover-' + theme)
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.wn-pop'))
  check(name + ': Escape closes the popover', true)

  await page.click('.wn-chip')
  await page.click('.wn-pop-all')
  await page.waitForSelector('.dialog.settings')
  check(name + ': the popover opens Settings on What’s new', (await page.locator('.set-nav-item[aria-current="page"]').textContent()).includes('What’s new'))
  {
    await page.waitForSelector('.wn-rel')
    const facts = await page.evaluate(() => ({
      releases: document.querySelectorAll('.wn-rel').length,
      first: document.querySelector('.wn-rel .wn-ver')?.textContent,
      leak: /\(#\d+/.test(document.querySelector('.wn-log').textContent),
    }))
    check(theme + ': What’s new lists every release', facts.releases >= 28, JSON.stringify(facts))
    check(theme + ': the newest release is first and no PR marker leaks into the text', facts.first === 'v' + version && !facts.leak, facts.first)
    await shot('settings-whats-new-' + theme, page.locator('.dialog.settings'))
  }
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.dialog.settings'))
}

check('no console or page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
await rm(root, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(failed.length ? failed.length + ' FAILED' : 'ALL PASSED')
process.exit(failed.length ? 1 : 0)

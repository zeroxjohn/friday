// break-ui for the coordinator chat: the worst realistic data through the same boundary the e2e uses (the replay
// harness, FRIDAY_AGENT_FAKE), at the 960x640 minimum window and at 1440x900, light and dark, at 1x and 2x. Reports text
// that leaves the panel, controls pushed out of it, and how long a 120-step history takes to render and scroll.
// node test/chat-break-ui.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const out = process.argv[2] || '/tmp/friday-chat-break-ui'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-chat-break-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'platform-engineering-shared-service-account+claude-code@northwind-industries-holdings.example.com' } })
const errors = []

let app, page
async function launch(scenario, dpr) {
  const profile = await mkdtemp(join(root, 'profile-'))
  app = await electron.launch({
    args: [...(dpr > 1 ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
    env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: scenario },
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await page.click('.chat-toggle')
  await page.waitForSelector('[data-testid="chat-input"]')
}
const quit = async () => { await app.evaluate(({ app }) => app.quit()); await app.waitForEvent('close').catch(() => {}) }
const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])

/** Anything in the panel that ends outside it (a scroll box may hold wide content; the panel itself may not). */
const escapes = () => page.evaluate(() => {
  const chat = document.querySelector('.chat').getBoundingClientRect()
  const bad = []
  for (const el of document.querySelectorAll('.chat *')) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) continue
    if (el.parentElement?.closest('.chat-code, .chat-approval-detail')) continue
    if (r.right > chat.right + 0.5 || r.left < chat.left - 0.5) bad.push((el.className || el.tagName) + ' ' + Math.round(r.left) + '..' + Math.round(r.right))
  }
  const list = document.querySelector('.chat-list')
  if (list.scrollWidth > list.clientWidth + 1) bad.push('the list scrolls sideways: ' + list.scrollWidth + ' > ' + list.clientWidth)
  return [...new Set(bad)].slice(0, 12)
})

for (const dpr of [1, 2]) {
  await launch('worst', dpr)
  await page.evaluate(() => {
    const ids = window.__friday.scene.elements.filter((e) => e.type === 'rectangle' || e.type === 'text').slice(0, 3).map((e) => e.id)
    window.__friday.setSelection(ids)
  })
  await page.waitForTimeout(120)
  await page.fill('[data-testid="chat-input"]', 'Why does the consumer retry three times, where is that set (https://github.com/northwind-industries-holdings/platform-engineering-shared-services/pulls?q=is%3Apr+retry+backoff+jitter), and who changed it last? Put a note next to Consumer.')
  await page.click('[data-testid="chat-send"]')
  await page.waitForSelector('[data-testid="chat-approval"]', { timeout: 20000 })
  await page.click('.chat-sub-head').catch(() => {})
  for (const [w, h] of [[960, 640], [1440, 900]]) {
    await size(w, h)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => window.__friday.setTheme(t), theme)
      await page.waitForTimeout(250)
      const name = ['chat-worst-approval', w + 'x' + h, theme, dpr + 'x'].join('-')
      await page.screenshot({ path: join(out, name + '.png') })
      const bad = await escapes()
      check(name + ': nothing leaves the panel', bad.length === 0, JSON.stringify(bad))
    }
  }
  const actions = await page.evaluate(() => [...document.querySelectorAll('.chat-approval .btn')].map((b) => { const r = b.getBoundingClientRect(); const c = document.querySelector('.chat').getBoundingClientRect(); return r.right <= c.right && r.left >= c.left }))
  check('dpr ' + dpr + ': all three approval buttons are reachable', actions.length === 3 && actions.every(Boolean), JSON.stringify(actions))
  await page.click('.chat-approval .btn[data-primary]')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="chat-message-assistant"]')].some((e) => e.textContent.trim() === 'Done.'), null, { timeout: 20000 })
  await page.locator('[data-testid="chat-tool"] .chat-tool-head').nth(1).click()
  await page.waitForTimeout(150)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => window.__friday.setTheme(t), theme)
    await page.waitForTimeout(250)
    await page.locator('.chat-list').evaluate((l) => { l.scrollTop = l.scrollHeight })
    const name = ['chat-worst-done', '1440x900', theme, dpr + 'x'].join('-')
    await page.screenshot({ path: join(out, name + '.png') })
    const bad = await escapes()
    check(name + ': nothing leaves the panel', bad.length === 0, JSON.stringify(bad))
  }
  const usage = await page.locator('.chat-usage').evaluate((u) => ({ text: u.innerText, fits: u.scrollWidth <= u.clientWidth + 1 }))
  check('dpr ' + dpr + ': the usage line fits with a $1,284 chat and a long model id', usage.fits, usage.text)
  await quit()
}

// empty chat, settings and Settings → Providers, light and dark, at the smallest window
await launch('greet', 2)
await size(960, 640)
for (const theme of ['light', 'dark']) {
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(out, 'chat-empty-960x640-' + theme + '-2x.png') })
}
await page.click('.chat-actions [aria-label="Chat settings"]')
await page.waitForSelector('.chat-settings')
for (const theme of ['light', 'dark']) {
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(out, 'chat-settings-960x640-' + theme + '-2x.png') })
}
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'))
await page.waitForSelector('.prov-row[data-provider="claude"]')
await page.waitForFunction(() => document.querySelector('.prov-row .prov-status')?.textContent.startsWith('Signed in'), null, { timeout: 15000 })
for (const theme of ['light', 'dark']) {
  await page.evaluate((t) => window.__friday.setTheme(t), theme)
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(out, 'providers-claude-only-960x640-' + theme + '-2x.png') })
}
await quit()

// a 120-step history: how long it takes to show, and whether scrolling it stays smooth
await launch('long', 1)
await page.fill('[data-testid="chat-input"]', 'Read the board sixty times.')
const t0 = Date.now()
await page.click('[data-testid="chat-send"]')
await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-tool"]').length >= 60 && [...document.querySelectorAll('[data-testid="chat-message-assistant"]')].some((e) => e.textContent.includes('Step 60:')), null, { timeout: 60000 })
const shown = Date.now() - t0
const frames = await page.evaluate(async () => {
  const l = document.querySelector('.chat-list')
  l.scrollTop = 0
  const gaps = []
  let last = performance.now()
  for (let i = 0; i < 90; i++) {
    l.scrollTop += 40
    await new Promise((r) => requestAnimationFrame(r))
    const t = performance.now(); gaps.push(t - last); last = t
  }
  gaps.sort((a, b) => a - b)
  return { p50: Math.round(gaps[45] * 10) / 10, p95: Math.round(gaps[85] * 10) / 10, max: Math.round(gaps.at(-1) * 10) / 10 }
})
check('a 120-step turn renders in under 10 s', shown < 10000, shown + ' ms')
check('scrolling 120 steps keeps frames under 34 ms at p95', frames.p95 < 34, JSON.stringify(frames))
await page.screenshot({ path: join(out, 'chat-long-1440x900-light-1x.png') })
await quit()

check('no page errors', errors.length === 0, errors.slice(0, 4).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log('\nchat break-ui: ' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

// End-to-end check of the "friday X is available" notice (src/main/update.ts). A local server plays the release feed
// (FRIDAY_UPDATE_FEED), so nothing reaches GitHub.
// node test/update-notice-e2e.mjs [shots-dir]
import { _electron as electron } from 'playwright-core'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || join(homedir(), '.capy/work/update-notice')
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }

let version = '99.1.0'
const feed = (v) => ['arm64', 'x64'].flatMap((a) => [`  - url: friday-${v}-${a}.zip`, '    sha512: x==', '    size: 1', `  - url: friday-${v}-${a}.dmg`, '    sha512: y==', '    size: 2'])
const server = createServer((_req, res) => res.end([`version: ${version}`, 'files:', ...feed(version), `path: friday-${version}-arm64.zip`, "releaseDate: '2026-11-29T00:00:00.000Z'", ''].join('\n')))
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/latest-mac.yml`

const profile = await mkdtemp(join(tmpdir(), 'friday-update-'))
const errors = []
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FRIDAY_UPDATE_FEED: url } })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1280, 800); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const ed = (fn, arg) => page.evaluate(fn, arg)
const open = () => ed(() => document.querySelector('.update-notice')?.hasAttribute('data-open'))
const text = () => ed(() => document.querySelector('.update-notice span')?.textContent)
const checkNow = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label === 'Check for Updates…').click())
const arch = await app.evaluate(({ app }) => (app.runningUnderARM64Translation ? 'arm64' : process.arch))

await page.waitForSelector('.update-notice[data-open]', { timeout: 10_000 }).catch(() => {})
check('the launch check shows the notice for a newer version', await open() && (await text()) === 'friday 99.1.0 is available', await text())
check('the notice has Download and Later', (await ed(() => [...document.querySelectorAll('.update-notice button')].map((b) => b.textContent).join('|'))) === 'Download|Later')

for (const theme of ['light', 'dark']) {
  await ed((t) => window.__friday.setTheme(t), theme)
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(out, `notice-${theme}.png`) })
}
await ed(() => window.__friday.setTheme('light'))

await ed(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u) } })
await page.click('.update-download', { force: true })
await page.waitForTimeout(300)
const opened = await ed(() => window.__opened)
check('Download opens the dmg for this Mac on friday-releases', opened[0] === `https://github.com/zeroxjohn/friday-releases/releases/download/v99.1.0/friday-99.1.0-${arch}.dmg`, opened[0])
check('Download closes the notice', !(await open()))

version = '99.2.0'
await checkNow()
await page.waitForSelector('.update-notice[data-open]', { timeout: 5_000 }).catch(() => {})
check('Check for Updates… shows a newer version again', await open() && (await text()) === 'friday 99.2.0 is available', await text())
await page.click('.update-notice button:last-child', { force: true })
await page.waitForTimeout(300)
check('Later closes the notice', !(await open()))

version = '0.0.1'
await checkNow()
await page.waitForFunction(() => document.querySelector('.toast[data-open]')?.textContent?.includes('newest version'), null, { timeout: 5_000 }).catch(() => {})
const toast = await ed(() => document.querySelector('.toast')?.textContent)
check('Check for Updates… with no newer version says so, and no notice', /^friday \S+ is the newest version$/.test(toast) && !(await open()), toast)
check('no page errors', errors.length === 0, errors.join(' | '))

await app.close()
server.close()
await rm(profile, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed; screenshots in ${out}`)
process.exit(failed.length ? 1 : 0)

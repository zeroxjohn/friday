import { _electron as electron } from 'playwright-core'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'
const root = await mkdtemp(join(tmpdir(), 'probe-'))
const bin = join(root, 'bin'), state = join(root, 'state'), profile = join(root, 'profile')
await mkdir(profile, { recursive: true })
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'greet' } })
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__fridayBoards?.ready())
console.log(JSON.stringify(await page.evaluate(() => {
  const box = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }
  return { toggle: box('.chat-toggle'), sbTop: box('.sb-top'), sidebar: box('.sidebar'), app: box('.app'), chat: document.querySelector('.app')?.getAttribute('data-chat'), zSidebar: getComputedStyle(document.querySelector('.sidebar')).zIndex, zToggle: getComputedStyle(document.querySelector('.chat-toggle')).zIndex, hit: (() => { const e = document.elementFromPoint(1426, 26); return e?.className })() }
})))
await page.screenshot({ path: '/tmp/probe-launch.png' })
await page.keyboard.press('Meta+Shift+C')
await page.waitForTimeout(300)
console.log('after key, data-chat =', await page.getAttribute('.app', 'data-chat'))
await page.screenshot({ path: '/tmp/probe-open.png' })
await app.evaluate(({ app }) => app.quit())

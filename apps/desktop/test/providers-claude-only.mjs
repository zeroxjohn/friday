// End-to-end check that Settings → Providers offers Claude Code alone: friday supports one harness, so no Codex row,
// no codex detection and no codex process. Codex's own cases live in providers-e2e.mjs, which runs only with
// FRIDAY_ENABLE_CODEX=1. FRIDAY_PROVIDER_PATH points detection at fake CLIs, so no real CLI is found or run.
// node test/providers-claude-only.mjs <shots-dir>    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { calls, installFakes } from './fake-cli.mjs'

const out = process.argv[2] || '/tmp/friday-providers-claude-only'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const dpr = process.env.FRIDAY_E2E_DPR
const tag = dpr ? '-' + dpr + 'x' : ''
const root = await mkdtemp(join(tmpdir(), 'friday-providers-solo-'))
const bin = join(root, 'bin'), state = join(root, 'state'), profile = join(root, 'profile')
// both fakes are installed and on the path: if friday still looked for Codex, a codex call would show up in the log
installFakes(bin, state, {
  claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' },
  codex: { version: '0.172.0', loggedIn: true, email: 'jo@acme.com' },
})
const errors = []

const app = await electron.launch({
  args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(),
  env: { ...process.env, FRIDAY_ENABLE_CODEX: '', FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin },
})
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())

await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'), 'settings')
await page.waitForSelector('.prov-row[data-provider="claude"]', { timeout: 15000 })
await page.waitForFunction(() => document.querySelector('.prov-row[data-provider="claude"] .prov-status')?.textContent.startsWith('Signed in'), null, { timeout: 15000 })

const rows = await page.$$eval('.prov-row', (rs) => rs.map((r) => r.dataset.provider))
check('the panel lists one harness: Claude Code', rows.join() === 'claude', JSON.stringify(rows))
const intro = await page.textContent('.prov-intro')
check('the intro names Claude Code and never Codex', intro.includes('your own Claude Code') && !/codex/i.test(intro), intro)
const dialogText = await page.textContent('.dialog.providers')
check('no Codex anywhere in the panel', !/codex/i.test(dialogText), (dialogText.match(/.{0,40}codex.{0,40}/i) || [''])[0])
check('Claude Code is detected and signed in', (await page.textContent('.prov-row[data-provider="claude"] .prov-status')).startsWith('Signed in'))
await page.screenshot({ path: join(out, 'providers-claude-only' + tag + '.png') })

const log = calls(state)
check('no codex process was spawned: no detection, no status, no sign-in', log.every((c) => c.name !== 'codex'), JSON.stringify(log.filter((c) => c.name === 'codex')))
check('no page errors', errors.length === 0, errors.join(' | '))

await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
await rm(root, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(`\nproviders claude-only e2e${tag}: ${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)

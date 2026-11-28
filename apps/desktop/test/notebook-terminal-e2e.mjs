// End-to-end check of the notebook's terminal and its command output (FRID-95): a %pip install streams uv's output into the
// cell, a tqdm loop shows as one updating line, the terminal opens with Ctrl+` in the board's folder with the board's env
// active (python -c 'import sys;print(sys.prefix)' prints the env), ⌘K clears it, and the Environment panel shows an
// install live and cancels it. Needs uv and a network the first time (the env and tqdm); not in the e2e script.
// FRIDAY_UV points at a wrapper around the real uv that, for the made-up package friday-slow-pkg only, draws a download bar
// and hangs, so Cancel is checked without a real slow download.
// node test/notebook-terminal-e2e.mjs <shots-dir>
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { realpathSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-notebook-terminal-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = realpathSync(await mkdtemp(join(tmpdir(), 'friday-nbterm-e2e-')))
const realUv = execFileSync('/bin/sh', ['-lc', 'command -v uv'], { encoding: 'utf8' }).trim()
const fakeUv = join(profile, 'uv-wrapper')
writeFileSync(fakeUv, `#!/bin/sh
case "$*" in *friday-slow-pkg*)
  printf 'Resolved \\033[1m1 package\\033[0m in 3ms\\n'
  i=0; while [ $i -le 40 ]; do printf '\\r\\033[2Kfriday-slow-pkg \\033[36m%s\\033[0m %d MiB/812 MiB' "$(printf '%*s' $((i/2)) '' | tr ' ' '━')" $((i*8)); i=$((i+1)); sleep 0.1; done
  exec sleep 60;;
esac
exec ${JSON.stringify(realUv)} "$@"
`, { mode: 0o755 })
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile, FRIDAY_UV: fakeUv } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
if ((await page.getAttribute('.app', 'data-sidebar')) === 'open') await page.keyboard.press(M + '+b')
const ed = (fn, arg) => page.evaluate(fn, arg)
const until = (fn, timeout, arg) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false)

// a notebook card, big enough for cells and a terminal
await ed(() => window.__friday.load([], { scrollX: 0, scrollY: 0, zoom: 1 }))
await page.mouse.move(10, 10)
await page.keyboard.press('n')
await page.mouse.click(720, 450)
await page.waitForSelector('.nb-card .cm-content', { timeout: 15_000 })
const cardId = await ed(() => {
  const f = window.__friday, e = f.scene.elements.find((e) => e.type === 'notebook')
  f.scene.set({ ...e, scale: 1, width: 900, height: 780, version: e.version + 1 })
  f.load(f.scene.elements, { scrollX: -e.x + 270, scrollY: -e.y + 60, zoom: 1 })
  return e.id
})
await page.waitForTimeout(300)
await ed((id) => window.__friday.focusEmbed(id), cardId)
await page.waitForSelector('.embed[data-focused] .nb-card')
await page.locator('.nb-cell .cm-content').first().click()
const cardText = () => ed(() => document.querySelector('.nb-card')?.textContent ?? '')

// ---------- %pip install streams uv's output into the cell ----------
await page.keyboard.type('%pip install tqdm')
await page.keyboard.press('Shift+Enter')
const pipLive = await until(() => /\$ uv pip install tqdm/.test(document.querySelector('.nb-card')?.textContent ?? ''), 150_000)
check('%pip install streams uv into the cell, starting with the command', pipLive)
const pipDone = await until(() => /tqdm/.test(document.querySelector('.nb-cell')?.textContent ?? '') && !document.querySelector('.nb-cell[data-running]') && document.querySelector('.nb-cell .nb-gutter')?.textContent?.includes('['), 150_000)
check('%pip install tqdm finishes', pipDone, (await ed(() => document.querySelector('.nb-cell .nb-outputs')?.textContent ?? '')).slice(-200))

// ---------- a tqdm loop: one updating line ----------
await page.keyboard.type('from tqdm import tqdm; import time; [time.sleep(0.03) for _ in tqdm(range(60))];')
await page.keyboard.press('Shift+Enter')
const samples = []
for (let i = 0; i < 150; i++) {
  const s = await ed(() => {
    const cell = document.querySelectorAll('.nb-cell')[1]
    const pre = cell?.querySelector('.nb-stream[data-stderr] pre')
    return pre ? { text: pre.textContent, running: !!cell.dataset.running } : null
  })
  if (s) samples.push(s)
  if (s && !s.running && /100%/.test(s.text)) break
  await page.waitForTimeout(100)
}
const bars = samples.filter((s) => /%\|/.test(s.text))
const oneLine = bars.length > 0 && bars.every((s) => s.text.trim().split('\n').length === 1)
check('a tqdm loop shows one updating line while it runs and after', oneLine && /100%\|/.test(bars.at(-1)?.text ?? ''), bars.length + ' samples; last: ' + JSON.stringify(bars.at(-1)?.text))
check('the bar was seen part-way (it streams live)', bars.some((s) => s.running && !/100%/.test(s.text)), JSON.stringify(bars.slice(0, 3).map((s) => s.text)))
await page.screenshot({ path: out + '/tqdm-light.png' })

// ---------- the terminal: Ctrl+` in the card, the board's env active ----------
await page.locator('.nb-cell .cm-content').first().click()
await page.keyboard.press('Control+Backquote')
const termUp = await until(() => !!document.querySelector('.nb-term .xterm-rows') && document.querySelector('.nb-term')?.dataset.phase === 'running', 30_000)
check('Ctrl+` opens the terminal panel and its shell starts', termUp, await ed(() => document.querySelector('.nb-term')?.textContent ?? 'no panel'))
const rows = () => ed(() => [...document.querySelectorAll('.nb-term .xterm-rows > div')].map((r) => r.textContent).join('\n'))
await page.waitForTimeout(800)
await page.keyboard.type("python -c 'import sys;print(\"PREFIX=\"+sys.prefix)'")
await page.keyboard.press('Enter')
const envDir = join(profile, 'notebook-envs', 'default')
const prefix = await until((d) => [...document.querySelectorAll('.nb-term .xterm-rows > div')].some((r) => r.textContent.trim() === 'PREFIX=' + d), 15_000, envDir)
check("python -c 'import sys;print(sys.prefix)' in the terminal prints the board's env", prefix, (await rows()).split('\n').filter((l) => l.trim()).slice(-4).join(' | '))
await page.keyboard.type('pwd')
await page.keyboard.press('Enter')
const scratch = join(profile, 'scratch')
check("the terminal starts in the board's folder", await until((d) => [...document.querySelectorAll('.nb-term .xterm-rows > div')].some((r) => r.textContent.trim().startsWith(d)), 10_000, scratch))
await page.keyboard.type('printf "\\033[31mred\\033[0m plain\\n"')
await page.keyboard.press('Enter')
await page.waitForTimeout(500)
const red = await ed(() => [...document.querySelectorAll('.nb-term .xterm-rows span')].some((s) => s.textContent === 'red' && /xterm-fg-1/.test(s.className)))
check('the terminal draws ANSI colours', red)
await page.screenshot({ path: out + '/terminal-light.png' })
await ed(() => window.__friday.setTheme('dark'))
await page.waitForTimeout(600)
await page.screenshot({ path: out + '/terminal-dark.png' })
await ed(() => window.__friday.setTheme('light'))

await page.keyboard.press('Meta+k')
await page.waitForTimeout(300)
check('⌘K clears the terminal', !/PREFIX=/.test(await rows()), (await rows()).split('\n').filter((l) => l.trim()).join(' | '))

// hiding and showing keeps the same shell
await page.keyboard.type('export FRIDAY_MARK=kept')
await page.keyboard.press('Enter')
await page.keyboard.press('Control+Backquote')
check('Ctrl+` hides the panel', await until(() => !document.querySelector('.nb-term'), 5_000))
await page.locator('.nb-cell .cm-content').first().click()
await page.keyboard.press('Control+Backquote')
await until(() => document.querySelector('.nb-term')?.dataset.phase === 'running', 15_000)
await page.waitForTimeout(400)
await page.keyboard.type('echo "MARK=$FRIDAY_MARK"')
await page.keyboard.press('Enter')
check('showing it again is the same shell, its screen replayed', await until(() => [...document.querySelectorAll('.nb-term .xterm-rows > div')].some((r) => r.textContent.trim() === 'MARK=kept'), 10_000))

// ---------- the Environment panel: an install live, then Cancel ----------
await page.click('.nb-head .nb-tools [aria-label="Environment"]')
await page.waitForSelector('.nb-env input', { timeout: 10_000 })
await page.fill('.nb-env input', 'friday-slow-pkg')
await page.click('.nb-env .nb-env-submit')
const live = await until(() => /Installing… \d+ s/.test(document.querySelector('.nb-env-run')?.textContent ?? '') && /\$ uv pip install friday-slow-pkg/.test(document.querySelector('.nb-env-log')?.textContent ?? ''), 20_000)
check('the Environment panel shows the install live, with the time so far', live)
const barLines = await until(() => { const t = document.querySelector('.nb-env-log')?.textContent ?? ''; return /MiB\/812 MiB/.test(t) && t.match(/812 MiB/g).length === 1 && /━{5}/.test(t) }, 10_000)
check("uv's progress bar updates in place in the install log (one line)", barLines, await ed(() => document.querySelector('.nb-env-log')?.textContent ?? ''))
await page.waitForTimeout(1200)
await page.screenshot({ path: out + '/install-live-light.png' })
await page.click('.nb-env-run .nb-btn')
const cancelled = await until(() => /Install failed/.test(document.querySelector('.nb-env-run')?.textContent ?? '') && /Cancelled\./.test(document.querySelector('.nb-env')?.textContent ?? ''), 10_000)
check('Cancel stops the install', cancelled, await ed(() => document.querySelector('.nb-env-run')?.textContent ?? ''))
await ed(() => window.__friday.setTheme('dark'))
await page.waitForTimeout(500)
await page.screenshot({ path: out + '/install-cancelled-dark.png' })
await ed(() => window.__friday.setTheme('light'))

check('no page errors', errors.length === 0, errors.join(' | '))
await app.close()
const failed = results.filter((r) => !r.ok)
console.log(results.length - failed.length + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

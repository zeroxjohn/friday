// ⌘E on a YouTube embed (John: "i can't cmd+e on a yt embed"; "does the model know at which point in the video i am?").
// One focused check: with the video playing and the page in control, ⌘E pressed in the page opens the ask box about the
// video, and the turn's prompt names the video, its address and where the player is now ("at 12:34 of …").
// The fake harness (FRIDAY_AGENT_FAKE=echo) says the prompt back. node test/ask-embed-e2e.mjs   Needs the network.
import { _electron as electron } from 'playwright-core'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakes } from './fake-cli.mjs'

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-ask-embed-e2e-'))
const bin = join(root, 'bin'), state = join(root, 'state')
installFakes(bin, state, { claude: { version: '2.1.331', loggedIn: true, email: 'jo@acme.com' } })
const env = { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, 'profile'), FAKE_CLI_STATE: state, FRIDAY_PROVIDER_PATH: bin, FRIDAY_AGENT_FAKE: 'echo' }
delete env.FRIDAY_ENABLE_CODEX
const VIDEO = 'https://www.youtube.com/watch?v=aircAruvnKk'
const app = await electron.launch({ args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '.'], cwd: process.cwd(), env })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const settle = (ms = 300) => page.waitForTimeout(ms)
const guest = (code) => page.evaluate((code) => document.querySelector('webview').executeJavaScript(code, true), code)
try {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'new')); await settle(500)
  await page.evaluate((url) => {
    const e = window.__friday
    e.cursorWorld = e.screenToWorld(120, 200)
    const dt = new DataTransfer(); dt.setData('text/plain', url)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, VIDEO)
  await settle()
  await page.click('.link-embed'); await settle(400)
  await page.waitForFunction(() => document.querySelector('webview')?.executeJavaScript('(() => { const v = document.querySelector("video"); return !!v && v.readyState > 0 })()').catch(() => false), null, { timeout: 30000, polling: 500 })

  // the page takes control (a press on its body), then the video plays from 12:34
  const v = await page.evaluate(() => { const r = document.querySelector('webview').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })
  await page.mouse.click(v[0], v[1]); await settle(1500)
  await guest('(() => { const v = document.querySelector("video"); v.currentTime = 754; v.muted = true; return v.play().then(() => true, () => false) })()'); await settle(1500)
  const before = await page.evaluate(() => ({ focused: window.__friday.getUI().focusedEmbed, saved: window.__friday.scene.elements[0].videoTime ?? null }))

  // ⌘E pressed in the page: it never reaches the board's document, so main must forward it
  await app.evaluate(({ webContents }) => { const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview'); g.sendInputEvent({ type: 'keyDown', keyCode: 'E', modifiers: ['meta'] }); g.sendInputEvent({ type: 'keyUp', keyCode: 'E', modifiers: ['meta'] }) })
  const opened = await page.waitForSelector('.ask-box textarea', { timeout: 3000 }).then(() => true, () => false)
  const box = await page.evaluate(() => ({ ctx: document.querySelector('.ask-ctx-text')?.textContent ?? null, active: document.activeElement?.className ?? null, sel: [...window.__friday.selection], id: window.__friday.scene.elements[0].id, focused: window.__friday.getUI().focusedEmbed }))
  check('⌘E in a playing YouTube page opens the ask box about the video, and the box takes the typing',
    !!before.focused && opened && box.sel.length === 1 && box.sel[0] === box.id && String(box.active).includes('ask-input') && box.focused === null, JSON.stringify({ before, box }))

  await page.keyboard.type('what is he explaining right now?'); await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('.an-item').length && !document.querySelector('.an-item[data-status="working"]'), null, { timeout: 20000 })
  const prompt = await page.evaluate(async () => {
    const s = await window.fridayDesktop.coordinator.open(window.__fridayBoards.activeId())
    return s.messages.filter((m) => m.role === 'assistant').at(-1)?.text ?? ''
  })
  const line = prompt.split('\n').find((l) => l.includes(': web')) ?? ''
  const at = /, at (\d+):(\d\d) of (\d+):(\d\d), (playing|paused)$/.exec(line)
  const secs = at ? Number(at[1]) * 60 + Number(at[2]) : -1
  check('the prompt names the video, its address and the live time ("at 12:34 of …")',
    line.includes('YouTube video ' + VIDEO) && !!at && secs >= 754 && secs < 770 && Number(at[3]) > 0, JSON.stringify({ line, saved: before.saved }))
  console.log('context line: ' + line)
  check('no page errors', errors.length === 0, errors.join(' | '))
} finally {
  await app.close()
}
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed')
process.exit(failed.length ? 1 : 0)

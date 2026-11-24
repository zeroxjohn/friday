// End-to-end check that friday has no AI UI: no chat, no Providers panel, no Settings, no AI bridge members. The one
// page-facing piece left is boards.onExternalChange: an outside board change (an agent on the board MCP server) shows on
// the canvas as one undo step.
// node test/no-ai-ui.mjs [shots-dir]    FRIDAY_E2E_DPR=2 forces a Retina scale factor.
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const dpr = process.env.FRIDAY_E2E_DPR
const out = process.argv[2] || join(homedir(), '.capy/work/frid22/no-ai-ui')
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const profile = await mkdtemp(join(tmpdir(), 'friday-no-ai-ui-'))
const M = process.platform === 'darwin' ? 'Meta' : 'Control'
const errors = []

const app = await electron.launch({ args: [...(dpr ? ['--force-device-scale-factor=' + dpr] : []), '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
app.process().stderr.on('data', (d) => { const s = String(d); if (!/Debugger|debugger|ExperimentalWarning/.test(s)) process.stdout.write('[main:err] ' + s) })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
await page.waitForSelector('.sidebar')
const ed = (fn, arg) => page.evaluate(fn, arg)
const settle = () => page.waitForTimeout(120)
const send = (channel, payload) => app.evaluate(({ BrowserWindow }, [c, p]) => BrowserWindow.getAllWindows()[0].webContents.send(c, p), [channel, payload])
const aiUi = () => ed(() => ['.chat', '.chat-toggle', '.providers-btn', '.dialog.providers', '.dialog'].filter((s) => document.querySelector(s)))
const suffix = dpr ? '-dpr' + dpr : '-dpr1'

// ---------- nothing on screen ----------
check('no chat, chat toggle, Providers button or dialog', (await aiUi()).length === 0, JSON.stringify(await aiUi()))
check('the sidebar bottom bar has lock, shortcuts and theme only', await ed(() => [...document.querySelectorAll('.sb-bottom button')].map((b) => b.getAttribute('aria-label')).join('|').match(/^Keep tool[^|]*\|Keyboard shortcuts\|Switch to/) !== null))

// ---------- ⌘, and the Settings command open nothing ----------
await page.locator('.canvas-host').focus().catch(() => {})
await page.keyboard.press(M + '+Comma'); await settle()
check('⌘, opens nothing', (await aiUi()).length === 0, JSON.stringify(await aiUi()))
await send('friday:menu:command', 'settings'); await settle()
check('a stray settings menu command opens nothing', (await aiUi()).length === 0, JSON.stringify(await aiUi()))
const labels = await app.evaluate(({ Menu }) => {
  const walk = (items) => items.flatMap((i) => [{ label: i.label, accel: i.accelerator ?? null }, ...(i.submenu ? walk(i.submenu.items) : [])])
  return walk(Menu.getApplicationMenu()?.items ?? [])
})
check('the app menu has no Settings item and nothing on ⌘,', !labels.some((l) => /settings|preferences|providers/i.test(l.label) || /CmdOrCtrl\+,|Command\+,/.test(l.accel ?? '')), JSON.stringify(labels.filter((l) => /setting/i.test(l.label))))

// ---------- the bridge ----------
const bridge = await ed(() => ({ keys: Object.keys(window.fridayDesktop), version: window.fridayDesktop.version, features: [...window.fridayDesktop.features], external: typeof window.fridayDesktop.boards.onExternalChange }))
check('the bridge has no providers or coordinator member', !bridge.keys.includes('providers') && !bridge.keys.includes('coordinator'), bridge.keys.join(','))
check("the bridge's features are ['boards'] at version 5", JSON.stringify(bridge.features) === '["boards"]' && bridge.version === 5, JSON.stringify(bridge))
check('boards.onExternalChange exists', bridge.external === 'function', bridge.external)

// ---------- light and dark screenshots of the default window ----------
await ed(() => window.__friday.setTheme('light')); await settle()
await page.screenshot({ path: join(out, 'light' + suffix + '.png') })
await ed(() => window.__friday.setTheme('dark')); await settle()
await page.screenshot({ path: join(out, 'dark' + suffix + '.png') })
await ed(() => window.__friday.setTheme('light')); await settle()

// ---------- an outside change shows on the canvas as one undo step ----------
{
  await ed(() => window.__fridayBoards.flush())
  const boardId = await ed(() => window.__fridayBoards.activeId())
  const before = await ed(() => ({ n: window.__friday.scene.elements.length }))
  const shot0 = await page.locator('.canvas-host').screenshot()
  const el = await ed(() => {
    const e = window.__friday, [x, y] = e.screenToWorld ? e.screenToWorld(700, 300) : [0, 0]
    const tpl = e.scene.elements.find((x) => x.type === 'rectangle')
    return { ...tpl, id: 'external-e2e', x, y, width: 220, height: 140, groupIds: [], boundElements: null, backgroundColor: '#ffc9c9', fillStyle: 'solid', isDeleted: false, locked: false }
  })
  await send('friday:boards:external', { boardId, rev: 1e6, put: [{ id: el.id, z: 'zzzzzz', el }], del: [], runId: null, label: 'Added a rectangle' })
  await page.waitForFunction(() => window.__friday.scene.elements.some((x) => x.id === 'external-e2e'), null, { timeout: 5000 }).catch(() => {})
  await settle()
  const after = await ed(() => ({ n: window.__friday.scene.elements.length, top: window.__friday.scene.elements.at(-1)?.id }))
  const shot1 = await page.locator('.canvas-host').screenshot()
  check('an outside change lands in the scene, on top', after.n === before.n + 1 && after.top === 'external-e2e', JSON.stringify({ before, after }))
  check('the canvas redraws with it', !shot0.equals(shot1))
  await page.screenshot({ path: join(out, 'external' + suffix + '.png') })
  await ed(() => window.__friday.undo()); await settle()
  const undone = await ed(() => ({ n: window.__friday.scene.elements.length, has: window.__friday.scene.elements.some((x) => x.id === 'external-e2e') }))
  check('one undo takes it back out', undone.n === before.n && !undone.has, JSON.stringify(undone))
  await ed(() => window.__friday.redo()); await settle()
  check('redo puts it back', await ed(() => window.__friday.scene.elements.some((x) => x.id === 'external-e2e')))
  await send('friday:boards:external', { boardId: 'not-this-board', rev: 1e6 + 1, put: [{ id: 'other', z: 'zzzzzz1', el: { ...el, id: 'other' } }], del: [], runId: null, label: 'x' }); await settle()
  check("another board's change leaves this canvas alone", !(await ed(() => window.__friday.scene.elements.some((x) => x.id === 'other'))))
}

check('no page errors', errors.length === 0, errors.join(' | '))
await app.evaluate(({ app }) => app.quit())
await app.waitForEvent('close').catch(() => {})
await rm(profile, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed  (shots in ' + out + ')')
process.exit(failed.length ? 1 : 0)

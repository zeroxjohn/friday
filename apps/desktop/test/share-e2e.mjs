// The offline link end to end (docs/share-v2.md section 3): two real apps with their own profiles and accounts against
// the real Worker (wrangler dev). A copies the link of a board with shapes, an image and an agent thread; B opens it and
// gets a board of its own; B's edits stay B's, A's later edits do not reach B's board, and a second open gives the board
// as it is then. The Share card is unit 3's, so the owner's calls go through the bridge. It needs wrangler, so it is not
// in the e2e list in package.json (like sync-e2e.mjs). The windows are shown without focus and fully transparent, so the
// test can run on a Mac someone is using.
// node scripts/build.mjs && node test/share-e2e.mjs
import { _electron as electron, chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(what, fn, ms = 15000) {
  const end = Date.now() + ms
  let last
  for (;;) {
    try { last = await fn(); if (last) return last } catch (err) { last = String(err?.message ?? err) }
    if (Date.now() > end) throw new Error('timed out waiting for ' + what + '; last: ' + JSON.stringify(last))
    await sleep(100)
  }
}
const root = await mkdtemp(join(tmpdir(), 'friday-share-e2e-'))
const api = join(import.meta.dirname, '../../api')
const freePort = () => new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

// ---------- the Worker, on its own port and its own local D1 and R2 ----------
const port = await freePort()
const BASE = 'http://localhost:' + port
const persist = join(root, 'wrangler')
const wrangler = (args) => new Promise((resolve, reject) => {
  const p = spawn('npx', ['wrangler', ...args], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  p.stdout.on('data', (d) => (text += d)); p.stderr.on('data', (d) => (text += d))
  p.on('exit', (code) => (code === 0 ? resolve(text) : reject(new Error(text))))
})
await wrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--env', 'dev', '--persist-to', persist])
let workerLog = ''
const worker = spawn('npx', ['wrangler', 'dev', '--env', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', persist, '--var', 'BASE_URL:' + BASE, '--var', 'R2_S3_ENDPOINT:' + BASE + '/__r2', '--show-interactive-dev-session=false'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
worker.stdout.on('data', (d) => (workerLog += d)); worker.stderr.on('data', (d) => (workerLog += d))
const stopWorker = () => { try { process.kill(-worker.pid, 'SIGTERM') } catch { /* gone */ } }
process.on('exit', stopWorker)
await waitFor('wrangler dev', () => workerLog.includes('Ready on'), 60000)
const otpFor = (email) => waitFor('the sign-in code for ' + email, () => [...workerLog.matchAll(/to=(\S+) subject=(\d{6}) is your friday code/g)].filter((x) => x[1] === email).pop()?.[2], 4000)

// ---------- two apps: shown without focus, transparent, out of the Dock ----------
const hide = join(root, 'hide.cjs')
await writeFile(hide, `const { app } = require('electron')
app.on('browser-window-created', (_e, w) => { w.setOpacity(0); w.setIgnoreMouseEvents(true); w.show = () => w.showInactive(); w.focus = () => {} })
app.whenReady().then(() => app.dock && app.dock.hide())`)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []

async function launch(name) {
  const app = await electron.launch({ args: ['--use-mock-keychain', '.'], cwd: process.cwd(), env: { ...process.env, NODE_OPTIONS: '--require ' + hide, FRIDAY_E2E: '1', FRIDAY_USER_DATA: join(root, name), FRIDAY_API_URL: BASE, FRIDAY_AUTH_REDIRECT: 'scheme' } })
  app.process().stderr.on('data', (s) => { const t = String(s); if (!/Debugger|debugger|ExperimentalWarning/.test(t)) process.stdout.write(`[${name}:err] ` + t) })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message))
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await page.waitForSelector('.sidebar')
  const main = (fn, arg) => app.evaluate(fn, arg)

  // sign in with an email code in a real Chrome, as a person does
  const email = name + '-' + Date.now() + '@example.com'
  await main(() => { globalThis.__fridayAuthOpened = null })
  await main(() => globalThis.__fridayAuth().signIn?.())
  let opened = await main(() => globalThis.__fridayAuthOpened ?? null)
  if (!opened) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'))
    await page.click('.set-nav-item[data-section="account"]')
    await page.click('.acct-row button:has-text("Sign in")')
    opened = await waitFor('the sign-in URL', () => main(() => globalThis.__fridayAuthOpened ?? null), 5000)
    await page.click('.set-close')
  }
  const u = new URL(opened)
  const ctx = await browser.newContext()
  const web = await ctx.newPage()
  await web.goto(BASE + u.pathname + u.search)
  await web.waitForSelector('section[data-view=start]:not([hidden])')
  await web.fill('#email', email)
  await web.click('#email-form button[type=submit]')
  await web.waitForSelector('section[data-view=code]:not([hidden])')
  await web.fill('#code', await otpFor(email))
  await web.click('#code-form button[type=submit]')
  await web.waitForSelector('section[data-view=passkey-offer]:not([hidden]), section[data-view=done]:not([hidden])')
  if (await web.locator('section[data-view=passkey-offer]:not([hidden])').count()) await web.click('#skip-passkey')
  await web.waitForSelector('section[data-view=done]:not([hidden])')
  const link = await web.getAttribute('#open-app', 'href')
  await ctx.close()
  await main(({ app }, l) => app.emit('open-url', { preventDefault() {} }, l), link)
  await waitFor(name + ' signed in', () => main(async () => !!(await globalThis.__fridayAuth().getAccessToken())), 15000)

  const token = () => main(() => globalThis.__fridayAuth().getAccessToken())
  const get = async (path) => {
    const r = await fetch(BASE + path, { headers: { authorization: 'Bearer ' + (await token()), 'x-friday-protocol': '1' } })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  /** friday.db, read in the main process. */
  const sql = (query, ...args) => main((_, [q, a]) => globalThis.__fridaySync().deps.store.db.prepare(q).all(...a), [query, args])
  const sync = () => main(() => globalThis.__fridaySync().tick())
  const shapes = async (boardId) => (await sql('SELECT id FROM elements WHERE board_id = ? AND deleted = 0 ORDER BY z', boardId)).map((r) => r.id)
  const open = async (boardId) => {
    await page.evaluate(() => window.__fridayBoards.refresh())
    await page.click(`.board-row[data-id="${boardId}"]`)
    await page.waitForFunction((b) => window.__fridayBoards.activeId() === b, boardId)
  }
  const draw = async (key, x0, y0, x1, y1) => {
    const host = await page.locator('.canvas-host').boundingBox()
    await page.keyboard.press(key)
    await page.mouse.move(host.x + x0, host.y + y0); await page.mouse.down(); await page.mouse.move(host.x + x1, host.y + y1, { steps: 8 }); await page.mouse.up()
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.__fridayBoards.flush())
  }
  return { name, app, page, main, get, sql, sync, shapes, open, draw }
}

// a 2×2 PNG, so the image is a real file named by its hash
const png = (() => {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
  const chunk = (type, data) => { const t = Buffer.concat([Buffer.from(type), data]); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(t)); return Buffer.concat([len, t, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
})()
const imageSha = createHash('sha256').update(png).digest('hex')

// ---------- A: a board with two shapes, an image and an agent thread, in A's cloud ----------
const A = await launch('a')
const before = await A.page.evaluate(() => window.__fridayBoards.activeId())
await A.page.click('.sidebar [aria-label="New board"]')
await A.page.locator('[role=menu] button, [role=menuitem]').filter({ hasText: /^New board/ }).first().click()
await A.page.waitForFunction((b) => window.__fridayBoards.activeId() !== b, before)
const boardId = await A.page.evaluate(() => window.__fridayBoards.activeId())
await A.draw('r', 420, 300, 640, 420)
await A.draw('o', 760, 300, 980, 420)
const aRoot = await A.main(() => globalThis.__fridaySync().deps.files.root)
await mkdir(aRoot, { recursive: true })
await writeFile(join(aRoot, imageSha + '.png'), png)
await A.main(async (_, [b, sha]) => {
  const { store } = globalThis.__fridaySync().deps
  const rev = store.db.prepare('SELECT rev FROM boards WHERE id = ?').get(b).rev
  const top = store.db.prepare('SELECT z FROM elements WHERE board_id = ? ORDER BY z DESC LIMIT 1').get(b).z
  store.patch({ id: b, baseRev: rev, put: [{ id: 'pic', z: top + 'V', el: { id: 'pic', type: 'image', fileId: sha, mimeType: 'image/png', status: 'saved', x: 420, y: 520, width: 120, height: 120 } }], del: [] })
  const t = Date.now()
  store.db.prepare("INSERT INTO sessions(id, board_id, kind, title, created_at, updated_at) VALUES('e2e-s1', ?, 'coordinator', '', ?, ?)").run(b, t, t)
  store.db.prepare("INSERT INTO runs(id, session_id, board_id, ordinal, kind, title, status, created_at, started_at, ended_at) VALUES('e2e-r1', 'e2e-s1', ?, 1, 'turn', 'What is on this board?', 'completed', ?, ?, ?)").run(b, t, t, t)
  store.db.prepare("INSERT INTO messages(id, session_id, seq, role, run_id, created_at, content) VALUES('e2e-m1', 'e2e-s1', 1, 'user', 'e2e-r1', ?, '{\"text\":\"What is on this board?\"}')").run(t)
  store.db.prepare("INSERT INTO messages(id, session_id, seq, role, run_id, created_at, content) VALUES('e2e-m2', 'e2e-s1', 2, 'assistant', 'e2e-r1', ?, '{\"text\":\"A box and a circle.\"}')").run(t + 1)
}, [boardId, imageSha])
const cloud = async (who, b) => {
  const r = await who.get(`/v1/boards/${b}/pull?after=0`)
  return r.status === 200 ? r.body.records.filter((x) => !x.deleted) : []
}
await waitFor('A\'s board, image and thread in the cloud', async () => {
  await A.sync()
  const recs = await cloud(A, boardId)
  const file = await fetch(BASE + '/v1/files/' + imageSha + '.png', { headers: { authorization: 'Bearer ' + (await A.main(() => globalThis.__fridayAuth().getAccessToken())), 'x-friday-protocol': '1' } })
  return recs.filter((r) => r.kind === 'el').length === 3 && recs.some((r) => r.kind === 'message') && file.status === 200
}, 30000)

// ---------- A copies the link ----------
const made = await A.page.evaluate((b) => window.fridayDesktop.share.makeLink(b), boardId)
check('A: Copy link makes a live link', made.ok && made.value.kind === 'live' && made.value.url === BASE + '/s/' + made.value.id, JSON.stringify(made))
const again = await A.page.evaluate((b) => window.fridayDesktop.share.makeLink(b), boardId)
check('A: a second Copy link gives the same link', again.ok && again.value.id === made.value.id)
const id = made.value.id

// ---------- B opens it ----------
const B = await launch('b')
await B.page.evaluate(() => { window.__opened = []; window.fridayDesktop.share.onOpened((c) => window.__opened.push(c)) })
const openLink = async () => {
  const n = await B.page.evaluate(() => window.__opened.length)
  await B.main(({ app }, l) => app.emit('open-url', { preventDefault() {} }, l), 'friday://import?snapshot=' + id)
  return waitFor('share.onOpened on B', () => B.page.evaluate((k) => window.__opened[k] ?? null, n), 20000)
}
const first = await openLink()
check('B: the page hears that the copy is a board of B now, with its title and owner', first.boardId !== boardId && first.title && first.ownerName !== undefined, JSON.stringify(first))
const copy = first.boardId
check('B: the copy has the shapes and the image', JSON.stringify(await B.shapes(copy)) === JSON.stringify(await A.shapes(boardId)), JSON.stringify(await B.shapes(copy)))
const bRoot = await B.main(() => globalThis.__fridaySync().deps.files.root)
check('B: the image is in B\'s file store, its bytes checked', createHash('sha256').update(await readFile(join(bRoot, imageSha + '.png'))).digest('hex') === imageSha)
const thread = await B.sql("SELECT m.id, m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.board_id = ? ORDER BY m.seq", copy)
check('B: the copy has the agent thread, with new ids', thread.length === 2 && thread.every((m) => !m.id.startsWith('e2e-')) && thread[1].content.includes('A box and a circle'), JSON.stringify(thread))
await B.open(copy)
await B.page.waitForTimeout(400)
await B.page.screenshot({ path: join(root, 'b-copy.png') })
check('B: the copy opens on the canvas', (await B.page.evaluate(() => window.__friday.scene.elements.length)) === 3)

// ---------- B edits its copy; it uploads to B's account, and A's board does not change ----------
await B.draw('r', 420, 650, 640, 760)
await waitFor('B\'s copy in B\'s library', async () => {
  await B.sync()
  const lib = await B.get('/v1/library')
  return lib.body?.boards?.some((b) => b.id === copy && b.rev > 0) && (await cloud(B, copy)).filter((r) => r.kind === 'el').length === 4
}, 30000)
check('B: the copy, with B\'s edit, is in B\'s cloud', true)
check('B: the copy\'s thread uploaded to B\'s cloud', (await cloud(B, copy)).filter((r) => r.kind === 'message').length === 2)
const bFiles = await (await fetch(BASE + '/v1/files/' + imageSha + '.png', { headers: { authorization: 'Bearer ' + (await B.main(() => globalThis.__fridayAuth().getAccessToken())), 'x-friday-protocol': '1' } })).status
check('B: the image uploaded to B\'s own files', bFiles === 200, String(bFiles))
await A.sync()
check('A: A\'s board still has its 3 shapes', (await A.shapes(boardId)).length === 3)
check('A: A\'s cloud copy still has its 3 shapes', (await cloud(A, boardId)).filter((r) => r.kind === 'el').length === 3)

// ---------- A adds a shape: B's copy stays as it is, and a second open gives the board as it is now ----------
await A.draw('r', 760, 520, 980, 620)
await waitFor('A\'s fourth shape in the cloud', async () => { await A.sync(); return (await cloud(A, boardId)).filter((r) => r.kind === 'el').length === 4 }, 20000)
await B.sync()
check('B: A\'s new shape does not reach B\'s copy', (await B.shapes(copy)).length === 4 && (await cloud(B, copy)).filter((r) => r.kind === 'el').length === 4)
const second = await openLink()
check('B: a second open is a new board, with A\'s 4 shapes', second.boardId !== copy && (await B.shapes(second.boardId)).length === 4)
check('B: the two copies have their own messages', (await B.sql('SELECT count(DISTINCT m.id) AS n FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.board_id IN (?, ?)', copy, second.boardId))[0].n === 4)

// ---------- A stops the link ----------
const stopped = await A.page.evaluate((b) => window.fridayDesktop.share.stopLink(b), boardId)
const gone = await B.get('/v1/s/' + id)
check('A: Stop link, and the link answers 404', stopped.ok && gone.status === 404, JSON.stringify(gone))
const n = await B.page.evaluate(() => window.__opened.length)
await B.main(({ app }, l) => app.emit('open-url', { preventDefault() {} }, l), 'friday://import?snapshot=' + id)
await B.page.waitForTimeout(1500)
check('B: a stopped link makes no board', (await B.page.evaluate(() => window.__opened.length)) === n)

check('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
for (const x of [A, B]) {
  await x.app.evaluate(({ app }) => app.quit())
  await x.app.waitForEvent('close').catch(() => {})
}
stopWorker()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed. Screenshot and profiles in ${root}`)
process.exit(failed.length ? 1 : 0)

// Two real apps on two accounts share one board (docs/share-v2.md, captain drive handoffs/FRID-149/unit-4-app-sync.md).
// Sign-in is the real Worker (wrangler dev) with real email codes. Until the server's people routes land (unit 1), the
// board and file routes are the in-process test Worker (test/sync-worker.ts), which knows who is on which board: each
// app's proxy sends /v1/library, /v1/boards/<id>/push|pull|files/* and /v1/files/* there, under the account the real
// Worker says the token is, and everything else to wrangler dev. The live socket has no server here, so the open shared
// board is polled every 3 s, as with the socket down.
// The windows are transparent (opacity 0), so a run on a Mac someone is using shows nothing; screenshots still render.
// node scripts/build.mjs && node test/sync-shared-e2e.mjs <shots-dir>
import { _electron as electron, chromium } from 'playwright-core'
import { execFileSync, spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { createServer as netServer } from 'node:net'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { deflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build, stop as stopEsbuild } from 'esbuild'

const started = Date.now()
const out = process.argv[2] || '/tmp/friday-sync-shared-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-sync-shared-e2e-'))
const api = join(import.meta.dirname, '../../api')
const errors = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise((resolve) => { const s = netServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
async function waitFor(what, fn, ms = 15000) {
  const end = Date.now() + ms
  let last
  for (;;) {
    try { last = await fn(); if (last) return last } catch (err) { last = String(err?.message ?? err) }
    if (Date.now() > end) throw new Error('timed out waiting for ' + what + '; last: ' + JSON.stringify(last))
    await sleep(100)
  }
}

// ---------- the test Worker, bundled for node ----------
await build({ entryPoints: [join(import.meta.dirname, 'sync-worker.ts')], bundle: true, platform: 'node', format: 'esm', outfile: join(root, 'fake.mjs'), logLevel: 'error' })
await stopEsbuild()
const { FakeWorker } = await import(join(root, 'fake.mjs'))
const fake = new FakeWorker('nobody-0000')

// ---------- wrangler dev, for sign-in only ----------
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
const worker = spawn('npx', ['wrangler', 'dev', '--env', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', persist, '--var', 'BASE_URL:' + BASE, '--show-interactive-dev-session=false'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
worker.stdout.on('data', (d) => (workerLog += d)); worker.stderr.on('data', (d) => (workerLog += d))
const stopWorker = () => { try { process.kill(-worker.pid, 'SIGTERM') } catch { /* gone */ } }
process.on('exit', stopWorker)
for (let i = 0; i < 120 && !workerLog.includes('Ready on'); i++) await sleep(250)
const otpFor = (email) => waitFor('the sign-in code for ' + email, () => [...workerLog.matchAll(/to=(\S+) subject=(\d{6}) is your friday code/g)].filter((x) => x[1] === email).pop()?.[2], 4000)

// ---------- one proxy per app: board and file routes to the test Worker, the rest to wrangler dev ----------
const SHARED = /^\/v1\/(library$|boards\/[0-9a-z]+\/(push|pull|files\/[^/]+)$|files\/[^/]+$)/
/** The account of an access token, as the real Worker says it, and a device id for it in the test Worker. */
const accounts = new Map()
async function account(token) {
  if (!accounts.has(token)) {
    const r = await fetch(BASE + '/v1/library', { headers: { authorization: 'Bearer ' + token, 'x-friday-protocol': '1' } })
    if (r.status !== 200) return null
    const { userId } = await r.json()
    const device = 'dev-' + createHash('sha256').update(token).digest('hex').slice(0, 16)
    fake.user(userId, device)
    accounts.set(token, { userId, device })
  }
  return accounts.get(token)
}
function makeProxy(name) {
  const p = { name, port: 0, log: [], server: null }
  p.server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      const body = Buffer.concat(chunks)
      const path = new URL(req.url, 'http://x').pathname
      const entry = { method: req.method, path: req.url, status: null }
      p.log.push(entry)
      if (SHARED.test(path)) {
        const who = await account(req.headers.authorization?.slice(7) ?? '')
        if (!who) { entry.status = 401; res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'unauthorized' } })); return }
        const headers = { authorization: 'Bearer ' + who.device, 'x-friday-protocol': req.headers['x-friday-protocol'] ?? '' }
        if (req.headers['content-length'] !== undefined) headers['content-length'] = req.headers['content-length']
        const isJson = /\/(push|check)$/.test(path)
        const r = await fake.fetch(new URL(req.url, p.url()), { method: req.method, headers, body: req.method === 'GET' ? undefined : isJson ? body.toString() : new Uint8Array(body) })
        const answer = Buffer.from(await r.arrayBuffer())
        entry.status = r.status
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json', 'content-length': answer.length })
        res.end(answer)
        return
      }
      const up = httpRequest({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, host: 'localhost:' + port }, agent: false }, (ur) => {
        entry.status = ur.statusCode
        res.writeHead(ur.statusCode, ur.headers)
        ur.pipe(res)
      })
      up.on('error', () => req.socket.destroy())
      up.end(body)
    })
  })
  p.listen = () => new Promise((resolve) => p.server.listen(0, '127.0.0.1', () => { p.port = p.server.address().port; resolve() }))
  p.close = () => new Promise((resolve) => { p.server.close(() => resolve()); p.server.closeAllConnections() })
  p.url = () => 'http://127.0.0.1:' + p.port
  return p
}

// ---------- the apps ----------
const BOUNDS = { A: { x: 0, y: 40, width: 940, height: 900 }, B: { x: 980, y: 40, width: 940, height: 900 } }
async function device(name) {
  const d = { name, profile: join(root, 'profile-' + name), proxy: makeProxy(name) }
  await d.proxy.listen()
  d.app = await electron.launch({ args: ['--use-mock-keychain', '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: d.profile, FRIDAY_API_URL: d.proxy.url(), FRIDAY_AUTH_REDIRECT: 'scheme' } })
  d.pid = d.app.process().pid
  d.page = await d.app.firstWindow()
  d.page.on('pageerror', (e) => errors.push(d.name + ': ' + e.message))
  d.page.on('console', (m) => { if (m.type() === 'error' && !m.location().url.startsWith('friday-file://')) errors.push(d.name + ' console: ' + m.text() + ' ' + m.location().url) })
  await d.app.evaluate(({ BrowserWindow }, b) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setBounds(b); w.setIgnoreMouseEvents(true); w.setOpacity(0) }, BOUNDS[name])
  await d.page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await d.page.waitForSelector('.sidebar')
  d.main = (fn, arg) => d.app.evaluate(fn, arg)
  d.sync = (method) => d.app.evaluate((_e, m) => globalThis.__fridaySync()[m](), method)
  return d
}
const quit = async (d) => { await d.app.evaluate(({ app }) => app.quit()); await d.app.waitForEvent('close').catch(() => {}) }
const read = (d, fn) => { const db = new DatabaseSync(join(d.profile, 'friday.db'), { readOnly: true }); try { return fn(db) } finally { db.close() } }
const boardRow = (d, id) => read(d, (db) => db.prepare('SELECT id, title, shared FROM boards WHERE id = ?').get(id))
const synced = (d, boardId) => read(d, (db) => !db.prepare('SELECT 1 FROM elements WHERE board_id = ? AND synced_rev IS NOT rev').get(boardId) && !db.prepare('SELECT pending FROM sync_boards WHERE board_id = ?').get(boardId)?.pending)
const scene = (d) => d.page.evaluate(() => window.__friday.scene.elements.map((e) => ({ id: e.id, type: e.type, fileId: e.fileId ?? null })))
const activeId = (d) => d.page.evaluate(() => window.__fridayBoards.activeId())
const attachments = (d) => join(d.profile, 'attachments')

async function newBoard(d) {
  const before = await activeId(d)
  await d.page.click('.sidebar [aria-label="New board"]')
  await d.page.locator('[role=menu] button, [role=menuitem]').filter({ hasText: /^New board/ }).first().click()
  await d.page.waitForFunction((b) => window.__fridayBoards.activeId() !== b && window.__friday.scene.elements.length === 0, before)
  return activeId(d)
}
async function draw(d, key, [x0, y0], [x1, y1]) {
  await d.page.keyboard.press(key)
  await d.page.mouse.move(x0, y0); await d.page.mouse.down(); await d.page.mouse.move(x1, y1, { steps: 8 }); await d.page.mouse.up()
  return d.page.evaluate(() => window.__friday.scene.elements.at(-1).id)
}
const openRow = async (d, id) => {
  await d.page.click('.board-row[data-id="' + id + '"]')
  await d.page.waitForFunction((i) => window.__fridayBoards.activeId() === i, id)
}

// ---------- sign-in: the real app, a real browser, an email code ----------
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const openSettings = async (d) => {
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'))
  await d.page.locator(':is(button, [role=tab], a):has-text("Account")').first().click()
  await d.page.waitForSelector('.acct')
}
const waitState = (d, state) => d.page.waitForFunction((s) => document.querySelector('.acct')?.dataset.state === s, state, { timeout: 15000 })
async function signIn(d, email) {
  await openSettings(d)
  await d.main(() => { globalThis.__fridayAuthOpened = null })
  await d.page.click('.acct-row button:has-text("Sign in")')
  await waitState(d, 'signing-in')
  const opened = new URL(await waitFor('the sign-in URL', () => d.main(() => globalThis.__fridayAuthOpened ?? null), 5000))
  const ctx = await browser.newContext()
  const web = await ctx.newPage()
  web.on('pageerror', (e) => errors.push('web: ' + e.message))
  await web.goto(BASE + opened.pathname + opened.search)
  await web.waitForSelector('section[data-view=start]:not([hidden])')
  await web.fill('#email', email)
  await web.click('#email-form button[type=submit]')
  await web.waitForSelector('section[data-view=code]:not([hidden])')
  await web.fill('#code', await otpFor(email))
  await web.click('#code-form button[type=submit]')
  await web.waitForSelector('section[data-view=passkey-offer]:not([hidden]), section[data-view=done]:not([hidden])')
  if (await web.locator('section[data-view=passkey-offer]:not([hidden])').count()) await web.click('#skip-passkey')
  await web.waitForSelector('section[data-view=done]:not([hidden]), #error:not([hidden])')
  const link = await web.getAttribute('#open-app', 'href')
  await ctx.close()
  await d.app.evaluate(({ app }, l) => app.emit('open-url', { preventDefault() {} }, l), link)
  await waitState(d, 'signed-in')
  await d.page.click('.set-close')
  await d.page.waitForSelector('.acct', { state: 'detached' })
  return (await account(await d.main(() => globalThis.__fridayAuth().getAccessToken()))).userId
}

/** A real PNG from scratch: RGB rows deflated with node:zlib, with chunk CRCs. */
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
function png(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * (w * 3 + 1) + 1 + x * 3; raw[i] = (y * 255) / h; raw[i + 1] = (x * 255) / w; raw[i + 2] = ((x >> 5) + (y >> 5)) % 2 ? 220 : 40 }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
async function drop(d, name, bytes, sx, sy) {
  await d.page.evaluate(({ name, b64, sx, sy }) => {
    const dt = new DataTransfer()
    const bin = atob(b64); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i)
    dt.items.add(new File([b], name))
    const host = document.querySelector('.canvas-host')
    const r = host.getBoundingClientRect()
    host.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, clientX: r.x + sx, clientY: r.y + sy, bubbles: true, cancelable: true }))
    host.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: r.x + sx, clientY: r.y + sy, bubbles: true, cancelable: true }))
  }, { name, b64: bytes.toString('base64'), sx, sy })
  await d.page.waitForFunction(() => window.__friday.importing === 0 && window.__friday.scene.elements.every((e) => e.type !== 'image' || e.status !== 'pending'), null, { timeout: 60_000 })
  await d.page.evaluate(() => window.__fridayBoards.flush())
}

const ps = () => execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command=']).toString().split('\n').filter(Boolean).map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/); return { pid: +m[1], ppid: +m[2], cmd: m[3] } }).filter((p) => !p.cmd.startsWith('ps '))
const descendants = (pid) => { const all = ps(); const seen = new Set(); const walk = (p) => all.filter((x) => x.ppid === p).forEach((x) => { if (!seen.has(x.pid)) { seen.add(x.pid); walk(x.pid) } }); walk(pid); return all.filter((x) => seen.has(x.pid)) }
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const shot = (d, name) => d.page.screenshot({ path: join(out, name + '.png') })

const devices = []
let A, B, startedPids = []
try {
  check('wrangler dev serves the Worker', (await fetch(BASE + '/api/health').then((r) => r.json(), () => null))?.ok === true)
  A = await device('A'); devices.push(A)
  B = await device('B'); devices.push(B)
  startedPids = [worker.pid, A.pid, B.pid, ...descendants(process.pid).map((p) => p.pid)]

  // 1. two accounts; A draws a board and shares it with B
  const userA = await signIn(A, 'ada.' + started + '@example.com')
  const userB = await signIn(B, 'grace.' + started + '@example.com')
  check('A and B sign in as two accounts', userA && userB && userA !== userB, userA + ' / ' + userB)
  const board = await newBoard(A)
  const W = await A.page.evaluate(() => window.innerWidth)
  await A.page.mouse.click(W - 100, 300)
  const rectA = await draw(A, 'r', [W - 420, 560], [W - 340, 630])
  await waitFor('A to push its rectangle', () => synced(A, board), 12000)
  fake.share(board, userB)

  // 2. B's sidebar gets the board, shared, and B opens it
  await B.sync('refresh')
  await waitFor("B's sidebar to list the board", () => B.page.evaluate((i) => !!document.querySelector('.board-row[data-id="' + i + '"]'), board), 10000)
  const rowB = boardRow(B, board)
  check("B's friday.db has the board, shared with B as a member of A's", JSON.parse(rowB?.shared ?? 'null')?.role === 'member' && JSON.parse(rowB.shared).owner.id === userA, JSON.stringify(rowB))
  await A.sync('refresh')
  check("A's board says A owns it now", JSON.parse(boardRow(A, board)?.shared ?? 'null')?.role === 'owner', boardRow(A, board)?.shared)
  await openRow(B, board)
  await waitFor('B to show A\'s rectangle', async () => (await scene(B)).some((e) => e.id === rectA), 10000)
  check("B sees A's rectangle", true)
  await shot(B, 'b-opens-shared-board')

  // 3. both draw: each sees the other's shape (the open shared board is polled every 3 s, the socket being down here)
  const WB = await B.page.evaluate(() => window.innerWidth)
  const ellB = await draw(B, 'o', [WB - 300, 560], [WB - 220, 630])
  const diaA = await draw(A, 'd', [W - 180, 560], [W - 100, 630])
  const t0 = Date.now()
  await waitFor("A to show B's ellipse", async () => (await scene(A)).some((e) => e.id === ellB), 15000)
  const tA = Date.now() - t0
  await waitFor("B to show A's diamond", async () => (await scene(B)).some((e) => e.id === diaA), 15000)
  check("both draw, and each sees the other's shape", true, "A saw B's ellipse after " + tA + ' ms, B saw A\'s diamond after ' + (Date.now() - t0) + ' ms')

  // 4. B adds an image: it goes to B's own space, and A gets it through the board's file route
  const bytes = png(320, 200)
  await drop(B, 'plan.png', bytes, 300, 300)
  const img = (await scene(B)).find((e) => e.type === 'image')
  const name = img.fileId + '.png'
  await waitFor("the image in B's space on the test Worker", async () => { await B.sync('tick'); return fake.space(userB).has(name) }, 20000)
  await waitFor('A to show the image and hold its file', async () => (await scene(A)).some((e) => e.id === img.id) && existsSync(join(attachments(A), name)), 20000)
  const viaBoard = A.proxy.log.filter((e) => e.method === 'GET' && e.path === '/v1/boards/' + board + '/files/' + name)
  check("B's image is in B's space only, and A got it byte for byte through the board's file route", fake.space(userB).has(name) && !fake.space(userA).has(name) && readFileSync(join(attachments(A), name)).equals(bytes) && viaBoard.some((e) => e.status === 200), viaBoard.map((e) => e.status).join())
  await shot(A, 'a-sees-b-image')

  // 5. A removes B: B's open board pulls a 404, the board leaves B's friday.db and B's page leaves it
  fake.unshare(board, userB)
  await waitFor("the board to leave B's friday.db", () => !boardRow(B, board), 15000)
  await waitFor("B's page to leave the board", async () => (await activeId(B)) !== board, 5000)
  await waitFor("B's sidebar to drop the board", () => B.page.evaluate((i) => !document.querySelector('.board-row[data-id="' + i + '"]'), board), 5000)
  check("A removes B: B's board goes, from friday.db, the sidebar and the page", true)
  check("A keeps the board", !!boardRow(A, board) && (await scene(A)).length === 4)
  await shot(B, 'b-after-removal')
  check('no page errors in either app or in the sign-in pages', errors.length === 0, errors.join(' | '))
} catch (err) {
  check('the run finished', false, String(err?.stack ?? err))
  for (const d of devices) await shot(d, 'failure-' + d.name).catch(() => {})
  for (const d of devices) console.log(d.name + ' proxy tail', JSON.stringify(d.proxy.log.slice(-8).map((e) => [e.method, e.path, e.status])))
} finally {
  await browser.close().catch(() => {})
  for (const d of devices) await quit(d).catch(() => {})
  for (const d of devices) await d.proxy.close().catch(() => {})
  stopWorker()
  for (let i = 0; i < 40 && (startedPids.some(alive) || descendants(process.pid).length); i++) await sleep(250)
  const left = startedPids.filter(alive)
  check('every process this script started is gone', left.length === 0 && descendants(process.pid).length === 0, 'still running ' + (ps().filter((p) => left.includes(p.pid)).map((p) => p.pid + ' ' + p.cmd.slice(0, 80)).join(' | ') || 'none'))
  await rm(root, { recursive: true, force: true })
}
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed in ' + Math.round((Date.now() - started) / 1000) + ' s (board routes: the test Worker; sign-in: wrangler dev). Screenshots: ' + out)
process.exit(failed.length ? 1 : 0)

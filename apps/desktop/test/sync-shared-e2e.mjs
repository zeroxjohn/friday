// Two real apps on two accounts share one board through the real Worker (wrangler dev): sign-in with email codes, the
// owner's invite and removal by email, push and pull through access(), the board file routes, and the live socket
// (docs/share-v2.md, captain drive handoffs/FRID-149/unit-4-app-sync.md). Each app talks to the Worker through its own
// proxy, which logs the requests and carries the socket's upgrade. It needs wrangler, so it is not in the e2e list in
// package.json (like sync-e2e.mjs).
// The windows are transparent (opacity 0), so a run on a Mac someone is using shows nothing; screenshots still render.
// node scripts/build.mjs && node test/sync-shared-e2e.mjs <shots-dir>
import { _electron as electron, chromium } from 'playwright-core'
import { execFileSync, spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { connect as netConnect, createServer as netServer } from 'node:net'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { brotliDecompressSync, deflateSync, gunzipSync } from 'node:zlib'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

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

// ---------- the Worker, on its own port and its own local D1 ----------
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
for (let i = 0; i < 120 && !workerLog.includes('Ready on'); i++) await sleep(250)
const otpFor = (email) => waitFor('the sign-in code for ' + email, () => [...workerLog.matchAll(/to=(\S+) subject=(\d{6}) is your friday code/g)].filter((x) => x[1] === email).pop()?.[2], 4000)
/** A call to the Worker with an app's own token and a JSON body. */
async function send(d, method, path, body) {
  const token = await d.main(() => globalThis.__fridayAuth().getAccessToken())
  const r = await fetch(BASE + path, { method, headers: { authorization: 'Bearer ' + token, 'x-friday-protocol': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) }
}
/** A call to the Worker with an app's own token, as the Share card makes it. */
async function call(d, method, path) {
  const token = await d.main(() => globalThis.__fridayAuth().getAccessToken())
  const r = await fetch(BASE + path, { method, headers: { authorization: 'Bearer ' + token, 'x-friday-protocol': '1' } })
  return { status: r.status, body: await r.json().catch(() => null) }
}

// ---------- one proxy per app, to the Worker: it logs each request and carries the live socket's upgrade ----------
function makeProxy(name) {
  const p = { name, port: 0, log: [], server: null }
  p.server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const isCheck = req.method === 'POST' && /\/files\/check$/.test(req.url)
      const entry = { at: Date.now(), method: req.method, path: req.url, status: null }
      p.log.push(entry)
      const up = httpRequest({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, host: 'localhost:' + port }, agent: false }, (ur) => {
        const parts = []
        ur.on('data', (c) => parts.push(c))
        ur.on('end', () => {
          entry.status = ur.statusCode
          const headers = { ...ur.headers }
          let answer = Buffer.concat(parts)
          if (isCheck && ur.statusCode === 200) {
            // the Worker names each upload url on its own origin; the app sends the file to this proxy, as it would to the API's origin
            const text = ({ gzip: gunzipSync, br: brotliDecompressSync }[ur.headers['content-encoding']] ?? ((b) => b))(answer)
            const checked = JSON.parse(text.toString())
            for (const m of checked.missing) { const u = new URL(m.url); u.host = '127.0.0.1:' + p.port; m.url = u.href }
            answer = Buffer.from(JSON.stringify(checked))
            delete headers['content-encoding']
          }
          headers['content-length'] = answer.length
          delete headers['transfer-encoding']
          res.writeHead(ur.statusCode, headers)
          res.end(answer)
        })
      })
      up.on('error', () => req.socket.destroy())
      up.end(body)
    })
  })
  p.sockets = 0
  p.server.on('upgrade', (req, socket, head) => {
    p.sockets++
    p.log.push({ at: Date.now(), method: 'UPGRADE', path: req.url, status: 101 })
    const up = netConnect(port, '127.0.0.1', () => {
      const lines = [req.method + ' ' + req.url + ' HTTP/1.1', ...Object.entries({ ...req.headers, host: 'localhost:' + port }).map(([k, v]) => k + ': ' + v), '', '']
      up.write(lines.join('\r\n'))
      if (head.length) up.write(head)
      socket.pipe(up).pipe(socket)
    })
    const close = () => { socket.destroy(); up.destroy() }
    up.on('error', close); socket.on('error', close)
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
  return (await call(d, 'GET', '/v1/library')).body.userId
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
  const emailB = 'grace.' + started + '@example.com'
  const userA = await signIn(A, 'ada.' + started + '@example.com')
  const userB = await signIn(B, emailB)
  check('A and B sign in as two accounts', userA && userB && userA !== userB, userA + ' / ' + userB)
  const board = await newBoard(A)
  const W = await A.page.evaluate(() => window.innerWidth)
  await A.page.mouse.click(W - 100, 300)
  const rectA = await draw(A, 'r', [W - 420, 560], [W - 340, 630])
  await waitFor('A to push its rectangle', () => synced(A, board), 12000)
  const invited = await call(A, 'PUT', '/v1/boards/' + board + '/people/' + encodeURIComponent(emailB))
  check('A invites B by email', invited.status === 200 && invited.body.invites.some((i) => i.email === emailB), JSON.stringify(invited))

  // 2. B's sidebar gets the board, shared, and B opens it
  // the library lags a board by up to 5 s (the Durable Object's alarm writes the index), so B reads it until the board is there
  await waitFor("B's library to list the board", async () => (await call(B, 'GET', '/v1/library')).body.boards.some((b) => b.id === board), 15000)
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

  // 3. both draw: each sees the other's shape, rung by the live socket of each app
  await waitFor('both apps to hold a live socket on the board', () => A.proxy.sockets > 0 && B.proxy.sockets > 0, 10000)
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
  await waitFor('A to show the image and hold its file', async () => (await scene(A)).some((e) => e.id === img.id) && existsSync(join(attachments(A), name)), 20000)
  const viaBoard = A.proxy.log.filter((e) => e.method === 'GET' && e.path === '/v1/boards/' + board + '/files/' + name)
  const own = await call(A, 'GET', '/v1/files/' + name)
  check("B's image is in B's space, and A got it byte for byte through the board's file route", readFileSync(join(attachments(A), name)).equals(bytes) && viaBoard.some((e) => e.status === 200) && own.status === 404, 'board route ' + viaBoard.map((e) => e.status).join() + "; A's own /v1/files/ " + own.status)
  await shot(A, 'a-sees-b-image')

  // 5. A removes B: B's open board pulls a 404, the board leaves B's friday.db and B's page leaves it
  const removed = await call(A, 'DELETE', '/v1/boards/' + board + '/people/' + encodeURIComponent(emailB))
  check('A removes B by email', removed.status === 200, JSON.stringify(removed.body?.members ?? removed.body))
  await waitFor("the board to leave B's friday.db", () => !boardRow(B, board), 15000)
  await waitFor("B's page to leave the board", async () => (await activeId(B)) !== board, 5000)
  await waitFor("B's sidebar to drop the board", () => B.page.evaluate((i) => !document.querySelector('.board-row[data-id="' + i + '"]'), board), 5000)
  check("A removes B: B's board goes, from friday.db, the sidebar and the page", true)
  check("A keeps the board", !!boardRow(A, board) && (await scene(A)).length === 4)
  await shot(B, 'b-after-removal')

  // 6. "Anyone can edit" off: B opens the board link and only views the board; on: B edits it
  const link = await send(A, 'PUT', '/v1/boards/' + board + '/people', { joinByLink: false })
  const key = /#k=(.+)$/.exec(link.body?.joinUrl ?? '')?.[1]
  check('the board link has its key while the switch is off', link.status === 200 && !!key, JSON.stringify(link.body?.joinUrl))
  const joinedAt = Date.now()
  check('B joins by the board link', (await send(B, 'POST', '/v1/b/' + board + '/join', { key })).status === 204)
  await waitFor("B's library to list the board as a viewer", async () => (await call(B, 'GET', '/v1/library')).body.boards.find((b) => b.id === board)?.shared?.role === 'viewer', 15000)
  await B.sync('refresh')
  await waitFor("B's sidebar to list the board", () => B.page.evaluate((i) => !!document.querySelector('.board-row[data-id="' + i + '"]'), board), 10000)
  await openRow(B, board)
  await waitFor("B to show A's shapes", async () => (await scene(B)).length === 4, 10000)
  const ui = () => B.page.evaluate(() => ({ toolbar: !!document.querySelector('.toolbar-wrap [aria-label="Canvas tools"]'), pill: document.querySelector('.doc-view-only')?.textContent ?? null }))
  await waitFor('B to show "View only"', async () => (await ui()).pill, 5000).catch(() => {})
  check('B sees "View only" and no toolbar', JSON.stringify(await ui()) === JSON.stringify({ toolbar: false, pill: 'View only' }), JSON.stringify(await ui()))
  await draw(B, 'r', [WB - 420, 700], [WB - 340, 780])
  check("B's drag and keys change nothing", (await scene(B)).length === 4, String((await scene(B)).length))
  const starA = await draw(A, 'r', [W - 420, 700], [W - 340, 780])
  await waitFor("B to show A's new rectangle", async () => (await scene(B)).some((e) => e.id === starA), 15000)
  check("B follows A's edits while viewing", true)
  check('B never pushed', !B.proxy.log.some((e) => e.at > joinedAt && e.method === 'POST' && e.path === '/v1/boards/' + board + '/push'))
  await B.page.keyboard.press('Meta+e')
  await B.page.keyboard.press('Meta+a')
  await B.page.keyboard.press('Meta+e')
  check('B cannot ask friday on the board', !(await B.page.evaluate(() => !!document.querySelector('.ask-box, .ask-btn[tabindex="0"]'))))
  await B.page.evaluate(() => window.__friday.setTheme('light'))
  await shot(B, 'b-view-only-light')
  await B.page.evaluate(() => window.__friday.setTheme('dark'))
  await sleep(300)
  await shot(B, 'b-view-only-dark')
  await B.page.evaluate(() => window.__friday.setTheme('light'))

  await send(A, 'PUT', '/v1/boards/' + board + '/people', { joinByLink: true })
  await B.sync('refresh')
  await waitFor('B to get the toolbar back', async () => (await ui()).toolbar && !(await ui()).pill, 15000)
  const ellB2 = await draw(B, 'o', [WB - 300, 700], [WB - 220, 780])
  await waitFor("A to show B's ellipse", async () => (await scene(A)).some((e) => e.id === ellB2), 15000)
  check('"Anyone can edit" on: B edits the board', true)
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
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed in ' + Math.round((Date.now() - started) / 1000) + ' s against wrangler dev. Screenshots: ' + out)
process.exit(failed.length ? 1 : 0)

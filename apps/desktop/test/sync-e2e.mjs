// Two real app instances sync one account through the real Worker (wrangler dev). Each app talks to the Worker through
// its own HTTP proxy, so this script can take a device offline (the connection is refused) or lose the Worker's answer
// to a push (the Worker applies the push, the app never hears). The checks read each device's friday.db and its page.
// It needs wrangler, so it is not in the e2e list in package.json (like auth-e2e.mjs).
// node scripts/build.mjs && node test/sync-e2e.mjs <shots-dir>
import { _electron as electron, chromium } from 'playwright-core'
import { execFileSync, spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { createServer as netServer } from 'node:net'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { join } from 'node:path'

const started = Date.now()
const out = process.argv[2] || '/tmp/friday-sync-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const root = await mkdtemp(join(tmpdir(), 'friday-sync-e2e-'))
const api = join(import.meta.dirname, '../../api')
const PROTOCOL = '1'
const errors = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise((resolve) => { const s = netServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

/** Poll until fn returns something truthy. The timeout names what never happened and the last thing seen. */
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
const worker = spawn('npx', ['wrangler', 'dev', '--env', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', persist, '--var', 'BASE_URL:' + BASE, '--show-interactive-dev-session=false'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
worker.stdout.on('data', (d) => (workerLog += d)); worker.stderr.on('data', (d) => (workerLog += d))
const stopWorker = () => { try { process.kill(-worker.pid, 'SIGTERM') } catch { /* gone */ } }
process.on('exit', stopWorker)
for (let i = 0; i < 120 && !workerLog.includes('Ready on'); i++) await sleep(250)
const workerV1 = () => workerLog.split('\n').filter((l) => /\/v1\//.test(l))

const otpFor = (email) => waitFor('the sign-in code for ' + email, () => [...workerLog.matchAll(/to=(\S+) subject=(\d{6}) is your friday code/g)].filter((x) => x[1] === email).pop()?.[2], 4000)

// ---------- one proxy per device: pass, offline (connection refused) or lose-answer (a push's answer is dropped) ----------
function makeProxy(name) {
  const p = { name, mode: 'pass', port: 0, log: [], server: null }
  const onRequest = (req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const isPush = req.method === 'POST' && req.url.endsWith('/push')
      const entry = { at: Date.now(), method: req.method, path: req.url, token: req.headers.authorization?.slice(7) ?? null, body: isPush ? body.toString() : null, status: null, answer: null, dropped: false }
      p.log.push(entry)
      const up = httpRequest({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, host: 'localhost:' + port }, agent: false }, (ur) => {
        const parts = []
        ur.on('data', (c) => parts.push(c))
        ur.on('end', () => {
          const answer = Buffer.concat(parts)
          entry.status = ur.statusCode
          if (isPush) entry.answer = ({ gzip: gunzipSync, br: brotliDecompressSync }[ur.headers['content-encoding']] ?? ((b) => b))(answer).toString()
          if (isPush && p.mode === 'lose-answer') { entry.dropped = true; req.socket.destroy(); return }
          const headers = { ...ur.headers, 'content-length': answer.length }
          delete headers['transfer-encoding']
          res.writeHead(ur.statusCode, headers)
          res.end(answer)
        })
      })
      up.on('error', () => req.socket.destroy())
      up.end(body)
    })
  }
  p.listen = () => new Promise((resolve) => {
    p.server = createServer(onRequest)
    p.server.listen(p.port, '127.0.0.1', () => { p.port = p.server.address().port; resolve() })
  })
  p.close = () => new Promise((resolve) => { p.server.close(() => resolve()); p.server.closeAllConnections() })
  p.set = async (mode) => {
    if (mode === p.mode) return
    if (mode === 'offline') await p.close()
    else if (p.mode === 'offline') await p.listen()
    p.mode = mode
  }
  p.url = () => 'http://127.0.0.1:' + p.port
  p.v1 = () => p.log.filter((e) => e.path.startsWith('/v1/'))
  p.pushes = () => p.log.filter((e) => e.method === 'POST' && e.path.endsWith('/push'))
  return p
}

// ---------- the apps ----------
const BOUNDS = { A: { x: 0, y: 40, width: 940, height: 900 }, B: { x: 980, y: 40, width: 940, height: 900 }, C: { x: 980, y: 40, width: 940, height: 900 } }

async function launch(d) {
  d.app = await electron.launch({ args: ['--use-mock-keychain', '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: d.profile, FRIDAY_API_URL: d.proxy.url(), FRIDAY_AUTH_REDIRECT: 'scheme' } })
  d.pid = d.app.process().pid
  d.app.process().stderr.on('data', (s) => { const t = String(s); if (!/Debugger|debugger|ExperimentalWarning/.test(t)) { (d.mainErrors ??= []).push(t); process.stdout.write('[' + d.name + ':err] ' + t) } })
  d.page = await d.app.firstWindow()
  d.page.on('pageerror', (e) => errors.push(d.name + ': ' + e.message))
  d.page.on('console', (m) => m.type() === 'error' && errors.push(d.name + ' console: ' + m.text()))
  await d.app.evaluate(({ BrowserWindow }, b) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setBounds(b); w.setIgnoreMouseEvents(true) }, BOUNDS[d.name])
  await d.page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await d.page.waitForSelector('.sidebar')
}
async function quit(d) {
  await d.app.evaluate(({ app }) => app.quit())
  await d.app.waitForEvent('close').catch(() => {})
}
async function device(name) {
  const d = { name, profile: join(root, 'profile-' + name), proxy: makeProxy(name) }
  await d.proxy.listen()
  await launch(d)
  d.main = (fn, arg) => d.app.evaluate(fn, arg)
  d.sync = (method) => d.app.evaluate((_e, m) => globalThis.__fridaySync()[m](), method)
  d.status = () => d.main(() => globalThis.__fridaySync().status())
  d.token = () => d.main(() => globalThis.__fridayAuth().getAccessToken())
  return d
}

// ---------- friday.db and the page ----------
const read = (d, fn) => { const db = new DatabaseSync(join(d.profile, 'friday.db'), { readOnly: true }); try { return fn(db) } finally { db.close() } }
const rows = (d, boardId) => read(d, (db) => db.prepare('SELECT id, z, rev, synced_rev, remote_rev, deleted, data FROM elements WHERE board_id = ? ORDER BY z, id').all(boardId)).map((r) => ({ ...r, el: JSON.parse(r.data) }))
const live = (d, boardId) => rows(d, boardId).filter((r) => !r.deleted)
const stored = (d, boardId, id) => { const r = rows(d, boardId).find((x) => x.id === id); return r && { x: Math.round(r.el.x), y: Math.round(r.el.y), deleted: !!r.deleted, data: r.data, z: r.z } }
const boardRow = (d, id) => read(d, (db) => db.prepare('SELECT id, title, deleted_at, rev, element_count FROM boards WHERE id = ?').get(id))
const boardIds = (d) => read(d, (db) => db.prepare('SELECT id FROM boards').all()).map((r) => r.id)
const syncRow = (d, id) => read(d, (db) => db.prepare('SELECT epoch, cursor, pending FROM sync_boards WHERE board_id = ?').get(id))
const setting = (d, key) => read(d, (db) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null)
const events = (d, boardId, type) => read(d, (db) => db.prepare('SELECT seq, rev, actor, payload FROM board_events WHERE board_id = ? AND type = ? ORDER BY seq').all(boardId, type)).map((e) => ({ ...e, payload: JSON.parse(e.payload) }))
const dirtyCount = (d) => read(d, (db) => db.prepare('SELECT count(*) AS n FROM elements WHERE synced_rev IS NOT rev').get().n)
const scene = (d) => d.page.evaluate(() => window.__friday.scene.elements.map((e) => ({ id: e.id, type: e.type, x: Math.round(e.x), y: Math.round(e.y), w: Math.round(e.width), h: Math.round(e.height) })))
const activeId = (d) => d.page.evaluate(() => window.__fridayBoards.activeId())
const shape = (d, id) => d.page.evaluate((i) => { const e = window.__friday.scene.get(i); return e ? { x: Math.round(e.x), y: Math.round(e.y) } : null }, id)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Every local write has reached the server: no dirty rows, no push in flight. */
const pushed = (d, boardId) => rows(d, boardId).every((r) => r.synced_rev === r.rev) && !syncRow(d, boardId)?.pending

// ---------- the server, read with the device's own token straight from the Worker (the proxies' logs stay the apps' own) ----------
async function get(d, path) {
  const r = await fetch(BASE + path, { headers: { authorization: 'Bearer ' + (await d.token()), 'x-friday-protocol': PROTOCOL } })
  return { status: r.status, body: await r.json() }
}
const library = async (d) => (await get(d, '/v1/library')).body
const serverRev = async (d, boardId) => (await get(d, '/v1/boards/' + boardId + '/pull?after=' + Number.MAX_SAFE_INTEGER)).body.rev
const serverRecords = async (d, boardId) => (await get(d, '/v1/boards/' + boardId + '/pull?after=0')).body

/**
 * The library lags the boards by up to 5 s (the Durable Object's alarm) and a device learns of other devices' changes from
 * it. So wait until the library holds the board's server rev, read the library on the device now, and wait for its pull.
 */
async function converge(d, boardId) {
  const rev = await serverRev(d, boardId)
  await waitFor('the library to show ' + boardId + ' at rev ' + rev, async () => (await library(d)).boards.find((b) => b.id === boardId)?.rev === rev)
  await d.sync('refresh')
  await waitFor(d.name + ' to pull ' + boardId + ' up to rev ' + rev, () => syncRow(d, boardId)?.cursor === rev && !syncRow(d, boardId).pending, 10000)
  return rev
}

// ---------- real input ----------
const host = (d) => d.page.locator('.canvas-host').boundingBox()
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
/** The middle of a shape's left edge on screen: the shapes drawn here have no fill, so only their outline takes a grab. */
async function edge(d, id) {
  const box = await host(d)
  const [x, y] = await d.page.evaluate((i) => { const e = window.__friday.scene.get(i); return window.__friday.worldToScreen(e.x, e.y + e.height / 2) }, id)
  if (x < 0 || y < 0 || x > box.width || y > box.height) throw new Error(d.name + ': shape ' + id + ' is off screen at ' + Math.round(x) + ',' + Math.round(y))
  return [box.x + x, box.y + y]
}
/** Drag a shape by its outline. The properties panel of a selection fades out over the canvas, so wait until the grab point is the canvas itself. */
async function drag(d, id, dx, dy) {
  await d.page.keyboard.press('Escape')
  await d.page.keyboard.press('v')
  const [x, y] = await waitFor(d.name + ': the grab point of ' + id + ' to be free', async () => {
    const [px, py] = await edge(d, id)
    const tag = await d.page.evaluate(([ex, ey]) => document.elementFromPoint(ex, ey)?.tagName, [px, py])
    return tag === 'CANVAS' && [px, py]
  }, 3000)
  await d.page.mouse.move(x, y); await d.page.mouse.down(); await d.page.mouse.move(x + dx, y + dy, { steps: 8 }); await d.page.mouse.up()
}

const savedMove = (d, boardId, id, from) => waitFor(d.name + "'s move of " + id + ' in friday.db', () => { const s = stored(d, boardId, id); return s && (s.x !== from.x || s.y !== from.y) && s })

// ---------- sign-in: the real app, a real browser, an email code ----------
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const openSettings = async (d) => {
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('friday:menu:command', 'settings'))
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
  const who = await d.page.evaluate(() => document.querySelector('.acct .acct-row .prov-who')?.textContent)
  await d.page.click('.prov-close')
  return who
}
async function signOut(d) {
  await openSettings(d)
  await d.page.click('.acct-row button:has-text("Sign out")')
  await waitState(d, 'signed-out')
  await d.page.click('.prov-close')
}

// ---------- what the person sees ----------
const clean = (s) => (s ?? '').replace(/[\u2068\u2069]/g, '')
const toast = async (d) => {
  const t = await d.page.evaluate(() => { const el = document.querySelector('.toast[data-open]'); return el ? { text: el.querySelector('span')?.textContent ?? '', button: el.querySelector('button')?.textContent ?? null } : null })
  return t && { ...t, text: clean(t.text) }
}
const waitToast = (d, re) => waitFor(d.name + ' to show a toast like ' + re, async () => { const t = await toast(d); return t && re.test(t.text) && t }, 8000)
const rowText = (d, id) => d.page.evaluate((i) => document.querySelector('.board-row[data-id="' + i + '"]')?.textContent ?? null, id)
const openRow = async (d, id) => {
  await d.page.click('.board-row[data-id="' + id + '"]')
  await d.page.waitForFunction((i) => window.__fridayBoards.activeId() === i, id)
}
const closeSettings = (d) => d.page.click('.prov-close')
const statusRow = (d) => d.page.evaluate(() => { const r = document.querySelector('.acct-sync'); return r ? { state: r.dataset.state, line: r.querySelector('.acct-sync-state')?.textContent ?? null } : null })
async function themes(d, name, selector) {
  for (const theme of ['light', 'dark']) {
    await d.page.evaluate((th) => window.__friday.setTheme(th), theme)
    await d.page.waitForTimeout(300)
    await d.page.locator(selector).screenshot({ path: join(out, name + '-' + theme + '.png') })
  }
  await d.page.evaluate(() => window.__friday.setTheme('light'))
}
const conflictsSeen = (d, boardId) => read(d, (db) => db.prepare('SELECT conflicts_seen AS n FROM sync_boards WHERE board_id = ?').get(boardId)?.n ?? 0)
const serverShape = async (d, boardId, id) => {
  const rec = (await serverRecords(d, boardId)).records.find((r) => r.kind === 'el' && r.id === id)
  const el = JSON.parse(rec.data).el
  const e = typeof el === 'string' ? JSON.parse(el) : el
  return { x: Math.round(e.x), y: Math.round(e.y) }
}

// ---------- processes ----------
const ps = () => execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command=']).toString().split('\n').filter(Boolean).map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/); return { pid: +m[1], ppid: +m[2], cmd: m[3] } }).filter((p) => !p.cmd.startsWith('ps '))
const descendants = (pid) => { const all = ps(); const seen = new Set(); const walk = (p) => all.filter((x) => x.ppid === p).forEach((x) => { if (!seen.has(x.pid)) { seen.add(x.pid); walk(x.pid) } }); walk(pid); return all.filter((x) => seen.has(x.pid)) }
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

const devices = []
let A, B, C
const emailOne = 'ada.' + started + '@example.com', emailTwo = 'grace.' + started + '@example.com'
const shot = (d, name) => d.page.screenshot({ path: join(out, name + '.png') })
let started_pids = []

try {
  check('wrangler dev serves the Worker', (await fetch(BASE + '/api/health').then((r) => r.json(), () => null))?.ok === true)
  A = await device('A'); devices.push(A)
  B = await device('B'); devices.push(B)
  started_pids = [worker.pid, A.pid, B.pid, ...descendants(process.pid).map((p) => p.pid)]

  // 1. signed out
  await sleep(4000)
  await openSettings(B)
  const rowSignedOut = await statusRow(B)
  await closeSettings(B)
  const seen = [...A.proxy.v1(), ...B.proxy.v1()]
  check('signed out: neither app sent a /v1/ request to the Worker', seen.length === 0 && workerV1().length === 0, 'A sent ' + A.proxy.log.length + ' and B ' + B.proxy.log.length + ' requests of any kind, ' + seen.length + ' on /v1/; the Worker log has ' + workerV1().length + ' /v1/ lines')

  check('signed out: Settings shows no sync row', rowSignedOut === null, JSON.stringify(rowSignedOut))

  // 2. device A signs in and draws three shapes
  const whoA = await signIn(A, emailOne)
  check('device A signs in as the test account', whoA === emailOne, whoA)
  const board = await newBoard(A)
  const W = await A.page.evaluate(() => window.innerWidth)
  await A.page.mouse.click(W - 100, 300)
  const ids = []
  ids.push(await draw(A, 'r', [W - 420, 560], [W - 340, 630]))
  ids.push(await draw(A, 'o', [W - 300, 560], [W - 220, 630]))
  ids.push(await draw(A, 'd', [W - 180, 560], [W - 100, 630]))
  const drawn = await scene(A)
  check('A drew a rectangle, an ellipse and a diamond with the mouse', drawn.map((e) => e.type).join() === 'rectangle,ellipse,diamond' && new Set(ids).size === 3, JSON.stringify(drawn))
  await waitFor('A to write the shapes and push them', () => live(A, board).length === 3 && pushed(A, board), 12000)
  const idx = await waitFor('the library to list the board', async () => (await library(A)).boards.find((b) => b.id === board), 12000)
  const server = await serverRecords(A, board)
  const els = server.records.filter((r) => r.kind === 'el')
  check("A's board reaches the server: three shapes, and the board is in GET /v1/library with A's token", els.length === 3 && ids.every((i) => els.some((r) => r.id === i)) && idx.title.length > 0, 'library row ' + JSON.stringify(idx) + '; pull rev ' + server.rev + '; elements ' + els.map((r) => r.id + '@' + r.rev).join())
  const aPushes = A.proxy.pushes().filter((e) => e.path.includes(board))
  const aToken = await A.token()
  check('the push went through A\'s proxy with A\'s token and got a 200', aPushes.length >= 1 && aPushes.every((e) => e.status === 200 && e.token === aToken), aPushes.length + ' push(es) for the board, statuses ' + aPushes.map((e) => e.status).join())

  // 3. device B signs in and gets the board
  await B.page.evaluate(() => { window.__noReload = true })
  const homeB = await activeId(B)
  const whoB = await signIn(B, emailOne)
  check('device B signs in as the same account', whoB === emailOne, whoB)
  await B.sync('refresh')
  const onB = await waitFor('B to hold the three shapes', () => live(B, board).length === 3 && live(B, board))
  const onA = live(A, board)
  check("B's friday.db has A's three shapes: same ids, draw order and data", same(onB.map((r) => [r.id, r.z, r.data]), onA.map((r) => [r.id, r.z, r.data])), onB.map((r) => r.id + ' z=' + r.z + ' x=' + Math.round(r.el.x) + ' y=' + Math.round(r.el.y)).join(' | '))
  check('B adopted the board under the same id and title', boardRow(B, board)?.title === boardRow(A, board).title, JSON.stringify(boardRow(B, board)))
  const listed = await waitFor("A's board in B's sidebar", () => rowText(B, board), 10000)
  check("a board made on A shows in B's sidebar without a reload", listed.includes(boardRow(A, board).title) && (await B.page.evaluate(() => window.__noReload)) === true, JSON.stringify(listed))
  await openRow(B, board)
  await B.page.waitForFunction(() => window.__friday.scene.elements.length === 3)
  const shownB = await scene(B)
  check('opening it on B shows the same three shapes: ids, positions, draw order', same(shownB, await scene(A)), JSON.stringify(shownB))
  await shot(A, '03-device-a'); await shot(B, '03-device-b')
  await openSettings(B)
  const idleRow = await waitFor("B's sync row to be idle", async () => { const r = await statusRow(B); return r?.state === 'idle' && r })
  check('signed in and settled: the Settings sync row is idle and reads "Synced just now"', idleRow.line === 'Synced just now', JSON.stringify(idleRow))
  await themes(B, 'status-idle', '.acct')
  await closeSettings(B)


  // 4. B moves a shape with the mouse; A, with the board open, shows it without a reload
  const [rectId, ellipseId, diamondId] = ids
  await A.page.evaluate(() => { window.__noReload = true })
  const b0 = stored(B, board, rectId)
  await drag(B, rectId, 0, 90)
  const b1 = await savedMove(B, board, rectId, b0)
  await waitFor('B to push the move', () => pushed(B, board), 12000)
  await converge(A, board)
  const a1 = await waitFor("A's page to show the move", async () => { const s = await shape(A, rectId); return s && s.y === b1.y && s })
  check("B's drag of the rectangle shows on A's open board without a reload", a1.y === b1.y && a1.y !== b0.y && (await A.page.evaluate(() => window.__noReload)) === true, 'y ' + b0.y + ' -> ' + b1.y + ' on B; A shows ' + JSON.stringify(a1))
  check("A's friday.db has the move: the same record data as B", stored(A, board, rectId).data === b1.data, stored(A, board, rectId).data.slice(0, 80))
  // B's move is no undo step on A: one undo on A takes back A's own last edit, the diamond it drew
  await A.page.keyboard.press('Meta+z')
  const undone = { rect: await shape(A, rectId), diamond: await shape(A, diamondId) }
  await A.page.keyboard.press('Meta+Shift+z')
  const redone = { rect: await shape(A, rectId), diamond: await shape(A, diamondId) }
  check("one undo on A takes back A's own last edit and leaves B's move; redo brings A's edit back", undone.diamond === null && undone.rect?.y === b1.y && redone.diamond !== null && redone.rect?.y === b1.y, JSON.stringify({ undone, redone }))
  await sleep(900)
  await waitFor('A to settle after the undo and redo', () => pushed(A, board), 12000)
  await shot(A, '04-device-a'); await shot(B, '04-device-b')

  // 5. A has an unsaved edit on X when B's change to Y arrives
  const y0 = stored(B, board, ellipseId)
  await drag(B, ellipseId, 0, -90)
  const y1 = await savedMove(B, board, ellipseId, y0)
  await waitFor('B to push the move of Y', () => pushed(B, board), 12000)
  const revB = await serverRev(A, board)
  await waitFor('the library to show rev ' + revB, async () => (await library(A)).boards.find((b) => b.id === board)?.rev === revB)
  const x0 = stored(A, board, diamondId)
  await drag(A, diamondId, 0, 90)
  const t0 = Date.now()
  await A.sync('refresh')
  const ms = Date.now() - t0
  const dbThen = stored(A, board, diamondId), pageThen = { x: await shape(A, diamondId), y: await shape(A, ellipseId) }
  check("B's change to Y landed on A while A's move of X was still unsaved", dbThen.y === x0.y && pageThen.y.y === y1.y && stored(A, board, ellipseId).data === y1.data, 'refresh took ' + ms + ' ms after the drag; friday.db X y ' + dbThen.y + ' (was ' + x0.y + '), page X ' + JSON.stringify(pageThen.x) + ', Y ' + JSON.stringify(pageThen.y) + ' (B moved it to ' + y1.y + ')')
  const x1 = await savedMove(A, board, diamondId, x0)
  await waitFor('A to push the move of X', () => pushed(A, board), 12000)
  await converge(B, board)
  const final5 = { aDb: [stored(A, board, diamondId).y, stored(A, board, ellipseId).y], aPage: [(await shape(A, diamondId)).y, (await shape(A, ellipseId)).y], bDb: [stored(B, board, diamondId).y, stored(B, board, ellipseId).y], bPage: [(await shape(B, diamondId))?.y, (await shape(B, ellipseId))?.y] }
  const want = [x1.y, y1.y]
  check('both edits survive on both devices: X as A moved it, Y as B moved it', [final5.aDb, final5.aPage, final5.bDb, final5.bPage].every((v) => same(v, want)) && x1.y !== x0.y && y1.y !== y0.y, 'wanted [X, Y] = ' + JSON.stringify(want) + '; ' + JSON.stringify(final5))

  // 5b. B holds an unsaved edit of a shape when A's change to the same shape arrives: B's own version loses, and Restore brings it back
  const u0 = stored(A, board, rectId)
  await drag(A, rectId, 0, 50)
  const ua = await savedMove(A, board, rectId, u0)
  await waitFor('A to push the move of the rectangle', () => pushed(A, board), 12000)
  const revU = await serverRev(A, board)
  await waitFor('the library to show rev ' + revU, async () => (await library(B)).boards.find((b) => b.id === board)?.rev === revU)
  await drag(B, rectId, 0, -50)
  const ub = await shape(B, rectId)
  const tU = Date.now()
  await B.sync('refresh')
  const msU = Date.now() - tU
  const dbU = stored(B, board, rectId), pageU = await shape(B, rectId)
  const lostToast = await waitToast(B, /^1 shape was changed on another device$/)
  const lines = await B.page.evaluate(() => { const t = document.querySelector('.toast[data-open]'); return { span: t.querySelector('span').getClientRects().length, height: Math.round(t.getBoundingClientRect().height), window: innerWidth } })
  check('the toast is one line in a ' + lines.window + ' px window: the sentence and the button do not wrap', lines.span === 1 && lines.height <= 44, JSON.stringify(lines))
  check("A's change to a shape B had an unsaved edit of gives B the Restore toast", lostToast.button === 'Restore' && dbU.data === ua.data && pageU.y === ua.y && ub.y !== ua.y, 'refresh took ' + msU + ' ms after the drag; B friday.db y ' + dbU.y + ' and page y ' + pageU.y + ' are A\'s ' + ua.y + ', B had moved it to ' + ub.y + '; toast ' + JSON.stringify(lostToast))
  await B.page.click('.toast[data-open] button')
  await waitFor("B's page to show B's version again", async () => (await shape(B, rectId))?.y === ub.y)
  check('Restore closes the toast and B\'s version is saved in B\'s friday.db', (await toast(B)) === null && (await waitFor("B's friday.db to hold B's version", () => stored(B, board, rectId).y === ub.y && stored(B, board, rectId))).y === ub.y, 'y ' + ub.y)
  await waitFor('B to push the restored rectangle', () => pushed(B, board), 12000)
  await converge(A, board)
  const backU = { aPage: (await shape(A, rectId)).y, aDb: stored(A, board, rectId).y, server: (await serverShape(A, board, rectId)).y }
  check("B's restored version reaches A: page, friday.db and server", Object.values(backU).every((y) => y === ub.y), 'wanted y ' + ub.y + '; ' + JSON.stringify(backU))

  // 6. conflict: the same shape moved on both devices while B is offline; the first push wins
  const z0 = stored(A, board, rectId)
  await B.proxy.set('offline')
  await drag(A, rectId, 0, 100)
  const za = await savedMove(A, board, rectId, z0)
  await waitFor("A's push of the rectangle", () => pushed(A, board), 12000)
  await drag(B, rectId, 0, -100)
  const zb = await savedMove(B, board, rectId, z0)
  await waitFor('B to see the network is down', async () => (await B.status()).engine.state === 'offline')
  check('before B comes back each device holds its own version of the rectangle', za.y !== zb.y && stored(B, board, rectId).data === zb.data && stored(A, board, rectId).data === za.data, 'A y ' + za.y + ', B y ' + zb.y + ', start y ' + z0.y)
  const bPushesBefore = B.proxy.pushes().length, conflictsBefore = events(B, board, 'scene.conflict').length
  await B.proxy.set('pass')
  await B.sync('tick')
  await waitFor('B to take the stored rectangle', () => stored(B, board, rectId).data === za.data && pushed(B, board), 12000)
  const lostToast6 = await waitToast(B, /^1 shape was changed on another device$/)
  await themes(B, 'toast-conflict', '.toast[data-open]')
  const answer = JSON.parse(B.proxy.pushes().at(-1).answer)
  check("the first push wins: B's push of the rectangle was refused and A's push stays", B.proxy.pushes().length > bPushesBefore && answer.refused.some((r) => r.id === rectId) && !answer.applied.some((r) => r.id === rectId), 'answer to B: applied ' + JSON.stringify(answer.applied) + ', refused ' + JSON.stringify(answer.refused.map((r) => r.id + '@' + r.rev)))
  const shown6 = { a: await shape(A, rectId), b: await shape(B, rectId) }
  check("both devices show A's position of the rectangle, in the page and in friday.db", shown6.a.y === za.y && shown6.b.y === za.y && stored(A, board, rectId).data === za.data && stored(B, board, rectId).data === za.data, 'A page ' + JSON.stringify(shown6.a) + ', B page ' + JSON.stringify(shown6.b) + ', A wrote y ' + za.y)
  const conflicts = events(B, board, 'scene.conflict')
  const loser = conflicts.at(-1)?.payload.losers.find((l) => l.id === rectId)
  check("B's friday.db has a scene.conflict event (actor sync) whose loser holds B's version of the rectangle", conflicts.length === conflictsBefore + 1 && conflicts.at(-1).actor === 'sync' && !!loser && loser.data === zb.data && Math.round(JSON.parse(loser.data).y) === zb.y, (conflicts.length - conflictsBefore) + ' new event(s); loser y ' + (loser && Math.round(JSON.parse(loser.data).y)) + ', B had y ' + zb.y)
  check('A has no conflict: its push was first', events(A, board, 'scene.conflict').length === 0)
  await shot(A, '06-device-a'); await shot(B, '06-device-b')
  check('B shows the toast "1 shape was changed on another device" with a Restore button', lostToast6.text === '1 shape was changed on another device' && lostToast6.button === 'Restore', JSON.stringify(lostToast6))
  await B.page.click('.toast[data-open] button')
  await waitFor("B's page to show B's version of the rectangle again", async () => (await shape(B, rectId))?.y === zb.y)
  check("Restore puts B's version back on B's page and closes the toast", (await toast(B)) === null, 'B page y ' + (await shape(B, rectId)).y + ', B had y ' + zb.y)
  await waitFor('B to push the restored rectangle', () => pushed(B, board), 12000)
  await B.sync('tick')
  await converge(A, board)
  const back6 = { aPage: (await shape(A, rectId)).y, aDb: stored(A, board, rectId).y, server: (await serverShape(A, board, rectId)).y }
  check("after B ticks and A refreshes, A shows B's version: page, friday.db and server", Object.values(back6).every((y) => y === zb.y), 'wanted y ' + zb.y + '; ' + JSON.stringify(back6))
  await openRow(B, homeB); await openRow(B, board)
  await sleep(800)
  check('reopening the board on B shows no toast again', (await toast(B)) === null, JSON.stringify(await toast(B)))

  // 6b. a conflict on a board that is not open: no toast until the board is opened, then once
  const nConf = events(B, board, 'scene.conflict').length
  const c0 = stored(A, board, ellipseId)
  await B.proxy.set('offline')
  await drag(B, ellipseId, 0, 60)
  await savedMove(B, board, ellipseId, c0)
  await waitFor('B to see the network is down', async () => (await B.status()).engine.state === 'offline')
  await openRow(B, homeB)
  await drag(A, ellipseId, 0, -60)
  const ca = await savedMove(A, board, ellipseId, c0)
  await waitFor("A's push of the ellipse", () => pushed(A, board), 12000)
  await B.proxy.set('pass')
  await B.sync('tick')
  await waitFor('B to take the stored ellipse', () => stored(B, board, ellipseId).data === ca.data && pushed(B, board), 12000)
  await sleep(800)
  check('a conflict on a board B does not have open gives no toast', events(B, board, 'scene.conflict').length === nConf + 1 && (await toast(B)) === null && (await activeId(B)) === homeB, (events(B, board, 'scene.conflict').length - nConf) + ' new conflict event(s), toast ' + JSON.stringify(await toast(B)))
  await openRow(B, board)
  const closedToast = await waitToast(B, /^1 shape was changed on another device$/)
  check("clicking the board's row on B offers the conflict", closedToast.button === 'Restore', JSON.stringify(closedToast))
  await waitFor('the toast to close by itself', async () => (await toast(B)) === null, 9000)
  await openRow(B, homeB); await openRow(B, board)
  await sleep(800)
  check('and it is offered once: opening the board again shows no toast', (await toast(B)) === null, JSON.stringify(await toast(B)))

  // 7. offline: B edits with no network, its status says so, and the edit reaches A once B is back
  await B.proxy.set('offline')
  const offlineAt = Date.now()
  const revOff = await serverRev(A, board)
  const e0 = stored(B, board, ellipseId)
  await drag(B, ellipseId, 90, 0)
  const e1 = await savedMove(B, board, ellipseId, e0)
  const off = await waitFor("B's status to become offline", async () => { const s = await B.status(); return s.engine.state === 'offline' && s })
  await openSettings(B)
  const offRow = await waitFor("B's sync row to say offline", async () => { const r = await statusRow(B); return r?.state === 'offline' && r })
  check('offline: the Settings sync row says "Offline. Trying again at" and a time', /^Offline\. Trying again at \d{1,2}:\d{2}/.test(offRow.line ?? ''), JSON.stringify(offRow))
  const offAcct = await waitFor("B's Settings to say the devices cannot be loaded", () => B.page.evaluate(() => { const l = document.querySelector('.acct-devices-offline .acct-label'); return l && { label: l.textContent, error: document.querySelector('.acct-error')?.textContent ?? null, devices: document.querySelectorAll('.acct-device').length } }))
  check('offline: Settings says "Offline. Can’t load devices" and shows no raw network error', offAcct.label === 'Offline. Can’t load devices' && offAcct.error === null && offAcct.devices === 0 && !(B.mainErrors ?? []).some((l) => l.includes('friday:auth:devices')), JSON.stringify(offAcct) + ' ' + (B.mainErrors ?? []).filter((l) => l.includes('auth')).join(' | ').slice(0, 200))
  await themes(B, 'status-offline', '.acct')
  await closeSettings(B)
  check('offline: B\'s status is offline with a retryAt in the future', typeof off.engine.retryAt === 'number' && off.engine.retryAt > offlineAt, JSON.stringify(off.engine) + ', ' + (off.engine.retryAt - Date.now()) + ' ms from now')
  check("while B is offline its edit is not on the server or on A", (await serverRev(A, board)) === revOff && stored(A, board, ellipseId).data !== e1.data, 'server rev ' + revOff + ' before and ' + (await serverRev(A, board)) + ' after; A x ' + stored(A, board, ellipseId).x + ', B x ' + e1.x)
  await B.proxy.set('pass')
  await B.sync('tick')
  await waitFor("B's edit to reach the server", () => pushed(B, board), 12000)
  await converge(A, board)
  const a7 = await waitFor("A's page to show the edit", async () => { const s = await shape(A, ellipseId); return s && s.x === e1.x && s })
  check("back online, B's edit reaches A: in the page and in friday.db", a7.x === e1.x && stored(A, board, ellipseId).data === e1.data && (await B.status()).engine.state === 'idle', 'A page ' + JSON.stringify(a7) + ', B status ' + JSON.stringify((await B.status()).engine))

  // 8. the Worker applies a push whose answer B never hears; B quits and sends the same command again
  const r0 = await serverRev(A, board)
  await B.proxy.set('lose-answer')
  const v0 = stored(B, board, diamondId)
  await drag(B, diamondId, -60, 0)
  const v1 = await savedMove(B, board, diamondId, v0)
  const first = await waitFor("a push of B's to be answered and dropped", () => B.proxy.pushes().find((e) => e.dropped && e.body.includes(diamondId)))
  const commandId = JSON.parse(first.body).commandId
  const r1 = await serverRev(A, board)
  const pendingId = JSON.parse(syncRow(B, board).pending).commandId
  check("the Worker applied B's push but B never heard: server rev moved by one, B keeps the push as pending", r1 === r0 + 1 && pendingId === commandId && !pushed(B, board), 'server rev ' + r0 + ' -> ' + r1 + ', command ' + commandId + ', pending ' + pendingId)
  await quit(B)
  const dropped = B.proxy.pushes().filter((e) => e.dropped)
  await B.proxy.set('pass')
  await launch(B)
  await waitFor("B to settle after the restart", () => pushed(B, board), 15000)
  await sleep(1500)
  const lastConflict = events(B, board, 'scene.conflict').at(-1).seq
  check('after a restart B does not offer the conflicts again', (await toast(B)) === null && conflictsSeen(B, board) >= lastConflict, 'toast ' + JSON.stringify(await toast(B)) + ', conflicts_seen ' + conflictsSeen(B, board) + ', newest conflict event ' + lastConflict)
  const resent = B.proxy.pushes().filter((e) => !e.dropped && e.body === first.body)
  const r2 = await serverRev(A, board)
  check('B sent the same command again after the restart, with the same body', resent.length >= 1 && dropped.every((e) => e.body === first.body), dropped.length + ' dropped answer(s), then ' + resent.length + ' resend(s) of command ' + commandId)
  check('the server rev moved once, not twice, and the second answer is the first answer from the receipt', r2 === r1 && resent.length >= 1 && same(JSON.parse(resent[0].answer), JSON.parse(first.answer)), 'rev ' + r0 + ' -> ' + r2 + '; first answer ' + first.answer + '; second answer ' + resent[0]?.answer)
  await converge(A, board)
  const table = (d) => rows(d, board).map((r) => [r.id, r.z, r.deleted, r.data])
  check('A and B agree: the same elements, order and data in friday.db, and the diamond where B put it', same(table(A), table(B)) && stored(A, board, diamondId).data === v1.data, table(A).length + ' rows each')
  const shown8 = { a: await shape(A, diamondId), b: await shape(B, diamondId) }
  check('and in both pages', shown8.a.x === v1.x && shown8.b.x === v1.x, JSON.stringify(shown8))
  await shot(A, '08-device-a'); await shot(B, '08-device-b')

  // 9. rename and trash, as B's sidebar shows them
  const board2 = await newBoard(A)
  await waitFor('the second board in the library', async () => (await library(A)).boards.some((b) => b.id === board2), 12000)
  await B.sync('refresh')
  const listed2 = await waitFor("the second board in B's sidebar", () => rowText(B, board2), 10000)
  check("a board made on A shows in B's sidebar", boardIds(B).includes(board2) && listed2.includes(boardRow(A, board2).title), JSON.stringify(listed2))
  await openRow(B, board2)
  await A.page.locator('.board-row[data-id="' + board + '"]').click()
  await A.page.waitForFunction((b) => window.__fridayBoards.activeId() === b, board)
  await A.page.locator('.board-row[data-id="' + board + '"] .board-title').dblclick()
  await A.page.fill('input.board-rename', 'Renamed on A')
  await A.page.keyboard.press('Enter')
  await waitFor('A to save the new title', () => boardRow(A, board).title === 'Renamed on A')
  await waitFor('the server to hold the new title', async () => (await serverRecords(A, board)).records.some((r) => r.kind === 'board' && r.id === 'title' && r.data === '"Renamed on A"'), 12000)
  await converge(B, board)
  const renamedRow = await waitFor("the new title in B's sidebar", async () => { const r = await rowText(B, board); return r?.includes('Renamed on A') && r })
  check("A renames the board: B's sidebar row and friday.db have the new title", boardRow(B, board).title === 'Renamed on A' && events(B, board, 'board.renamed').at(-1)?.actor === 'sync', JSON.stringify(renamedRow))
  await A.page.locator('.board-row[data-id="' + board2 + '"]').click({ button: 'right' })
  await A.page.locator('[role=menu] button, [role=menuitem]').filter({ hasText: /^Delete/ }).first().click()
  await waitFor('A to trash the second board', () => boardRow(A, board2).deleted_at !== null)
  await waitFor('the server to hold the trash', async () => (await serverRecords(A, board2)).records.some((r) => r.kind === 'board' && r.id === 'trash' && r.data !== 'null'), 12000)
  await converge(B, board2)
  check("A trashes the board B has open: B's friday.db has deleted_at set", boardRow(B, board2).deleted_at !== null && boardRow(B, board2).deleted_at === boardRow(A, board2).deleted_at, 'A ' + boardRow(A, board2).deleted_at + ', B ' + boardRow(B, board2).deleted_at)
  const trashToast = await waitToast(B, /moved to the trash on another device/)
  await waitFor('B to leave the trashed board', async () => (await activeId(B)) !== board2)
  const trashCount = await waitFor("the trash count in B's sidebar", () => B.page.evaluate(() => document.querySelector('.sb-trash .sb-count')?.textContent))
  check('B leaves the board, its sidebar counts 1 in the trash, and a toast says so', trashCount === '1' && trashToast.text === '“' + boardRow(A, board2).title + '” was moved to the trash on another device', 'active ' + (await activeId(B)) + ', trash count ' + trashCount + ', toast ' + JSON.stringify(trashToast.text))

  // 10. another account: a third profile sees none of the first account's boards, and cannot upload into it
  const lib1 = await library(A)
  C = await device('C'); devices.push(C)
  const whoC = await signIn(C, emailTwo)
  await waitFor('C to be idle', async () => (await C.status()).engine.state === 'idle')
  const lib2 = await waitFor("the second account's library to list C's boards", async () => { const l = await library(C); return l.boards.length > 0 && l }, 15000)
  const firstIds = new Set(lib1.boards.map((b) => b.id))
  const onC = boardIds(C)
  check('the second account sees none of the first account\'s boards', whoC === emailTwo && lib2.userId !== lib1.userId && lib1.boards.length >= 4 && onC.every((id) => !firstIds.has(id)) && lib2.boards.every((b) => !firstIds.has(b.id)) && onC.length > 0, 'C holds ' + onC.length + ' board(s), its library lists ' + lib2.boards.length + '; the first account has ' + lib1.boards.length + ' boards; no id in common')
  check("the first account's library is unchanged", same(await library(A), lib1), lib1.boards.length + ' boards, same ids, revs and titles')
  await signOut(C)
  const boardC = await newBoard(C)
  await C.page.mouse.click((await C.page.evaluate(() => window.innerWidth)) - 100, 300)
  await draw(C, 'r', [await C.page.evaluate(() => window.innerWidth - 420), 560], [await C.page.evaluate(() => window.innerWidth - 340), 630])
  await waitFor('C to write the shape', () => dirtyCount(C) > 0, 8000)
  const pushesBefore = C.proxy.pushes().length, requestsBefore = C.proxy.log.length
  const whoC2 = await signIn(C, emailOne)
  const blocked = await waitFor("C's engine to be blocked", async () => { const s = await C.status(); return s.engine.state === 'blocked' && s })
  await sleep(4000)
  const afterC = C.proxy.log.slice(requestsBefore).filter((e) => e.path.startsWith('/v1/'))
  check("signed in as the first account on a profile that belongs to the second: C's status is blocked, other-account", whoC2 === emailOne && blocked.engine.reason === 'other-account', JSON.stringify(blocked.engine) + ', bound to ' + setting(C, 'account:user_id'))
  await openSettings(C)
  const blockedRow = await waitFor("C's sync row to say blocked", async () => { const r = await statusRow(C); return r?.state === 'blocked' && r })
  check('blocked: the Settings sync row says the library belongs to another account', /another account/.test(blockedRow.line ?? ''), JSON.stringify(blockedRow))
  await themes(C, 'status-blocked', '.acct')
  await closeSettings(C)
  check('the Worker saw no push from C, though C has changes to send', C.proxy.pushes().length === pushesBefore && !workerV1().some((l) => l.includes(boardC)) && dirtyCount(C) > 0 && afterC.length >= 1 && afterC.every((e) => e.path === '/v1/library'), dirtyCount(C) + ' dirty shape(s) on C; /v1/ requests since sign-in: ' + afterC.map((e) => e.method + ' ' + e.path + ' ' + e.status).join())
  check("and the first account's library is still unchanged", same(await library(A), lib1) && !(await library(A)).boards.some((b) => b.id === boardC))

  check('no page errors in any app or in the sign-in pages', errors.length === 0, errors.join(' | '))
} catch (err) {
  check('the run finished', false, String(err?.stack ?? err))
  console.log(workerLog.split('\n').filter((l) => !l.includes('dev email')).slice(-15).join('\n'))
  for (const d of devices) await shot(d, 'failure-' + d.name).catch(() => {})
  for (const d of devices) console.log(d.name + ' proxy tail', JSON.stringify(d.proxy.log.slice(-6).map((e) => [e.method, e.path, e.status, e.dropped])))
} finally {
  await browser.close().catch(() => {})
  for (const d of devices) await quit(d).catch(() => {})
  for (const d of devices) await d.proxy.close().catch(() => {})
  stopWorker()
  await sleep(1500)
  const left = started_pids.filter(alive)
  check('every process this script started is gone', left.length === 0 && descendants(process.pid).length === 0, 'pids ' + started_pids.join() + ', still running ' + (left.join() || 'none') + '; children of this script: ' + (descendants(process.pid).map((p) => p.pid + ' ' + p.cmd.slice(0, 60)).join(' | ') || 'none'))
  await rm(root, { recursive: true, force: true })
}
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed in ' + Math.round((Date.now() - started) / 1000) + ' s. Screenshots: ' + out)
process.exit(failed.length ? 1 : 0)

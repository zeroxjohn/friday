// The browser pages of friday's two links, end to end (docs/share-v2.md sections 1 to 4): the real Worker (wrangler
// dev) and a real, headless Chrome. Sam has no account and was invited: the /b/ page shows a sign-in card that names
// nothing of the board, the email code makes the account, the join call puts Sam on the board, and the board draws, on
// the same link. John adds a shape and Sam's page shows it with the live socket down. Zoe, not invited, sees the
// no-access card; with a key that was reset, the reset card. An offline link (/s/) shows its card, then its preview.
// The join route and the /v1/s/ card are faked here while their units (1 and 2) answer 501; the fake steps aside as
// soon as the real route answers. The Worker runs as ENVIRONMENT test, so four people signing in from one address are
// not rate-limited. It needs wrangler, so it is not in the e2e list in package.json (like share-e2e.mjs).
// node test/preview-e2e.mjs <shots-dir>
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || '/tmp/friday-preview-e2e'
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const LIVE_POLL_MS = 3000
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
const root = await mkdtemp(join(tmpdir(), 'friday-preview-e2e-'))
const api = join(import.meta.dirname, '../../api')
const freePort = () => new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

// ---------- the Worker, on its own port and its own local D1 and R2 (wrangler dev builds the viewer first) ----------
const port = await freePort()
const BASE = 'http://localhost:' + port
const persist = join(root, 'wrangler')
const wrangler = (args) => new Promise((resolve, reject) => {
  const p = spawn('npx', ['wrangler', ...args], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  p.stdout.on('data', (d) => (text += d)); p.stderr.on('data', (d) => (text += d))
  p.on('exit', (code) => (code === 0 ? resolve(text) : reject(new Error(text))))
})
const sql = (command) => wrangler(['d1', 'execute', 'DB', '--local', '--env', 'dev', '--persist-to', persist, '--json', '--command', command]).then((t) => JSON.parse(t.slice(t.search(/^\[/m)))[0].results)
const q = (s) => "'" + String(s).replaceAll("'", "''") + "'"
await wrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--env', 'dev', '--persist-to', persist])
let workerLog = ''
const worker = spawn('npx', ['wrangler', 'dev', '--env', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', persist, '--var', 'BASE_URL:' + BASE, '--var', 'ENVIRONMENT:test', '--var', 'R2_S3_ENDPOINT:' + BASE + '/__r2', '--show-interactive-dev-session=false'], { cwd: api, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
worker.stdout.on('data', (d) => (workerLog += d)); worker.stderr.on('data', (d) => (workerLog += d))
const stopWorker = () => { try { process.kill(-worker.pid, 'SIGTERM') } catch { /* gone */ } }
process.on('exit', stopWorker)
await waitFor('wrangler dev', () => workerLog.includes('Ready on'), 90000)
const otpFor = (email) => waitFor('the sign-in code for ' + email, () => [...workerLog.matchAll(/to=(\S+) subject=(\d{6}) is your friday code/g)].filter((x) => x[1] === email).pop()?.[2], 6000)

// ---------- John, signed in as the app is: an email code, then a desktop token ----------
const post = (path, body, headers = {}) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, ...headers }, body: JSON.stringify(body) })
const b64 = (b) => b.toString('base64url')
async function appSignIn(email) {
  await post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const r = await post('/api/auth/sign-in/email-otp', { email, otp: await otpFor(email) })
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const verifier = b64(randomBytes(32)), state = b64(randomBytes(16)), deviceId = crypto.randomUUID()
  const a = await (await post('/api/desktop/authorize', { challenge: b64(createHash('sha256').update(verifier).digest()), state, deviceId, redirectUri: 'friday://auth' }, { cookie })).json()
  const code = new URL(a.location).searchParams.get('code')
  const t = await (await post('/api/desktop/token', { code, verifier, deviceId, deviceName: 'e2e', platform: 'darwin' })).json()
  return { token: t.accessToken, userId: t.user.id }
}
const john = await appSignIn('john-' + Date.now() + '@example.com')
await sql('update "user" set name = ' + q('John Nguyen') + ' where id = ' + q(john.userId))
const headers = { authorization: 'Bearer ' + john.token, 'x-friday-protocol': '1', 'content-type': 'application/json' }
const push = async (boardId, ops) => {
  const r = await fetch(BASE + '/v1/boards/' + boardId + '/push', { method: 'POST', headers, body: JSON.stringify({ commandId: crypto.randomUUID(), ops }) })
  if (!r.ok) throw new Error('push ' + r.status + ' ' + (await r.text()))
}
const style = { angle: 0, version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 0, opacity: 100, rounded: true, groupIds: [], locked: false }
let z = 0
const el = (e) => ({ kind: 'el', id: e.id, base: 0, deleted: false, data: '{"z":"a' + String(++z).padStart(3, '0') + 'V","el":' + JSON.stringify({ seed: z, ...style, ...e }) + '}' })
const box = (id, x, y, label, extra = {}) => [
  el({ id, type: 'rectangle', x, y, width: 220, height: 96, ...extra }),
  el({ id: id + '-t', type: 'text', x: x + 10, y: y + 36, width: 200, height: 25, text: label, fontSize: 20, fontFamily: 'normal', textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25, containerId: id }),
]
/** A fractional index never ends in 0, so each z key ends in V. */
const arrow = (id, x, y, dx, dy = 0) => el({ id, type: 'arrow', x, y, width: Math.abs(dx), height: Math.abs(dy), points: [[0, 0], [dx, dy]], startArrowhead: null, endArrowhead: 'arrow' })
const boardId = (Date.now().toString(36) + randomBytes(5).toString('hex').slice(0, 8)).slice(0, 17)
const TITLE = 'friday architecture'
await push(boardId, [
  { kind: 'board', id: 'title', base: 0, deleted: false, data: JSON.stringify(TITLE) },
  ...box('app', 0, 0, 'friday app'), arrow('a1', 230, 48, 140), ...box('worker', 380, 0, 'friday-api Worker', { backgroundColor: '#e7efff' }),
  arrow('a2', 490, 106, 0, 84), ...box('do', 380, 200, 'Board Durable Object'),
])

// the share: Sam is invited (no account yet), the switch is on with a join key
const SAM = 'sam-' + Date.now() + '@example.com', ZOE = 'zoe-' + Date.now() + '@example.com'
const KEY = b64(randomBytes(16)).replace(/[-_]/g, 'x').slice(0, 22)
await sql('insert into board_share (board_id, owner_id, created_at, join_by_link, join_key) values (' + [q(boardId), q(john.userId), 1, 0, q(KEY)].join(', ') + ')')
await sql('insert into board_member (board_id, email, user_id, invited_at) values (' + [q(boardId), q(SAM), 'null', 1].join(', ') + ')')

// an offline link, made with the 0.20.0 route while unit 2's is not built
const snap = await (await fetch(BASE + '/v1/snapshots', { method: 'POST', headers, body: JSON.stringify({ boardId }) })).json()

// ---------- Chrome ----------
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const fakes = { join: 0, card: 0 }
const pages = []
async function person({ socket = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
  // socket down: the board's live socket is refused, so the page falls back to its poll
  if (!socket) await context.routeWebSocket(/\/v1\/boards\/[^/]+\/live$/, (ws) => ws.close({ code: 1011 }))
  // the join route (unit 1) until it is built: an open invite of the caller's email, or the board's key while the switch is on
  await context.route('**/v1/b/*/join', async (route) => {
    const real = await route.fetch()
    if (real.status() !== 501) return route.fulfill({ response: real })
    fakes.join++
    const me = await (await fetch(BASE + '/api/auth/get-session', { headers: { cookie: (await route.request().allHeaders()).cookie ?? '' } })).json()
    const key = JSON.parse(route.request().postData() || '{}').key
    const [share] = await sql('select join_by_link as on_, join_key as k from board_share where board_id = ' + q(boardId))
    const invited = (await sql('select 1 from board_member where board_id = ' + q(boardId) + ' and email = ' + q(me?.user?.email ?? ''))).length > 0
    if (invited) await sql('update board_member set user_id = ' + q(me.user.id) + ', joined_at = 2 where board_id = ' + q(boardId) + ' and email = ' + q(me.user.email))
    else if (share?.on_ && key === share.k) await sql('insert into board_member (board_id, email, user_id, invited_at, joined_at) values (' + [q(boardId), q(me.user.email), q(me.user.id), 1, 2].join(', ') + ')')
    else return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"not-found","message":"not found"}}' })
    return route.fulfill({ status: 204 })
  })
  // the offline link's card (unit 2) until it is built
  await context.route('**/v1/s/*/card', async (route) => {
    const real = await route.fetch()
    if (real.ok()) return route.fulfill({ response: real })
    fakes.card++
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ title: TITLE, ownerName: 'John Nguyen' }) })
  })
  const page = await context.newPage()
  pages.push(page)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const net = []
  page.on('response', async (r) => { if (new URL(r.url()).host === new URL(BASE).host) net.push({ url: r.url(), status: r.status(), body: r.status() === 200 && !r.url().includes('/viewer/') ? await r.text().catch(() => '') : '' }) })
  return { context, page, errors, net }
}
const shot = async (page, name) => {
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(out, name + '-' + scheme + '.png') })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}
/** A full load, so a link that differs only in its fragment opens as a new page. */
const open = async (page, url) => { await page.goto('about:blank'); await page.goto(url) }
const heading = (page) => page.locator('.vw-card h1').textContent()
async function signIn(page, email) {
  await page.fill('#email', email)
  await page.click('#email-form button[type=submit]')
  await page.waitForSelector('#code')
  await page.fill('#code', await otpFor(email))
  await page.click('#code-form button[type=submit]')
}
/** Some pixel of the canvas is not the page background: the board drew. */
const drew = (page) => page.evaluate(() => {
  const c = document.querySelector('.vw-canvas')
  if (!c || !c.width) return false
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  for (let i = 0; i < d.length; i += 4 * 97) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return true
  return false
})

try {
  // ---------- 1. Sam, invited, no account: the /b/ sign-in card, then the board on the same link ----------
  const sam = await person({ socket: false })
  const link = BASE + '/b/' + boardId
  await sam.page.goto(link)
  await sam.page.waitForSelector('#email')
  check('/b/ signed out: the sign-in card', (await heading(sam.page)) === 'Sign in to open this board')
  const leak = sam.net.filter((n) => n.body.includes('friday-api Worker') || n.body.includes(TITLE) || /\/v1\/b\//.test(n.url) && n.status === 200)
  check('/b/ signed out: nothing of the board in the network log', leak.length === 0 && !(await sam.page.content()).includes(TITLE), JSON.stringify(leak.map((n) => n.url)))
  check('/b/ the page title says nothing of the board', (await sam.page.title()) === 'friday')
  await shot(sam.page, '1-b-sign-in')
  await signIn(sam.page, SAM)
  await sam.page.waitForSelector('.vw-canvas')
  await waitFor('the board to draw', () => drew(sam.page))
  check('/b/ after sign-in: the board draws', true)
  check('/b/ after sign-in: back on the link it came from', sam.page.url() === link, sam.page.url())
  check('/b/ the title and the owner', (await sam.page.locator('.vw-title').textContent()) === TITLE && (await sam.page.locator('.vw-meta').textContent()) === 'John Nguyen')
  check('/b/ the people: John and Sam', (await sam.page.locator('.vw-avatar').count()) === 2)
  const hrefs = await sam.page.locator('.vw-btn').evaluateAll((as) => as.map((a) => [a.textContent.trim(), a.getAttribute('href')]))
  check('/b/ Get friday and Open in friday', JSON.stringify(hrefs) === JSON.stringify([['Get friday', 'https://github.com/zeroxjohn/friday-releases/releases/latest'], ['Open in friday', 'friday://board/' + boardId]]), JSON.stringify(hrefs))
  check('/b/ the preview chip', (await sam.page.locator('.vw-viewonly').textContent()).trim() === 'Preview · open it in friday to edit it and to read the agent chat')
  await shot(sam.page, '2-b-preview')

  // ---------- 2. John adds a shape; Sam's page shows it with the socket down (unit 6 answers 501) ----------
  const t0 = Date.now()
  const seen = sam.page.waitForResponse(async (r) => r.url().includes('/v1/b/' + boardId + '?rev=') && r.status() === 200 && (await r.text()).includes('"id\\":\\"queue'), { timeout: 10000 }).then(() => true, () => false)
  await push(boardId, [...box('queue', 0, 200, 'Queue', { backgroundColor: '#fff4d6' }), arrow('a3', 230, 248, 140)])
  const arrived = await seen
  const ms = Date.now() - t0
  const unchanged = sam.net.filter((n) => n.url.includes('?rev=') && n.status === 204).length
  check('/b/ a shape another client adds shows within 10 s, socket down', arrived && ms < 10000, ms + ' ms; ' + unchanged + ' polls answered 204 before it')
  await sam.page.waitForTimeout(400)
  await sam.page.screenshot({ path: join(out, '3-b-live-after-push.png') })
  check('/b/ no page errors', sam.errors.length === 0, sam.errors.join(' | '))

  // ---------- 3. Zoe, not invited: no access; with a key that was reset: the reset card ----------
  const zoe = await person()
  await open(zoe.page, link)
  await signIn(zoe.page, ZOE)
  await zoe.page.waitForSelector('#switch')
  const zoeCard = await zoe.page.locator('.vw-card').textContent()
  check('/b/ Zoe, not invited: "You don\'t have access", her email, Use another account', (await heading(zoe.page)) === "You don't have access" && zoeCard.includes(ZOE) && (await zoe.page.locator('#switch').textContent()) === 'Use another account')
  check('/b/ the no-access card does not say the board exists', !zoeCard.includes(TITLE) && !zoeCard.includes('John'))
  await shot(zoe.page, '4-b-no-access')
  await sql('update board_share set join_by_link = 1 where board_id = ' + q(boardId))
  await open(zoe.page, link + '#k=' + 'x'.repeat(22))
  await zoe.page.waitForSelector('#switch')
  check('/b/ an old key: "This link was reset or is invalid"', (await heading(zoe.page)) === 'This link was reset or is invalid')
  await shot(zoe.page, '5-b-reset')
  await open(zoe.page, link + '#k=' + KEY)
  await zoe.page.waitForSelector('.vw-canvas')
  check('/b/ the current key while the switch is on: Zoe joins and sees the board', await waitFor('the board to draw', () => drew(zoe.page)) && zoe.page.url() === link + '#k=' + KEY)

  // the live socket (unit 6): Zoe's page has it up, so a push shows at once and her avatar has the ring
  await waitFor('the ring on Zoe, in the bell\'s presence', () => zoe.page.locator('.vw-avatar[data-here]').count(), 10000).catch(() => 0)
  check('/b/ socket up: a ring on the people with the board open', (await zoe.page.locator('.vw-avatar[data-here]').count()) >= 1)
  const t1 = Date.now()
  const rang = zoe.page.waitForResponse(async (r) => r.url().includes('/v1/b/' + boardId + '?rev=') && r.status() === 200 && (await r.text()).includes('"id\\":\\"cache'), { timeout: 10000 }).then(() => true, () => false)
  await push(boardId, [...box('cache', 0, 400, 'Cache')])
  const bellMs = Date.now() - t1
  check('/b/ socket up: a push shows in under 3 s, before any poll', (await rang) && Date.now() - t1 < LIVE_POLL_MS, (Date.now() - t1) + ' ms (push answered after ' + bellMs + ' ms)')
  await shot(zoe.page, '2b-b-preview-live')
  await open(zoe.page, link + '#k=' + 'x'.repeat(22))
  await zoe.page.waitForSelector('.vw-canvas')
  check('/b/ a member with an old key still gets in (reset keeps members)', true)
  // Use another account signs out and shows the email card on the same link
  await sql('delete from board_member where board_id = ' + q(boardId) + ' and email = ' + q(ZOE))
  await sql('update board_share set join_by_link = 0 where board_id = ' + q(boardId))
  await open(zoe.page, link)
  await zoe.page.waitForSelector('#switch')
  await zoe.page.click('#switch')
  await zoe.page.waitForSelector('#email')
  check('/b/ Use another account: signed out, the sign-in card, same link', zoe.page.url() === link && !(await (await fetch(BASE + '/api/auth/get-session', { headers: { cookie: (await zoe.context.cookies()).map((c) => c.name + '=' + c.value).join('; ') } })).json()))
  check('/b/ Zoe: no page errors', zoe.errors.length === 0, zoe.errors.join(' | '))

  // ---------- 4. An offline link: the card with the title and the owner, then the preview ----------
  const leo = await person()
  const slink = BASE + '/s/' + snap.id
  await leo.page.goto(slink)
  await leo.page.waitForSelector('#to-email')
  check('/s/ signed out: "John Nguyen sent you a copy of friday architecture"', (await heading(leo.page)) === 'John Nguyen sent you a copy of ' + TITLE)
  check('/s/ signed out: no shapes in the network log', !leo.net.some((n) => n.body.includes('friday-api Worker')), JSON.stringify(leo.net.map((n) => n.url)))
  check('/s/ Open in friday', (await leo.page.locator('a.btn').getAttribute('href')) === 'friday://import?snapshot=' + snap.id)
  await shot(leo.page, '6-s-sign-in')
  await leo.page.click('#to-email')
  await signIn(leo.page, 'leo-' + Date.now() + '@example.com')
  await leo.page.waitForSelector('.vw-canvas')
  await waitFor('the copy to draw', () => drew(leo.page))
  check('/s/ after sign-in: the preview draws, on the same link', leo.page.url() === slink)
  check('/s/ no "Frozen", and Open in friday', !(await leo.page.content()).includes('Frozen') && (await leo.page.locator('.vw-btn[data-primary]').getAttribute('href')) === 'friday://import?snapshot=' + snap.id)
  await shot(leo.page, '7-s-preview')
  check('/s/ no page errors', leo.errors.length === 0, leo.errors.join(' | '))
  console.log('fakes used: join ' + fakes.join + ', card ' + fakes.card)
} catch (err) {
  check('the run', false, String(err?.stack ?? err))
  for (const [i, page] of pages.entries()) await page.screenshot({ path: join(out, 'failed-' + i + '.png') }).catch(() => {})
} finally {
  await browser.close()
  stopWorker()
}
const failed = results.filter((r) => !r.ok)
console.log((results.length - failed.length) + '/' + results.length + ' passed; shots in ' + out)
process.exit(failed.length ? 1 : 0)

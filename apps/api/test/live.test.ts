import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { BoardId, encodeElement, LIVE, LIVE_CLOSE, LiveBell, liveProtocols, PROTOCOL, PROTOCOL_HEADER, ZKey } from '@friday/sync'
import type { Op } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boardStub } from '../src/share/access'
import { BASE, bearer, browserSignIn, call, desktopSignIn } from './sign-in'

// The live doorbell (docs/share-v2.md section 4): two sockets on one board, a push rings both, presence follows who
// has a socket, and every refusal is a close code.

const opened: WebSocket[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const ws of opened.splice(0)) if (ws.readyState === WebSocket.OPEN) ws.close(1000)
})

const PROTO = { [PROTOCOL_HEADER]: String(PROTOCOL) }
const newBoardId = () => BoardId.parse(Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36))
/** Presence lists who came first first; two who came in the same millisecond may come in either order. */
const people = (...ids: string[]) => [...ids].sort()
const hello = JSON.stringify({ type: 'hello', protocol: PROTOCOL })

async function account(name: string) {
  const email = `${name}-${crypto.randomUUID()}@example.com`
  const cookie = await browserSignIn(email)
  const { accessToken, user } = await desktopSignIn(cookie)
  return { userId: user.id, email, cookie, token: accessToken }
}
async function accounts(...names: string[]) {
  const made = []
  for (const name of names) made.push(await account(name))
  return made
}
type Account = Awaited<ReturnType<typeof account>>

const share = (boardId: string, ownerId: string) => env.DB.prepare('insert into board_share (board_id, owner_id, created_at) values (?, ?, 1)').bind(boardId, ownerId).run()
const member = (boardId: string, a: Account) =>
  env.DB.prepare('insert into board_member (board_id, email, user_id, invited_at, joined_at) values (?, ?, ?, 1, 2)').bind(boardId, a.email, a.userId).run()
const push = (a: Account, board: string, id = crypto.randomUUID()) => call(`/v1/boards/${board}/push`, {
  method: 'POST',
  headers: { ...bearer(a.token), ...PROTO, 'content-type': 'application/json' },
  body: JSON.stringify({ commandId: crypto.randomUUID(), ops: [{ kind: 'el', id, base: 0, deleted: false, data: encodeElement({ z: ZKey.parse('a1'), el: JSON.stringify({ id, type: 'rectangle' }) }) } as Op] }),
})

/** A socket to a board's live address, as the app opens it (a token) or as a page does (headers with a cookie). */
async function open(board: string, protocols: string[], headers: Record<string, string> = {}) {
  const res = await call(`/v1/boards/${board}/live`, { headers: { upgrade: 'websocket', 'sec-websocket-protocol': protocols.join(', '), ...headers } })
  expect(res.status).toBe(101)
  expect(res.headers.get('sec-websocket-protocol')).toBe(LIVE.subprotocol)
  const ws = res.webSocket!
  opened.push(ws)
  const frames: string[] = []
  let code: number | null = null
  ws.addEventListener('message', (e) => { frames.push(typeof e.data === 'string' ? e.data : '<binary>') })
  ws.addEventListener('close', (e) => { code = e.code })
  ws.accept()
  const bells = () => frames.filter((f) => f.startsWith('{')).map((f) => LiveBell.parse(JSON.parse(f)))
  return {
    ws, frames, bells,
    code: () => code,
    /** Waits for the next bell after the ones seen so far. */
    bell: async (seen = bells().length) => {
      await vi.waitFor(() => expect(bells().length).toBeGreaterThan(seen))
      return bells()[seen]
    },
    closed: async () => {
      await vi.waitFor(() => expect(code).not.toBeNull())
      return code
    },
  }
}
const app = (board: string, a: Account) => open(board, liveProtocols(a.token))
const socketsOn = (owner: Account, board: string) =>
  runInDurableObject(boardStub(env, { ownerId: owner.userId, role: 'owner' }, BoardId.parse(board)), (_, state) => state.getWebSockets().length)

/** A board of John's with one record, shared with Maya. */
async function sharedBoard() {
  const [john, maya] = await accounts('john', 'maya')
  const b = newBoardId()
  expect((await push(john, b)).status).toBe(200)
  await share(b, john.userId)
  await member(b, maya)
  return { john, maya, b }
}

describe('the live socket', () => {
  it('a push by one is a bell for both, and presence follows who has a socket', async () => {
    const { john, maya, b } = await sharedBoard()
    const j = await app(b, john)
    j.ws.send(hello)
    expect(await j.bell()).toMatchObject({ type: 'bell', rev: 1, presence: [john.userId] })
    const m = await app(b, maya)
    expect(people(...(await j.bell(1)).presence), 'john hears maya come').toEqual(people(john.userId, maya.userId))
    m.ws.send(hello)
    const first = await m.bell()
    expect(first.rev).toBe(1)
    expect(people(...first.presence)).toEqual(people(john.userId, maya.userId))

    const [js, ms] = [j.bells().length, m.bells().length]
    expect((await push(john, b)).status).toBe(200)
    for (const bell of [await j.bell(js), await m.bell(ms)]) {
      expect({ ...bell, presence: people(...bell.presence) }).toEqual({ type: 'bell', epoch: first.epoch, rev: 2, presence: people(john.userId, maya.userId) })
    }

    const seen = j.bells().length
    m.ws.close(1000)
    expect((await j.bell(seen)).presence, 'john hears maya go').toEqual([john.userId])
  })

  it('names each account once, and a second socket of one person is not a new person', async () => {
    const { john, maya, b } = await sharedBoard()
    const j = await app(b, john)
    const m1 = await app(b, maya)
    await j.bell(0)
    await app(b, maya)
    m1.ws.send(hello)
    expect(people(...(await m1.bell()).presence)).toEqual(people(john.userId, maya.userId))
    m1.ws.close(1000)
    await m1.closed()
    j.ws.send(hello)
    expect(people(...(await j.bell(1)).presence), 'maya still has a socket').toEqual(people(john.userId, maya.userId))
    expect(j.bells().length, 'no bell for her second socket, nor for closing one of two').toBe(2)
  })

  it('a stranger is closed with 4403 and a bad token with 4401, and neither reaches the board', async () => {
    const { john, b } = await sharedBoard()
    const zoe = await account('zoe')
    expect(await (await app(b, zoe)).closed()).toBe(LIVE_CLOSE.removed)
    expect(await (await open(b, liveProtocols('nope'))).closed()).toBe(LIVE_CLOSE.unauthorized)
    expect(await (await open(b, [LIVE.subprotocol])).closed(), 'nothing signs it in').toBe(LIVE_CLOSE.unauthorized)
    expect(await socketsOn(john, b)).toBe(0)
  })

  it('a page signs in with its cookie from friday\'s own origin only', async () => {
    const { maya, b } = await sharedBoard()
    expect(await (await open(b, [LIVE.subprotocol], { cookie: maya.cookie, origin: 'https://other.example' })).closed()).toBe(LIVE_CLOSE.unauthorized)
    expect(await (await open(b, [LIVE.subprotocol], { cookie: maya.cookie })).closed(), 'no origin').toBe(LIVE_CLOSE.unauthorized)
    const page = await open(b, [LIVE.subprotocol], { cookie: maya.cookie, origin: new URL(BASE).origin })
    page.ws.send(hello)
    expect((await page.bell()).presence).toEqual([maya.userId])
  })

  it('takes only a WebSocket upgrade that offers friday.live.v1', async () => {
    const { john, b } = await sharedBoard()
    expect((await call(`/v1/boards/${b}/live`, { headers: bearer(john.token) })).status).toBe(426)
    expect((await call(`/v1/boards/${b}/live`, { headers: { upgrade: 'websocket', 'sec-websocket-protocol': 'bearer.' + john.token } })).status).toBe(400)
  })

  it('a hello of another protocol is 4426; a binary or unknown frame is 4400; ping gets pong', async () => {
    const { john, b } = await sharedBoard()
    const old = await app(b, john)
    old.ws.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL + 1 }))
    expect(await old.closed()).toBe(LIVE_CLOSE.upgradeRequired)
    const binary = await app(b, john)
    binary.ws.send(new Uint8Array([1, 2, 3]))
    expect(await binary.closed()).toBe(LIVE_CLOSE.badMessage)
    for (const frame of ['{"type":"pull"}', 'not json', 'null']) {
      const s = await app(b, john)
      s.ws.send(frame)
      expect(await s.closed(), frame).toBe(LIVE_CLOSE.badMessage)
    }
    const s = await app(b, john)
    s.ws.send(LIVE.keepAlive.send)
    await vi.waitFor(() => expect(s.frames).toContain(LIVE.keepAlive.answer))
  })

  it(`socket ${LIVE.sockets + 1} of a board is closed as full`, async () => {
    const { john, b } = await sharedBoard()
    const sockets = []
    for (let i = 0; i < LIVE.sockets; i++) sockets.push(await app(b, john))
    const extra = await app(b, john)
    expect(await extra.closed()).toBe(LIVE_CLOSE.full)
    expect(sockets.every((s) => s.code() === null)).toBe(true)
  })

  it('kick closes the removed account\'s sockets with 4403, and the others hear it', async () => {
    const { john, maya, b } = await sharedBoard()
    const j = await app(b, john)
    const [m1, m2] = [await app(b, maya), await app(b, maya)]
    await j.bell(0)
    const seen = j.bells().length
    await boardStub(env, { ownerId: john.userId, role: 'owner' }, b).kick(maya.userId)
    expect([await m1.closed(), await m2.closed()]).toEqual([LIVE_CLOSE.removed, LIVE_CLOSE.removed])
    expect((await j.bell(seen)).presence).toEqual([john.userId])
  })

  it('a socket past 60 minutes closes as expired at the next ring', async () => {
    const { john, maya, b } = await sharedBoard()
    const [j, m] = [await app(b, john), await app(b, maya)]
    await runInDurableObject(boardStub(env, { ownerId: john.userId, role: 'owner' }, b), (_, state) => {
      for (const ws of state.getWebSockets(maya.userId)) {
        const a = ws.deserializeAttachment() as { userId: string; at: number }
        ws.serializeAttachment({ ...a, at: a.at - LIVE.maxSocketMs - 1 })
      }
    })
    const seen = j.bells().length
    expect((await push(john, b)).status).toBe(200)
    expect(await m.closed()).toBe(LIVE_CLOSE.expired)
    expect(await j.bell(seen)).toMatchObject({ rev: 2, presence: [john.userId] })
  })
})

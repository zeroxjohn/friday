import { BoardId, LIVE, LIVE_CLOSE, PROTOCOL, bearerOf, type Epoch, type LiveBell, type Rev, type UserId } from '@friday/sync'
import type { Env } from '../env'
import { access, boardStub } from '../share/access'
import { requireUser, requireViewer, Unauthorized } from '../session'
import { NO_STORE } from './http'

// The live doorbell of a board (packages/sync/src/live.ts, docs/share-v2.md). The Worker's route checks who is asking
// and hands the upgrade to the board's Durable Object, which keeps the sockets with the hibernation API: it holds no
// socket list and no timer of its own, so an idle board costs nothing. Every socket carries its account and the time
// it was accepted in its attachment, and everything else is read from ctx.getWebSockets().

/** Where the board is now (BoardReplica.head). */
export interface Head { epoch: Epoch; rev: Rev }

/** What the Durable Object keeps on each socket. */
interface Attachment { userId: UserId; at: number }

/** The account the route let in, on the upgrade it sends to the Durable Object. Set by the route only. */
const ACCOUNT = 'x-friday-live-account'
const OPEN = 1

const answer = (code: 'bad-request' | 'upgrade-required', status: number, message: string) =>
  Response.json({ error: { code, message } }, { status, headers: { ...NO_STORE, ...(status === 426 ? { upgrade: 'websocket' } : {}) } })

/** The upgrade's answer: 101 with friday's subprotocol, so the client opens and can read the close code. */
const upgraded = (client: WebSocket) => new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': LIVE.subprotocol } })

/** A refusal is a close code, because a client cannot read the status of a failed upgrade. */
function refuse(code: number, reason: string): Response {
  const [client, server] = Object.values(new WebSocketPair())
  server.accept()
  server.close(code, reason)
  return upgraded(client)
}

/** Who is asking: the app's token from the subprotocol, else a page's session cookie from friday's own origin. */
async function signIn(req: Request, env: Env): Promise<string> {
  const token = bearerOf(req.headers.get('sec-websocket-protocol'))
  if (token) return (await requireUser(new Request(req.url, { headers: { authorization: 'Bearer ' + token } }), env)).userId
  if (req.headers.get('origin') !== new URL(env.BASE_URL).origin) throw new Unauthorized()
  return (await requireViewer(new Request(req.url, { headers: { cookie: req.headers.get('cookie') ?? '' } }), env)).userId
}

/** GET /v1/boards/<id>/live with Upgrade: websocket. */
export function liveRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  const id = /^\/v1\/boards\/([^/]+)\/live$/.exec(path)?.[1]
  if (id === undefined) return null
  return (async () => {
    if (req.method !== 'GET' || req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return answer('upgrade-required', 426, 'this address is a WebSocket')
    const offered = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((p) => p.trim())
    if (!offered.includes(LIVE.subprotocol)) return answer('bad-request', 400, `offer the subprotocol ${LIVE.subprotocol}`)
    let userId: string
    try {
      userId = await signIn(req, env)
    } catch (e) {
      if (e instanceof Unauthorized) return refuse(LIVE_CLOSE.unauthorized, 'sign in again')
      throw e
    }
    const boardId = BoardId.safeParse(id)
    const a = boardId.success ? await access(env, userId, boardId.data) : null
    if (!boardId.success || !a) return refuse(LIVE_CLOSE.removed, 'not on this board')
    const headers = new Headers({ upgrade: 'websocket', [ACCOUNT]: userId })
    return boardStub(env, a, boardId.data).fetch(new Request(req.url, { headers }))
  })()
}

const attachment = (ws: WebSocket) => ws.deserializeAttachment() as Attachment
const open = (ctx: DurableObjectState, but?: WebSocket) => ctx.getWebSockets().filter((ws) => ws !== but && ws.readyState === OPEN)

/** The bell for these sockets: presence names each account once, in the order they came. */
function bellOf(sockets: WebSocket[], head: Head): string {
  const presence = [...new Set(sockets.map(attachment).sort((a, b) => a.at - b.at).map((a) => a.userId))]
  return JSON.stringify({ type: 'bell', epoch: head.epoch, rev: head.rev, presence } satisfies LiveBell)
}

function send(ws: WebSocket, frame: string) {
  try {
    ws.send(frame)
  } catch {
    // closing already: its close callback tells the others
  }
}

/** A socket came or went: when the set of accounts on the board changed, every other socket gets a bell. */
function cameOrWent(ctx: DurableObjectState, ws: WebSocket, came: boolean, head: Head) {
  const others = open(ctx, ws)
  const { userId } = attachment(ws)
  if (others.some((o) => attachment(o).userId === userId)) return
  const frame = bellOf(came ? [...others, ws] : others, head)
  for (const o of others) send(o, frame)
}

/** The Durable Object's fetch: accept the socket the route sent, for the account the route named. */
export function acceptLive(ctx: DurableObjectState, request: Request, head: Head): Response {
  const userId = request.headers.get(ACCOUNT)
  if (!userId || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return answer('bad-request', 400, 'only the live route opens a socket')
  if (open(ctx).length >= LIVE.sockets) return refuse(LIVE_CLOSE.full, 'this board has too many sockets')
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE.keepAlive.send, LIVE.keepAlive.answer))
  const [client, server] = Object.values(new WebSocketPair())
  ctx.acceptWebSocket(server, [userId])
  server.serializeAttachment({ userId: userId as UserId, at: Date.now() } satisfies Attachment)
  cameOrWent(ctx, server, true, head)
  return upgraded(client)
}

/** A frame from a client: a hello gets a bell. */
export function liveMessage(ctx: DurableObjectState, ws: WebSocket, message: string | ArrayBuffer, head: Head): void {
  let frame: unknown = null
  try {
    frame = typeof message === 'string' ? JSON.parse(message) : null
  } catch {
    // not JSON: a bad message
  }
  const hello = frame && typeof frame === 'object' && (frame as { type?: unknown }).type === 'hello' ? (frame as { protocol?: unknown }) : null
  if (!hello) return ws.close(LIVE_CLOSE.badMessage, 'send a hello')
  if (hello.protocol !== PROTOCOL) return ws.close(LIVE_CLOSE.upgradeRequired, `this server speaks protocol ${PROTOCOL}`)
  send(ws, bellOf(open(ctx), head))
}

/** A socket closed or failed: the others learn who is still here. */
export function liveClose(ctx: DurableObjectState, ws: WebSocket, head: Head): void {
  try {
    ws.close()
  } catch {
    // closed already
  }
  cameOrWent(ctx, ws, false, head)
}

/** A push applied: every socket gets a bell, and a socket past LIVE.maxSocketMs closes as expired. */
export function ring(ctx: DurableObjectState, head: Head): void {
  const now = Date.now()
  const sockets = open(ctx)
  const old = sockets.filter((ws) => now - attachment(ws).at > LIVE.maxSocketMs)
  for (const ws of old) ws.close(LIVE_CLOSE.expired, 'reconnect')
  const live = sockets.filter((ws) => !old.includes(ws))
  const frame = bellOf(live, head)
  for (const ws of live) send(ws, frame)
}

/** An account was removed from the board: its sockets close with LIVE_CLOSE.removed. */
export function kick(ctx: DurableObjectState, userId: string, head: Head): void {
  const gone = open(ctx).filter((ws) => attachment(ws).userId === userId)
  if (gone.length === 0) return
  for (const ws of gone) ws.close(LIVE_CLOSE.removed, 'removed from this board')
  const others = open(ctx).filter((ws) => !gone.includes(ws))
  const frame = bellOf(others, head)
  for (const ws of others) send(ws, frame)
}

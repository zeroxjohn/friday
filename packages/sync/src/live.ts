import { z } from 'zod'
import { BoardId, Epoch, PROTOCOL, Rev, UserId } from './protocol'

/**
 * The live doorbell of a board (docs/share-v2.md): one WebSocket per open board, from a device or a preview page to
 * the board's Durable Object, at GET /v1/boards/<id>/live. It carries no board data. The server says "the board is at
 * rev N and these people are here"; the client then pulls over HTTP as always. So push and pull stay the only way
 * data moves, the conflict rules do not change, and a client whose socket is down loses nothing: it polls.
 */
export const LIVE = {
  /** The subprotocol the client offers and the server answers with. */
  subprotocol: 'friday.live.v1',
  /** The app has no cookie, so its access token rides the upgrade as a second subprotocol, this prefix and the token. */
  bearer: 'bearer.',
  /** The client sends send; the server answers answer without waking the Durable Object (setWebSocketAutoResponse). */
  keepAlive: { send: 'ping', answer: 'pong', everyMs: 30_000, deadMs: 75_000 },
  /** The wait before reconnect attempt 0, 1, 2 and so on; the last value repeats. Each is spread by jitter. */
  retryMs: [1_000, 2_000, 5_000, 15_000, 30_000],
  jitter: 0.2,
  /** The server closes a socket this old (expired), so a token that was revoked cannot listen for ever. */
  maxSocketMs: 60 * 60_000,
  /** With no live socket, the open shared board is pulled this often. With one, only when a bell says so. */
  pollMs: 3_000,
  /** With a live socket, a local change is pushed after this long, not at the next 3 s tick. */
  pushAfterMs: 250,
  /** Sockets one board accepts; one more is closed with full. */
  sockets: 100,
} as const

/** Why the server closed the socket. Any other code, or none, is a lost connection. */
export const LIVE_CLOSE = { badMessage: 4400, unauthorized: 4401, removed: 4403, expired: 4408, upgradeRequired: 4426, full: 4429 } as const

/** Client to server, as the first frame and again whenever the client wants the board's state now (after sleep). */
export const LiveHello = z.object({ type: z.literal('hello'), protocol: z.literal(PROTOCOL) })
export type LiveHello = z.infer<typeof LiveHello>

/**
 * Server to client: the answer to a hello, and sent to every socket when a push applied or when a person came or
 * left. rev past the client's cursor: pull. presence: the accounts with a socket on this board now, each once.
 */
export const LiveBell = z.object({ type: z.literal('bell'), epoch: Epoch, rev: Rev, presence: z.array(UserId) })
export type LiveBell = z.infer<typeof LiveBell>

/** The socket's address for an API base: https becomes wss, http (a dev server) ws. */
export function liveUrl(api: string, boardId: BoardId): string {
  const url = new URL(`/v1/boards/${boardId}/live`, api)
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:'
  return url.href
}

/** What the app offers on the upgrade. A page offers the subprotocol alone: its session cookie signs it in. */
export const liveProtocols = (token: string): string[] => [LIVE.subprotocol, LIVE.bearer + token]

/** The token in an upgrade's Sec-WebSocket-Protocol header; null when the client sent none (a page). */
export function bearerOf(header: string | null): string | null {
  const offer = (header ?? '').split(',').map((p) => p.trim()).find((p) => p.startsWith(LIVE.bearer))
  return offer && offer.length > LIVE.bearer.length ? offer.slice(LIVE.bearer.length) : null
}

/**
 * The wait before reconnect attempt n. n counts the attempts since the last bell, from 0: an open socket that never
 * rang does not reset it, so a server that accepts and drops is still backed off from.
 */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  const base = LIVE.retryMs[Math.min(Math.max(0, Math.floor(attempt)), LIVE.retryMs.length - 1)]
  return Math.round(base * (1 + LIVE.jitter * (2 * random() - 1)))
}

/**
 * What the client does after the socket closed. retry: wait retryDelay and connect again. fresh-token: get a new
 * access token, then retry. stop: do not connect again for this board (removed: the next pull answers 404 and the
 * board goes; upgrade-required: until the app updates). While not connected, the client polls every pollMs.
 */
export function afterClose(code: number | undefined): 'retry' | 'fresh-token' | 'stop' {
  if (code === LIVE_CLOSE.unauthorized) return 'fresh-token'
  return code === LIVE_CLOSE.removed || code === LIVE_CLOSE.upgradeRequired ? 'stop' : 'retry'
}

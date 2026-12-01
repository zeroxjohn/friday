import type { Epoch, Rev } from '@friday/sync'
import type { Env } from '../env'
import { notBuilt } from './http'

// The live doorbell of a board (packages/sync/src/live.ts, docs/share-v2.md). The Worker's route checks who is asking
// and hands the upgrade to the board's Durable Object, which keeps the sockets with the hibernation API: it holds no
// socket list and no timer of its own, so an idle board costs nothing. BoardDO calls the functions below from its
// fetch, webSocketMessage, webSocketClose, webSocketError, push and kick; they do nothing until the socket unit lands.

/** Where the board is now (BoardReplica.head). */
export interface Head { epoch: Epoch; rev: Rev }

/** GET /v1/boards/<id>/live with Upgrade: websocket. */
export function liveRoute(_req: Request, _env: Env, path: string): Promise<Response> | null {
  if (!/^\/v1\/boards\/[^/]+\/live$/.test(path)) return null
  return Promise.resolve(notBuilt())
}

/** The Durable Object's fetch: accept the socket the route sent, for the account the route named. */
export function acceptLive(_ctx: DurableObjectState, _request: Request, _head: Head): Response {
  return notBuilt()
}

/** A frame from a client: a hello gets a bell. */
export function liveMessage(_ctx: DurableObjectState, _ws: WebSocket, _message: string | ArrayBuffer, _head: Head): void {}

/** A socket closed or failed: the others learn who is still here. */
export function liveClose(_ctx: DurableObjectState, _ws: WebSocket, _head: Head): void {}

/** A push applied: every socket gets a bell. */
export function ring(_ctx: DurableObjectState, _head: Head): void {}

/** An account was removed from the board: its sockets close with LIVE_CLOSE.removed. */
export function kick(_ctx: DurableObjectState, _userId: string, _head: Head): void {}

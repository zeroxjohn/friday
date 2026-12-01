import { DurableObject } from 'cloudflare:workers'
import type { BoardId, DeviceId, PullResponse, PushRequest, PushResponse, Rev, UserId } from '@friday/sync'
import { BoardReplica, type SqlValue } from '@friday/sync/replica'
import type { Env } from '../env'
import { acceptLive, kick, liveClose, liveMessage, ring } from './live'

/** Whose board this is. The Worker names the object from it, and the alarm needs it to write the board's row in D1. */
export interface BoardOwner { userId: string; boardId: BoardId }

const INDEX_DELAY_MS = 5_000
const INDEX_RETRY_MS = 60_000

/**
 * One board's cloud copy (docs/sync.md). BoardReplica holds every rule; this shell gives it the object's SQLite and
 * keeps the account's board index in D1 from an alarm, so D1 gets one write per burst of pushes, never one per stroke.
 */
export class BoardDO extends DurableObject<Env> {
  private readonly replica: BoardReplica

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.replica = new BoardReplica({
      sql: { exec: <T,>(query: string, ...bindings: SqlValue[]) => ctx.storage.sql.exec(query, ...bindings).toArray() as T[] },
      tx: (fn) => ctx.storage.transactionSync(fn),
      now: () => Date.now(),
      newEpoch: () => crypto.randomUUID(),
    })
  }

  /** by: the account that pushes. It is the owner, or on a shared board a member (share/access.ts). */
  async push(owner: BoardOwner, req: PushRequest, deviceId: DeviceId, by: UserId): Promise<PushResponse> {
    this.keepOwner(owner)
    const res = this.replica.push(req, deviceId, by, by !== owner.userId)
    if (res.rev > res.prev) {
      ring(this.ctx, this.replica.head())
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + INDEX_DELAY_MS)
    }
    return res
  }

  pull(owner: BoardOwner, after: Rev): PullResponse {
    this.keepOwner(owner)
    return this.replica.pull(after)
  }

  /** The board's title, or null while the board has none: it is not in the cloud yet (BoardReplica.index). */
  title(owner: BoardOwner): string | null {
    this.keepOwner(owner)
    return this.replica.index()?.title ?? null
  }

  /** Whether the board uses this file now (BoardReplica.draws): the check before a file is sent to someone who is not its owner. */
  draws(owner: BoardOwner, sha256: string): boolean {
    this.keepOwner(owner)
    return this.replica.draws(sha256)
  }

  /** The live doorbell (live.ts): the upgrade the Worker's route sent, then the hibernation API's callbacks. */
  fetch(request: Request): Response {
    return acceptLive(this.ctx, request, this.replica.head())
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    liveMessage(this.ctx, ws, message, this.replica.head())
  }

  webSocketClose(ws: WebSocket) {
    liveClose(this.ctx, ws, this.replica.head())
  }

  webSocketError(ws: WebSocket) {
    liveClose(this.ctx, ws, this.replica.head())
  }

  /** An account was removed from the board: its live sockets close at once. */
  kick(userId: string) {
    kick(this.ctx, userId, this.replica.head())
  }

  async alarm() {
    const owner = this.ctx.storage.kv.get<BoardOwner>('owner')
    const index = this.replica.index()
    if (!owner || !index) return
    try {
      // Only for a user who still exists: else the foreign key fails and the retry would run every minute forever.
      await this.env.DB.prepare(`insert into board (user_id, id, title, created_at, updated_at, deleted_at, rev)
        select ?1, ?2, ?3, ?4, ?5, ?6, ?7 where exists (select 1 from "user" where id = ?1)
        on conflict (user_id, id) do update set title = excluded.title, created_at = excluded.created_at, updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at, rev = excluded.rev`)
        .bind(owner.userId, owner.boardId, index.title, index.createdAt, index.updatedAt, index.deletedAt, index.rev).run()
    } catch (e) {
      console.error('board index: D1 write failed, retrying in 60 s', e)
      await this.ctx.storage.setAlarm(Date.now() + INDEX_RETRY_MS)
    }
  }

  private keepOwner(owner: BoardOwner) {
    if (this.ctx.storage.kv.get('owner') === undefined) this.ctx.storage.kv.put('owner', owner)
  }
}

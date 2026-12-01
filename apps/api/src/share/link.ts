import { BoardId, SnapshotId } from '@friday/sync'
import type { BoardLink, ShareLink } from '@friday/sync'
import type { Env } from '../env'
import type { AuthedUser } from '../session'
import { handle, Refusal } from '../sync/http'
import { access } from './access'
import { newId, removeObjects } from './snapshots'
import { readBoard } from './view'

// A board's offline link, for its owner (docs/share-v2.md section 3): GET, PUT and DELETE /v1/boards/<id>/link, each
// answering BoardLink. A live link (snapshot.live = 1) has no stored copy: /v1/s/<id> reads the board when it is opened.
// A link made by friday 0.20.0 (live = 0) keeps its copy under s/<id>/ in R2 until its owner makes it live.

interface Row { id: string; live: number; frozen_at: number; expires_at: number | null }

const toLink = (env: Env, r: Row): ShareLink => {
  const url = new URL('/s/' + r.id, env.BASE_URL).href
  const id = r.id as SnapshotId
  return r.live ? { kind: 'live', id, url } : { kind: 'stored', id, url, storedAt: r.frozen_at, expiresAt: r.expires_at }
}

/** The board id, and the caller as its owner. A member may not touch the link (403); anyone else gets 404. */
async function owner(env: Env, user: AuthedUser, raw: string) {
  const boardId = BoardId.safeParse(decodeURIComponent(raw))
  if (!boardId.success) throw new Refusal(400, 'bad-request', 'not a board id')
  const a = await access(env, user.userId, boardId.data)
  if (!a) throw new Refusal(404, 'not-found', 'no board with this id')
  if (a.role !== 'owner') throw new Refusal(403, 'forbidden', 'only the owner of this board can share its offline link')
  return boardId.data
}

/** The board's link: its live one, else its newest 0.20.0 link that has not expired. */
async function current(env: Env, userId: string, boardId: BoardId): Promise<Row | null> {
  return env.DB.prepare('select id, live, frozen_at, expires_at from snapshot where user_id = ? and board_id = ? and (live = 1 or expires_at is null or expires_at > ?) order by live desc, created_at desc limit 1')
    .bind(userId, boardId, Date.now()).first<Row>()
}

async function get(env: Env, user: AuthedUser, raw: string): Promise<BoardLink> {
  const row = await current(env, user.userId, await owner(env, user, raw))
  return { link: row ? toLink(env, row) : null }
}

/** The live link; else the newest stored link made live, its copy deleted; else a new one. The board must be in the cloud. */
async function put(env: Env, user: AuthedUser, raw: string): Promise<BoardLink> {
  const boardId = await owner(env, user, raw)
  const row = await current(env, user.userId, boardId)
  if (row?.live) return { link: toLink(env, row) }
  const board = await readBoard(env, user.userId, boardId)
  const now = Date.now()
  if (row) {
    await env.DB.prepare('update snapshot set live = 1, expires_at = null, title = ?, rev = ?, frozen_at = ? where id = ?').bind(board.title, board.rev, now, row.id).run()
    await removeObjects(env, `s/${row.id}/`)
    return { link: toLink(env, { id: row.id, live: 1, frozen_at: now, expires_at: null }) }
  }
  const id = newId()
  await env.DB.prepare('insert into snapshot (id, user_id, board_id, title, rev, frozen_at, expires_at, allow_import, created_at, live) values (?, ?, ?, ?, ?, ?, null, 1, ?, 1)')
    .bind(id, user.userId, boardId, board.title, board.rev, now, now).run()
  return { link: toLink(env, { id, live: 1, frozen_at: now, expires_at: null }) }
}

/** Every link of the board: the rows first, so each one answers 404 at once, then the copies of the stored ones. */
async function remove(env: Env, user: AuthedUser, raw: string): Promise<BoardLink> {
  const boardId = await owner(env, user, raw)
  const { results } = await env.DB.prepare('delete from snapshot where user_id = ? and board_id = ? returning id, live').bind(user.userId, boardId).all<{ id: string; live: number }>()
  for (const r of results) if (!r.live) await removeObjects(env, `s/${r.id}/`)
  return { link: null }
}

export function linkRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  const m = /^\/v1\/boards\/([^/]+)\/link$/.exec(path)
  if (!m) return null
  if (req.method === 'GET') return handle(req, env, (user) => get(env, user, m[1]))
  if (req.method === 'PUT') return handle(req, env, (user) => put(env, user, m[1]))
  if (req.method === 'DELETE') return handle(req, env, (user) => remove(env, user, m[1]))
  return null
}

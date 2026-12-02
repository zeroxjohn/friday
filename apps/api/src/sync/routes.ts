import { BoardId, DeviceId, FileName, LIMITS, PushRequest, Rev, UserId } from '@friday/sync'
import type { BoardRole, LibraryBoard, LibraryResponse } from '@friday/sync'
import type { Env } from '../env'
import { access, boardFile, boardStub } from '../share/access'
import { bindInvites, peopleOf } from '../share/people'
import type { AuthedUser } from '../session'
import * as files from './files'
import { handle, issues, readJson, Refusal } from './http'
import { devPutObject } from './s3'

// The sync routes (docs/sync.md). Everything the client sends is checked here; the Durable Object trusts its input.

/** The board as this account reaches it (share/access.ts): its own, or a shared board it is on. Else 404. */
async function board(env: Env, user: AuthedUser, id: string) {
  const boardId = BoardId.safeParse(id)
  if (!boardId.success) throw new Refusal(400, 'bad-request', 'bad board id')
  const a = await access(env, user.userId, boardId.data)
  if (!a) throw new Refusal(404, 'not-found', 'no board with this id')
  return { access: a, owner: { userId: a.ownerId, boardId: boardId.data }, stub: boardStub(env, a, boardId.data) }
}

async function push(req: Request, env: Env, user: AuthedUser, id: string) {
  const { access: a, owner, stub } = await board(env, user, id)
  if (a.role === 'viewer') throw new Refusal(403, 'forbidden', 'this board is view only: its owner has not turned on Anyone can edit')
  const parsed = PushRequest.safeParse(await readJson(req, LIMITS.pushBytes, 'a push body'))
  if (!parsed.success) throw new Refusal(400, 'bad-request', issues(parsed.error))
  return stub.push(owner, parsed.data, DeviceId.parse(user.deviceId), UserId.parse(user.userId))
}

async function pull(req: Request, env: Env, user: AuthedUser, id: string) {
  const { owner, stub } = await board(env, user, id)
  const after = new URL(req.url).searchParams.get('after') ?? ''
  const rev = Rev.safeParse(/^\d{1,16}$/.test(after) ? Number(after) : NaN)
  if (!rev.success) throw new Refusal(400, 'bad-request', 'after must be a board rev')
  return stub.pull(owner, rev.data)
}

const COLUMNS = 'b.id, b.rev, b.title, b.created_at as createdAt, b.updated_at as updatedAt, b.deleted_at as deletedAt'

/**
 * Every board of this account, trash included, and every shared board it is on that its owner has not trashed, read
 * from the owner's row. Each board's Durable Object writes its row a few seconds after a push. Open invites for the
 * account's verified email bind first.
 */
async function library(env: Env, user: AuthedUser): Promise<LibraryResponse> {
  await bindInvites(env, user.userId)
  const { results } = await env.DB.prepare(`select ${COLUMNS}, 'owner' as role,
      exists (select 1 from board_share s join board_member m on m.board_id = s.board_id where s.board_id = b.id and s.owner_id = b.user_id) as shared
    from board b where b.user_id = ?1
    union all
    select ${COLUMNS}, case when m.via_link = 1 and s.join_by_link = 0 then 'viewer' else 'member' end, 1 from board_member m join board_share s on s.board_id = m.board_id
      join board b on b.user_id = s.owner_id and b.id = s.board_id
    where m.user_id = ?1 and b.deleted_at is null
    order by updatedAt desc`).bind(user.userId).all<LibraryBoard & { role: BoardRole; shared: number }>()
  const own = new Set(results.filter((r) => r.role === 'owner').map((r) => r.id))
  const rows = results.filter((r) => r.role === 'owner' || !own.has(r.id))
  const people = await peopleOf(env, rows.filter((r) => r.shared).map((r) => r.id))
  const boards = rows.map(({ role, shared, ...b }) => {
    const p = shared ? people.get(b.id) : undefined
    return p ? { ...b, shared: { role, ...p } } : b
  })
  return { userId: UserId.parse(user.userId), boards }
}

/** A file the board draws, from whoever on the board has it (share/access.ts). */
async function boardFileOf(env: Env, user: AuthedUser, id: string, raw: string) {
  const { access: a, owner } = await board(env, user, id)
  const name = FileName.safeParse(raw)
  if (!name.success) throw new Refusal(400, 'bad-request', 'bad file name')
  const file = await boardFile(env, a.ownerId, owner.boardId, name.data)
  if (!file) throw new Refusal(404, 'not-found', 'no file with this name on this board')
  return file
}

/** A files check for a board: a name is missing only when nobody on the board has it. Uploads go to the caller's space. */
async function boardCheck(req: Request, env: Env, user: AuthedUser, id: string) {
  const { access: a, owner } = await board(env, user, id)
  const { results } = await env.DB.prepare(`select m.user_id as userId from board_member m join board_share s on s.board_id = m.board_id
    where m.board_id = ?1 and s.owner_id = ?2 and m.user_id is not null`).bind(owner.boardId, a.ownerId).all<{ userId: string }>()
  return files.check(req, env, user, [...new Set([user.userId, a.ownerId, ...results.map((r) => r.userId)])])
}

export function syncRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  if (req.method === 'GET' && path === '/v1/library') return handle(req, env, (user) => library(env, user))
  const m = /^\/v1\/boards\/([^/]+)\/(push|pull)$/.exec(path)
  if (req.method === 'POST' && m?.[2] === 'push') return handle(req, env, (user) => push(req, env, user, m[1]))
  if (req.method === 'GET' && m?.[2] === 'pull') return handle(req, env, (user) => pull(req, env, user, m[1]))
  const bf = /^\/v1\/boards\/([^/]+)\/files\/([^/]+)$/.exec(path)
  if (req.method === 'POST' && bf?.[2] === 'check') return handle(req, env, (user) => boardCheck(req, env, user, bf[1]))
  if (req.method === 'GET' && bf) return handle(req, env, (user) => boardFileOf(env, user, bf[1], bf[2]))
  if (req.method === 'POST' && path === '/v1/files/check') return handle(req, env, (user) => files.check(req, env, user))
  const f = /^\/v1\/files\/([^/]+)$/.exec(path)
  if (req.method === 'PUT' && f) return handle(req, env, (user) => files.put(req, env, user, f[1]))
  if (req.method === 'POST' && f) return handle(req, env, (user) => files.commit(env, user, f[1]))
  if (req.method === 'GET' && f) return handle(req, env, (user) => files.get(env, user, f[1]))
  if (path.startsWith('/__r2/')) return devPutObject(req, env, path)
  return null
}

import { BoardId, DeviceId, LIMITS, PushRequest, Rev, UserId } from '@friday/sync'
import type { LibraryBoard, LibraryResponse } from '@friday/sync'
import type { Env } from '../env'
import type { AuthedUser } from '../session'
import * as files from './files'
import { handle, issues, readJson, Refusal } from './http'
import { devPutObject } from './s3'

// The sync routes (docs/sync.md). Everything the client sends is checked here; the Durable Object trusts its input.

function board(env: Env, user: AuthedUser, id: string) {
  const boardId = BoardId.safeParse(id)
  if (!boardId.success) throw new Refusal(400, 'bad-request', 'bad board id')
  const owner = { userId: user.userId, boardId: boardId.data }
  return { owner, stub: env.BOARD.getByName(`${owner.userId}/${owner.boardId}`) }
}

async function push(req: Request, env: Env, user: AuthedUser, id: string) {
  const { owner, stub } = board(env, user, id)
  const parsed = PushRequest.safeParse(await readJson(req, LIMITS.pushBytes, 'a push body'))
  if (!parsed.success) throw new Refusal(400, 'bad-request', issues(parsed.error))
  return stub.push(owner, parsed.data, DeviceId.parse(user.deviceId), UserId.parse(user.userId))
}

async function pull(req: Request, env: Env, user: AuthedUser, id: string) {
  const { owner, stub } = board(env, user, id)
  const after = new URL(req.url).searchParams.get('after') ?? ''
  const rev = Rev.safeParse(/^\d{1,16}$/.test(after) ? Number(after) : NaN)
  if (!rev.success) throw new Refusal(400, 'bad-request', 'after must be a board rev')
  return stub.pull(owner, rev.data)
}

/** Every board of this account, trash included. Each board's Durable Object writes its row a few seconds after a push. */
async function library(env: Env, user: AuthedUser): Promise<LibraryResponse> {
  const { results } = await env.DB.prepare(
    'select id, rev, title, created_at as createdAt, updated_at as updatedAt, deleted_at as deletedAt from board where user_id = ? order by updated_at desc',
  ).bind(user.userId).all<LibraryBoard>()
  return { userId: UserId.parse(user.userId), boards: results }
}

export function syncRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  if (req.method === 'GET' && path === '/v1/library') return handle(req, env, (user) => library(env, user))
  const m = /^\/v1\/boards\/([^/]+)\/(push|pull)$/.exec(path)
  if (req.method === 'POST' && m?.[2] === 'push') return handle(req, env, (user) => push(req, env, user, m[1]))
  if (req.method === 'GET' && m?.[2] === 'pull') return handle(req, env, (user) => pull(req, env, user, m[1]))
  if (req.method === 'POST' && path === '/v1/files/check') return handle(req, env, (user) => files.check(req, env, user))
  const f = /^\/v1\/files\/([^/]+)$/.exec(path)
  if (req.method === 'PUT' && f) return handle(req, env, (user) => files.put(req, env, user, f[1]))
  if (req.method === 'POST' && f) return handle(req, env, (user) => files.commit(env, user, f[1]))
  if (req.method === 'GET' && f) return handle(req, env, (user) => files.get(env, user, f[1]))
  if (path.startsWith('/__r2/')) return devPutObject(req, env, path)
  return null
}

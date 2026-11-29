import { BoardId, DeviceId, LIMITS, PROTOCOL, PROTOCOL_HEADER, PushRequest, Rev, UserId } from '@friday/sync'
import type { LibraryBoard, LibraryResponse, PullResponse, PushResponse, SyncError, SyncErrorCode } from '@friday/sync'
import type { Env } from '../env'
import { requireUser, Unauthorized, type AuthedUser } from '../session'

// The sync routes (docs/sync.md). Everything the client sends is checked here; the Durable Object trusts its input.

class Refusal extends Error {
  constructor(readonly status: number, readonly code: SyncErrorCode, message: string) {
    super(message)
  }
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const fail = (status: number, code: SyncErrorCode, message: string) => json({ error: { code, message } } satisfies SyncError, status)

async function handle(req: Request, env: Env, run: (user: AuthedUser) => Promise<PushResponse | PullResponse | LibraryResponse>) {
  try {
    const user = await requireUser(req, env)
    const protocol = req.headers.get(PROTOCOL_HEADER)
    if (protocol !== null && !/^\d{1,9}$/.test(protocol)) throw new Refusal(400, 'bad-request', `${PROTOCOL_HEADER} is not a number`)
    if (protocol === null || Number(protocol) < PROTOCOL) throw new Refusal(426, 'upgrade-required', `this server speaks protocol ${PROTOCOL}`)
    if (Number(protocol) > PROTOCOL) throw new Refusal(400, 'bad-request', `this server speaks protocol ${PROTOCOL}`)
    return json(await run(user))
  } catch (e) {
    if (e instanceof Unauthorized) return fail(401, 'unauthorized', 'sign in again')
    if (e instanceof Refusal) return fail(e.status, e.code, e.message)
    throw e
  }
}

function board(env: Env, user: AuthedUser, id: string) {
  const boardId = BoardId.safeParse(id)
  if (!boardId.success) throw new Refusal(400, 'bad-request', 'bad board id')
  const owner = { userId: user.userId, boardId: boardId.data }
  return { owner, stub: env.BOARD.getByName(`${owner.userId}/${owner.boardId}`) }
}

/** Stops reading at the limit: an isolate has 128 MB, and a request body can be 100 MB. */
async function readBody(req: Request): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of req.body ?? []) {
    size += chunk.byteLength
    if (size > LIMITS.pushBytes) throw new Refusal(413, 'too-large', `a push body is at most ${LIMITS.pushBytes} bytes`)
    chunks.push(chunk)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
}

async function push(req: Request, env: Env, user: AuthedUser, id: string) {
  const { owner, stub } = board(env, user, id)
  const bytes = await readBody(req)
  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Refusal(400, 'bad-request', 'the body is not UTF-8 JSON')
  }
  const parsed = PushRequest.safeParse(body)
  if (!parsed.success) throw new Refusal(400, 'bad-request', parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
  return stub.push(owner, parsed.data, DeviceId.parse(user.deviceId))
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
  return null
}

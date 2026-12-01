import { PROTOCOL, PROTOCOL_HEADER } from '@friday/sync'
import type {
  BoardLink, BoardPeople, FilesCheckResponse, FileStored, LibraryResponse, LinkView, PullResponse, PushResponse, SharedBoardView, Snapshot, SnapshotList, SyncError, SyncErrorCode,
} from '@friday/sync'
import type { Env } from '../env'
import { requireUser, requireViewer, Unauthorized, type AuthedUser, type Viewer } from '../session'

// What every sync route shares (docs/sync.md 2.5): the user from the token, the protocol header, SyncError bodies, no-store.

export class Refusal extends Error {
  constructor(readonly status: number, readonly code: SyncErrorCode, message: string) {
    super(message)
  }
}

export const NO_STORE = { 'cache-control': 'no-store' }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE })
const fail = (status: number, code: SyncErrorCode, message: string) => json({ error: { code, message } } satisfies SyncError, status)

type Answer = PushResponse | PullResponse | LibraryResponse | FilesCheckResponse | FileStored | Snapshot | SnapshotList | BoardPeople | BoardLink | LinkView | SharedBoardView | Response

export async function handle(req: Request, env: Env, run: (user: AuthedUser) => Promise<Answer>) {
  try {
    const user = await requireUser(req, env)
    const protocol = req.headers.get(PROTOCOL_HEADER)
    if (protocol !== null && !/^\d{1,9}$/.test(protocol)) throw new Refusal(400, 'bad-request', `${PROTOCOL_HEADER} is not a number`)
    if (protocol === null || Number(protocol) < PROTOCOL) throw new Refusal(426, 'upgrade-required', `this server speaks protocol ${PROTOCOL}`)
    if (Number(protocol) > PROTOCOL) throw new Refusal(400, 'bad-request', `this server speaks protocol ${PROTOCOL}`)
    const answer = await run(user)
    return answer instanceof Response ? answer : json(answer)
  } catch (e) {
    if (e instanceof Unauthorized) return fail(401, 'unauthorized', 'sign in again')
    if (e instanceof Refusal) return fail(e.status, e.code, e.message)
    throw e
  }
}

/**
 * A route that a page calls too (docs/share-v2.md): the caller is the app with its token, or a browser with its
 * session cookie. A browser sends no protocol header, so none is asked for. A cookie signs a call that changes
 * something (the join call) only when the call comes from friday's own page.
 */
export async function handleViewer(req: Request, env: Env, run: (viewer: Viewer) => Promise<Answer>) {
  try {
    const viewer = await requireViewer(req, env)
    if (req.method !== 'GET' && !req.headers.has('authorization') && req.headers.get('origin') !== new URL(env.BASE_URL).origin) {
      throw new Refusal(403, 'forbidden', 'this call must come from a friday page')
    }
    const answer = await run(viewer)
    return answer instanceof Response ? answer : json(answer)
  } catch (e) {
    if (e instanceof Unauthorized) return fail(401, 'unauthorized', 'sign in')
    if (e instanceof Refusal) return fail(e.status, e.code, e.message)
    throw e
  }
}

/** The answer of a sharing v2 route whose unit has not landed yet. Gone when the last one lands. */
export const notBuilt = () => fail(501, 'not-found', 'this part of sharing is not built yet')

/** A UTF-8 JSON body of at most limit bytes. Stops reading at the limit: an isolate has 128 MB, and a body can be 100 MB. */
export async function readJson(req: Request, limit: number, what: string): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of req.body ?? []) {
    size += chunk.byteLength
    if (size > limit) throw new Refusal(413, 'too-large', `${what} is at most ${limit} bytes`)
    chunks.push(chunk)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Refusal(400, 'bad-request', 'the body is not UTF-8 JSON')
  }
}

/** The first few zod issues, for a bad-request message. */
export const issues = (error: { issues: { path: PropertyKey[]; message: string }[] }) =>
  error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')

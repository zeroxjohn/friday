import { FileName, FilesCheckRequest, fileKind, LIMITS } from '@friday/sync'
import type { FilesCheckResponse, FileStored } from '@friday/sync'
import type { Env } from '../env'
import type { AuthedUser } from '../session'
import { issues, NO_STORE, readJson, Refusal } from './http'

// The synced files (docs/sync.md 2.6). R2 holds the bytes under the user's own prefix. D1's file table says which files
// the user has, and its sizes are the usage. A row is written only after R2 has the object, so a row is never a lie; an
// object without a row (a crash between the two writes, a lost quota race) is invisible until its name is uploaded again.

const key = (user: AuthedUser, name: FileName) => `u/${user.userId}/f/${name}`
/** Room for each name with its quotes, a comma and some spaces. */
const CHECK_BYTES = LIMITS.checkNames * 128
const USED = 'select coalesce(sum(size), 0) as used from file where user_id = ?1'

function fileName(raw: string) {
  const name = FileName.safeParse(raw)
  if (!name.success) throw new Refusal(400, 'bad-request', 'bad file name')
  return name.data
}

async function usedBytes(env: Env, user: AuthedUser) {
  return (await env.DB.prepare(USED).bind(user.userId).first<{ used: number }>())!.used
}

async function stored(env: Env, user: AuthedUser, name: FileName) {
  return env.DB.prepare('select size from file where user_id = ? and name = ?').bind(user.userId, name).first<{ size: number }>()
}

/** Which of these names the user does not have yet, and where to send each. */
export async function check(req: Request, env: Env, user: AuthedUser): Promise<FilesCheckResponse> {
  const parsed = FilesCheckRequest.safeParse(await readJson(req, CHECK_BYTES, 'a files check body'))
  if (!parsed.success) throw new Refusal(400, 'bad-request', issues(parsed.error))
  const names = [...new Set(parsed.data.names)]
  const [{ results }, used] = await Promise.all([
    env.DB.prepare('select name from file where user_id = ? and name in (select value from json_each(?))').bind(user.userId, JSON.stringify(names)).all<{ name: string }>(),
    usedBytes(env, user),
  ])
  const held = new Set(results.map((r) => r.name))
  return {
    missing: names.filter((name) => !held.has(name)).map((name) => ({ name, url: new URL(`/v1/files/${name}`, req.url).href, method: 'PUT' as const })),
    usedBytes: used,
    quotaBytes: LIMITS.quotaBytes,
  }
}

const overQuota = (used: number, size: number) =>
  new Refusal(413, 'quota', `this file (${size} bytes) does not fit: ${used} of ${LIMITS.quotaBytes} bytes are used`)

/**
 * Stores the body at u/<userId>/f/<name>, streamed. Every refusal comes before the body is read. A name the user has
 * already is a success that reads nothing and writes nothing.
 */
export async function put(req: Request, env: Env, user: AuthedUser, raw: string): Promise<FileStored> {
  const name = fileName(raw)
  const length = req.headers.get('content-length')
  if (length === null || !/^\d{1,15}$/.test(length)) throw new Refusal(411, 'bad-request', 'send a file with its content-length')
  const size = Number(length)
  if (size === 0 || !req.body) throw new Refusal(400, 'bad-request', 'a file is never empty')
  if (size > LIMITS.fileBytes) {
    throw new Refusal(413, 'too-large', `a file is at most ${LIMITS.fileBytes} bytes. Until uploads go to presigned R2 URLs, Cloudflare also refuses an upload body over 100 MB on a Free or Pro zone`)
  }
  const had = await stored(env, user, name)
  if (had) return { name, size: had.size }
  const used = await usedBytes(env, user)
  if (used + size > LIMITS.quotaBytes) throw overQuota(used, size)

  const { sha256 } = fileKind(name)
  try {
    // FixedLengthStream holds the body to the content-length the checks above used, and gives R2 the known length it needs.
    await env.FILES.put(key(user, name), req.body.pipeThrough(new FixedLengthStream(size)), sha256 ? { sha256 } : {})
  } catch (e) {
    if (String(e).includes('(10037)')) throw new Refusal(400, 'bad-request', 'the bytes do not hash to the sha256 in the name')
    if (e instanceof TypeError) throw new Refusal(400, 'bad-request', `the body is not ${size} bytes`)
    throw e
  }
  // The quota again, in the same statement as the write: two uploads at once cannot both take the last free bytes.
  const { meta } = await env.DB.prepare(`insert into file (user_id, name, size, created_at)
    select ?1, ?2, ?3, ?4 where (${USED}) + ?3 <= ?5
    on conflict (user_id, name) do nothing`).bind(user.userId, name, size, Date.now(), LIMITS.quotaBytes).run()
  if (meta.changes) return { name, size }
  const raced = await stored(env, user, name)
  if (raced) return { name, size: raced.size }
  throw overQuota(await usedBytes(env, user), size)
}

/** The file's bytes, streamed. 404 when the user has no row for it, so get and check always agree. */
export async function get(env: Env, user: AuthedUser, raw: string): Promise<Response> {
  const name = fileName(raw)
  const object = (await stored(env, user, name)) && (await env.FILES.get(key(user, name)))
  if (!object) throw new Refusal(404, 'not-found', 'no file with this name')
  return new Response(object.body, {
    headers: {
      ...NO_STORE,
      'content-type': fileKind(name).contentType,
      'content-length': String(object.size),
      // An SVG or a PDF from the sign-in origin must never run as a page there.
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  })
}

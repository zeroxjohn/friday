import { FileName, FilesCheckRequest, fileKind, LIMITS } from '@friday/sync'
import type { FilesCheckResponse, FileStored, FileTarget } from '@friday/sync'
import type { Env } from '../env'
import type { AuthedUser } from '../session'
import { issues, NO_STORE, readJson, Refusal } from './http'
import { objectUrl, presign, PRESIGN_SECONDS, s3Of } from './s3'

// The synced files (docs/sync.md 2.6). R2 holds the bytes under the user's own prefix. D1's file table says which files
// the user has, and its sizes are the usage. A row is written only after R2 has the object, so a row is never a lie; an
// object without a row (a crash between the two writes, a lost quota race) is invisible until its name is uploaded again.

const key = (user: AuthedUser, name: FileName) => `u/${user.userId}/f/${name}`
/** Room for each name with its size, quotes, commas and some spaces. */
const CHECK_BYTES = LIMITS.checkNames * 160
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

/**
 * Which of these names the user does not have yet, and where to send each. holders: the accounts whose files count as
 * had; on a shared board, everyone on it (a member's file reaches the others through the board's file route).
 */
export async function check(req: Request, env: Env, user: AuthedUser, holders: string[] = [user.userId]): Promise<FilesCheckResponse> {
  const parsed = FilesCheckRequest.safeParse(await readJson(req, CHECK_BYTES, 'a files check body'))
  if (!parsed.success) throw new Refusal(400, 'bad-request', issues(parsed.error))
  const sizes = new Map('files' in parsed.data ? parsed.data.files.map((f) => [f.name, f.size]) : [])
  const names = 'files' in parsed.data ? [...sizes.keys()] : [...new Set(parsed.data.names)]
  const [{ results }, used] = await Promise.all([
    env.DB.prepare('select distinct name from file where user_id in (select value from json_each(?)) and name in (select value from json_each(?))')
      .bind(JSON.stringify(holders), JSON.stringify(names)).all<{ name: string }>(),
    usedBytes(env, user),
  ])
  const held = new Set(results.map((r) => r.name))
  const s3 = s3Of(env)
  const now = new Date()
  const target = async (name: FileName): Promise<FileTarget> => {
    const size = sizes.get(name)
    if (!s3 || size === undefined) return { name, url: new URL(`/v1/files/${name}`, req.url).href, method: 'PUT' }
    // signed: the length, and for an original its sha256, so R2 takes these bytes and no others
    const { sha256 } = fileKind(name)
    const headers: Record<string, string> = { 'content-length': String(size) }
    if (sha256) headers['x-amz-checksum-sha256'] = btoa(String.fromCharCode(...sha256.match(/../g)!.map((h) => parseInt(h, 16))))
    const url = await presign(s3, 'PUT', objectUrl(s3, key(user, name)), headers, now, PRESIGN_SECONDS)
    return { name, url: url.href, method: 'PUT', headers }
  }
  return {
    missing: await Promise.all(names.filter((name) => !held.has(name)).map(target)),
    usedBytes: used,
    quotaBytes: LIMITS.quotaBytes,
  }
}

/**
 * After a PUT to a presigned url: the object is checked and the file recorded, as the Worker's own PUT does after R2
 * has the body. Size and quota as there; an original's bytes must hash to its name, read from the checksum R2 kept for
 * the signed x-amz-checksum-sha256, or hashed here when there is none. An object that fails a check is deleted. A name
 * the user has already answers the same and changes nothing.
 */
export async function commit(env: Env, user: AuthedUser, raw: string): Promise<FileStored> {
  const name = fileName(raw)
  const had = await stored(env, user, name)
  if (had) return { name, size: had.size }
  const k = key(user, name)
  const head = await env.FILES.head(k)
  if (!head) throw new Refusal(404, 'not-found', 'no object of this name: send the file to its url first')
  const drop = async (r: Refusal) => {
    await env.FILES.delete(k)
    return r
  }
  if (head.size > LIMITS.fileBytes) throw await drop(new Refusal(413, 'too-large', `a file is at most ${LIMITS.fileBytes} bytes`))
  const { sha256 } = fileKind(name)
  if (sha256 && (await objectSha256(env, k, head)) !== sha256) throw await drop(new Refusal(400, 'bad-request', 'the bytes do not hash to the sha256 in the name'))
  return record(env, user, name, head.size)
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

async function objectSha256(env: Env, k: string, head: R2Object) {
  if (head.checksums.sha256) return hex(head.checksums.sha256)
  const object = await env.FILES.get(k)
  if (!object) return null
  // workerd's own stream: hashes the object as it is read, never holding it
  const digest = new (crypto as unknown as { DigestStream: typeof DigestStream }).DigestStream('SHA-256')
  await object.body.pipeTo(digest)
  return hex(await digest.digest)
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
    throw new Refusal(413, 'too-large', `a file is at most ${LIMITS.fileBytes} bytes. Cloudflare also refuses a body over 100 MB here on a Free or Pro zone: send a larger file to a presigned url (check with files)`)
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
  return record(env, user, name, size)
}

/** The row, once R2 has the object. The quota again, in the same statement: two uploads at once cannot both take the last free bytes. */
async function record(env: Env, user: AuthedUser, name: FileName, size: number): Promise<FileStored> {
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
  return served(name, object)
}

/** A file's bytes as an answer, streamed. */
export function served(name: FileName, object: R2ObjectBody): Response {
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

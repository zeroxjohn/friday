// friday-api's sync routes in process: the three board routes over the real BoardReplica on node:sqlite, and the three
// file routes over a Map per user, under the contract of apps/api/src/sync/files.ts (the real routes' own tests are
// apps/api/test/files.test.ts). One user by default; a test that shares a board names a second user's devices (user) and
// shares the board with them (share), under docs/share-v2.md: the library's shared, 404 for a board the caller is not on,
// by on every stored version, and the board file routes. A test can make it drop an answer, fail, hang or refuse on
// demand (plan), and read what it was sent (seen) and what it has.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import type { Upload } from '../src/main/sync/upload'
import { createHash, randomUUID } from 'node:crypto'
import { decodeElement, DeviceId, ELEMENT_KIND, FileName, FilesCheckRequest, fileKind, LIMITS, PROTOCOL, PROTOCOL_HEADER, PushRequest, Rev, UserId, type Person, type StoredRecord } from '@friday/sync'
import { BoardReplica, type ReplicaDeps, type SqlValue } from '@friday/sync/replica'

/**
 * What happens to one request. offline: it never reaches the server. lost: the server does the work and the answer
 * never arrives. hang / hang-after: no answer ever, before or after the server does the work (a crash at that point).
 */
export type Plan = 'offline' | 'lost' | 'hang' | 'hang-after' | { status: number; code: string }
export interface Seen { route: 'push' | 'pull' | 'library' | 'check' | 'put' | 'commit' | 'get'; boardId: string | null; name: string | null; token: string; body: string | null; after: number | null }

const deps = (db: DatabaseSync): ReplicaDeps => ({
  sql: { exec: <T>(query: string, ...bindings: SqlValue[]) => db.prepare(query).all(...bindings) as T[] },
  tx<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      db.exec('COMMIT')
      return out
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  },
  now: () => 1_000,
  newEpoch: () => randomUUID(),
})
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const refuse = (status: number, code: string) => json(status, { error: { code, message: code } })

export class FakeWorker {
  readonly seen: Seen[] = []
  /** Every op the server applied, as "id:element JSON" or "id:deleted". */
  readonly applied = new Set<string>()
  plan: ((r: Seen) => Plan | undefined) | null = null
  pageLength: number | undefined = undefined
  /** The user's files, by name: what R2 and the D1 file table hold together. */
  readonly files = new Map<string, Uint8Array>()
  /** Each user's files; the first user's are files. */
  private spaces = new Map<string, Map<string, Uint8Array>>()
  /** The user of each device (token); a device not named here is the first user's. */
  private devices = new Map<string, string>()
  /** Who owns each board (the first account to push it), and who else is on it. */
  private owners = new Map<string, string>()
  private members = new Map<string, Set<string>>()
  /** <board>/<user>: on the board by its link while "Anyone can edit" is off, so the board answers a push 403. */
  readonly viewers = new Set<string>()
  quotaBytes: number = LIMITS.quotaBytes
  /** Cloudflare's own body limit before the Worker runs (a plain 413, not a SyncError); null: none. */
  edgeBytes: number | null = null
  /**
   * Answer a check in the files form with presigned urls on another origin (https://r2.test), as a server with R2 keys
   * does: a PUT there needs no token and must send the signed content-length; the object counts only after a commit.
   */
  presign = false
  /** What the presigned PUTs left in the bucket, by name, before (or without) a commit. */
  readonly objects = new Map<string, Uint8Array>()
  private replicas = new Map<string, BoardReplica>()

  constructor(readonly userId = 'user-0001') {
    this.spaces.set(userId, this.files)
  }

  /** These devices (tokens) belong to another account. */
  user(userId: string, ...tokens: string[]) {
    for (const t of tokens) this.devices.set(t, userId)
    if (!this.spaces.has(userId)) this.spaces.set(userId, new Map())
  }

  /** A user's files. */
  space(userId: string) {
    let s = this.spaces.get(userId)
    if (!s) this.spaces.set(userId, (s = new Map()))
    return s
  }

  /** The owner adds a member, as an invite that bound at the member's library read. */
  share(boardId: string, member: string) {
    this.members.set(boardId, new Set([...(this.members.get(boardId) ?? []), member]))
  }

  /** The owner removes a member, or a member leaves: from now on the board answers that account 404. */
  unshare(boardId: string, member: string) {
    this.members.get(boardId)?.delete(member)
  }

  private who(token: string) {
    return this.devices.get(token) ?? this.userId
  }

  private person(id: string): Person {
    return { id: UserId.parse(id), name: 'Person ' + id, email: id + '@friday.test', image: null }
  }

  /** The people on a board: its owner first. Empty for a board nobody pushed yet. */
  private on(boardId: string): string[] {
    const owner = this.owners.get(boardId)
    return owner ? [owner, ...(this.members.get(boardId) ?? [])] : []
  }

  /** access() in apps/api/src/share/access.ts: a board nobody has pushed belongs to whoever asks. */
  private reaches(user: string, boardId: string) {
    return !this.owners.has(boardId) || this.on(boardId).includes(user)
  }

  replica(boardId: string) {
    let r = this.replicas.get(boardId)
    if (!r) this.replicas.set(boardId, (r = new BoardReplica(deps(new DatabaseSync(':memory:')))))
    return r
  }

  /** The board's cloud copy is replaced by an empty one with a new epoch. */
  replace(boardId: string) {
    this.replicas.set(boardId, new BoardReplica(deps(new DatabaseSync(':memory:'))))
  }

  records(boardId: string): StoredRecord[] {
    const out: StoredRecord[] = []
    for (let after = Rev.parse(0); ; ) {
      const page = this.replica(boardId).pull(after)
      out.push(...page.records)
      if (!page.more) return out
      after = page.next
    }
  }

  /** The board's live elements on the server, by id. */
  scene(boardId: string) {
    const live = this.records(boardId).filter((r) => r.kind === ELEMENT_KIND && !r.deleted).map((r) => ({ id: r.id, ...decodeElement(r.data)! }))
    return Object.fromEntries(live.sort((a, b) => (a.id < b.id ? -1 : 1)).map((e) => [e.id, { z: e.z, el: e.el }]))
  }

  rev(boardId: string) {
    return this.replica(boardId).pull(Rev.parse(0), 0).rev
  }

  pushes(token?: string) {
    return this.seen.filter((s) => s.route === 'push' && (!token || s.token === token)).map((s) => PushRequest.parse(JSON.parse(s.body!)))
  }

  /** The files the user sent, by name (what check and get see). */
  sent() {
    return this.seen.filter((s) => s.route === 'put').map((s) => s.name!)
  }

  /** The engine's upload (upload.ts) into this fake: a file is read whole here, which a test can afford. */
  upload: Upload = async (url, headers, body) => {
    const bytes = body instanceof Uint8Array ? body : readFileSync(body.path).subarray(0, body.size)
    const res = await this.fetch(url, { method: 'PUT', headers, body: bytes as Uint8Array<ArrayBuffer> })
    return { status: res.status, text: await res.text() }
  }

  fetch = async (input: URL, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers)
    const m = /^\/v1\/boards\/([0-9a-z]+)\/(push|pull)$/.exec(input.pathname)
    const b = /^\/v1\/boards\/([0-9a-z]+)\/files\/([^/]+)$/.exec(input.pathname)
    const f = b ? [b[0], b[2]] : /^\/v1\/files\/([^/]+)$/.exec(input.pathname)
    const method = (init.method ?? 'GET').toUpperCase()
    const route = m ? (m[2] as 'push' | 'pull') : input.pathname === '/v1/library' ? 'library' : f?.[1] === 'check' && method === 'POST' ? 'check' : f && method === 'PUT' && !b ? 'put' : f && method === 'POST' && !b ? 'commit' : f && method === 'GET' ? 'get' : null
    if (!route) return refuse(404, 'not-found')
    const after = input.searchParams.get('after')
    const seen: Seen = { route, boardId: m?.[1] ?? b?.[1] ?? null, name: route === 'put' || route === 'get' || route === 'commit' ? f![1] : null, token: headers.get('authorization')?.replace(/^Bearer /, '') ?? '', body: typeof init.body === 'string' ? init.body : null, after: after === null ? null : Number(after) }
    this.seen.push(seen)
    const plan = this.plan?.(seen)
    if (plan === 'offline') throw new TypeError('fetch failed')
    if (plan === 'hang') return new Promise(() => {})
    if (typeof plan === 'object') return refuse(plan.status, plan.code)
    // net.fetch sends a content-length for a body it can measure, and Cloudflare reads it before the Worker runs
    const body = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : typeof init.body === 'string' ? new TextEncoder().encode(init.body) : init.body instanceof Uint8Array ? init.body : null
    if (this.edgeBytes !== null && body && body.length > this.edgeBytes) return new Response('<html>413 Request Entity Too Large</html>', { status: 413, headers: { 'content-type': 'text/html' } })
    const answer = route === 'check' || route === 'put' || route === 'commit' || route === 'get' ? this.file(seen, headers, input, body) : this.serve(seen, headers)
    if (plan === 'lost') throw new TypeError('fetch failed')
    if (plan === 'hang-after') return new Promise(() => {})
    return answer
  }

  /** apps/api/src/sync/files.ts, check by check, in its order. body null: no content-length (no body, or a stream sent chunked). */
  private file(s: Seen, headers: Headers, url: URL, body: Uint8Array | null): Response {
    const device = DeviceId.safeParse(s.token)
    if (!device.success && url.origin !== 'https://r2.test') return refuse(401, 'unauthorized')
    if (headers.get(PROTOCOL_HEADER) !== String(PROTOCOL) && url.origin !== 'https://r2.test') return refuse(426, 'upgrade-required')
    // a presigned PUT carries no token: it only leaves an object, which counts once the uploader's commit names it
    const user = this.who(s.token)
    const files = this.space(user)
    // the board routes: a board the caller is on, and the files of everyone on it (apps/api/src/share/access.ts boardFile)
    if (s.boardId !== null && !this.reaches(user, s.boardId)) return refuse(404, 'not-found')
    const board = s.boardId === null ? [files] : this.on(s.boardId).map((u) => this.space(u))
    const has = (n: string) => board.some((sp) => sp.has(n))
    const used = () => [...files.values()].reduce((n, b) => n + b.length, 0)
    if (s.route === 'check') {
      if (Buffer.byteLength(s.body ?? '') > LIMITS.checkNames * 128) return refuse(413, 'too-large')
      let raw: unknown = null
      try { raw = JSON.parse(s.body ?? '') } catch { /* refused below */ }
      const req = FilesCheckRequest.safeParse(raw)
      if (!req.success) return refuse(400, 'bad-request')
      const sizes = new Map('files' in req.data ? req.data.files.map((x) => [x.name as string, x.size]) : [])
      const names = 'files' in req.data ? [...sizes.keys()] : [...new Set(req.data.names)]
      const target = (name: string) => this.presign && sizes.has(name)
        ? { name, url: 'https://r2.test/v1/files/' + name + '?X-Amz-Signature=fake', method: 'PUT', headers: { 'content-length': String(sizes.get(name)) } }
        : { name, url: new URL('/v1/files/' + name, url).href, method: 'PUT' }
      return json(200, { missing: names.filter((n) => !has(n)).map(target), usedBytes: used(), quotaBytes: this.quotaBytes })
    }
    const name = FileName.safeParse(s.name)
    if (!name.success) return refuse(400, 'bad-request')
    if (s.route === 'put' && url.origin === 'https://r2.test') {
      // R2 checks the signed content-length; it keeps the object, which counts for nothing until a commit
      if (!body || String(body.length) !== headers.get('content-length')) return new Response('<Error><Code>SignatureDoesNotMatch</Code></Error>', { status: 403 })
      this.objects.set(name.data, body.slice())
      return new Response(null, { status: 200 })
    }
    if (s.route === 'commit') {
      const had = files.get(name.data)
      if (had) return json(200, { name: name.data, size: had.length })
      const object = this.objects.get(name.data)
      if (!object) return refuse(404, 'not-found')
      const { sha256 } = fileKind(name.data)
      if (object.length > LIMITS.fileBytes || (sha256 && createHash('sha256').update(object).digest('hex') !== sha256)) {
        this.objects.delete(name.data)
        return refuse(object.length > LIMITS.fileBytes ? 413 : 400, object.length > LIMITS.fileBytes ? 'too-large' : 'bad-request')
      }
      if (used() + object.length > this.quotaBytes) return refuse(413, 'quota')
      this.objects.delete(name.data)
      files.set(name.data, object)
      return json(200, { name: name.data, size: object.length })
    }
    if (s.route === 'get') {
      const bytes = board.find((sp) => sp.has(name.data))?.get(name.data)
      if (!bytes) return refuse(404, 'not-found')
      return new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(), { status: 200, headers: { 'content-type': fileKind(name.data).contentType, 'content-length': String(bytes.length) } })
    }
    if (body === null) return refuse(411, 'bad-request')
    if (!body.length) return refuse(400, 'bad-request')
    if (body.length > LIMITS.fileBytes) return refuse(413, 'too-large')
    const had = files.get(name.data)
    if (had) return json(200, { name: name.data, size: had.length })
    if (used() + body.length > this.quotaBytes) return refuse(413, 'quota')
    const { sha256 } = fileKind(name.data)
    if (sha256 && createHash('sha256').update(body).digest('hex') !== sha256) return refuse(400, 'bad-request')
    files.set(name.data, body.slice())
    return json(200, { name: name.data, size: body.length })
  }

  private serve(s: Seen, headers: Headers): Response {
    const device = DeviceId.safeParse(s.token)
    if (!device.success) return refuse(401, 'unauthorized')
    if (headers.get(PROTOCOL_HEADER) !== String(PROTOCOL)) return refuse(426, 'upgrade-required')
    const user = this.who(s.token)
    if (s.route === 'library') {
      const boards = [...this.replicas].flatMap(([id, r]) => {
        const i = r.index()
        if (!i || !this.on(id).includes(user)) return []
        const members = [...(this.members.get(id) ?? [])]
        const owner = this.owners.get(id)!
        return [{ id, ...i, ...(members.length ? { shared: { role: owner === user ? 'owner' : this.viewers.has(id + '/' + user) ? 'viewer' : 'member', owner: this.person(owner), members: members.map((u) => this.person(u)) } } : {}) }]
      })
      return json(200, { userId: user, boards })
    }
    if (!this.reaches(user, s.boardId!)) return refuse(404, 'not-found')
    if (s.route === 'pull') return json(200, this.replica(s.boardId!).pull(Rev.parse(s.after ?? 0), this.pageLength))
    if (this.viewers.has(s.boardId + '/' + user)) return refuse(403, 'forbidden')
    if (Buffer.byteLength(s.body ?? '') > LIMITS.pushBytes) return refuse(413, 'too-large')
    const req = PushRequest.safeParse(JSON.parse(s.body ?? 'null'))
    if (!req.success) return refuse(400, 'bad-request')
    if (!this.owners.has(s.boardId!)) this.owners.set(s.boardId!, user)
    const answer = this.replica(s.boardId!).push(req.data, device.data, UserId.parse(user))
    const won = new Set(answer.applied.map((r) => r.kind + '/' + r.id))
    for (const op of req.data.ops) {
      if (op.kind === ELEMENT_KIND && won.has(op.kind + '/' + op.id)) this.applied.add(op.id + ':' + (op.deleted ? 'deleted' : decodeElement(op.data)!.el))
    }
    return json(200, answer)
  }
}

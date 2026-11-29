// friday-api's three sync routes for one user, in process, over the real BoardReplica on node:sqlite. A test can
// make it drop an answer, fail, hang or refuse on demand (plan), and read what it was sent (seen) and what it has.
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { decodeElement, DeviceId, ELEMENT_KIND, LIMITS, PROTOCOL, PROTOCOL_HEADER, PushRequest, Rev, type StoredRecord } from '@friday/sync'
import { BoardReplica, type ReplicaDeps, type SqlValue } from '@friday/sync/replica'

/**
 * What happens to one request. offline: it never reaches the server. lost: the server does the work and the answer
 * never arrives. hang / hang-after: no answer ever, before or after the server does the work (a crash at that point).
 */
export type Plan = 'offline' | 'lost' | 'hang' | 'hang-after' | { status: number; code: string }
export interface Seen { route: 'push' | 'pull' | 'library'; boardId: string | null; token: string; body: string | null; after: number | null }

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
  private replicas = new Map<string, BoardReplica>()

  constructor(readonly userId = 'user-0001') {}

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

  fetch = async (input: URL, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers)
    const m = /^\/v1\/boards\/([0-9a-z]+)\/(push|pull)$/.exec(input.pathname)
    const route = m ? (m[2] as 'push' | 'pull') : input.pathname === '/v1/library' ? 'library' : null
    if (!route) return refuse(404, 'not-found')
    const after = input.searchParams.get('after')
    const seen: Seen = { route, boardId: m?.[1] ?? null, token: headers.get('authorization')?.replace(/^Bearer /, '') ?? '', body: typeof init.body === 'string' ? init.body : null, after: after === null ? null : Number(after) }
    this.seen.push(seen)
    const plan = this.plan?.(seen)
    if (plan === 'offline') throw new TypeError('fetch failed')
    if (plan === 'hang') return new Promise(() => {})
    if (typeof plan === 'object') return refuse(plan.status, plan.code)
    const answer = this.serve(seen, headers)
    if (plan === 'lost') throw new TypeError('fetch failed')
    if (plan === 'hang-after') return new Promise(() => {})
    return answer
  }

  private serve(s: Seen, headers: Headers): Response {
    const device = DeviceId.safeParse(s.token)
    if (!device.success) return refuse(401, 'unauthorized')
    if (headers.get(PROTOCOL_HEADER) !== String(PROTOCOL)) return refuse(426, 'upgrade-required')
    if (s.route === 'library') {
      const boards = [...this.replicas].flatMap(([id, r]) => {
        const i = r.index()
        return i ? [{ id, ...i }] : []
      })
      return json(200, { userId: this.userId, boards })
    }
    if (s.route === 'pull') return json(200, this.replica(s.boardId!).pull(Rev.parse(s.after ?? 0), this.pageLength))
    if (Buffer.byteLength(s.body ?? '') > LIMITS.pushBytes) return refuse(413, 'too-large')
    const req = PushRequest.safeParse(JSON.parse(s.body ?? 'null'))
    if (!req.success) return refuse(400, 'bad-request')
    const answer = this.replica(s.boardId!).push(req.data, device.data)
    const won = new Set(answer.applied.map((r) => r.kind + '/' + r.id))
    for (const op of req.data.ops) {
      if (op.kind === ELEMENT_KIND && won.has(op.kind + '/' + op.id)) this.applied.add(op.id + ':' + (op.deleted ? 'deleted' : decodeElement(op.data)!.el))
    }
    return json(200, answer)
  }
}

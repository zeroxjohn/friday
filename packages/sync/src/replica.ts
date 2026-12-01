import type { z } from 'zod'
import { Epoch, LIMITS, PushResponse, Rev, type DeviceId, type Op, type PullResponse, type PushRequest, type StoredRecord, type UserId } from './protocol'
import { BOARD_CREATED, BOARD_KIND, BOARD_TITLE, BOARD_TRASH, BoardCreated, BoardTitle, BoardTrash, ELEMENT_KIND, NOTEBOOK_KIND } from './records'

/**
 * The rules of a board's cloud copy (docs/sync.md), over a tiny SQL interface: the Durable Object passes its own
 * storage, tests pass node:sqlite. Every record is a compare-and-set register named by (kind, id).
 */
export type SqlValue = string | number | null
export interface Sql { exec<T = Record<string, SqlValue>>(query: string, ...bindings: SqlValue[]): T[] }
export interface ReplicaDeps { sql: Sql; tx<T>(fn: () => T): T; now(): number; newEpoch(): string }
export interface BoardIndex { rev: Rev; title: string; createdAt: number; updatedAt: number; deletedAt: number | null }

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS records_rev ON records(rev)',
  'CREATE TABLE IF NOT EXISTS receipts (rev INTEGER PRIMARY KEY, command_id TEXT NOT NULL UNIQUE, device_id TEXT NOT NULL, at INTEGER NOT NULL, applied TEXT NOT NULL, refused TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
]
/** A receipt outlives both the last 500 revs and 30 days, so a device that lost an answer can still resend. */
const KEEP_RECEIPTS = 500
const KEEP_RECEIPT_MS = 30 * 864e5

const Refs = PushResponse.shape.applied
type Ref = z.infer<typeof Refs>[number]
type RecordRow = { kind: string; id: string; rev: Rev; deleted: number; data: string; author: UserId | null }
const COLUMNS = 'kind, id, rev, deleted, data, author'
/** The board records only the owner writes (docs/share-v2.md): trashing the board, and when it was made. */
const OWNER_ONLY = new Set([BOARD_TRASH, BOARD_CREATED])
const toStored = (r: RecordRow): StoredRecord => ({ kind: r.kind, id: r.id, rev: r.rev, deleted: r.deleted === 1, data: r.data, ...(r.author === null ? {} : { by: r.author }) })

export class BoardReplica {
  private readonly deps: ReplicaDeps
  private readonly epoch: Epoch

  constructor(deps: ReplicaDeps) {
    this.deps = deps
    for (const q of SCHEMA) deps.sql.exec(q)
    // a board made before records had an author gets the column once; its stored versions keep no author
    if (!deps.sql.exec<{ name: string }>('PRAGMA table_info(records)').some((c) => c.name === 'author')) deps.sql.exec('ALTER TABLE records ADD COLUMN author TEXT')
    this.epoch = deps.tx(() => {
      const stored = this.meta('epoch')
      if (stored !== null) return Epoch.parse(stored)
      const epoch = Epoch.parse(deps.newEpoch())
      this.setMeta('epoch', epoch)
      return epoch
    })
  }

  /**
   * One transaction. Each op applies only when the stored record did not change after op.base. by: the account that
   * pushes, kept on every record this push writes and returned as the record's by. member: a member of a shared board
   * pushes, so an op on an owner-only board record is refused whatever its base, and comes back as the stored record
   * (a rev 0 tombstone when there is none), so the member's app puts it back.
   */
  push(req: PushRequest, deviceId: DeviceId, by: UserId | null = null, member = false): PushResponse {
    const { sql } = this.deps
    return this.deps.tx(() => {
      const receipt = sql.exec<{ rev: Rev; applied: string; refused: string }>('SELECT rev, applied, refused FROM receipts WHERE command_id = ?', req.commandId)[0]
      if (receipt) {
        const refused = Refs.parse(JSON.parse(receipt.refused)).flatMap((r) => this.record(r.kind, r.id))
        return { epoch: this.epoch, prev: Rev.parse(receipt.rev - 1), rev: receipt.rev, applied: Refs.parse(JSON.parse(receipt.applied)), refused }
      }
      const rev = this.rev()
      const applied: Ref[] = []
      const refused: StoredRecord[] = []
      const writes: Op[] = []
      for (const op of new Map(req.ops.map((op) => [`${op.kind}/${op.id}`, op])).values()) {
        const [stored] = this.record(op.kind, op.id)
        if (member && op.kind === BOARD_KIND && OWNER_ONLY.has(op.id)) {
          refused.push(stored ?? { kind: op.kind, id: op.id, rev: Rev.parse(0), deleted: true, data: '' })
          continue
        }
        if (stored && stored.rev > op.base) {
          refused.push(stored)
          continue
        }
        applied.push({ kind: op.kind, id: op.id })
        if (stored || !op.deleted) writes.push(op)
      }
      if (!writes.length) return { epoch: this.epoch, prev: rev, rev, applied, refused }
      const next = Rev.parse(rev + 1)
      const at = this.deps.now()
      for (const op of writes) {
        sql.exec(`INSERT INTO records(kind, id, rev, deleted, data, author) VALUES(?, ?, ?, ?, ?, ?)
          ON CONFLICT(kind, id) DO UPDATE SET rev = excluded.rev, deleted = excluded.deleted, data = excluded.data, author = excluded.author`, op.kind, op.id, next, op.deleted ? 1 : 0, op.data, by)
      }
      sql.exec('INSERT INTO receipts(rev, command_id, device_id, at, applied, refused) VALUES(?, ?, ?, ?, ?, ?)', next, req.commandId, deviceId, at,
        JSON.stringify(applied), JSON.stringify(refused.map(({ kind, id }) => ({ kind, id }))))
      this.setMeta('rev', String(next))
      this.setMeta('updated_at', String(at))
      sql.exec('DELETE FROM receipts WHERE rev <= ? AND at < ?', next - KEEP_RECEIPTS, at - KEEP_RECEIPT_MS)
      return { epoch: this.epoch, prev: rev, rev: next, applied, refused }
    })
  }

  /** Every record newer than after, in whole revs: a page ends with the first rev that takes it past pageLength. */
  pull(after: Rev, pageLength: number = LIMITS.pullPageLength): PullResponse {
    const { sql } = this.deps
    return this.deps.tx(() => {
      const rev = this.rev()
      let length = 0
      let last: Rev | null = null
      for (const r of sql.exec<{ rev: Rev; length: number }>('SELECT rev, sum(length(data)) AS length FROM records WHERE rev > ? GROUP BY rev ORDER BY rev', after)) {
        if (length > pageLength) break
        length += r.length
        last = r.rev
      }
      if (last === null) return { epoch: this.epoch, rev, next: rev, more: false, records: [] }
      const records = sql.exec<RecordRow>(`SELECT ${COLUMNS} FROM records WHERE rev > ? AND rev <= ? ORDER BY rev, kind, id`, after, last).map(toStored)
      return { epoch: this.epoch, rev, next: last, more: last < rev, records }
    })
  }

  /** The board's row in the account index. null until the board has a title. */
  index(): BoardIndex | null {
    return this.deps.tx(() => {
      const value = <T>(id: string, schema: z.ZodType<T>): T | null => {
        const [r] = this.record(BOARD_KIND, id)
        if (!r || r.deleted) return null
        try {
          const parsed = schema.safeParse(JSON.parse(r.data))
          return parsed.success ? parsed.data : null
        } catch {
          return null
        }
      }
      const title = value(BOARD_TITLE, BoardTitle)
      if (title === null) return null
      const updatedAt = Number(this.meta('updated_at'))
      return { rev: this.rev(), title, createdAt: value(BOARD_CREATED, BoardCreated) ?? updatedAt, updatedAt, deletedAt: value(BOARD_TRASH, BoardTrash) }
    })
  }

  /** Where the board is now: what a live bell says (live.ts). */
  head(): { epoch: Epoch; rev: Rev } {
    return { epoch: this.epoch, rev: this.rev() }
  }

  /**
   * Whether the board uses the file with this sha256 now: a live shape or notebook record names it. The check that lets
   * a person who may read the board, but does not own its files, read exactly the files the board shows.
   */
  draws(sha256: string): boolean {
    return this.deps.sql.exec('SELECT 1 AS found FROM records WHERE deleted = 0 AND kind IN (?, ?) AND instr(data, ?) > 0 LIMIT 1', ELEMENT_KIND, NOTEBOOK_KIND, sha256).length > 0
  }

  private record(kind: string, id: string): StoredRecord[] {
    return this.deps.sql.exec<RecordRow>(`SELECT ${COLUMNS} FROM records WHERE kind = ? AND id = ?`, kind, id).map(toStored)
  }

  private rev(): Rev {
    return Rev.parse(Number(this.meta('rev') ?? 0))
  }

  private meta(key: string): string | null {
    return this.deps.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value ?? null
  }

  private setMeta(key: string, value: string) {
    this.deps.sql.exec('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value)
  }
}

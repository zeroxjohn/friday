import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ReplicaDeps, SqlValue } from '../src/replica'

/** BoardReplica's deps over node:sqlite, the way the Durable Object passes its own storage. */
export function sqliteDeps(db: DatabaseSync, now: () => number = () => 1_000): ReplicaDeps {
  return {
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
    now,
    newEpoch: () => randomUUID(),
  }
}

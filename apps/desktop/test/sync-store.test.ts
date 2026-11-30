// What sync adds to the board library: migration 8 and the store's three sync writes (takeRemote, adopt,
// restoreConflict). The engine on top of them is in sync.test.ts.
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../src/main/boards/schema'
import { BoardStore, type RemoteElement } from '../src/main/boards/store'

const rect = (id: string, x = 0) => ({ id, type: 'rectangle', x, y: 0, width: 10, height: 10 })
const remote = (id: string, rev: number, x = 0, deleted = false): RemoteElement => ({ id, rev, deleted, z: 'V', data: JSON.stringify(rect(id, x)) })
const xs = (s: BoardStore, id: string) => Object.fromEntries((JSON.parse(s.open(id).elements) as { id: string; x: number }[]).map((e) => [e.id, e.x]))
const events = (s: BoardStore, id: string) => s.db.prepare('SELECT seq, type, actor, payload FROM board_events WHERE board_id = ? ORDER BY seq').all(id) as { seq: number; type: string; actor: string; payload: string }[]
const take = (s: BoardStore, boardId: string, elements: RemoteElement[], cursor = 1) => s.takeRemote({ boardId, epoch: 'epoch-0001', cursor, elements, registers: [], settle: false })

describe('sync in the board library', () => {
  let dir = ''
  let t = 1_000
  const open = () => new BoardStore(join(dir, 'friday.db'), () => (t += 1000))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const fresh = () => {
    dir = mkdtempSync(join(tmpdir(), 'friday-sync-store-'))
    return open()
  }

  it('migration 8 keeps a library from the previous schema as it was', () => {
    dir = mkdtempSync(join(tmpdir(), 'friday-sync-store-'))
    const db = new DatabaseSync(join(dir, 'friday.db'))
    for (const m of MIGRATIONS.slice(0, 7)) db.exec(m)
    db.exec('PRAGMA user_version = 7')
    db.exec("INSERT INTO boards(id, title, created_at, updated_at, rev, element_count) VALUES('b1', 'Plan', 1, 2, 3, 1)")
    db.prepare('INSERT INTO elements(board_id, id, z, rev, deleted, data) VALUES(?, ?, ?, ?, ?, ?)').run('b1', 'r1', 'V', 2, 0, JSON.stringify(rect('r1', 5)))
    db.prepare('INSERT INTO elements(board_id, id, z, rev, deleted, data) VALUES(?, ?, ?, ?, ?, ?)').run('b1', 'r2', 'W', 3, 1, JSON.stringify(rect('r2')))
    db.close()
    const s = open()
    expect(s.list().boards.map((b) => [b.id, b.title, b.rev, b.elementCount])).toEqual([['b1', 'Plan', 3, 1]])
    expect(xs(s, 'b1')).toEqual({ r1: 5 })
    s.close()
  })

  it('migration 11 pulls every board again from 0, so the notebook records an older build skipped arrive', () => {
    dir = mkdtempSync(join(tmpdir(), 'friday-sync-store-'))
    const db = new DatabaseSync(join(dir, 'friday.db'))
    for (const m of MIGRATIONS.slice(0, 10)) db.exec(m)
    db.exec('PRAGMA user_version = 10')
    db.exec("INSERT INTO boards(id, title, created_at, updated_at, rev, element_count) VALUES('b1', 'Plan', 1, 2, 3, 0)")
    db.exec("INSERT INTO sync_boards(board_id, epoch, cursor) VALUES('b1', 'epoch-0001', 7)")
    db.close()
    const s = open()
    expect(s.db.prepare('SELECT epoch, cursor FROM sync_boards').all()).toEqual([{ epoch: 'epoch-0001', cursor: 0 }])
    expect((s.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.length)
    s.close()
  })

  it('takeRemote writes one rev and one sync event, and a record it already has changes nothing', () => {
    const s = fresh()
    const b = s.create({})
    expect(take(s, b.id, [remote('r1', 4, 50), remote('r2', 5, 7)], 5)).toEqual({ rev: 1, put: [{ id: 'r1', z: 'V', el: rect('r1', 50) }, { id: 'r2', z: 'V', el: rect('r2', 7) }], del: [] })
    expect(xs(s, b.id)).toEqual({ r1: 50, r2: 7 })
    expect(s.get(b.id)?.elementCount).toBe(2)
    expect(events(s, b.id).map((e) => [e.type, e.actor])).toEqual([['board.created', 'user'], ['scene.patched', 'sync']])
    expect(take(s, b.id, [remote('r1', 4, 99), remote('r2', 3, 99)], 6)).toEqual({ rev: 1, put: [], del: [] })
    expect(take(s, b.id, [remote('r2', 6, 7, true)], 6)).toEqual({ rev: 2, put: [], del: ['r2'] })
    expect(xs(s, b.id)).toEqual({ r1: 50 })
    s.close()
  })

  it('takeRemote keeps a local change that lost in a scene.conflict event, and Restore puts it back once', () => {
    const s = fresh()
    const b = s.create({})
    take(s, b.id, [remote('r1', 3, 10), remote('r2', 3, 20)], 3)
    s.patch({ id: b.id, baseRev: 1, put: [{ id: 'r1', z: 'V', el: rect('r1', 11) }], del: ['r2'] })
    expect(take(s, b.id, [remote('r1', 4, 40), remote('r2', 4, 41)], 4)?.put.map((p) => p.id)).toEqual(['r1', 'r2'])
    expect(xs(s, b.id)).toEqual({ r1: 40, r2: 41 })
    const conflict = events(s, b.id).filter((e) => e.type === 'scene.conflict')
    expect(conflict.map((e) => JSON.parse(e.payload))).toEqual([{ losers: [
      { id: 'r1', z: 'V', deleted: false, data: JSON.stringify(rect('r1', 11)) },
      { id: 'r2', z: 'V', deleted: true, data: JSON.stringify(rect('r2', 20)) },
    ] }])
    expect(s.restoreConflict(b.id, conflict[0].seq)).toEqual({ rev: 4, put: [{ id: 'r1', z: 'V', el: rect('r1', 11) }], del: ['r2'] })
    expect(xs(s, b.id)).toEqual({ r1: 11 })
    expect(s.restoreConflict(b.id, conflict[0].seq)).toEqual({ rev: 4, put: [], del: [] })
    expect(events(s, b.id).filter((e) => e.type === 'scene.patched' && e.actor === 'user')).toHaveLength(2)
    s.close()
  })

  it('takeConflicts offers each scene.conflict event once, oldest first, also after friday restarts', () => {
    const s = fresh()
    const b = s.create({})
    take(s, b.id, [remote('r1', 3), remote('r2', 3)], 3)
    const mine = (...els: ReturnType<typeof rect>[]) => s.patch({ id: b.id, baseRev: s.get(b.id)!.rev, put: els.map((el) => ({ id: el.id, z: 'V', el })), del: [] })
    mine(rect('r1', 11))
    const first = take(s, b.id, [remote('r1', 4, 40)], 4)?.conflict
    mine(rect('r1', 12), rect('r2', 12))
    const second = take(s, b.id, [remote('r1', 5, 50), remote('r2', 5, 50)], 5)?.conflict
    const seqs = events(s, b.id).filter((e) => e.type === 'scene.conflict').map((e) => e.seq)
    expect([first, second]).toEqual([{ seq: seqs[0], count: 1 }, { seq: seqs[1], count: 2 }])
    expect(s.takeConflicts(b.id)).toEqual([first, second])
    expect(s.takeConflicts(b.id)).toEqual([])
    mine(rect('r2', 13))
    const third = take(s, b.id, [remote('r2', 6, 60)], 6)?.conflict
    s.close()
    const again = open()
    expect(again.takeConflicts(b.id)).toEqual([third])
    expect(again.takeConflicts(b.id)).toEqual([])
    again.close()
  })

  it('takeRemote: the same content on both sides is not a conflict and is not written again', () => {
    const s = fresh()
    const b = s.create({})
    take(s, b.id, [remote('r1', 3, 10)], 3)
    s.patch({ id: b.id, baseRev: 1, put: [{ id: 'r1', z: 'V', el: rect('r1', 12) }], del: [] })
    expect(take(s, b.id, [remote('r1', 5, 12)], 5)).toEqual({ rev: 2, put: [], del: [] })
    expect(events(s, b.id).map((e) => e.type)).toEqual(['board.created', 'scene.patched', 'scene.patched'])
    s.close()
  })

  it('takeRemote takes the title and trash registers, and nothing for a purged board', () => {
    const s = fresh()
    const b = s.create({ title: 'Plan' })
    const reg = (id: 'title' | 'trash', rev: number, value: string | number | null) => s.takeRemote({ boardId: b.id, epoch: 'epoch-0001', cursor: rev, elements: [], registers: [{ id, rev, value }], settle: false })
    reg('title', 2, 'Plan v2')
    reg('title', 1, 'Older')
    expect(s.get(b.id)?.title).toBe('Plan v2')
    reg('trash', 3, 5_000)
    expect(s.list().trash.map((x) => [x.title, x.deletedAt])).toEqual([['Plan v2', 5_000]])
    expect(events(s, b.id).map((e) => [e.type, e.actor])).toEqual([['board.created', 'user'], ['board.renamed', 'sync'], ['board.trashed', 'sync']])
    s.purge(b.id)
    expect(reg('trash', 4, null)).toBeNull()
    s.close()
  })

  it('a take inside an outer transaction that fails leaves nothing behind', () => {
    const s = fresh()
    const b = s.create({})
    expect(() => s.tx(() => {
      take(s, b.id, [remote('r1', 3, 10)], 3)
      throw new Error('crash before commit')
    })).toThrow('crash before commit')
    expect(xs(s, b.id)).toEqual({})
    expect(s.get(b.id)?.rev).toBe(0)
    s.close()
  })

  it("adopt adds another device's board under its id, empty until its pull", () => {
    const s = fresh()
    s.adopt({ id: 'mzz00001abcdef', title: 'From the MacBook', createdAt: 100, updatedAt: 200 })
    expect(s.list().boards.map((x) => [x.id, x.title, x.createdAt, x.updatedAt, x.elementCount])).toEqual([['mzz00001abcdef', 'From the MacBook', 100, 200, 0]])
    s.close()
  })
})

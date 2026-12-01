import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { DeviceId, PushRequest, Rev, UserId, type StoredRecord } from '../src/protocol'
import { BOARD_CREATED, BOARD_KIND, BOARD_TITLE, BOARD_TRASH, ELEMENT_KIND, encodeElement, NOTEBOOK_KIND, ZKey } from '../src/records'
import { BoardReplica } from '../src/replica'
import { sqliteDeps } from './sqlite'

const M = DeviceId.parse('macbook-0001')
const S = DeviceId.parse('station-0001')
const open = (now?: () => number) => new BoardReplica(sqliteDeps(new DatabaseSync(':memory:'), now))
const el = (id: string, label: string) => encodeElement({ z: ZKey.parse('a1'), el: JSON.stringify({ id, type: 'rectangle', label }) })
const ref = (id: string, kind = ELEMENT_KIND) => ({ kind, id })
const rec = (id: string, rev: number, data: string, deleted = false, kind = ELEMENT_KIND) => ({ kind, id, rev, deleted, data })
type Rec = ReturnType<typeof rec>

type OpIn = { id: string; base: number; kind?: string; deleted?: boolean; data?: string }
const req = (commandId: string, ops: OpIn[]) => PushRequest.parse({ commandId, ops: ops.map((o) => ({ kind: ELEMENT_KIND, deleted: false, data: '{}', ...o })) })

const pullAll = (r: BoardReplica, after = 0, pageLength?: number) => {
  const records: StoredRecord[] = []
  for (let cursor = Rev.parse(after); ; ) {
    const page = r.pull(cursor, pageLength)
    records.push(...page.records)
    if (!page.more) return { records, next: page.next }
    cursor = page.next
  }
}

describe('BoardReplica push', () => {
  it('runs the worked example: the first push wins, a lost answer is resent', () => {
    const r = open()
    for (let i = 1; i <= 41; i++) r.push(req(`command-${i}`, [i === 30 ? { id: 'box', base: 0, data: el('box', 'Box') } : { id: 'note', base: i - 1 }]), M)
    const epoch = r.pull(Rev.parse(0)).epoch

    const renamed = el('box', 'Renamed')
    expect(r.push(req('command-s1', [{ id: 'box', base: 30, data: renamed }]), S)).toEqual({ epoch, prev: 41, rev: 42, applied: [ref('box')], refused: [] })

    const arrow = el('arrow', '')
    const c1 = req('command-c1', [{ id: 'box', base: 30, data: el('box', 'Moved') }, { id: 'arrow', base: 0, data: arrow }])
    const answer = r.push(c1, M)
    expect(answer).toEqual({ epoch, prev: 42, rev: 43, applied: [ref('arrow')], refused: [rec('box', 42, renamed)] })

    expect(r.pull(Rev.parse(41))).toEqual({ epoch, rev: 43, next: 43, more: false, records: [rec('box', 42, renamed), rec('arrow', 43, arrow)] })
    expect(r.pull(Rev.parse(42))).toEqual({ epoch, rev: 43, next: 43, more: false, records: [rec('arrow', 43, arrow)] })

    expect(r.push(c1, M)).toEqual(answer)
    expect(r.pull(Rev.parse(41))).toEqual({ epoch, rev: 43, next: 43, more: false, records: [rec('box', 42, renamed), rec('arrow', 43, arrow)] })
  })

  it('answers a resent commandId from its receipt and writes once', () => {
    const r = open()
    const c = req('command-1', [{ id: 'x', base: 0, data: 'one' }])
    const first = r.push(c, M)
    expect(first).toMatchObject({ prev: 0, rev: 1, applied: [ref('x')], refused: [] })
    expect(r.push(c, M)).toEqual(first)
    expect(pullAll(r)).toEqual({ records: [rec('x', 1, 'one')], next: 1 })
  })

  it('answers a resent commandId with what is stored now for its refused records', () => {
    const r = open()
    r.push(req('command-m1', [{ id: 'x', base: 0, data: 'm1' }]), M)
    const s1 = req('command-s1', [{ id: 'x', base: 0, data: 's1' }, { id: 'y', base: 0, data: 's1' }])
    const first = r.push(s1, S)
    expect(first).toMatchObject({ prev: 1, rev: 2, applied: [ref('y')], refused: [rec('x', 1, 'm1')] })
    r.push(req('command-m2', [{ id: 'x', base: 1, data: 'm2' }]), M)
    expect(r.push(s1, S)).toEqual({ ...first, refused: [rec('x', 3, 'm2')] })
    expect(pullAll(r).records).toEqual([rec('y', 2, 's1'), rec('x', 3, 'm2')])
  })

  it('leaves rev alone when every op is refused, and answers a resend the same', () => {
    const r = open()
    r.push(req('command-m1', [{ id: 'x', base: 0, data: 'm1' }]), M)
    const s1 = req('command-s1', [{ id: 'x', base: 0, data: 's1' }])
    const answer = r.push(s1, S)
    expect(answer).toMatchObject({ prev: 1, rev: 1, applied: [], refused: [rec('x', 1, 'm1')] })
    expect(r.push(s1, S)).toEqual(answer)
    expect(pullAll(r)).toEqual({ records: [rec('x', 1, 'm1')], next: 1 })
  })

  it('refuses base 0 on a record the server has, a tombstone included', () => {
    const r = open()
    r.push(req('command-1', [{ id: 'x', base: 0, data: 'one' }]), M)
    r.push(req('command-2', [{ id: 'x', base: 1, deleted: true, data: 'one' }]), M)
    expect(r.push(req('command-3', [{ id: 'x', base: 0, data: 'new' }]), S)).toMatchObject({ prev: 2, rev: 2, applied: [], refused: [rec('x', 2, 'one', true)] })
  })

  it('applies a delete of a record it never had without writing it', () => {
    const r = open()
    expect(r.push(req('command-1', [{ id: 'ghost', base: 0, deleted: true }]), M)).toMatchObject({ prev: 0, rev: 0, applied: [ref('ghost')], refused: [] })
    expect(pullAll(r)).toEqual({ records: [], next: 0 })
    expect(r.push(req('command-2', [{ id: 'ghost', base: 0, deleted: true }, { id: 'y', base: 0, data: 'y' }]), M))
      .toMatchObject({ prev: 0, rev: 1, applied: [ref('ghost'), ref('y')], refused: [] })
    expect(pullAll(r)).toEqual({ records: [rec('y', 1, 'y')], next: 1 })
  })

  it('takes the last op when one push names a record twice', () => {
    const r = open()
    expect(r.push(req('command-1', [{ id: 'x', base: 0, data: 'first' }, { id: 'x', base: 0, data: 'last' }]), M))
      .toMatchObject({ prev: 0, rev: 1, applied: [ref('x')], refused: [] })
    expect(pullAll(r).records).toEqual([rec('x', 1, 'last')])
  })

  it('carries a delete and a re-create from one device to the other', () => {
    const r = open()
    r.push(req('command-m1', [{ id: 'x', base: 0, data: 'm' }]), M)
    expect(r.pull(Rev.parse(0)).records).toEqual([rec('x', 1, 'm')])
    expect(r.push(req('command-s1', [{ id: 'x', base: 1, deleted: true, data: 'm' }]), S)).toMatchObject({ rev: 2, applied: [ref('x')] })
    expect(r.pull(Rev.parse(1)).records).toEqual([rec('x', 2, 'm', true)])
    expect(r.push(req('command-m2', [{ id: 'x', base: 2, data: 'again' }]), M)).toMatchObject({ rev: 3, applied: [ref('x')] })
    expect(r.pull(Rev.parse(2)).records).toEqual([rec('x', 3, 'again')])
  })

  it('carries an undo of a delete, and refuses an edit made before the delete', () => {
    const r = open()
    r.push(req('command-m1', [{ id: 'x', base: 0, data: 'm' }]), M)
    r.push(req('command-s1', [{ id: 'x', base: 1, deleted: true, data: 'm' }]), S)
    expect(r.push(req('command-m2', [{ id: 'x', base: 1, data: 'stale' }]), M)).toMatchObject({ rev: 2, applied: [], refused: [rec('x', 2, 'm', true)] })
    expect(r.push(req('command-s2', [{ id: 'x', base: 2, data: 'm' }]), S)).toMatchObject({ rev: 3, applied: [ref('x')] })
    expect(r.pull(Rev.parse(1)).records).toEqual([rec('x', 3, 'm')])
  })

  it('prunes a receipt only once it is 500 revs back and 30 days old, and keeps every record', () => {
    let t = 0
    const r = open(() => (t += 864e5))
    const sent = Array.from({ length: 501 }, (_, i) => {
      const c = req(`command-${i + 1}`, [{ id: `r${i + 1}`, base: 0, data: String(i + 1) }])
      return { c, answer: r.push(c, M) }
    })
    expect(r.push(sent[0].c, M)).toMatchObject({ prev: 501, rev: 501, applied: [], refused: [rec('r1', 1, '1')] })
    expect(r.push(sent[1].c, M)).toEqual(sent[1].answer)
    expect(pullAll(r, 0, 100)).toEqual({ records: sent.map((_, i) => rec(`r${i + 1}`, i + 1, String(i + 1))), next: 501 })
  })

  it('keeps a receipt younger than 30 days however many revs back', () => {
    const r = open(() => 1_000)
    const sent = Array.from({ length: 600 }, (_, i) => {
      const c = req(`command-${i + 1}`, [{ id: `r${i + 1}`, base: 0 }])
      return { c, answer: r.push(c, M) }
    })
    expect(sent[0].answer).toMatchObject({ rev: 1, applied: [ref('r1')] })
    expect(r.push(sent[0].c, M)).toEqual(sent[0].answer)
    expect(pullAll(r).records).toHaveLength(600)
  })
})

describe('BoardReplica pull', () => {
  it('returns a record changed twice once, at its latest state', () => {
    const r = open()
    r.push(req('command-1', [{ id: 'x', base: 0, data: 'one' }]), M)
    r.push(req('command-2', [{ id: 'x', base: 1, data: 'two' }]), S)
    expect(r.pull(Rev.parse(0)).records).toEqual([rec('x', 2, 'two')])
  })

  it('ends a page after the first whole rev that takes it past pageLength', () => {
    const r = open()
    r.push(req('command-1', ['c', 'a', 'b'].map((id) => ({ id, base: 0, data: 'xxxxxx' }))), M)
    for (const id of ['d', 'e', 'f']) r.push(req(`command-${id}`, [{ id, base: 0, data: 'xxxx' }]), M)
    r.push(req('command-g', [{ id: 'g', base: 0, data: 'xx' }]), M)
    const page = (after: number, pageLength: number) => {
      const p = r.pull(Rev.parse(after), pageLength)
      return { ids: p.records.map((x) => x.id), next: p.next, more: p.more }
    }
    expect(page(0, 10)).toEqual({ ids: ['a', 'b', 'c'], next: 1, more: true })
    expect(page(1, 7)).toEqual({ ids: ['d', 'e'], next: 3, more: true })
    expect(page(1, 8)).toEqual({ ids: ['d', 'e', 'f'], next: 4, more: true })
    expect(page(4, 10)).toEqual({ ids: ['g'], next: 5, more: false })
    expect(page(5, 10)).toEqual({ ids: [], next: 5, more: false })
  })

  it('never skips or repeats a record while pushes land between pages, and every device converges', () => {
    let s = 42
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
    const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]
    const r = open()
    const epoch = r.pull(Rev.parse(0)).epoch
    const server = new Map<string, Rec>()
    let rev = 0
    const ids = 'abcdefghijkl'.split('')
    const devices = ['macbook-0001', 'station-0001', 'laptop-00001'].map((id) => ({
      id: DeviceId.parse(id), cursor: Rev.parse(0), known: new Map<string, Rec>(), pulled: new Set<string>(),
    }))
    const integrate = (d: (typeof devices)[number], x: Rec) => {
      if (x.rev > (d.known.get(x.id)?.rev ?? 0)) d.known.set(x.id, x)
    }

    for (let step = 0; step < 800; step++) {
      const d = pick(devices)
      if (rnd() < 0.5) {
        const ops = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => {
          const id = pick(ids)
          return { id, base: d.known.get(id)?.rev ?? 0, deleted: rnd() < 0.2, data: `${step}:${'x'.repeat(Math.floor(rnd() * 40))}` }
        })
        const applied: { kind: string; id: string }[] = []
        const refused: Rec[] = []
        const writes: Rec[] = []
        for (const op of new Map(ops.map((op) => [op.id, op])).values()) {
          const stored = server.get(op.id)
          if (stored && stored.rev > op.base) refused.push(stored)
          else {
            applied.push(ref(op.id))
            if (stored || !op.deleted) writes.push(rec(op.id, rev + 1, op.data, op.deleted))
          }
        }
        const prev = rev
        if (writes.length) rev++
        expect(r.push(req(`command-${step}`, ops), d.id)).toEqual({ epoch, prev, rev, applied, refused })
        for (const x of [...refused, ...writes]) {
          server.set(x.id, x)
          integrate(d, x)
        }
        continue
      }
      const pageLength = 20 + Math.floor(rnd() * 120)
      const page = r.pull(d.cursor, pageLength)
      const newer = [...server.values()].filter((x) => x.rev > d.cursor)
      const next = newer.length ? page.records.at(-1)?.rev ?? -1 : rev
      expect(page.next).toBe(next)
      expect(page.records).toEqual(newer.filter((x) => x.rev <= next).sort((p, q) => p.rev - q.rev || (p.id < q.id ? -1 : 1)))
      const before = page.records.filter((x) => x.rev < next).reduce((n, x) => n + x.data.length, 0)
      const total = page.records.reduce((n, x) => n + x.data.length, 0)
      expect(before).toBeLessThanOrEqual(pageLength)
      expect(page.more).toBe(next < rev)
      if (page.more) expect(total).toBeGreaterThan(pageLength)
      for (const x of page.records) {
        expect(d.pulled.has(`${x.id}@${x.rev}`)).toBe(false)
        d.pulled.add(`${x.id}@${x.rev}`)
        integrate(d, x)
      }
      d.cursor = page.next
    }

    const sorted = (xs: Iterable<Rec>) => [...xs].sort((p, q) => (p.id < q.id ? -1 : 1))
    expect(rev).toBeGreaterThan(100)
    expect(sorted(pullAll(r, 0, 50).records)).toEqual(sorted(server.values()))
    for (const d of devices) {
      for (const x of pullAll(r, d.cursor, 50).records) integrate(d, x)
      expect(sorted(d.known.values())).toEqual(sorted(server.values()))
    }
  })
})

describe('BoardReplica index', () => {
  const board = (id: string, base: number, value: unknown) => ({ kind: BOARD_KIND, id, base, data: JSON.stringify(value) })

  it('reads title, trash and created from the board records, and updatedAt from the last applied push', () => {
    let t = 1_000
    const r = open(() => t)
    expect(r.index()).toBeNull()
    r.push(req('command-1', [board(BOARD_CREATED, 0, 500), board(BOARD_TRASH, 0, null)]), M)
    expect(r.index()).toBeNull()
    t = 2_000
    r.push(req('command-2', [board(BOARD_TITLE, 0, 'Queue design')]), M)
    expect(r.index()).toEqual({ rev: 2, title: 'Queue design', createdAt: 500, updatedAt: 2_000, deletedAt: null })
    t = 3_000
    expect(r.push(req('command-3', [board(BOARD_TITLE, 0, 'Lost')]), S)).toMatchObject({ applied: [] })
    expect(r.index()).toEqual({ rev: 2, title: 'Queue design', createdAt: 500, updatedAt: 2_000, deletedAt: null })
    t = 4_000
    r.push(req('command-4', [board(BOARD_TITLE, 2, 'Renamed'), board(BOARD_TRASH, 1, 3_500)]), S)
    expect(r.index()).toEqual({ rev: 3, title: 'Renamed', createdAt: 500, updatedAt: 4_000, deletedAt: 3_500 })
    t = 5_000
    r.push(req('command-5', [{ id: 'box', base: 0, data: el('box', 'Box') }]), M)
    expect(r.index()).toEqual({ rev: 4, title: 'Renamed', createdAt: 500, updatedAt: 5_000, deletedAt: 3_500 })
  })
})

describe('BoardReplica epoch', () => {
  it('stays the same across calls and a re-created replica, and differs per database', () => {
    const db = new DatabaseSync(':memory:')
    const a = new BoardReplica(sqliteDeps(db))
    const epoch = a.pull(Rev.parse(0)).epoch
    expect(a.push(req('command-1', [{ id: 'x', base: 0 }]), M).epoch).toBe(epoch)
    expect(a.pull(Rev.parse(0)).epoch).toBe(epoch)
    const b = new BoardReplica(sqliteDeps(db))
    expect(b.pull(Rev.parse(0))).toEqual({ epoch, rev: 1, next: 1, more: false, records: [rec('x', 1, '{}')] })
    expect(open().pull(Rev.parse(0)).epoch).not.toBe(epoch)
  })
})

describe('BoardReplica authors', () => {
  const JOHN = UserId.parse('u-john')
  const MAYA = UserId.parse('u-maya')

  it('returns who pushed each version: on a pull, on a refusal, and after another account overwrites it', () => {
    const r = open()
    r.push(req('command-1', [{ id: 'box', base: 0, data: 'john' }, { id: 'note', base: 0, data: 'n' }]), M, JOHN)
    expect(pullAll(r).records).toEqual([{ ...rec('box', 1, 'john'), by: 'u-john' }, { ...rec('note', 1, 'n'), by: 'u-john' }])
    r.push(req('command-2', [{ id: 'box', base: 1, data: 'maya' }]), S, MAYA)
    expect(pullAll(r).records).toEqual([{ ...rec('note', 1, 'n'), by: 'u-john' }, { ...rec('box', 2, 'maya'), by: 'u-maya' }])
    expect(r.push(req('command-3', [{ id: 'box', base: 1, data: 'late' }]), M, JOHN).refused).toEqual([{ ...rec('box', 2, 'maya'), by: 'u-maya' }])
  })

  it('a push with no account stores none, and the record reads as before authors existed', () => {
    const r = open()
    r.push(req('command-1', [{ id: 'box', base: 0, data: 'x' }]), M)
    expect(pullAll(r).records).toEqual([rec('box', 1, 'x')])
  })

  it('opens a board stored before authors existed, keeps its records, and stamps the next push', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE records (kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID')
    db.exec(`INSERT INTO records VALUES ('el', 'box', 1, 0, 'old')`)
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID')
    db.exec(`INSERT INTO meta VALUES ('rev', '1'), ('epoch', 'epoch-0001')`)
    const r = new BoardReplica(sqliteDeps(db))
    expect(pullAll(r).records).toEqual([rec('box', 1, 'old')])
    r.push(req('command-2', [{ id: 'box', base: 1, data: 'new' }]), M, MAYA)
    expect(pullAll(new BoardReplica(sqliteDeps(db))).records).toEqual([{ ...rec('box', 2, 'new'), by: 'u-maya' }])
  })
})

describe('BoardReplica head', () => {
  it('says where the board is: rev 0 before the first push, then the rev of the last push that applied', () => {
    const r = open()
    const epoch = r.pull(Rev.parse(0)).epoch
    expect(r.head()).toEqual({ epoch, rev: 0 })
    r.push(req('command-1', [{ id: 'x', base: 0 }]), M)
    r.push(req('command-2', [{ id: 'x', base: 0 }]), S)
    expect(r.head()).toEqual({ epoch, rev: 1 })
  })
})

describe('BoardReplica draws', () => {
  const IMAGE = 'a'.repeat(64)
  const NOTEBOOK = 'b'.repeat(64)
  const OTHER = 'c'.repeat(64)
  const image = (id: string) => encodeElement({ z: ZKey.parse('a1'), el: JSON.stringify({ id, type: 'image', fileId: IMAGE }) })

  it('is true for a file a live shape or notebook record names, and false for any other', () => {
    const r = open()
    expect(r.draws(IMAGE)).toBe(false)
    r.push(req('command-1', [{ id: 'pic', base: 0, data: image('pic') }, { id: 'nb1', base: 0, kind: NOTEBOOK_KIND, data: JSON.stringify({ sha256: NOTEBOOK, title: 'Fit' }) }]), M)
    expect(r.draws(IMAGE)).toBe(true)
    expect(r.draws(NOTEBOOK)).toBe(true)
    expect(r.draws(OTHER)).toBe(false)
  })

  it('stops being true when the shape is deleted, and is not fooled by a chat message that quotes the name', () => {
    const r = open()
    r.push(req('command-1', [{ id: 'pic', base: 0, data: image('pic') }, { id: 'm1', base: 0, kind: 'message', data: JSON.stringify({ text: 'see ' + OTHER }) }]), M)
    expect(r.draws(OTHER)).toBe(false)
    r.push(req('command-2', [{ id: 'pic', base: 1, deleted: true, data: image('pic') }]), M)
    expect(r.draws(IMAGE)).toBe(false)
  })
})

describe('BoardReplica owner-only records', () => {
  const JOHN = UserId.parse('u-john')
  const MAYA = UserId.parse('u-maya')
  const board = (id: string, base: number, data: string) => ({ kind: BOARD_KIND, id, base, data })

  it('refuses a member\'s trash and created whatever their base, answers the stored record, and applies the rest', () => {
    const r = open()
    r.push(req('command-1', [board(BOARD_TITLE, 0, '"Plan"'), board(BOARD_CREATED, 0, '5')]), M, JOHN)
    const res = r.push(req('command-2', [board(BOARD_TRASH, 0, '9'), board(BOARD_CREATED, 1, '7'), board(BOARD_TITLE, 1, '"Maya\'s plan"'), { id: 'box', base: 0 }]), S, MAYA, true)
    expect(res.applied).toEqual([ref(BOARD_TITLE, BOARD_KIND), ref('box')])
    expect(res.refused, 'no trash stored: a rev 0 tombstone, so the app drops its own').toEqual([
      { kind: BOARD_KIND, id: BOARD_TRASH, rev: 0, deleted: true, data: '' },
      { ...rec(BOARD_CREATED, 1, '5', false, BOARD_KIND), by: 'u-john' },
    ])
    expect(r.index()).toMatchObject({ title: "Maya's plan", createdAt: 5, deletedAt: null })
  })

  it('applies the owner\'s trash', () => {
    const r = open()
    r.push(req('command-1', [board(BOARD_TITLE, 0, '"Plan"')]), M, JOHN)
    expect(r.push(req('command-2', [board(BOARD_TRASH, 0, '9')]), M, JOHN).refused).toEqual([])
    expect(r.index()?.deletedAt).toBe(9)
  })
})

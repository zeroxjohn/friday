import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { keyBetween, keysBetween, reorderKeys } from '../src/shared/zorder'

const rect = (id: string, x = 0, extra: Record<string, unknown> = {}) => ({ id, type: 'rectangle', x, y: 0, width: 10, height: 10, ...extra })

describe('zorder', () => {
  it('keyBetween stays strictly between and never ends in 0', () => {
    let s = 1
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
    let keys = [keyBetween(null, null)]
    for (let i = 0; i < 3000; i++) {
      const at = Math.floor(rnd() * (keys.length + 1))
      const k = keyBetween(at > 0 ? keys[at - 1] : null, at < keys.length ? keys[at] : null)
      expect(k.endsWith('0')).toBe(false)
      keys = [...keys.slice(0, at), k, ...keys.slice(at)]
    }
    for (let i = 1; i < keys.length; i++) expect(keys[i - 1] < keys[i]).toBe(true)
  })

  it('appends keep keys short', () => {
    const ks = keysBetween(null, null, 2000)
    let k = ks[ks.length - 1]
    for (let i = 0; i < 2000; i++) k = keyBetween(k, null)
    expect(k.length).toBeLessThanOrEqual(3)
    for (let i = 1; i < ks.length; i++) expect(ks[i - 1] < ks[i]).toBe(true)
  })

  it('reorderKeys changes only the moved element', () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    const keys = keysBetween(null, null, 5)
    const known = new Map(ids.map((id, i) => [id, keys[i]]))
    const next = ['a', 'c', 'd', 'e', 'b'] // b to front
    const changed = reorderKeys(next, known)
    expect([...changed.keys()]).toEqual(['b'])
    const merged = new Map([...known, ...changed])
    const order = [...merged.entries()].sort((p, q) => (p[1] < q[1] ? -1 : 1)).map((e) => e[0])
    expect(order).toEqual(next)
  })

  it('reorderKeys gives keys to new elements in place', () => {
    const keys = keysBetween(null, null, 3)
    const known = new Map([['a', keys[0]], ['b', keys[1]], ['c', keys[2]]])
    const changed = reorderKeys(['x', 'a', 'y', 'b', 'c', 'z'], known)
    expect([...changed.keys()].sort()).toEqual(['x', 'y', 'z'])
    const merged = new Map([...known, ...changed])
    const order = [...merged.entries()].sort((p, q) => (p[1] < q[1] ? -1 : 1)).map((e) => e[0])
    expect(order).toEqual(['x', 'a', 'y', 'b', 'c', 'z'])
  })
})

describe('BoardStore', () => {
  let dir = ''
  let t = 1_000
  const open = () => {
    dir = mkdtempSync(join(tmpdir(), 'friday-store-'))
    return new BoardStore(join(dir, 'friday.db'), () => (t += 1000))
  }
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('creates, lists newest first, renames, opens in z order', () => {
    const s = open()
    const a = s.create({ title: 'First' })
    const b = s.create({ title: '  Second\n board ', elements: [rect('r1'), rect('r2', 5)] })
    expect(b.title).toBe('Second board')
    expect(s.list().boards.map((x) => x.id)).toEqual([b.id, a.id])
    s.rename(a.id, 'Renamed')
    expect(s.list().boards[0].title).toBe('Renamed')
    const d = s.open(b.id)
    expect(JSON.parse(d.elements).map((e: { id: string }) => e.id)).toEqual(['r1', 'r2'])
    expect(d.rev).toBe(1)
    expect(s.getSetting('active_board')).toBe(b.id)
    s.close()
  })

  it('keeps arrow bindings and unknown fields through a patch', () => {
    const s = open()
    const b = s.create({})
    const arrow = { id: 'a1', type: 'arrow', x: 0, y: 0, width: 50, height: 0, points: [[0, 0], [50, 0]], startBinding: { elementId: 'r1', fixedPoint: [1, 0.5], mode: 'orbit' }, endBinding: null }
    s.patch({ id: b.id, baseRev: 0, put: [{ id: 'r1', z: 'V', el: rect('r1') }, { id: 'a1', z: 'W', el: arrow }], del: [] })
    const els = JSON.parse(s.open(b.id).elements)
    expect(els[1].startBinding).toEqual(arrow.startBinding)
    expect(els[1].endBinding).toBeNull()
    s.close()
  })

  it('patch: compare-and-set, per-element merge, conflicts, tombstones', () => {
    const s = open()
    const b = s.create({ elements: [rect('r1'), rect('r2')] })
    const z = s.open(b.id).z
    // the person moves r1 at rev 1
    let r = s.patch({ id: b.id, baseRev: 1, put: [{ id: 'r1', z: z[0], el: rect('r1', 100) }], del: [], activity: 'Moved a rectangle' })
    expect(r.rev).toBe(2)
    expect(r.activity).toBe('Moved a rectangle')
    // a second writer still at rev 1 edits r2 (untouched since 1: merges) and r1 (changed at 2: conflict)
    r = s.patch({ id: b.id, baseRev: 1, put: [{ id: 'r2', z: z[1], el: rect('r2', 7) }, { id: 'r1', z: z[0], el: rect('r1', -1) }], del: [], actor: 'user' })
    expect(r.rev).toBe(3)
    expect(r.conflicts).toEqual([{ id: 'r1', z: z[0], el: rect('r1', 100) }])
    const els = JSON.parse(s.open(b.id).elements)
    expect(els.map((e: { x: number }) => e.x)).toEqual([100, 7])
    // delete keeps a tombstone; a put brings the same id back
    r = s.patch({ id: b.id, baseRev: 3, put: [], del: ['r2'] })
    expect(r.elementCount).toBe(1)
    const tomb = s.db.prepare("SELECT deleted, data FROM elements WHERE id = 'r2'").get() as { deleted: number; data: string }
    expect(tomb.deleted).toBe(1)
    expect(JSON.parse(tomb.data).x).toBe(7)
    r = s.patch({ id: b.id, baseRev: 4, put: [{ id: 'r2', z: z[1], el: rect('r2', 7) }], del: [] })
    expect(r.elementCount).toBe(2)
    s.close()
  })

  it('patch: a retried command id applies once', () => {
    const s = open()
    const b = s.create({})
    const args = { id: b.id, baseRev: 0, put: [{ id: 'r1', z: 'V', el: rect('r1') }], del: [], commandId: 'cmd-1' }
    expect(s.patch(args).rev).toBe(1)
    expect(s.patch(args).rev).toBe(1)
    expect((s.db.prepare("SELECT count(*) AS n FROM board_events WHERE type = 'scene.patched'").get() as { n: number }).n).toBe(1)
    s.close()
  })

  it('duplicate copies the drawing; trash, restore and purge', () => {
    const s = open()
    const b = s.create({ title: 'Plan', elements: [rect('r1'), rect('r2')] })
    s.patch({ id: b.id, baseRev: 1, put: [], del: ['r2'] })
    const c = s.duplicate(b.id)
    expect(c.title).toBe('Plan copy')
    expect(c.elementCount).toBe(1)
    expect(JSON.parse(s.open(c.id).elements).map((e: { id: string }) => e.id)).toEqual(['r1'])
    s.trash(b.id)
    expect(s.list().boards.map((x) => x.id)).toEqual([c.id])
    expect(s.list().trash.map((x) => x.id)).toEqual([b.id])
    expect(() => s.open(b.id)).toThrow()
    s.restore(b.id)
    expect(s.list().trash).toEqual([])
    s.trash(b.id)
    s.purge(b.id)
    expect(s.get(b.id)).toBeNull()
    expect((s.db.prepare('SELECT count(*) AS n FROM elements WHERE board_id = ?').get(b.id) as { n: number }).n).toBe(0)
    s.close()
  })

  it('imports the old autosave once', () => {
    const s = open()
    expect(s.importAutosave({ title: 'Queue design', elements: [rect('r1')] })?.title).toBe('Queue design')
    expect(s.importAutosave({ title: 'Queue design', elements: [rect('r1')] })).toBeNull()
    expect(s.list().boards.length).toBe(1)
    s.close()
  })

  it('migrations are idempotent across reopen, and the AI tables exist empty', () => {
    const s = open()
    s.create({ title: 'Keep' })
    s.close()
    const again = new BoardStore(join(dir, 'friday.db'))
    expect(again.list().boards[0].title).toBe('Keep')
    for (const table of ['sessions', 'messages', 'runs', 'tool_calls', 'links', 'provider_bindings']) {
      expect((again.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0)
    }
    again.close()
  })

  it('a 2,000-element board creates and opens fast', () => {
    const s = open()
    const els = Array.from({ length: 2000 }, (_, i) => rect('e' + i, i))
    let t0 = performance.now()
    const b = s.create({ elements: els })
    const createMs = performance.now() - t0
    t0 = performance.now()
    const d = s.open(b.id)
    const openMs = performance.now() - t0
    expect(JSON.parse(d.elements).length).toBe(2000)
    expect(createMs).toBeLessThan(500)
    expect(openMs).toBeLessThan(200)
    s.close()
  })
})

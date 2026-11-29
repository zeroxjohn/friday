// SyncEngine end to end: real BoardStores on temp files, the real BoardReplica behind an in-process Worker
// (sync-worker.ts). Two devices are two stores and two engines against one server. The tests look only at what a
// person or the other device can see: open(), list(), the board_events history, the server's records, the status.
import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { BOARD_KIND, LIMITS } from '@friday/sync'
import type { SceneEvent } from '../src/bridge/types'
import { MIGRATIONS } from '../src/main/boards/schema'
import { BoardStore } from '../src/main/boards/store'
import { FileStore } from '../src/main/files/store'
import { SyncEngine, type SyncStatus } from '../src/main/sync/engine'
import { FakeWorker, type Plan, type Seen } from './sync-worker'

const root = mkdtempSync(join(tmpdir(), 'friday-sync-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let files = 0
const clock = { t: 1_000_000 }
const M = 'macbook-0001', S = 'station-0001'

type Token = string | null | ((fresh: boolean) => string | null)
interface Device { server: FakeWorker; token: Token; path: string; store: BoardStore; engine: SyncEngine; scenes: SceneEvent[]; conflicts: { boardId: string; seq: number; count: number }[]; listed: number; statuses: SyncStatus[]; timers: number }

function device(server: FakeWorker, token: Token, path = join(root, `device-${++files}.db`)): Device {
  const store = new BoardStore(path, () => clock.t)
  const d: Device = { server, token, path, store, engine: null!, scenes: [], conflicts: [], listed: 0, statuses: [], timers: 0 }
  d.engine = new SyncEngine({
    store, files: new FileStore(path + '.files'), api: 'http://friday.test', fetch: server.fetch, token: async (fresh) => (typeof d.token === 'function' ? d.token(fresh) : d.token), scene: (e) => d.scenes.push(e),
    conflict: (boardId, c) => d.conflicts.push({ boardId, ...c }), listed: () => d.listed++, file: () => {}, changed: (s) => d.statuses.push(s), now: () => clock.t, later: () => (d.timers++, () => {}),
  })
  d.engine.start()
  return d
}
/** A crash: the old engine is dropped where it stands, and a new store and engine open the same file. */
const restart = (d: Device, server = d.server) => {
  d.store.close()
  return device(server, d.token, d.path)
}
const tick = (d: Device) => d.engine.tick()
/** A minute later, so each device reads the library again, then one pass each. */
const round = async (...ds: Device[]) => {
  clock.t += 61_000
  for (const d of ds) await tick(d)
}
const rect = (id: string, x = 0, extra: Record<string, unknown> = {}) => ({ id, type: 'rectangle', x, y: 0, width: 10, height: 10, ...extra })
const edit = (d: Device, boardId: string, els: Record<string, unknown>[], del: string[] = []) => {
  const z = Object.fromEntries((JSON.parse(d.store.open(boardId).elements) as { id: string }[]).map((e, i) => [e.id, d.store.open(boardId).z[i]]))
  d.store.patch({ id: boardId, baseRev: d.store.get(boardId)!.rev, put: els.map((el) => ({ id: String(el.id), z: z[String(el.id)] ?? 'V', el })), del })
}
/** The board as the person sees it: live elements by id, with their draw-order key. */
const scene = (d: Device, boardId: string) => {
  const b = d.store.open(boardId)
  const els = (JSON.parse(b.elements) as { id: string }[]).map((el, i) => ({ id: el.id, z: b.z[i], el: JSON.stringify(el) }))
  return Object.fromEntries(els.sort((a, c) => (a.id < c.id ? -1 : 1)).map((e) => [e.id, { z: e.z, el: e.el }]))
}
const xs = (d: Device, boardId: string) => Object.fromEntries((JSON.parse(d.store.open(boardId).elements) as { id: string; x: number }[]).map((e) => [e.id, e.x]))
const serverXs = (server: FakeWorker, boardId: string) => Object.fromEntries(Object.entries(server.scene(boardId)).map(([id, e]) => [id, (JSON.parse(e.el) as { x: number }).x]))
const events = (d: Device, boardId: string, type: string) =>
  (d.store.db.prepare('SELECT seq, actor, payload FROM board_events WHERE board_id = ? AND type = ? ORDER BY seq').all(boardId, type) as { seq: number; actor: string; payload: string }[])
const losers = (d: Device, boardId: string) => events(d, boardId, 'scene.conflict').flatMap((e) => (JSON.parse(e.payload) as { losers: { id: string; deleted: boolean; data: string }[] }).losers)
/** A board on both devices, synced: M made it, S adopted it. */
const shared = async (server: FakeWorker, els = [rect('r1'), rect('r2')]) => {
  const m = device(server, M), s = device(server, S)
  const b = m.store.create({ title: 'Plan', elements: els })
  await tick(m)
  await tick(s)
  return { m, s, id: b.id }
}
const when = (route: Seen['route'], token: string, plan: Plan, times = 1) => (r: Seen) => (r.route === route && r.token === token && times-- > 0 ? plan : undefined)

describe('SyncEngine', () => {
  it('signed out: nothing runs and nothing is written but the migration', async () => {
    const server = new FakeWorker()
    const d = device(server, null)
    d.store.create({ title: 'Local', elements: [rect('r1')] })
    const changes = () => (d.store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
    const before = changes()
    await tick(d)
    await tick(d)
    expect(server.seen).toEqual([])
    expect(changes()).toBe(before)
    expect(d.engine.status()).toEqual({ engine: { state: 'off' }, problems: [] })
    expect(d.timers).toBe(1)
  })

  it('uploads a library from before sync without its tombstones; a new device gets every live board and none from the trash', async () => {
    const server = new FakeWorker()
    const path = join(root, 'old-library.db')
    const db = new DatabaseSync(path)
    for (const m of MIGRATIONS.slice(0, 7)) db.exec(m)
    db.exec('PRAGMA user_version = 7')
    db.exec("INSERT INTO boards(id, title, created_at, updated_at, rev, element_count) VALUES('b1', 'Plan', 1, 2, 3, 1)")
    db.prepare('INSERT INTO elements(board_id, id, z, rev, deleted, data) VALUES(?, ?, ?, ?, ?, ?)').run('b1', 'r1', 'V', 2, 0, JSON.stringify(rect('r1', 5)))
    db.prepare('INSERT INTO elements(board_id, id, z, rev, deleted, data) VALUES(?, ?, ?, ?, ?, ?)').run('b1', 'gone', 'W', 3, 1, JSON.stringify(rect('gone')))
    db.close()
    const m = device(server, M, path)
    edit(m, 'b1', [rect('brief', 1)])
    edit(m, 'b1', [], ['brief'])
    const old = m.store.create({ title: 'Old', elements: [rect('o1')] })
    m.store.trash(old.id)
    await tick(m)
    expect(server.pushes(M).flatMap((p) => p.ops).filter((o) => o.kind === 'el').map((o) => o.id).sort()).toEqual(['o1', 'r1'])
    expect(server.records('b1').filter((r) => r.kind === 'el').map((r) => r.id)).toEqual(['r1'])
    expect(server.records(old.id).filter((r) => r.kind === 'el').map((r) => r.id)).toEqual(['o1'])

    const s = device(server, S)
    await tick(s)
    expect(s.store.list().boards.map((b) => [b.id, b.title])).toEqual([['b1', 'Plan']])
    expect(s.store.list().trash).toEqual([])
    expect(scene(s, 'b1')).toEqual(scene(m, 'b1'))

    m.store.purge(old.id)
    m.store.trash('b1')
    await round(m, s)
    expect(s.store.list().trash.map((b) => b.id)).toEqual(['b1'])
    s.store.purge('b1')
    await round(m, s)
    expect([m.store.get(old.id), s.store.get('b1')]).toEqual([null, null])
  })

  it('an element edited again while its push is in flight stays dirty and goes in the next push on the new base', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const before = server.rev(id)
    edit(m, id, [rect('r1', 1)])
    server.plan = (r) => {
      if (r.route === 'push') edit(m, id, [rect('r1', 2)])
      server.plan = null
      return undefined
    }
    await tick(m)
    expect(serverXs(server, id)).toEqual({ r1: 1, r2: 0 })
    await tick(m)
    expect(server.pushes(M).slice(-1)[0].ops.map((o) => [o.id, o.base])).toEqual([['r1', before + 1]])
    expect(serverXs(server, id)).toEqual({ r1: 2, r2: 0 })
    await round(s)
    expect(xs(s, id)).toEqual({ r1: 2, r2: 0 })
    expect([losers(m, id), losers(s, id)]).toEqual([[], []])
  })

  it('a lost answer: a restarted engine sends the same command again, and the server rev moves once', async () => {
    const server = new FakeWorker()
    const { m, id } = await shared(server)
    const before = server.rev(id)
    edit(m, id, [rect('r1', 7)])
    server.plan = when('push', M, 'lost')
    await tick(m)
    expect(m.engine.status().engine).toEqual({ state: 'offline', retryAt: clock.t + 2_000 })
    const again = restart(m)
    await tick(again)
    const bodies = server.seen.filter((r) => r.route === 'push' && r.token === M).slice(-2).map((r) => r.body)
    expect(bodies[1]).toBe(bodies[0])
    expect(server.rev(id)).toBe(before + 1)
    expect(serverXs(server, id)).toEqual({ r1: 7, r2: 0 })
    expect(again.engine.status()).toEqual({ engine: { state: 'idle', at: clock.t }, problems: [] })
    expect(losers(again, id)).toEqual([])
  })

  it('never pulls while a push has no answer, so a lost answer is not a conflict with itself', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    edit(s, id, [rect('r2', 5)])
    await tick(s)
    edit(m, id, [rect('r1', 1)])
    server.plan = (r) => {
      if (r.route !== 'push') return undefined
      server.plan = null
      edit(m, id, [rect('r1', 2)])
      return 'lost'
    }
    await round(m)
    expect(server.seen.filter((r) => r.token === M).slice(-2).map((r) => r.route)).toEqual(['library', 'push'])
    await tick(m)
    await tick(m)
    expect([serverXs(server, id), xs(m, id), losers(m, id)]).toEqual([{ r1: 2, r2: 5 }, { r1: 2, r2: 5 }, []])
  })

  it('a 401 asks for a new token once; a second one turns sync off', async () => {
    const server = new FakeWorker()
    const d = device(server, (fresh) => (fresh ? M : 'stale'))
    d.store.create({ title: 'Plan' })
    await tick(d)
    expect(d.engine.status().engine).toEqual({ state: 'idle', at: clock.t })
    expect(server.seen.map((r) => [r.route, r.token])).toEqual([['library', 'stale'], ['library', M], ['push', 'stale'], ['push', M]])
    d.token = () => 'stale'
    await round(d)
    expect(d.engine.status().engine).toEqual({ state: 'off' })
    const seen = server.seen.length
    await round(d)
    expect(server.seen.length).toBe(seen)
  })

  it.each([
    ['before the push reaches the server', 'push', 1, 'hang'],
    ['after the server applied the push', 'push', 1, 'hang-after'],
    ['after the settle, before the pull', 'pull', 1, 'hang'],
    ['between two pull pages', 'pull', 2, 'hang'],
  ] as const)('a crash %s converges to the same end state', async (_, route, nth, plan) => {
    const server = new FakeWorker()
    server.pageLength = 1
    const { m, s, id } = await shared(server, [rect('r1'), rect('r2'), rect('r3')])
    const before = server.rev(id)
    for (const x of [1, 2, 3]) {
      edit(s, id, [rect('r2', x)])
      await tick(s)
    }
    edit(s, id, [rect('r3', 9)])
    await tick(s)
    edit(m, id, [rect('r1', 5)])
    let n = 0, crashed = () => {}
    const hit = new Promise<void>((r) => (crashed = r))
    server.plan = (r) => {
      if (r.route !== route || r.token !== M || ++n !== nth) return undefined
      crashed()
      return plan
    }
    void tick(m)
    await hit
    server.plan = null
    const again = restart(m)
    await tick(again)
    await round(again, s)
    expect(serverXs(server, id)).toEqual({ r1: 5, r2: 3, r3: 9 })
    expect(server.rev(id)).toBe(before + 5)
    expect(scene(again, id)).toEqual(server.scene(id))
    expect(scene(s, id)).toEqual(server.scene(id))
    expect([losers(again, id), losers(s, id)]).toEqual([[], []])
  })

  it('a refused push never blocks a board: the push is dropped, the rows stay dirty, the status names the board, and the retry waits', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    edit(s, id, [rect('r2', 4)])
    await tick(s)
    edit(m, id, [rect('r1', 3)])
    server.plan = when('push', M, { status: 413, code: 'too-large' }, 2)
    await round(m)
    expect(m.engine.status()).toEqual({ engine: { state: 'idle', at: clock.t }, problems: [{ boardId: id, problem: 'rejected' }] })
    expect(xs(m, id)).toEqual({ r1: 3, r2: 4 })
    expect(serverXs(server, id)).toEqual({ r1: 0, r2: 4 })
    // the next try is 2 s later, and after a second refusal 4 s later: a refusal is not sent again every tick
    const pushes = () => server.pushes(M).length
    const first = pushes()
    await tick(m)
    expect(pushes()).toBe(first)
    clock.t += 2_000
    await tick(m)
    expect(pushes()).toBe(first + 1)
    clock.t += 2_000
    await tick(m)
    expect(pushes()).toBe(first + 1)
    expect(m.engine.status().problems).toEqual([{ boardId: id, problem: 'rejected' }])
    clock.t += 2_000
    await tick(m)
    const [refused, sent] = server.pushes(M).slice(-2)
    expect(sent.commandId).not.toBe(refused.commandId)
    expect(serverXs(server, id)).toEqual({ r1: 3, r2: 4 })
    expect(m.engine.status().problems).toEqual([])
  })

  it('a board made on another device arrives with the next library read, and refresh() reads the library now', async () => {
    const server = new FakeWorker()
    const { m, s } = await shared(server)
    const b = m.store.create({ title: 'Later', elements: [rect('r9', 9)] })
    await tick(m)
    await tick(s)
    expect(s.store.get(b.id)).toBeNull()
    await s.engine.refresh()
    expect(s.store.get(b.id)?.title).toBe('Later')
    expect(xs(s, b.id)).toEqual({ r9: 9 })
  })

  it("the board list changes when a board arrives from another device, and with another device's rename, trash and restore", async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    expect(s.listed).toBe(1)
    const listed = () => [m.listed, s.listed]
    m.store.rename(id, 'Plan v2')
    await tick(m)
    await round(s)
    expect([s.store.get(id)?.title, listed()]).toEqual(['Plan v2', [0, 2]])
    edit(m, id, [rect('r1', 5)])
    await tick(m)
    await round(s)
    expect(listed()).toEqual([0, 2])
    s.store.trash(id)
    await tick(s)
    await round(m)
    expect([m.store.list().trash.map((b) => b.id), listed()]).toEqual([[id], [1, 2]])
    m.store.restore(id)
    await tick(m)
    await round(s)
    expect([s.store.list().boards.map((b) => b.id), listed()]).toEqual([[id], [1, 3]])
  })

  it('focus reads the library at once, at most once every 10 s', async () => {
    const server = new FakeWorker()
    const { m, s } = await shared(server)
    const libraryReads = () => server.seen.filter((r) => r.route === 'library' && r.token === S).length
    const before = libraryReads()
    const b = m.store.create({ title: 'Later' })
    await tick(m)
    s.engine.focused()
    await tick(s)
    expect([s.store.get(b.id)?.title, libraryReads() - before]).toEqual(['Later', 1])
    clock.t += 9_000
    s.engine.focused()
    await tick(s)
    expect(libraryReads() - before).toBe(1)
    clock.t += 1_000
    s.engine.focused()
    await tick(s)
    expect(libraryReads() - before).toBe(2)
  })

  it('upgrade-required blocks the engine and keeps local work as it is', async () => {
    const server = new FakeWorker()
    const { m, id } = await shared(server)
    edit(m, id, [rect('r1', 8)])
    server.plan = when('push', M, { status: 426, code: 'upgrade-required' })
    await tick(m)
    expect(m.engine.status().engine).toEqual({ state: 'blocked', reason: 'upgrade-required' })
    const seen = server.seen.length, timers = m.timers
    await round(m)
    expect([server.seen.length, m.timers]).toEqual([seen, timers])
    expect(xs(m, id)).toEqual({ r1: 8, r2: 0 })
    expect(serverXs(server, id)).toEqual({ r1: 0, r2: 0 })
    await tick(restart(m))
    expect(serverXs(server, id)).toEqual({ r1: 8, r2: 0 })
  })

  it('a conflict keeps the loser in history, and Restore makes it the server version on both devices', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    edit(s, id, [rect('r1', 10)])
    await tick(s)
    edit(m, id, [rect('r1', 20)])
    m.scenes.length = 0
    await tick(m)
    expect(xs(m, id)).toEqual({ r1: 10, r2: 0 })
    expect(m.scenes.map((e) => [e.boardId, e.put.map((p) => p.el.x), e.del])).toEqual([[id, [10], []]])
    expect(losers(m, id).map((l) => [l.id, l.deleted, JSON.parse(l.data).x])).toEqual([['r1', false, 20]])
    const [conflict] = events(m, id, 'scene.conflict')
    expect(m.store.restoreConflict(id, conflict.seq)?.put.map((p) => p.el.x)).toEqual([20])
    expect(xs(m, id)).toEqual({ r1: 20, r2: 0 })
    await tick(m)
    await round(s)
    expect(serverXs(server, id)).toEqual({ r1: 20, r2: 0 })
    expect(xs(s, id)).toEqual({ r1: 20, r2: 0 })
    expect(losers(s, id)).toEqual([])
  })

  it('a conflict reaches the app with its event and loser count, once, after the commit', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    edit(s, id, [rect('r1', 10), rect('r2', 10)])
    await tick(s)
    edit(m, id, [rect('r1', 20), rect('r2', 20)])
    await tick(m)
    const [conflict] = events(m, id, 'scene.conflict')
    expect(m.conflicts).toEqual([{ boardId: id, seq: conflict.seq, count: 2 }])
    expect(m.store.takeConflicts(id)).toEqual([{ seq: conflict.seq, count: 2 }])
    await round(m)
    expect(m.conflicts).toHaveLength(1)
  })

  it('the same content on both devices is not a conflict', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const before = server.rev(id)
    edit(s, id, [rect('r1', 30)])
    await tick(s)
    edit(m, id, [rect('r1', 30)])
    await tick(m)
    expect(server.rev(id)).toBe(before + 1)
    expect([xs(m, id), losers(m, id)]).toEqual([{ r1: 30, r2: 0 }, []])
  })

  it('a shape too large for one record stays on this device, is reported, and does not stop the rest', async () => {
    const server = new FakeWorker()
    const m = device(server, M)
    const b = m.store.create({ elements: [rect('small'), rect('big', 0, { text: 'x'.repeat(LIMITS.dataLength) })] })
    await tick(m)
    expect(Object.keys(server.scene(b.id))).toEqual(['small'])
    expect(m.engine.status().problems).toEqual([{ boardId: b.id, problem: 'too-large', count: 1 }])
    expect(xs(m, b.id)).toEqual({ small: 0, big: 0 })
  })

  it('a rename on one device and a trash on the other both land; of two renames the first wins', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    m.store.rename(id, 'Plan v2')
    s.store.trash(id)
    await tick(m)
    await tick(s)
    await round(m, s)
    for (const d of [m, s]) expect(d.store.list().trash.map((b) => b.title)).toEqual(['Plan v2'])

    const notes = m.store.create({ title: 'Notes' })
    await tick(m)
    await round(s)
    m.store.rename(notes.id, 'First')
    s.store.rename(notes.id, 'Second')
    await tick(m)
    await tick(s)
    await round(m, s)
    expect([m.store.get(notes.id)?.title, s.store.get(notes.id)?.title]).toEqual(['First', 'First'])
    expect(server.records(notes.id).filter((r) => r.kind === BOARD_KIND && r.id === 'title').map((r) => r.data)).toEqual(['"First"'])
  })

  it("another account's token on a bound library blocks sync and uploads nothing", async () => {
    const one = new FakeWorker('user-0001'), two = new FakeWorker('user-0002')
    const m = device(one, M)
    m.store.create({ title: 'Mine', elements: [rect('r1')] })
    await tick(m)
    const other = restart(m, two)
    other.store.create({ title: 'Also mine' })
    await tick(other)
    await round(other)
    expect(other.engine.status().engine).toEqual({ state: 'blocked', reason: 'other-account' })
    expect(two.seen.map((r) => r.route)).toEqual(['library'])
    expect(other.store.list().boards.map((b) => b.title).sort()).toEqual(['Also mine', 'Mine'])
  })

  it('an epoch change uploads the board again without losing local rows, seen on a push answer or on a pull', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server, [rect('r1'), rect('r2'), rect('r3')])
    server.replace(id)
    edit(m, id, [rect('r1', 6)])
    await tick(m)
    await tick(m)
    expect(serverXs(server, id)).toEqual({ r1: 6, r2: 0, r3: 0 })
    await round(s)
    for (const d of [m, s]) expect(scene(d, id)).toEqual(server.scene(id))
    // the reset counts every row as an edit, so S's copy of r1 from before M's edit is kept as a loser
    expect([losers(m, id), losers(s, id).map((l) => [l.id, JSON.parse(l.data).x])]).toEqual([[], [['r1', 0]]])
  })

  it('a seeded random run of three devices converges, and every last edit is on the server or kept as a loser', async () => {
    let seed = 7
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const server = new FakeWorker()
    server.pageLength = 300
    const tokens = [M, S, 'laptop-00001']
    const ds = tokens.map((t) => device(server, t))
    const b = ds[0].store.create({ title: 'Random' })
    for (const d of ds) await tick(d)
    const offline = new Set<string>()
    server.plan = (r) => (offline.has(r.token) ? 'offline' : rnd() < 0.08 ? 'lost' : undefined)
    const last = tokens.map(() => new Map<string, string>())
    let restarts = 0
    for (let step = 0; step < 400; step++) {
      const i = Math.floor(rnd() * ds.length), d = ds[i], roll = rnd()
      const live = d.store.get(b.id) ? Object.keys(scene(d, b.id)) : null
      if (roll < 0.4 && live) {
        const id = live.length && rnd() < 0.7 ? live[Math.floor(rnd() * live.length)] : `e${i}x${step}`
        if (live.includes(id) && rnd() < 0.2) {
          d.store.patch({ id: b.id, baseRev: d.store.get(b.id)!.rev, put: [], del: [id] })
          last[i].set(id, id + ':deleted')
        } else {
          const el = rect(id, step, { by: i })
          d.store.patch({ id: b.id, baseRev: d.store.get(b.id)!.rev, put: [{ id, z: 'V' + id.slice(1) + 'V', el }], del: [] })
          last[i].set(id, id + ':' + JSON.stringify(el))
        }
      } else if (roll < 0.45 && live) d.store.rename(b.id, 'Random ' + step)
      else if (roll < 0.52) void (offline.has(tokens[i]) ? offline.delete(tokens[i]) : offline.add(tokens[i]))
      else if (roll < 0.57) {
        ds[i] = restart(d)
        restarts++
      } else {
        clock.t += Math.floor(rnd() * 70_000)
        await tick(d)
      }
    }
    server.plan = null
    for (let k = 0; k < 4; k++) await round(...ds)

    const want = server.scene(b.id)
    const title = JSON.parse(server.records(b.id).find((r) => r.kind === BOARD_KIND && r.id === 'title')!.data)
    for (const d of ds) expect([scene(d, b.id), d.store.get(b.id)?.title, d.engine.status().engine.state]).toEqual([want, title, 'idle'])
    const everOnServer = new Set(server.records(b.id).map((r) => r.id))
    let kept = 0
    ds.forEach((d, i) => {
      const lost = new Set(losers(d, b.id).map((l) => l.id + ':' + (l.deleted ? 'deleted' : l.data)))
      kept += lost.size
      for (const [id, v] of last[i]) {
        const safe = server.applied.has(v) || lost.has(v) || (v.endsWith(':deleted') && !everOnServer.has(id))
        expect(safe, `device ${i} lost ${v}`).toBe(true)
      }
    })
    expect([restarts > 5, kept > 0, server.applied.size > 50]).toEqual([true, true, true])
  })
})

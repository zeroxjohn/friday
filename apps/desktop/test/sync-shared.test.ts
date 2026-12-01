// Sync of shared boards (docs/share-v2.md, captain drive handoffs/FRID-149/unit-4-app-sync.md): two accounts, A and B,
// each a real BoardStore and SyncEngine, against one in-process Worker that knows who is on which board
// (sync-worker.ts). The live socket is a fake that answers bell() as a test sets it; the timers are run by hand.
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { Epoch, LIVE, Rev, type LiveBell } from '@friday/sync'
import { BoardStore } from '../src/main/boards/store'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { FileStore } from '../src/main/files/store'
import { SyncEngine } from '../src/main/sync/engine'
import { FakeWorker, type Seen } from './sync-worker'

const root = mkdtempSync(join(tmpdir(), 'friday-sync-shared-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const clock = { t: 1_000_000 }
const A = 'user-0001', B = 'user-0002'
const MA = 'macbook-000a', MB = 'macbook-000b'

interface Device {
  token: string; store: BoardStore; files: FileStore; chat: CoordinatorStore; engine: SyncEngine
  watched: (string | null)[]; bells: Map<string, LiveBell>; timers: { fn: () => void; ms: number }[]
  removed: { boardId: string; title: string; ownerName: string }[]; listed: number
}

function device(server: FakeWorker, token: string): Device {
  const path = join(root, 'device-' + ++n + '.db')
  const store = new BoardStore(path, () => clock.t)
  const files = new FileStore(path + '.files')
  const d: Device = { token, store, files, chat: new CoordinatorStore(() => store.db), engine: null!, watched: [], bells: new Map(), timers: [], removed: [], listed: 0 }
  d.engine = new SyncEngine({
    store, files, api: 'http://friday.test', fetch: server.fetch, upload: (...a) => server.upload(...a), token: async () => d.token,
    scene: () => {}, conflict: () => {}, listed: () => d.listed++, removed: (b) => d.removed.push(b), file: () => {}, changed: () => {},
    live: { watch: (id) => void d.watched.push(id), bell: (id) => d.bells.get(id) ?? null },
    now: () => clock.t, later: (fn, ms) => (d.timers.push({ fn, ms }), () => {}),
  })
  d.engine.start()
  return d
}
const tick = (d: Device) => d.engine.tick()
/** A minute later, so the library is read again, then one pass each. */
const round = async (...ds: Device[]) => {
  clock.t += 61_000
  for (const d of ds) await tick(d)
}
const rect = (id: string, x = 0) => ({ id, type: 'rectangle', x, y: 0, width: 10, height: 10 })
const edit = (d: Device, boardId: string, el: Record<string, unknown>) =>
  d.store.patch({ id: boardId, baseRev: d.store.get(boardId)!.rev, put: [{ id: String(el.id), z: 'V', el }], del: [] })
const ids = (d: Device, boardId: string) => (JSON.parse(d.store.open(boardId).elements) as { id: string }[]).map((e) => e.id).sort()
const pulls = (s: FakeWorker, token: string, boardId: string) => s.seen.filter((x) => x.route === 'pull' && x.token === token && x.boardId === boardId).length
const position = (d: Device, boardId: string) => d.store.db.prepare('SELECT epoch, cursor FROM sync_boards WHERE board_id = ?').get(boardId) as { epoch: string; cursor: number }
const bell = (rev: number, epoch: string): LiveBell => ({ type: 'bell', epoch: Epoch.parse(epoch), rev: Rev.parse(rev), presence: [] })

/** A owns a board with one shape; B is a member of it, and both have synced. */
async function sharedBoard() {
  const server = new FakeWorker(A)
  server.user(B, MB)
  const a = device(server, MA), b = device(server, MB)
  const id = a.store.create({ title: 'friday architecture', elements: [rect('r1')] }).id
  await tick(a)
  server.share(id, B)
  await round(a, b)
  return { server, a, b, id }
}

describe('sync of shared boards', () => {
  it('the example: B gets the board, pulls it open by poll or by bell, and loses it when A removes B', async () => {
    const { server, a, b, id } = await sharedBoard()
    expect(b.store.get(id)?.shared).toMatchObject({ role: 'member', owner: { id: A }, members: [{ id: B }] })
    expect(a.store.get(id)?.shared).toMatchObject({ role: 'owner', owner: { id: A } })
    expect(ids(b, id)).toEqual(['r1'])

    b.engine.open(id)
    expect(b.watched.at(-1)).toBe(id)
    await tick(b)
    const p0 = pulls(server, MB, id)
    await tick(b)
    await tick(b)
    expect(pulls(server, MB, id), 'no bell: every pass pulls').toBe(p0 + 2)

    const { epoch, cursor } = position(b, id)
    b.bells.set(id, bell(cursor, epoch))
    await tick(b)
    await tick(b)
    expect(pulls(server, MB, id), 'a bell at the cursor: no pull').toBe(p0 + 2)

    edit(a, id, rect('r2'))
    await tick(a)
    b.bells.set(id, bell(server.rev(id), epoch))
    await tick(b)
    expect(pulls(server, MB, id), 'a bell past the cursor: a pull').toBe(p0 + 3)
    expect(ids(b, id)).toEqual(['r1', 'r2'])

    server.unshare(id, B)
    b.bells.delete(id)
    await tick(b)
    expect(b.store.get(id)).toBeNull()
    expect(b.removed).toEqual([{ boardId: id, title: 'friday architecture', ownerName: 'Person ' + A }])
    expect(b.watched.at(-1)).toBeNull()
  })

  it('a viewer (on by the link, "Anyone can edit" off) pulls the board and never pushes to it', async () => {
    const { server, a, b, id } = await sharedBoard()
    server.viewers.add(id + '/' + B)
    await round(b)
    expect(b.store.get(id)?.shared?.role).toBe('viewer')
    edit(b, id, rect('b1'))
    await tick(b)
    expect(server.pushes(MB), 'no push from a viewer').toEqual([])
    edit(a, id, rect('r2'))
    await tick(a)
    b.engine.open(id)
    await tick(b)
    expect(ids(b, id)).toContain('r2')
    expect(b.engine.status().problems.filter((p) => p.boardId === id)).toEqual([])
  })

  it('a closed shared board follows the library as before, and a private open board is not watched', async () => {
    const { server, b, id } = await sharedBoard()
    const mine = b.store.create({ title: 'Mine', elements: [rect('m1')] }).id
    b.engine.open(mine)
    expect(b.watched.at(-1)).toBeNull()
    await tick(b)
    const p0 = pulls(server, MB, id)
    await tick(b)
    await tick(b)
    expect(pulls(server, MB, id)).toBe(p0)
  })

  it('with a bell, a local change on the shared board is pushed after LIVE.pushAfterMs', async () => {
    const { server, b, id } = await sharedBoard()
    b.engine.open(id)
    await tick(b)
    const { epoch, cursor } = position(b, id)
    b.bells.set(id, bell(cursor, epoch))
    b.timers.length = 0
    edit(b, id, rect('b1'))
    const soon = b.timers.filter((t) => t.ms === LIVE.pushAfterMs)
    expect(soon).toHaveLength(1)
    const pushes = server.pushes(MB).length
    soon[0].fn()
    await tick(b)
    expect(server.pushes(MB).length).toBe(pushes + 1)
    expect(Object.keys(server.scene(id)).sort()).toEqual(['b1', 'r1'])
    b.bells.delete(id)
    b.timers.length = 0
    edit(b, id, rect('b2'))
    expect(b.timers.filter((t) => t.ms === LIVE.pushAfterMs), 'no socket: the 3 s tick pushes it').toEqual([])
  })

  it('a 404 on a private board is a refusal as before: the board stays and nothing is said', async () => {
    const server = new FakeWorker(A)
    const a = device(server, MA)
    const id = a.store.create({ title: 'Private', elements: [rect('r1')] }).id
    await tick(a)
    server.plan = (r: Seen) => (r.route === 'pull' && r.boardId === id ? { status: 404, code: 'not-found' } : undefined)
    a.engine.open(id)
    await tick(a)
    expect(a.store.get(id)?.title).toBe('Private')
    expect(a.removed).toEqual([])
  })

  it('a member board the library stops listing is pulled once and goes; left() takes one away with no event', async () => {
    const { server, a, b, id } = await sharedBoard()
    const other = a.store.create({ title: 'Second', elements: [rect('s1')] }).id
    await tick(a)
    server.share(other, B)
    await round(a, b)
    expect(b.store.get(other)?.shared?.role).toBe('member')

    server.unshare(id, B)
    await round(b)
    expect(b.store.get(id)).toBeNull()
    expect(b.removed.map((r) => r.boardId)).toEqual([id])

    server.unshare(other, B)
    b.engine.left(other)
    expect(b.store.get(other)).toBeNull()
    await round(b)
    expect(b.removed.map((r) => r.boardId)).toEqual([id])
  })

  it('shared going away in the library clears the column', async () => {
    const { server, a, id } = await sharedBoard()
    server.unshare(id, B)
    const listed = a.listed
    await round(a)
    expect(a.store.get(id)?.shared).toBeNull()
    expect(a.listed).toBe(listed + 1)
  })

  it('a run and a message by another person keep whose they are, as remote, and crash recovery leaves the run alone', async () => {
    const { a, b, id } = await sharedBoard()
    const session = a.chat.ensureSession(id).session
    const run = a.chat.addRun({ sessionId: session.id, boardId: id, kind: 'turn', baseRev: 1, title: 'Draw it' })
    const q = a.chat.addMessage({ sessionId: session.id, role: 'user', text: 'Draw it', selection: [], runId: run.id })
    a.chat.updateRun(run.id, { status: 'running', startedAt: clock.t })
    await tick(a)
    await round(b)
    expect(b.store.db.prepare('SELECT remote, author, status FROM runs WHERE id = ?').get(run.id)).toEqual({ remote: 1, author: A, status: 'running' })
    expect(b.chat.messages(session.id).find((m) => m.id === q.id)?.by).toBe(A)
    expect(b.chat.runs(session.id).find((r) => r.id === run.id)).toMatchObject({ by: A, remote: true })
    expect(b.chat.recover()).toBe(0)
    expect(b.store.db.prepare('SELECT status FROM runs WHERE id = ?').get(run.id)).toEqual({ status: 'running' })
    expect(a.chat.messages(session.id).find((m) => m.id === q.id)?.by).toBeUndefined()
  })

  it("a shared board's files: B's image goes to B's space through the board check, and A gets it through the board route", async () => {
    const { server, a, b, id } = await sharedBoard()
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, ...randomBytes(3000)])
    const meta = await b.files.put({ bytes, name: 'plan.png', width: 40, height: 30 })
    edit(b, id, { id: 'pic', type: 'image', x: 0, y: 0, width: 40, height: 30, fileId: meta.id, status: 'saved', scale: [1, 1], name: 'plan.png', mimeType: meta.mimeType, sizeBytes: meta.size })
    await tick(b)
    expect([...new Set(server.seen.filter((s) => s.route === 'check' && s.token === MB).map((s) => s.boardId))]).toEqual([id])
    expect([...server.space(B).keys()]).toEqual([meta.id + '.png'])
    expect(server.files.size).toBe(0)
    await round(a)
    expect([...new Set(server.seen.filter((s) => s.route === 'get' && s.token === MA).map((s) => s.boardId))], 'the original and its render copy, both by the board route').toEqual([id])
    expect(readFileSync(join(a.files.root, meta.id + '.png')).equals(Buffer.from(bytes))).toBe(true)
  })
})

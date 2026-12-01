// Notebook sync end to end (docs/sync.md 3.2): two devices, each a real BoardStore, FileStore and NotebookStore on temp
// folders, and one in-process Worker (sync-worker.ts). The tests look at what a person or the other device can see:
// the notebook's cells and saved outputs, its file byte for byte, the board's cards, what the server holds, the
// requests it saw, the status, and the events the page gets (the doc, the save state, the scene).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { NOTEBOOK_KIND } from '@friday/sync'
import type { SceneEvent } from '../src/bridge/types'
import { BoardStore } from '../src/main/boards/store'
import { FileStore } from '../src/main/files/store'
import { fileStem, freePath, NotebookStore } from '../src/main/notebook/store'
import { SyncEngine, type SyncStatus } from '../src/main/sync/engine'
import { IDLE_MS } from '../src/main/sync/notebooks'
import type { NbCell, NotebookDoc, SaveState } from '../src/shared/notebook'
import { FakeWorker, type Seen } from './sync-worker'

const root = mkdtempSync(join(tmpdir(), 'friday-notebook-sync-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const clock = { t: 1_000_000 }
const M = 'macbook-0001', S = 'station-0001'

interface Device {
  server: FakeWorker; token: string | null; name: string; path: string; delay: number
  store: BoardStore; nb: NotebookStore; engine: SyncEngine
  scenes: SceneEvent[]; docs: NotebookDoc[]; saves: { id: string; state: SaveState }[]; statuses: SyncStatus[]
}

function device(server: FakeWorker, token: string | null, name: string, path = join(root, `device-${++n}`), delay = 5): Device {
  mkdirSync(path, { recursive: true })
  const store = new BoardStore(join(path, 'friday.db'), () => clock.t)
  const files = new FileStore(join(path, 'attachments'))
  const nb = new NotebookStore(join(path, 'notebook', 'index.json'), delay, 0)
  const d: Device = { server, token, name, path, delay, store, nb, engine: null!, scenes: [], docs: [], saves: [], statuses: [] }
  nb.events = { doc: (doc) => d.docs.push(structuredClone(doc)), save: (id, state) => d.saves.push({ id, state }) }
  d.engine = new SyncEngine({
    store, files, api: 'http://friday.test', fetch: server.fetch, token: async () => d.token, scene: (e) => d.scenes.push(e),
    conflict: () => {}, listed: () => {}, file: () => {}, changed: (s) => d.statuses.push(s),
    notebooks: { host: () => ({ store: nb, scratchFolder: () => scratch(d) }), device: name },
    now: () => clock.t, later: () => () => {},
  })
  d.engine.start()
  return d
}
const scratch = (d: Device) => join(d.path, 'attachments', 'notebooks')
const restart = (d: Device) => {
  d.store.close()
  return device(d.server, d.token, d.name, d.path, d.delay)
}
const tick = (d: Device) => d.engine.tick()
/** A pass that reads the library first, as window focus does, so this device pulls what the other one pushed. */
const pull = (d: Device) => d.engine.refresh()
/** The next pass cuts a version of every notebook whose content has stood still since the last one. */
const idle = () => { clock.t += IDLE_MS }
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

const code = (id: string, source: string, out: string | null = null): NbCell => ({
  id, cell_type: 'code', source, execution_count: out === null ? null : 1, metadata: {},
  outputs: out === null ? [] : [{ output_type: 'stream', name: 'stdout', text: out }],
})
/** A scratch notebook on a new scratch board, made the way NotebookService.create and the page make one. */
function notebook(d: Device, title = 'Fit', cells: NbCell[] = [code('c1', 'print(2 + 2)', '4\n')], projectId: string | null = null, dir = scratch(d)) {
  const notebookId = 'nb' + (++n).toString(36) + 'test'
  const boardId = d.store.create({ title: 'Plan', projectId, elements: [] }).id
  const doc = d.nb.create({ notebookId, boardId, title, path: freePath(dir, fileStem(title)), cells, rev: 1 })
  card(d, boardId, doc, 'card-' + notebookId)
  return { notebookId, boardId, path: doc.path }
}
function card(d: Device, boardId: string, doc: NotebookDoc, id: string) {
  const rev = d.store.get(boardId)!.rev
  d.store.patch({ id: boardId, baseRev: rev, put: [{ id, z: 'a' + (++n % 9 + 1), el: { id, type: 'notebook', x: 100, y: 100, width: 560, height: 300, notebookId: doc.notebookId, path: doc.path, title: doc.title } }], del: [] })
}
const cells = async (d: Device, id: string) => (await d.nb.open(id)).cells.map((c) => ({ source: c.source, outputs: c.outputs }))
const cards = (d: Device, boardId: string) => (d.store.db.prepare(`SELECT json_extract(data, '$.notebookId') AS notebookId, json_extract(data, '$.title') AS title FROM elements
  WHERE board_id = ? AND deleted = 0 AND json_extract(data, '$.type') = 'notebook' ORDER BY json_extract(data, '$.x')`).all(boardId) as { notebookId: string; title: string }[])
const nbPushes = (s: FakeWorker, token: string) => s.pushes(token).flatMap((p) => p.ops.filter((o) => o.kind === NOTEBOOK_KIND))
const ipynbSeen = (s: FakeWorker, token: string) => s.seen.filter((r) => r.token === token && (r.name?.endsWith('.ipynb') || (r.route === 'check' && r.body?.includes('.ipynb'))))
const problems = (d: Device) => d.engine.status().problems.filter((p) => p.problem === 'file-too-large' || p.problem === 'quota')
const when = (route: Seen['route'], token: string, plan: NonNullable<ReturnType<NonNullable<FakeWorker['plan']>>>, match: (r: Seen) => boolean = () => true, times = 1) =>
  (r: Seen) => (r.route === route && r.token === token && match(r) && times-- > 0 ? plan : undefined)
const hasNb = (r: Seen) => !!r.body?.includes('"kind":"nb"')

/** A runs and syncs: a notebook made on A reaches the server as a version and a record, and B takes it. */
async function shared(a: Device, b: Device) {
  const made = notebook(a)
  await tick(a)
  idle()
  await tick(a)
  await tick(b)
  return made
}

describe('NotebookSync', () => {
  it('a scratch notebook made on one device opens on the other with the same cells and saved outputs, byte for byte', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = notebook(a)
    await tick(a)
    expect(ipynbSeen(server, M)).toEqual([])
    idle()
    await tick(a)
    const bytes = readFileSync(made.path)
    expect(server.sent()).toEqual([sha(bytes) + '.ipynb'])
    expect(nbPushes(server, M)).toEqual([expect.objectContaining({ id: made.notebookId, base: 0, data: JSON.stringify({ sha256: sha(bytes), title: 'Fit' }) })])
    const order = server.seen.filter((r) => r.token === M && (r.route === 'put' || (r.route === 'push' && hasNb(r)))).map((r) => r.route)
    expect(order).toEqual(['put', 'push'])
    await tick(b)
    expect(await cells(b, made.notebookId)).toEqual([{ source: 'print(2 + 2)', outputs: [{ output_type: 'stream', name: 'stdout', text: '4\n' }] }])
    const there = b.nb.pathOf(made.notebookId)!
    expect(there).toBe(join(scratch(b), 'Fit.ipynb'))
    expect(readFileSync(there).equals(bytes)).toBe(true)
    expect(JSON.parse(readFileSync(join(b.path, 'notebook', 'index.json'), 'utf8')).notebooks[made.notebookId]).toEqual({ path: there, boardId: made.boardId })
    expect(b.docs.map((d) => d.notebookId)).toEqual([made.notebookId])
    expect(cards(b, made.boardId)).toEqual([{ notebookId: made.notebookId, title: 'Fit' }])
    idle()
    await tick(b)
    await tick(a)
    expect(nbPushes(server, S)).toEqual([])
    expect(nbPushes(server, M).length).toBe(1)
    expect(server.sent().length).toBe(1)
  })

  it('an edit on one device arrives on the other; one that has not stood for 30 s is not cut yet', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = await shared(a, b)
    await a.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'print(3 * 3)' })
    await a.nb.setOutputs(made.notebookId, 'c1', [{ output_type: 'stream', name: 'stdout', text: '9\n' }], 2)
    await a.nb.settle()
    await tick(a)
    clock.t += IDLE_MS - 1
    await tick(a)
    expect(nbPushes(server, M).length).toBe(1)
    clock.t += 1
    await tick(a)
    expect(nbPushes(server, M).length).toBe(2)
    await pull(b)
    expect(await cells(b, made.notebookId)).toEqual([{ source: 'print(3 * 3)', outputs: [{ output_type: 'stream', name: 'stdout', text: '9\n' }] }])
    expect(readFileSync(b.nb.pathOf(made.notebookId)!).equals(readFileSync(made.path))).toBe(true)
    expect(b.docs.at(-1)!.cells[0].source).toBe('print(3 * 3)')
  })

  it('no version is cut while a change waits for its save', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook', undefined, 60_000)
    const made = notebook(a)
    await a.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'saved' })
    await a.nb.saveNow(made.notebookId)
    await a.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'saved, then typed on' })
    await tick(a)
    idle()
    await tick(a)
    expect(nbPushes(server, M)).toEqual([])
    await a.nb.saveNow(made.notebookId)
    await tick(a)
    idle()
    await tick(a)
    expect(nbPushes(server, M).map((o) => JSON.parse(o.data).sha256)).toEqual([sha(readFileSync(made.path))])
  })

  it('a project notebook is never sent: not on a project board, not from a project folder on a scratch board', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook')
    a.store.db.prepare('INSERT INTO projects(id, title, root_path, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run('p1', 'friday', join(a.path, 'repo'), 1, 1)
    notebook(a, 'On a project board', undefined, 'p1', join(a.path, 'repo', 'notebooks'))
    notebook(a, 'In the repo', undefined, null, join(a.path, 'repo', 'notebooks'))
    const scratchOnProject = notebook(a, 'Scratch file on a project board', undefined, 'p1')
    await tick(a)
    idle()
    await tick(a)
    idle()
    await tick(a)
    expect(ipynbSeen(server, M)).toEqual([])
    expect(nbPushes(server, M)).toEqual([])
    expect(server.pushes(M).flatMap((p) => p.ops).some((o) => o.kind === 'el' && o.data.includes(scratchOnProject.notebookId))).toBe(true)
  })

  it('a published board sends its project notebooks once, as they are, and a missing file stays out', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook')
    a.store.db.prepare('INSERT INTO projects(id, title, root_path, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run('p1', 'friday', join(a.path, 'repo'), 1, 1)
    const onProject = notebook(a, 'On a project board', undefined, 'p1', join(a.path, 'repo', 'notebooks'))
    const inRepo = notebook(a, 'In the repo', undefined, null, join(a.path, 'repo', 'notebooks'))
    const gone = notebook(a, 'Gone', undefined, 'p1', join(a.path, 'repo', 'notebooks'))
    rmSync(gone.path)
    await a.engine.publish(onProject.boardId)
    await a.engine.publish(inRepo.boardId)
    await a.engine.publish(gone.boardId)
    const want = [onProject, inRepo].map((m) => ({ id: m.notebookId, sha256: sha(readFileSync(m.path)) }))
    expect(nbPushes(server, M).map((o) => ({ id: o.id, sha256: JSON.parse(o.data).sha256 }))).toEqual(want)
    expect(server.sent().sort()).toEqual(want.map((w) => w.sha256 + '.ipynb').sort())
    idle()
    await tick(a)
    await a.engine.publish(onProject.boardId)
    expect(nbPushes(server, M).length).toBe(2)
    await a.nb.patch(onProject.notebookId, { op: 'edit', cellId: 'c1', source: 'print(5)' })
    await a.nb.settle()
    idle()
    await tick(a)
    expect(nbPushes(server, M).length).toBe(2)
    await a.engine.publish(onProject.boardId)
    expect(JSON.parse(nbPushes(server, M)[2].data).sha256).toBe(sha(readFileSync(onProject.path)))
  })

  it('edits on both devices: the first push wins, the other version is kept as a card beside it, and nothing is lost', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = await shared(a, b)
    await a.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'a = 1' })
    await b.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'b = 2' })
    await a.nb.settle()
    await b.nb.settle()
    await tick(a)
    await tick(b)
    idle()
    await tick(a)
    await tick(b)
    server.plan = when('get', S, 'offline')
    await tick(b)
    expect(cards(b, made.boardId).length).toBe(2)
    expect((await cells(b, made.notebookId))[0].source).toBe('b = 2')
    server.plan = null
    clock.t += 2_000
    await tick(b)
    expect((await cells(b, made.notebookId))[0].source).toBe('a = 1')
    const both = cards(b, made.boardId)
    expect(both.map((c) => c.title)).toEqual(['Fit', 'Fit (station)'])
    const copy = both[1].notebookId
    expect((await cells(b, copy))[0].source).toBe('b = 2')
    expect(basename(b.nb.pathOf(copy)!)).toBe('Fit (station).ipynb')
    expect(b.scenes.filter((e) => e.kept)).toEqual([expect.objectContaining({ boardId: made.boardId, kept: 'Fit', from: 'sync', put: [expect.objectContaining({ el: expect.objectContaining({ notebookId: copy, x: 100 + 560 + 56 }) })] })])
    await tick(b)
    await tick(b)
    expect(cards(b, made.boardId).length).toBe(2)
    idle()
    await tick(b)
    await pull(a)
    expect(cards(a, made.boardId).map((c) => c.title)).toEqual(['Fit', 'Fit (station)'])
    expect((await cells(a, copy))[0].source).toBe('b = 2')
    expect((await cells(a, made.notebookId))[0].source).toBe('a = 1')
  })

  it('a refused push brings the winner: the device forks from the answer, with no pull and no second push', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = await shared(a, b)
    await a.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'a = 1' })
    await b.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'b = 2' })
    await a.nb.settle()
    await b.nb.settle()
    await tick(a)
    await tick(b)
    idle()
    await tick(a)
    server.plan = (r) => (r.route === 'pull' && r.token === S ? { status: 400, code: 'bad-request' } : undefined)
    await pull(b)
    await tick(b)
    await tick(b)
    expect(nbPushes(server, S).length).toBe(1)
    expect((await cells(b, made.notebookId))[0].source).toBe('a = 1')
    expect(cards(b, made.boardId).map((c) => c.title)).toEqual(['Fit', 'Fit (station)'])
  })

  it('a version that arrives while the notebook is open with unsaved changes waits for Reload or Keep mine; Keep mine wins', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b0 = device(server, S, 'station')
    const made = await shared(a, b0)
    b0.store.close()
    const b = device(server, S, 'station', b0.path, 60_000)
    await b.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'unsaved on b' })
    await a.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'from a' })
    await a.nb.settle()
    await tick(a)
    idle()
    await tick(a)
    await pull(b)
    expect(b.saves.at(-1)).toEqual({ id: made.notebookId, state: 'changed' })
    expect((await b.nb.open(made.notebookId)).cells[0].source).toBe('unsaved on b')
    expect(JSON.parse(readFileSync(b.nb.pathOf(made.notebookId)!, 'utf8')).cells[0].source).toEqual(['from a'])
    expect(readdirSync(scratch(b)).filter((f) => f.endsWith('.ipynb'))).toEqual(['Fit.ipynb'])
    idle()
    await tick(b)
    expect(nbPushes(server, S)).toEqual([])
    await b.nb.saveNow(made.notebookId)
    await tick(b)
    idle()
    await tick(b)
    expect(nbPushes(server, S).length).toBe(1)
    await pull(a)
    expect((await cells(a, made.notebookId))[0].source).toBe('unsaved on b')
  })

  it('a rename on one device renames the file on the other', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = await shared(a, b)
    await a.nb.rename(made.notebookId, 'Least squares')
    await tick(a)
    idle()
    await tick(a)
    expect(JSON.parse(nbPushes(server, M).at(-1)!.data).title).toBe('Least squares')
    await pull(b)
    expect(b.nb.pathOf(made.notebookId)).toBe(join(scratch(b), 'Least squares.ipynb'))
    expect(existsSync(join(scratch(b), 'Fit.ipynb'))).toBe(false)
    expect((await b.nb.open(made.notebookId)).title).toBe('Least squares')
  })

  it('a deleted card syncs as a board edit: the file stays on both devices and its notebook stops syncing', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = await shared(a, b)
    a.store.patch({ id: made.boardId, baseRev: a.store.get(made.boardId)!.rev, put: [], del: ['card-' + made.notebookId] })
    await tick(a)
    await pull(b)
    expect(cards(b, made.boardId)).toEqual([])
    await a.nb.patch(made.notebookId, { op: 'edit', cellId: 'c1', source: 'after the delete' })
    await a.nb.settle()
    await tick(a)
    idle()
    await tick(a)
    expect(nbPushes(server, M).length).toBe(1)
    expect(server.sent().length).toBe(1)
    expect(existsSync(made.path) && existsSync(b.nb.pathOf(made.notebookId)!)).toBe(true)
  })

  it('a board in the trash stops its notebooks syncing until it is restored', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook')
    const made = notebook(a)
    a.store.db.prepare('UPDATE boards SET deleted_at = 1 WHERE id = ?').run(made.boardId)
    await tick(a)
    idle()
    await tick(a)
    expect(ipynbSeen(server, M)).toEqual([])
    a.store.db.prepare('UPDATE boards SET deleted_at = NULL WHERE id = ?').run(made.boardId)
    await tick(a)
    idle()
    await tick(a)
    expect(nbPushes(server, M).length).toBe(1)
  })

  it('a notebook over the upload cap is counted on its board and stays on this device; no record names it', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b = device(server, S, 'station')
    server.edgeBytes = 300
    const made = notebook(a, 'Big', [code('c1', 'x', 'y'.repeat(2000))])
    await tick(a)
    idle()
    await tick(a)
    expect(problems(a)).toEqual([{ boardId: made.boardId, problem: 'file-too-large', count: 1 }])
    expect(nbPushes(server, M)).toEqual([])
    idle()
    await tick(a)
    expect(server.seen.filter((r) => r.route === 'put').length).toBe(1)
    expect(problems(a)).toEqual([{ boardId: made.boardId, problem: 'file-too-large', count: 1 }])
    await tick(b)
    expect(b.nb.pathOf(made.notebookId)).toBeNull()
    expect(existsSync(made.path)).toBe(true)
  })

  it('offline after the upload: the record waits, and goes once the network is back, also after a restart', async () => {
    const server = new FakeWorker()
    const a0 = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = notebook(a0)
    await tick(a0)
    idle()
    server.plan = when('push', M, 'offline', hasNb)
    await tick(a0)
    expect(server.sent().length).toBe(1)
    expect(a0.engine.status().engine.state).toBe('offline')
    server.plan = null
    const a = restart(a0)
    await tick(a)
    expect(nbPushes(server, M).length).toBe(2)
    expect(new Set(server.pushes(M).filter((p) => p.ops.some((o) => o.kind === NOTEBOOK_KIND)).map((p) => p.commandId)).size).toBe(1)
    await tick(b)
    expect((await cells(b, made.notebookId))[0].source).toBe('print(2 + 2)')
    expect(server.sent().length).toBe(1)
  })

  it('a restart between the upload and the record: the content is not sent twice, and the record follows', async () => {
    const server = new FakeWorker()
    const a0 = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = notebook(a0)
    await tick(a0)
    idle()
    server.plan = when('put', M, 'lost')
    await tick(a0)
    expect(nbPushes(server, M)).toEqual([])
    server.plan = null
    const a = restart(a0)
    await tick(a)
    expect(nbPushes(server, M)).toEqual([])
    idle()
    await tick(a)
    expect(server.sent().length).toBe(1)
    expect(nbPushes(server, M).length).toBe(1)
    await tick(b)
    expect(b.nb.pathOf(made.notebookId)).not.toBeNull()
  })

  it('a server that refuses .ipynb names: no record, a growing wait instead of a loop, and it goes once the server takes them', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook')
    notebook(a)
    await tick(a)
    idle()
    server.plan = (r) => (r.route === 'check' && r.body?.includes('.ipynb') ? { status: 400, code: 'bad-request' } : undefined)
    await tick(a)
    const checks = () => server.seen.filter((r) => r.route === 'check').length
    expect(checks()).toBe(1)
    await tick(a)
    await tick(a)
    expect(checks()).toBe(1)
    clock.t += 2_000
    await tick(a)
    expect(checks()).toBe(2)
    clock.t += 2_000
    await tick(a)
    expect(checks()).toBe(2)
    expect(nbPushes(server, M)).toEqual([])
    expect(a.engine.status().engine.state).toBe('idle')
    server.plan = null
    clock.t += 2_000
    await tick(a)
    expect(nbPushes(server, M).length).toBe(1)
  })

  it('a record whose content the server lacks waits (404), and the notebook comes on a later try', async () => {
    const server = new FakeWorker()
    const a = device(server, M, 'macbook'), b = device(server, S, 'station')
    const made = notebook(a)
    await tick(a)
    idle()
    await tick(a)
    const name = server.sent()[0]
    const held = server.files.get(name)!
    server.files.delete(name)
    await tick(b)
    expect(b.nb.pathOf(made.notebookId)).toBeNull()
    await tick(b)
    expect(server.seen.filter((r) => r.route === 'get' && r.token === S).length).toBe(1)
    server.files.set(name, held)
    clock.t += 2_000
    await tick(b)
    expect((await cells(b, made.notebookId))[0].source).toBe('print(2 + 2)')
  })

  it('signed out: nothing is sent and nothing is written', async () => {
    const server = new FakeWorker()
    const a = device(server, null, 'macbook')
    notebook(a)
    await tick(a)
    idle()
    await tick(a)
    expect(server.seen).toEqual([])
    expect(a.store.db.prepare('SELECT count(*) AS n FROM sync_records').get()).toEqual({ n: 0 })
    expect(a.store.db.prepare('SELECT count(*) AS n FROM sync_files').get()).toEqual({ n: 0 })
  })
})

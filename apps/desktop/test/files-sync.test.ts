// FileSync end to end: two devices, each a real BoardStore and a real FileStore on temp folders, and one in-process
// Worker with the file routes (sync-worker.ts). The tests look at what a person or the other device can see: the
// attachments folder byte for byte, what the server holds, the requests it saw, the status, the page's scene events and
// the file signal (sync.file) the page draws an arrived file on.
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { SceneEvent } from '../src/bridge/types'
import { BoardStore } from '../src/main/boards/store'
import { FileStore } from '../src/main/files/store'
import { SyncEngine, type SyncStatus } from '../src/main/sync/engine'
import { MIGRATIONS } from '../src/main/boards/schema'
import { FILE_CAP } from '../src/main/sync/files'
import { FakeWorker, type Seen } from './sync-worker'

const root = mkdtempSync(join(tmpdir(), 'friday-files-sync-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const clock = { t: 1_000_000 }
const M = 'macbook-0001', S = 'station-0001'

/** arrived: each file signal, with the attachments folder at the moment it reached the page. */
interface Device { server: FakeWorker; token: string | null; path: string; store: BoardStore; files: FileStore; engine: SyncEngine; scenes: SceneEvent[]; arrived: { fileId: string; folder: string[] }[]; statuses: SyncStatus[] }

function device(server: FakeWorker, token: string | null, path = join(root, `device-${++n}.db`)): Device {
  const store = new BoardStore(path, () => clock.t)
  const files = new FileStore(path + '.files')
  const d: Device = { server, token, path, store, files, engine: null!, scenes: [], arrived: [], statuses: [] }
  d.engine = new SyncEngine({
    store, files, api: 'http://friday.test', fetch: server.fetch, upload: (...a) => server.upload(...a), token: async () => d.token, scene: (e) => d.scenes.push(e),
    conflict: () => {}, listed: () => {}, file: (fileId) => d.arrived.push({ fileId, folder: folder(d) }),
    changed: (s) => d.statuses.push(s), now: () => clock.t, later: () => () => {},
  })
  d.engine.start()
  return d
}
const restart = (d: Device) => {
  d.store.close()
  return device(d.server, d.token, d.path)
}
const tick = (d: Device) => d.engine.tick()
const png = (size: number) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, ...randomBytes(size - 4)])
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
/** An image put the way the page puts one: the bytes, its pixel size, and a render copy. */
const image = async (d: Device, bytes = png(4000), render: Uint8Array | null = png(900)) => {
  const meta = await d.files.put({ bytes, name: 'plan.png', width: 4000, height: 3000, render: render ?? undefined })
  return { meta, bytes, render, el: (id: string) => ({ id, type: 'image', x: 0, y: 0, width: 400, height: 300, fileId: meta.id, status: 'saved', scale: [1, 1], name: 'plan.png', mimeType: meta.mimeType, sizeBytes: meta.size }) }
}
const board = (d: Device, els: Record<string, unknown>[]) => d.store.create({ title: 'Plan', elements: els }).id
const folder = (d: Device) => (existsSync(d.files.root) ? readdirSync(d.files.root).sort() : [])
const bytes = (d: Device, name: string) => readFileSync(join(d.files.root, name))
const routes = (s: FakeWorker, token: string, route: Seen['route']) => s.seen.filter((x) => x.token === token && x.route === route)
const rows = (d: Device) => d.store.db.prepare('SELECT file_id, state FROM sync_files ORDER BY file_id').all() as { file_id: string; state: string }[]
const problems = (d: Device) => d.engine.status().problems.filter((p) => p.problem === 'file-too-large' || p.problem === 'quota')
const when = (route: Seen['route'], token: string, plan: NonNullable<ReturnType<NonNullable<FakeWorker['plan']>>>, match: (r: Seen) => boolean = () => true, times = 1) =>
  (r: Seen) => (r.route === route && r.token === token && match(r) && times-- > 0 ? plan : undefined)

describe('FileSync', () => {
  it('an image added on one device arrives byte for byte on the other, with its render copy, and the page redraws it', async () => {
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    const img = await image(m)
    board(m, [img.el('pic')])
    await tick(m)
    expect([...server.files.keys()].sort()).toEqual([img.meta.id + '-render.webp', img.meta.id + '.png'])
    expect(server.sent()).toEqual([img.meta.id + '-render.webp', img.meta.id + '.png'])
    await tick(s)
    expect(folder(s)).toEqual([img.meta.id + '-render.webp', img.meta.id + '.png'])
    expect(bytes(s, img.meta.id + '.png').equals(Buffer.from(img.bytes))).toBe(true)
    expect(bytes(s, img.meta.id + '-render.webp').equals(Buffer.from(img.render!))).toBe(true)
    expect(s.files.get(img.meta.id)).toEqual({ ...img.meta })
    expect(s.arrived).toEqual([{ fileId: img.meta.id, folder: [img.meta.id + '-render.webp', img.meta.id + '.png'] }])
    expect(m.arrived).toEqual([])
    expect([rows(m), rows(s)]).toEqual([[{ file_id: img.meta.id, state: 'held' }], [{ file_id: img.meta.id, state: 'held' }]])
    await tick(m)
    await tick(s)
    expect(server.sent().length).toBe(2)
    expect(routes(server, S, 'put')).toEqual([])
  })

  it('a document travels with its page list and page images, and nothing else', async () => {
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    const pdf = new TextEncoder().encode('%PDF-1.7 ' + 'x'.repeat(3000))
    const id = sha(pdf)
    mkdirSync(m.files.root, { recursive: true })
    writeFileSync(join(m.files.root, id + '.pdf'), pdf)
    for (const p of [1, 2]) writeFileSync(join(m.files.root, id + '-p' + p + '.png'), png(400 + p))
    writeFileSync(join(m.files.root, id + '-pages.json'), JSON.stringify({ pages: 2, rendered: 2, width: 100, height: 140 }))
    writeFileSync(join(m.files.root, id + '-text.txt'), 'the brief')
    const meta = m.files.get(id)!
    board(m, [{ id: 'card', type: 'file', x: 0, y: 0, width: 200, height: 200, fileId: meta.id, kind: 'pdf', name: 'brief.pdf', mimeType: meta.mimeType, sizeBytes: meta.size, pages: 2, rendered: 2 }])
    await tick(m)
    await tick(s)
    const want = [meta.id + '-p1.png', meta.id + '-p2.png', meta.id + '-pages.json', meta.id + '.pdf']
    expect(folder(s)).toEqual(want)
    for (const name of want) expect(bytes(s, name).equals(bytes(m, name))).toBe(true)
    expect(await s.files.docPreview(meta.id)).toEqual({ pages: 2, rendered: 2, width: 100, height: 140 })
  })

  it('an Office document travels with the PDF LibreOffice made, so the other Mac shows every page without converting', async () => {
    vi.stubEnv('FRIDAY_SOFFICE', 'none')
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    const docx = readFileSync(join(__dirname, 'fixtures/office/plan.docx'))
    const id = sha(docx)
    mkdirSync(m.files.root, { recursive: true })
    writeFileSync(join(m.files.root, id + '.docx'), docx)
    for (const p of [1, 2]) writeFileSync(join(m.files.root, id + '-p' + p + '.png'), png(400 + p))
    writeFileSync(join(m.files.root, id + '-converted.pdf'), readFileSync(join(__dirname, 'fixtures/office/two-pages.pdf')))
    const list = { pages: 2, rendered: 2, width: 100, height: 140, via: 'converted' }
    writeFileSync(join(m.files.root, id + '-pages.json'), JSON.stringify(list))
    const meta = m.files.get(id)!
    board(m, [{ id: 'card', type: 'file', x: 0, y: 0, width: 280, height: 200, fileId: id, kind: 'docx', name: 'plan.docx', mimeType: meta.mimeType, sizeBytes: meta.size, pages: 2, rendered: 2, via: 'converted' }])
    await tick(m)
    expect(server.sent()).toContain(id + '-converted.pdf')
    await tick(s)
    const want = [id + '-converted.pdf', id + '-p1.png', id + '-p2.png', id + '-pages.json', id + '.docx']
    expect(folder(s)).toEqual(want)
    for (const name of want) expect(bytes(s, name).equals(bytes(m, name))).toBe(true)
    expect(await s.files.docPreview(id)).toEqual(list)
    vi.unstubAllEnvs()
  })

  it('a file over the cap is never sent and is counted on each board that shows it; a 413 from Cloudflare counts the same and is not sent again', async () => {
    const server = new FakeWorker()
    const m = device(server, M)
    const huge = 'a'.repeat(64)
    mkdirSync(m.files.root, { recursive: true })
    const fd = openSync(join(m.files.root, huge + '.png'), 'w')
    closeSync(fd)
    rmSync(join(m.files.root, huge + '.png'))
    writeFileSync(join(m.files.root, huge + '.png'), Buffer.alloc(0))
    const { truncateSync } = await import('node:fs')
    truncateSync(join(m.files.root, huge + '.png'), FILE_CAP + 1)
    const el = (id: string) => ({ id, type: 'image', x: 0, y: 0, width: 10, height: 10, fileId: huge, status: 'saved', mimeType: 'image/png' })
    const b1 = board(m, [el('a'), el('b')]), b2 = board(m, [el('c')])
    const small = await image(m, png(3000), null)
    const b3 = board(m, [small.el('d')])
    server.edgeBytes = 2000
    await tick(m)
    expect(server.seen.filter((r) => r.route === 'check' || r.route === 'put').some((r) => r.body?.includes(huge) || r.name?.startsWith(huge))).toBe(false)
    expect(routes(server, M, 'put').map((r) => r.name)).toEqual([small.meta.id + '.png'])
    expect(server.files.size).toBe(0)
    const sorted = (ps: ReturnType<typeof problems>) => [...ps].sort((a, b) => (a.boardId + a.problem < b.boardId + b.problem ? -1 : 1))
    expect(sorted(problems(m))).toEqual(sorted([
      { boardId: b1, problem: 'file-too-large', count: 1 }, { boardId: b2, problem: 'file-too-large', count: 1 }, { boardId: b3, problem: 'file-too-large', count: 1 },
    ]))
    clock.t += 3_600_000
    await tick(m)
    expect(routes(server, M, 'put').length).toBe(1)
    expect(routes(server, M, 'check').length).toBe(1)
    m.store.patch({ id: b1, baseRev: m.store.get(b1)!.rev, put: [], del: ['a', 'b'] })
    await tick(m)
    expect(problems(m).map((p) => p.boardId).sort()).toEqual([b2, b3].sort())
  })

  it('quota: a file that does not fit is not sent, uploads stop for ten minutes, and resume once there is room', async () => {
    const server = new FakeWorker()
    const m = device(server, M)
    const a = await image(m, png(3000), null), b = await image(m, png(5000), null)
    const id = board(m, [a.el('a'), b.el('b')])
    server.quotaBytes = 4000
    await tick(m)
    expect([...server.files.keys()]).toEqual([a.meta.id + '.png'])
    expect(problems(m)).toEqual([{ boardId: id, problem: 'quota', count: 1 }])
    const checks = routes(server, M, 'check').length
    for (let i = 0; i < 5; i++) {
      clock.t += 60_000
      await tick(m)
    }
    expect(routes(server, M, 'check').length).toBe(checks)
    expect(routes(server, M, 'put').length).toBe(1)
    server.quotaBytes = 10_000
    clock.t += 10 * 60_000
    await tick(m)
    expect([...server.files.keys()].sort()).toEqual([a.meta.id + '.png', b.meta.id + '.png'].sort())
    expect(problems(m)).toEqual([])
  })

  it('a 413 quota on the upload itself (another device took the room first) stops uploads the same way', async () => {
    const server = new FakeWorker()
    const m = device(server, M)
    const a = await image(m, png(3000), null)
    const id = board(m, [a.el('a')])
    server.plan = when('put', M, { status: 413, code: 'quota' })
    await tick(m)
    expect(problems(m)).toEqual([{ boardId: id, problem: 'quota', count: 1 }])
    clock.t += 60_000
    await tick(m)
    expect(routes(server, M, 'put').length).toBe(1)
    clock.t += 10 * 60_000
    await tick(m)
    expect([...server.files.keys()]).toEqual([a.meta.id + '.png'])
    expect(problems(m)).toEqual([])
  })

  it('a download whose bytes do not hash to the name is refused, not stored, and tried again later, not every tick', async () => {
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    const img = await image(m, png(3000), null)
    board(m, [img.el('pic')])
    server.plan = when('put', M, 'offline', () => true, 99)
    await tick(m)
    server.plan = null
    server.files.set(img.meta.id + '.png', png(3000))
    await tick(s)
    expect(folder(s)).toEqual([])
    expect(s.files.get(img.meta.id)).toBe(null)
    expect(rows(s)).toEqual([{ file_id: img.meta.id, state: 'later' }])
    await tick(s)
    expect(routes(server, S, 'get').length).toBe(1)
    clock.t += 2_000
    await tick(s)
    expect(routes(server, S, 'get').length).toBe(2)
    expect(folder(s)).toEqual([])
  })

  it('a crash between the download and the rename leaves no file under its real name, and the next run gets it whole', async () => {
    const server = new FakeWorker()
    const m = device(server, M)
    const img = await image(m)
    board(m, [img.el('pic')])
    await tick(m)
    let s = device(server, S)
    let reached!: () => void
    const hung = new Promise<void>((r) => (reached = r))
    server.plan = (r) => {
      if (r.route === 'get' && r.name?.endsWith('-render.webp')) {
        reached()
        return 'hang'
      }
      return undefined
    }
    void tick(s)
    await hung
    expect(folder(s).filter((f) => !f.endsWith('.part'))).toEqual([])
    expect(folder(s).filter((f) => f.endsWith('.part')).length).toBe(1)
    server.plan = null
    s = restart(s)
    await tick(s)
    expect(folder(s)).toEqual([img.meta.id + '-render.webp', img.meta.id + '.png'])
    expect(bytes(s, img.meta.id + '.png').equals(Buffer.from(img.bytes))).toBe(true)
  })

  it('a 404 means not sent yet: the board does not wait, and the file comes on a later try, with a growing wait', async () => {
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    const img = await image(m)
    const id = board(m, [img.el('pic')])
    server.plan = when('check', M, 'offline', () => true, 99)
    await tick(m)
    expect(Object.keys(server.scene(id))).toEqual(['pic'])
    await tick(s)
    expect(JSON.parse(s.store.open(id).elements).map((e: { id: string }) => e.id)).toEqual(['pic'])
    expect(folder(s)).toEqual([])
    const gets = () => routes(server, S, 'get').length
    expect(gets()).toBe(1)
    await tick(s)
    clock.t += 1_999
    await tick(s)
    expect(gets()).toBe(1)
    clock.t += 1
    await tick(s)
    expect(gets()).toBe(2)
    clock.t += 3_999
    await tick(s)
    expect(gets()).toBe(2)
    server.plan = null
    clock.t += 61_000
    await tick(m)
    clock.t += 4_000
    await tick(s)
    expect(folder(s)).toEqual([img.meta.id + '-render.webp', img.meta.id + '.png'])
  })

  it('offline: the push goes first, the upload waits for the network with the engine, and both sides converge', async () => {
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    const img = await image(m)
    const id = board(m, [img.el('pic')])
    server.plan = (r) => (r.route === 'put' || r.route === 'get' ? 'offline' : undefined)
    await tick(m)
    expect(m.engine.status().engine.state).toBe('offline')
    expect(Object.keys(server.scene(id))).toEqual(['pic'])
    await tick(s)
    expect(s.engine.status().engine.state).toBe('offline')
    expect([rows(m), rows(s), server.files.size]).toEqual([[], [], 0])
    server.plan = null
    clock.t += 3_000
    await tick(m)
    await tick(s)
    expect(folder(s)).toEqual(folder(m))
    expect([m.engine.status().engine.state, s.engine.status().engine.state]).toEqual(['idle', 'idle'])
  })

  it('the same file on two boards uploads once and downloads once', async () => {
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    const img = await image(m)
    const b1 = board(m, [img.el('a')]), b2 = board(m, [img.el('b'), img.el('c')])
    await tick(m)
    await tick(s)
    expect(server.sent()).toEqual([img.meta.id + '-render.webp', img.meta.id + '.png'])
    expect(routes(server, S, 'get').map((r) => r.name)).toEqual([img.meta.id + '.png', img.meta.id + '-render.webp'])
    expect(s.arrived.map((a) => a.fileId)).toEqual([img.meta.id])
    expect([b1, b2].every((b) => s.store.get(b))).toBe(true)
  })

  it('a file that arrives sends the page no scene event and writes no board_events row', async () => {
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    const img = await image(m)
    const id = board(m, [img.el('pic')])
    server.plan = when('check', M, 'offline', () => true, 99)
    await tick(m)
    await tick(s)
    expect(JSON.parse(s.store.open(id).elements).map((e: { id: string }) => e.id)).toEqual(['pic'])
    const events = () => (s.store.db.prepare('SELECT count(*) AS n FROM board_events').get() as { n: number }).n
    const [scenes, before] = [s.scenes.length, events()]
    server.plan = null
    clock.t += 61_000
    await tick(m)
    await tick(s)
    expect(s.arrived.map((a) => a.fileId)).toEqual([img.meta.id])
    expect([s.scenes.length, events()]).toEqual([scenes, before])
  })

  it('a presigned url gets the file and never the token; the commit, with the token, makes it the user\'s', async () => {
    const server = new FakeWorker()
    server.presign = true
    const m = device(server, M)
    const img = await image(m)
    board(m, [img.el('pic')])
    await tick(m)
    expect(server.seen.filter((r) => r.route === 'put' || r.route === 'commit').map((r) => [r.route, r.name, r.token])).toEqual([
      ['put', img.meta.id + '-render.webp', ''], ['commit', img.meta.id + '-render.webp', M], ['put', img.meta.id + '.png', ''], ['commit', img.meta.id + '.png', M],
    ])
    expect(JSON.parse(routes(server, M, 'check')[0].body!)).toEqual({ files: [{ name: img.meta.id + '-render.webp', size: 900 }, { name: img.meta.id + '.png', size: 4000 }] })
    expect([...server.files.keys()].sort()).toEqual([img.meta.id + '-render.webp', img.meta.id + '.png'])
    expect(server.objects.size).toBe(0)
    expect(rows(m)).toEqual([{ file_id: img.meta.id, state: 'held' }])
    expect(routes(server, M, 'check').length).toBe(1)
  })

  it('a file over 100 MB goes up through a presigned url and arrives byte for byte; a server with no R2 key keeps it until it has one', async () => {
    const server = new FakeWorker()
    const m = device(server, M), s = device(server, S)
    // a PDF's magic and zeros: 100,000,001 bytes, over Cloudflare's body limit and under FILE_CAP
    const body = Buffer.alloc(100_000_001)
    body.write('%PDF-1.4\n')
    const id = sha(body)
    mkdirSync(m.files.root, { recursive: true })
    writeFileSync(join(m.files.root, id + '.pdf'), body)
    writeFileSync(join(m.files.root, id + '-pages.json'), JSON.stringify({ pages: 0, rendered: 0, width: 0, height: 0 }))
    const el = { id: 'big', type: 'file', x: 0, y: 0, width: 10, height: 10, fileId: id, status: 'saved', mimeType: 'application/pdf' }
    board(m, [el])
    await tick(m)
    expect(server.sent()).not.toContain(id + '.pdf')
    expect(rows(m)).toEqual([{ file_id: id, state: 'later' }])
    expect(problems(m)).toEqual([])
    server.presign = true
    clock.t += 5 * 60_000
    await tick(m)
    expect(server.files.get(id + '.pdf')?.length).toBe(100_000_001)
    expect(rows(m)).toEqual([{ file_id: id, state: 'held' }])
    await tick(s)
    expect(sha(bytes(s, id + '.pdf'))).toBe(id)
  })

  it('migration 12 clears what an older build stored as too-large, and those files go up at the next tick', async () => {
    const server = new FakeWorker()
    server.presign = true
    let m = device(server, M)
    const img = await image(m, png(3000), null)
    board(m, [img.el('pic')])
    m.store.db.prepare("INSERT INTO sync_files(file_id, state) VALUES(?, 'too-large')").run(img.meta.id)
    await tick(m)
    expect(server.files.size).toBe(0)
    // back to a library from before that migration; the sharing migration after it takes its columns out, so it can run again
    m.store.db.exec('ALTER TABLE boards DROP COLUMN shared; ALTER TABLE messages DROP COLUMN author; ALTER TABLE runs DROP COLUMN author; ALTER TABLE sync_parked DROP COLUMN author')
    m.store.db.exec('PRAGMA user_version = ' + (MIGRATIONS.length - 2))
    m = restart(m)
    expect(rows(m)).toEqual([])
    await tick(m)
    expect([...server.files.keys()]).toEqual([img.meta.id + '.png'])
    expect(rows(m)).toEqual([{ file_id: img.meta.id, state: 'held' }])
  })

  it('R2 refusing an upload (a stale url, other bytes) is tried again later, and a refused commit keeps nothing', async () => {
    const server = new FakeWorker()
    server.presign = true
    const m = device(server, M)
    const img = await image(m, png(3000), null)
    board(m, [img.el('pic')])
    const real = server.upload
    server.upload = async (url, headers, body) => real(url, { ...headers, 'content-length': '1' }, body)
    await tick(m)
    expect(rows(m).map((r) => r.state)).toEqual(['later'])
    expect([server.files.size, routes(server, M, 'commit').length]).toEqual([0, 0])
    server.upload = real
    server.plan = when('commit', M, { status: 400, code: 'bad-request' })
    clock.t += 5 * 60_000
    await tick(m)
    expect(rows(m).map((r) => r.state)).toEqual(['later'])
    expect(server.files.size).toBe(0)
    clock.t += 5 * 60_000
    await tick(m)
    expect([...server.files.keys()]).toEqual([img.meta.id + '.png'])
  })

  it('signed out: nothing is sent and nothing is written', async () => {
    const server = new FakeWorker()
    const m = device(server, null)
    const img = await image(m)
    board(m, [img.el('pic')])
    const before = folder(m)
    await tick(m)
    await tick(m)
    expect(server.seen).toEqual([])
    expect(rows(m)).toEqual([])
    expect(folder(m)).toEqual(before)
  })
})

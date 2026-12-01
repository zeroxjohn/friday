import { env } from 'cloudflare:workers'
import { encodeElement, LinkView, PROTOCOL, PROTOCOL_HEADER, Snapshot, SnapshotList, SyncError, ZKey } from '@friday/sync'
import type { Op } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bearer, browserSignIn, call, desktopSignIn } from './sign-in'

afterEach(() => vi.restoreAllMocks())

const PROTO = { [PROTOCOL_HEADER]: String(PROTOCOL) }
const newBoardId = () => Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
const sha = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
const el = (id: string, z: string, body: Record<string, unknown>, base = 0) =>
  ({ kind: 'el', id, base, deleted: false, data: encodeElement({ z: ZKey.parse(z), el: JSON.stringify({ id, ...body }) }) }) as Op
const title = (t: string, base = 0) => ({ kind: 'board', id: 'title', base, deleted: false, data: JSON.stringify(t) }) as Op

async function account() {
  const cookie = await browserSignIn(`share-${crypto.randomUUID()}@example.com`)
  const { accessToken, user } = await desktopSignIn(cookie)
  const h = (extra: Record<string, string> = {}) => ({ ...bearer(accessToken), ...PROTO, ...extra })
  const json = (method: string, body?: unknown) => ({ method, headers: h({ 'content-type': 'application/json' }), body: body === undefined ? undefined : JSON.stringify(body) })
  return {
    userId: user.id,
    /** A signed-in read: since sharing v2 a link asks the reader to sign in (docs/share-v2.md section 3). */
    get: (path: string) => call(path, { headers: h() }),
    async push(board: string, ops: Op[]) {
      const r = await call(`/v1/boards/${board}/push`, json('POST', { commandId: crypto.randomUUID(), ops }))
      expect(r.status).toBe(200)
    },
    async putFile(name: string, bytes: Uint8Array<ArrayBuffer>) {
      const r = await call('/v1/files/' + name, { method: 'PUT', headers: h({ 'content-length': String(bytes.byteLength) }), body: bytes })
      expect(r.status, await r.clone().text()).toBe(200)
    },
    create: (body: unknown) => call('/v1/snapshots', json('POST', body)),
    list: (board: string) => call('/v1/snapshots?board=' + board, { headers: h() }),
    update: (id: string, body: unknown) => call('/v1/snapshots/' + id, json('PATCH', body)),
    revoke: (id: string) => call('/v1/snapshots/' + id, { method: 'DELETE', headers: h() }),
  }
}

async function snapshot(r: Response) {
  expect(r.status, await r.clone().text()).toBe(201)
  return Snapshot.parse(await r.json())
}
async function view(a: Awaited<ReturnType<typeof account>>, id: string) {
  const r = await a.get('/v1/s/' + id)
  expect(r.status, await r.clone().text()).toBe(200)
  expect(r.headers.get('cache-control')).toBe('no-store')
  return LinkView.parse(await r.json())
}
const objects = async (id: string) => (await env.FILES.list({ prefix: `s/${id}/` })).objects.map((o) => o.key).sort()

/** A board with a title, two shapes out of draw order, an image with its render copy, and a notebook with a local path. */
async function board(a: Awaited<ReturnType<typeof account>>) {
  const b = newBoardId()
  const image = sha()
  const render = new TextEncoder().encode('webp bytes ' + image)
  await a.putFile(`${image}-render.webp`, render)
  const pdf = new TextEncoder().encode('%PDF ' + crypto.randomUUID())
  const doc = [...new Uint8Array(await crypto.subtle.digest('SHA-256', pdf))].map((x) => x.toString(16).padStart(2, '0')).join('')
  await a.putFile(`${doc}.pdf`, pdf)
  for (const p of [1, 2, 3]) await a.putFile(`${doc}-p${p}.png`, new TextEncoder().encode('page ' + p))
  await a.putFile(`${doc}-pages.json`, new TextEncoder().encode('{}'))
  await a.push(b, [
    title('Architecture'),
    el('second', 'a2', { type: 'rectangle' }),
    el('first', 'a1', { type: 'ellipse' }),
    el('pic', 'a3', { type: 'image', fileId: image }),
    el('nb', 'a4', { type: 'notebook', notebookId: 'n1', path: '/Users/someone/notes/latency.ipynb', title: 'latency' }),
    el('doc', 'Z', { type: 'file', fileId: doc, page: 2 }),
  ])
  return { b, image, render, doc }
}

describe('snapshot links', () => {
  it('freezes a board with its files, serves it behind sign-in, and keeps the owner path private', async () => {
    const a = await account()
    const { b, image, render, doc } = await board(a)
    const s = await snapshot(await a.create({ boardId: b }))
    expect(s).toMatchObject({ boardId: b, title: 'Architecture', expiresAt: null, allowImport: true, rev: 1 })
    expect(s.url).toBe(`${env.BASE_URL}/s/${s.id}`)

    const v = await view(a, s.id)
    expect(v.title).toBe('Architecture')
    expect(v.elements.map((e) => (JSON.parse(e) as { id: string }).id)).toEqual(['doc', 'first', 'second', 'pic', 'nb'])
    expect(v.elements[4]).not.toContain('/Users/someone')
    expect(v.files).toEqual([`${doc}-p2.png`, `${doc}.pdf`, `${image}-render.webp`].sort())

    expect(v.kind).toBe('stored')
    expect((await call('/v1/s/' + s.id)).status, 'signed out').toBe(401)

    const f = await a.get(`/v1/s/${s.id}/f/${image}-render.webp`)
    expect(f.status).toBe(200)
    expect(f.headers.get('content-type')).toBe('image/webp')
    expect(new Uint8Array(await f.arrayBuffer())).toEqual(render)
    expect((await a.get(`/v1/s/${s.id}/f/${sha()}-render.webp`)).status).toBe(404)

    const page = await call('/s/' + s.id)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('<title>Architecture · friday</title>')
  })

  it('updates the same link to the board as it is now and drops files it no longer draws', async () => {
    const a = await account()
    const { b, image } = await board(a)
    const s = await snapshot(await a.create({ boardId: b }))
    await a.push(b, [title('Architecture v2', 1), { kind: 'el', id: 'pic', base: 1, deleted: true, data: '' } as Op, el('third', 'a5', { type: 'diamond' })])

    const listed = SnapshotList.parse(await (await a.list(b)).json())
    expect(listed.snapshots.map((x) => x.id)).toEqual([s.id])

    const r = await a.update(s.id, { refreeze: true })
    expect(r.status).toBe(200)
    const u = Snapshot.parse(await r.json())
    expect(u).toMatchObject({ id: s.id, title: 'Architecture v2', rev: 2 })
    expect(u.frozenAt).toBeGreaterThanOrEqual(s.frozenAt)
    const v = await view(a, s.id)
    expect(v.elements.map((e) => (JSON.parse(e) as { id: string }).id)).toEqual(['doc', 'first', 'second', 'nb', 'third'])
    expect(v.files.some((n) => n.startsWith(image))).toBe(false)
    expect(await objects(s.id)).toEqual([`s/${s.id}/f/${v.files[0]}`, `s/${s.id}/f/${v.files[1]}`, `s/${s.id}/scene.json`].sort())
    expect((await a.get(`/v1/s/${s.id}/f/${image}-render.webp`)).status).toBe(404)
  })

  it('revokes: the link, its files and its page stop at once', async () => {
    const a = await account()
    const { b, image } = await board(a)
    const s = await snapshot(await a.create({ boardId: b }))
    expect(await objects(s.id)).toHaveLength(4)
    expect((await a.revoke(s.id)).status).toBe(204)
    const gone = await a.get('/v1/s/' + s.id)
    expect(gone.status).toBe(404)
    expect(SyncError.parse(await gone.json()).error.message).toMatch(/revoked/)
    expect((await a.get(`/v1/s/${s.id}/f/${image}-render.webp`)).status).toBe(404)
    expect(await objects(s.id)).toEqual([])
    expect(await (await call('/s/' + s.id)).text()).toContain('<title>friday</title>')
    expect((await a.revoke(s.id)).status).toBe(404)
  })

  it('expires: answers 410 after expiresAt and deletes the copy', async () => {
    const a = await account()
    const { b } = await board(a)
    expect((await a.create({ boardId: b, expiresAt: Date.now() - 1 })).status).toBe(400)
    const s = await snapshot(await a.create({ boardId: b, expiresAt: Date.now() + 60_000, allowImport: false }))
    expect(s.allowImport).toBe(false)
    await env.DB.prepare('update snapshot set expires_at = ? where id = ?').bind(Date.now() - 1, s.id).run()
    expect((await a.get('/v1/s/' + s.id)).status).toBe(410)
    expect(await objects(s.id)).toEqual([])
    expect((await a.get('/v1/s/' + s.id)).status).toBe(404)
  })

  it('changes expiry and import, and never lets another account touch a link', async () => {
    const a = await account()
    const other = await account()
    const { b } = await board(a)
    const s = await snapshot(await a.create({ boardId: b }))
    const at = Date.now() + 7 * 86_400_000
    const u = Snapshot.parse(await (await a.update(s.id, { expiresAt: at, allowImport: false })).json())
    expect(u).toMatchObject({ expiresAt: at, allowImport: false, rev: s.rev })
    expect((await other.update(s.id, { allowImport: true })).status).toBe(404)
    expect((await other.revoke(s.id)).status).toBe(404)
    expect(SnapshotList.parse(await (await other.list(b)).json()).snapshots).toEqual([])
    expect((await other.create({ boardId: b })).status).toBe(404)
    expect((await a.update(s.id, { refreeze: false })).status).toBe(400)
  })

  it('refuses a board that is not in the cloud, a bad body, and a caller without a token', async () => {
    const a = await account()
    const r = await a.create({ boardId: newBoardId() })
    expect(r.status).toBe(404)
    expect(SyncError.parse(await r.json()).error.message).toMatch(/not in the cloud/)
    expect((await a.create({ boardId: 'Not An Id' })).status).toBe(400)
    expect((await call('/v1/snapshots', { method: 'POST', headers: PROTO, body: '{}' })).status).toBe(401)
    expect((await call('/v1/s/short')).status, 'signed out').toBe(401)
    expect((await a.get('/v1/s/short')).status).toBe(404)
  })
})

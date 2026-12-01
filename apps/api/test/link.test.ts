import { env } from 'cloudflare:workers'
import { BoardId, BoardLink, encodeElement, FileName, LinkCard, LinkView, PROTOCOL, PROTOCOL_HEADER, PullResponse, Snapshot, SyncError, ZKey } from '@friday/sync'
import type { Op } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserSignIn, call, desktopSignIn } from './sign-in'

// The offline link (docs/share-v2.md section 3): the owner's routes at /v1/boards/<id>/link, and what a signed-in
// reader gets at /v1/s/<id>: the board as it is when the link is opened, and every record for the app's copy.

afterEach(() => vi.restoreAllMocks())

const PROTO = { [PROTOCOL_HEADER]: String(PROTOCOL) }
const newBoardId = () => BoardId.parse(Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36))
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const el = (id: string, z: string, body: Record<string, unknown>, base = 0, deleted = false) =>
  ({ kind: 'el', id, base, deleted, data: encodeElement({ z: ZKey.parse(z), el: JSON.stringify({ id, ...body }) }) }) as Op
const rec = (kind: string, id: string, data: unknown) => ({ kind, id, base: 0, deleted: false, data: JSON.stringify(data) }) as Op

async function account(name: string) {
  const email = `${name}-${crypto.randomUUID()}@example.com`
  const cookie = await browserSignIn(email)
  const { accessToken, user } = await desktopSignIn(cookie)
  const headers = { authorization: 'Bearer ' + accessToken, ...PROTO }
  const json = (method: string, body?: unknown) => ({ method, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return {
    userId: user.id, email, cookie, headers,
    async push(board: string, ops: Op[]) {
      const r = await call(`/v1/boards/${board}/push`, json('POST', { commandId: crypto.randomUUID(), ops }))
      expect(r.status, await r.clone().text()).toBe(200)
    },
    async upload(text: string, ext = 'png') {
      const bytes = new TextEncoder().encode(text)
      const name = FileName.parse(hex(await crypto.subtle.digest('SHA-256', bytes)) + '.' + ext)
      expect((await call('/v1/files/' + name, { method: 'PUT', headers: { ...headers, 'content-length': String(bytes.length) }, body: bytes })).status).toBe(200)
      return name
    },
    link: (method: string, board: string) => call(`/v1/boards/${board}/link`, { method, headers }),
    get: (path: string) => call(path, { headers }),
    snapshot: (body: unknown) => call('/v1/snapshots', json('POST', body)),
  }
}
type Account = Awaited<ReturnType<typeof account>>
/** One after another: browserSignIn reads its code from the console. */
async function accounts(...names: string[]) {
  const made: Account[] = []
  for (const name of names) made.push(await account(name))
  return made
}

async function link(r: Response) {
  expect(r.status, await r.clone().text()).toBe(200)
  return BoardLink.parse(await r.json()).link
}
async function view(a: Account, id: string) {
  const r = await a.get('/v1/s/' + id)
  expect(r.status, await r.clone().text()).toBe(200)
  expect(r.headers.get('cache-control')).toBe('no-store')
  return LinkView.parse(await r.json())
}
async function pullAll(a: Account, id: string) {
  const records: PullResponse['records'] = []
  for (let after = 0; ;) {
    const r = await a.get(`/v1/s/${id}/pull?after=${after}`)
    expect(r.status, await r.clone().text()).toBe(200)
    const page = PullResponse.parse(await r.json())
    records.push(...page.records)
    if (!page.more) return { records, rev: page.rev }
    after = page.next
  }
}
const ids = (v: { elements: string[] }) => v.elements.map((e) => (JSON.parse(e) as { id: string }).id)
const objects = async (id: string) => (await env.FILES.list({ prefix: `s/${id}/` })).objects.map((o) => o.key)
const ownerName = async (userId: string) => (await env.DB.prepare('select name from "user" where id = ?').bind(userId).first<{ name: string }>())!.name

/** The example of the brief: a title, 3 shapes, 1 image, a notebook with a path on the owner's Mac, and one agent thread. */
async function board(john: Account) {
  const b = newBoardId()
  const image = await john.upload('the image ' + crypto.randomUUID())
  await john.push(b, [
    rec('board', 'title', 'friday architecture'),
    el('one', 'a1', { type: 'rectangle' }),
    el('two', 'a2', { type: 'ellipse' }),
    el('pic', 'a3', { type: 'image', fileId: image.slice(0, 64) }),
    el('nb', 'a4', { type: 'notebook', notebookId: 'n1', path: '/Users/john/notes/latency.ipynb', title: 'latency' }),
    rec('session', 's1', { kind: 'coordinator', parent: null, title: '', at: 1 }),
    rec('run', 'r1', { session: 's1', parent: null, ordinal: 1, kind: 'turn', title: 'Explain', status: 'completed', at: 2, started: 2, ended: 3, result: null, card: null }),
    rec('message', 'm1', { session: 's1', seq: 1, role: 'user', run: 'r1', at: 2, text: 'What is this?', selection: ['one'] }),
  ])
  return { b, image }
}

describe('the owner makes, reads and stops the link', () => {
  it('the example: one link, the board as it is when it is opened, every record for the copy, then gone', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const { b, image } = await board(john)
    expect(await link(await john.link('GET', b))).toBeNull()
    const made = await link(await john.link('PUT', b))
    expect(made).toMatchObject({ kind: 'live', url: `${env.BASE_URL}/s/${made!.id}` })
    expect(await link(await john.link('PUT', b)), 'a second PUT answers the same link').toEqual(made)
    expect(await link(await john.link('GET', b))).toEqual(made)
    expect(await objects(made!.id), 'a live link stores nothing').toEqual([])

    const v = await view(maya, made!.id)
    expect(v).toMatchObject({ id: made!.id, kind: 'live', title: 'friday architecture', ownerName: await ownerName(john.userId) })
    expect(ids(v)).toEqual(['one', 'two', 'pic', 'nb'])
    expect(v.files).toEqual([image])
    expect(v.elements[3]).not.toContain('/Users/john')
    const f = await maya.get(`/v1/s/${made!.id}/f/${image}`)
    expect(f.status).toBe(200)
    expect(hex(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))).toBe(image.slice(0, 64))

    const { records } = await pullAll(maya, made!.id)
    expect(new Set(records.map((r) => r.kind))).toEqual(new Set(['board', 'el', 'session', 'run', 'message']))
    expect(records.some((r) => 'by' in r), 'who pushed stays out').toBe(false)
    expect(records.find((r) => r.id === 'nb')!.data, 'a notebook path on the owner\'s Mac stays there').not.toContain('/Users/john')

    await john.push(b, [el('three', 'a5', { type: 'diamond' })])
    expect(ids(await view(maya, made!.id)), 'a shape pushed after the link was made').toEqual(['one', 'two', 'pic', 'nb', 'three'])

    expect(await link(await john.link('DELETE', b))).toBeNull()
    const gone = await maya.get('/v1/s/' + made!.id)
    expect(gone.status).toBe(404)
    expect(SyncError.parse(await gone.json()).error.message).toMatch(/revoked/)
    expect((await call(`/v1/s/${made!.id}/card`)).status).toBe(404)
    expect(await link(await john.link('GET', b))).toBeNull()
    const again = await link(await john.link('PUT', b))
    expect(again!.id, 'after Stop, Copy link makes a new link').not.toBe(made!.id)
  })

  it('only the owner: a member gets 403, someone not on the board 404, and a board not in the cloud 404', async () => {
    const [john, maya, zoe] = await accounts('john', 'maya', 'zoe')
    const { b } = await board(john)
    await env.DB.prepare('insert into board_share (board_id, owner_id, created_at) values (?, ?, 1)').bind(b, john.userId).run()
    await env.DB.prepare('insert into board_member (board_id, email, user_id, invited_at, joined_at) values (?, ?, ?, 1, 2)').bind(b, maya.email, maya.userId).run()
    for (const method of ['GET', 'PUT', 'DELETE']) {
      expect((await maya.link(method, b)).status, method + ' by a member').toBe(403)
      expect((await zoe.link(method, b)).status, method + ' by someone not on the board').toBe(404)
      expect((await call(`/v1/boards/${b}/link`, { method, headers: PROTO })).status, method + ' signed out').toBe(401)
    }
    expect(await link(await john.link('PUT', b))).toMatchObject({ kind: 'live' })
    const r = await john.link('PUT', newBoardId())
    expect(r.status).toBe(404)
    expect(SyncError.parse(await r.json()).error.message).toMatch(/not in the cloud/)
  })
})

describe('a reader of the link', () => {
  it('signed out gets 401 on the view, a file and the pull, and the card still answers; a browser session reads it', async () => {
    const [john, leo] = await accounts('john', 'leo')
    const { b, image } = await board(john)
    const { id } = (await link(await john.link('PUT', b)))!
    for (const path of [`/v1/s/${id}`, `/v1/s/${id}/f/${image}`, `/v1/s/${id}/pull?after=0`]) expect((await call(path)).status, path).toBe(401)
    const c = await call(`/v1/s/${id}/card`)
    expect(c.status).toBe(200)
    expect(LinkCard.strict().parse(await c.json())).toEqual({ title: 'friday architecture', ownerName: await ownerName(john.userId) })
    const page = await call(`/v1/s/${id}`, { headers: { cookie: leo.cookie } })
    expect(page.status).toBe(200)
    expect(ids(LinkView.parse(await page.json()))).toHaveLength(4)
  })

  it('gets 404 for a file the board does not draw, and for one it no longer draws', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const { b, image } = await board(john)
    const other = await john.upload('not on the board')
    const { id } = (await link(await john.link('PUT', b)))!
    expect((await maya.get(`/v1/s/${id}/f/${other}`)).status).toBe(404)
    expect((await maya.get(`/v1/s/${id}/f/not-a-name`)).status).toBe(404)
    await john.push(b, [el('pic', 'a3', { type: 'image', fileId: image.slice(0, 64) }, 1, true)])
    expect((await maya.get(`/v1/s/${id}/f/${image}`)).status).toBe(404)
  })
})

describe('a link made by friday 0.20.0', () => {
  async function stored(john: Account, b: string, body: Record<string, unknown> = {}) {
    const r = await john.snapshot({ boardId: b, ...body })
    expect(r.status, await r.clone().text()).toBe(201)
    return Snapshot.parse(await r.json())
  }

  it('gives its frozen scene behind sign-in, has no records, and ends at its expiry', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const { b, image } = await board(john)
    const s = await stored(john, b, { expiresAt: Date.now() + 60_000, allowImport: false })
    await john.push(b, [el('three', 'a5', { type: 'diamond' })])
    expect((await call('/v1/s/' + s.id)).status, 'signed out').toBe(401)
    const v = await view(maya, s.id)
    expect(v.kind).toBe('stored')
    expect(ids(v), 'the copy frozen then, whatever import said').toEqual(['one', 'two', 'pic', 'nb'])
    expect((await maya.get(`/v1/s/${s.id}/f/${image}`)).status).toBe(200)
    expect((await maya.get(`/v1/s/${s.id}/pull?after=0`)).status).toBe(404)
    expect(await link(await john.link('GET', b))).toEqual({ kind: 'stored', id: s.id, url: s.url, storedAt: s.frozenAt, expiresAt: s.expiresAt })
    await env.DB.prepare('update snapshot set expires_at = ? where id = ?').bind(Date.now() - 1, s.id).run()
    expect((await maya.get('/v1/s/' + s.id)).status).toBe(410)
    expect(await objects(s.id)).toEqual([])
    expect((await maya.get('/v1/s/' + s.id)).status).toBe(404)
    expect(await link(await john.link('GET', b)), 'an expired link is no link').toBeNull()
  })

  it('becomes live on PUT, with the same URL, and its stored copy is deleted', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const { b } = await board(john)
    const old = await stored(john, b)
    const newest = await stored(john, b, { expiresAt: Date.now() + 60_000 })
    expect(await objects(newest.id)).not.toEqual([])
    await john.push(b, [el('three', 'a5', { type: 'diamond' })])
    const made = await link(await john.link('PUT', b))
    expect(made).toEqual({ kind: 'live', id: newest.id, url: newest.url })
    expect(await objects(newest.id)).toEqual([])
    const v = await view(maya, newest.id)
    expect([v.kind, ids(v)]).toEqual(['live', ['one', 'two', 'pic', 'nb', 'three']])
    expect((await env.DB.prepare('select expires_at from snapshot where id = ?').bind(newest.id).first<{ expires_at: number | null }>())!.expires_at).toBeNull()
    expect(await link(await john.link('PUT', b))).toEqual(made)

    expect(await link(await john.link('DELETE', b))).toBeNull()
    for (const id of [old.id, newest.id]) expect((await maya.get('/v1/s/' + id)).status, 'every link of the board stops').toBe(404)
    expect(await objects(old.id), 'and the stored copies go').toEqual([])
  })
})

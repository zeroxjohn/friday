import { env } from 'cloudflare:workers'
import { BoardId, encodeElement, FileName, PROTOCOL, PROTOCOL_HEADER, SharedBoardView, ZKey } from '@friday/sync'
import type { Op } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bearer, browserSignIn, call, desktopSignIn } from './sign-in'

// The browser preview of a shared board (docs/share-v2.md): GET /v1/b/<id>, its files, and the page /b/<id>.

afterEach(() => vi.restoreAllMocks())

const PROTO = { [PROTOCOL_HEADER]: String(PROTOCOL) }
const newBoardId = () => BoardId.parse(Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36))

/** A person signed in in the browser. The first of a test is also signed in as the app, which pushes and uploads. */
async function account(name: string, app = false) {
  const email = `${name}-${crypto.randomUUID()}@example.com`
  const cookie = await browserSignIn(email)
  const session = (await (await call('/api/auth/get-session', { headers: { cookie } })).json()) as { user: { id: string } }
  const { accessToken, user } = app ? await desktopSignIn(cookie) : { accessToken: '', user: session.user }
  const headers = { ...bearer(accessToken), ...PROTO }
  return {
    userId: user.id, email, cookie, token: accessToken,
    push: (board: string, ops: Op[]) => call(`/v1/boards/${board}/push`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ commandId: crypto.randomUUID(), ops }) }),
    upload: async (text: string) => {
      const bytes = new TextEncoder().encode(text)
      const name = FileName.parse([...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('') + '.png')
      expect((await call(`/v1/files/${name}`, { method: 'PUT', headers: { ...headers, 'content-length': String(bytes.length) }, body: bytes })).status).toBe(200)
      return name
    },
  }
}
/** One after another: browserSignIn reads its code from the console. */
async function accounts(...names: string[]) {
  const made = []
  for (const [i, name] of names.entries()) made.push(await account(name, i === 0))
  return made
}
const share = (boardId: string, ownerId: string) => env.DB.prepare('insert into board_share (board_id, owner_id, created_at) values (?, ?, 1)').bind(boardId, ownerId).run()
const member = (boardId: string, email: string, userId: string | null) =>
  env.DB.prepare('insert into board_member (board_id, email, user_id, invited_at, joined_at) values (?, ?, ?, 1, ?)').bind(boardId, email, userId, userId ? 2 : null).run()
const shape = (id: string, body: Record<string, unknown>, base = 0) =>
  ({ kind: 'el', id, base, deleted: false, data: encodeElement({ z: ZKey.parse('a1'), el: JSON.stringify({ id, ...body }) }) }) as Op
const title = (text: string) => ({ kind: 'board', id: 'title', base: 0, deleted: false, data: JSON.stringify(text) }) as Op

/** John's shared board "Launch plan" with one box, Maya on it, Leo invited and not joined. */
async function launchPlan() {
  const [john, maya, leo, zoe] = await accounts('john', 'maya', 'leo', 'zoe')
  const b = newBoardId()
  expect((await john.push(b, [title('Launch plan'), shape('box', { type: 'rectangle' })])).status).toBe(200)
  await share(b, john.userId)
  await member(b, maya.email, maya.userId)
  await member(b, leo.email, null)
  return { john, maya, leo, zoe, b }
}

describe('GET /v1/b/<id>', () => {
  it('a member gets the board with its people; an open invite, a stranger and a bad id get the same 404', async () => {
    const { john, maya, leo, zoe, b } = await launchPlan()
    const r = await call(`/v1/b/${b}`, { headers: { cookie: maya.cookie } })
    expect(r.status).toBe(200)
    const view = SharedBoardView.parse(await r.json())
    expect({ id: view.id, title: view.title, ownerName: view.ownerName, rev: view.rev, ids: view.elements.map((e) => (JSON.parse(e) as { id: string }).id) })
      .toEqual({ id: b, title: 'Launch plan', ownerName: view.people[0].name, rev: 1, ids: ['box'] })
    expect(view.people.map((p) => p.id)).toEqual([john.userId, maya.userId])
    const nope = await Promise.all([leo, zoe].map(async (who) => { const x = await call(`/v1/b/${b}`, { headers: { cookie: who.cookie } }); return [x.status, await x.text()] }))
    const bad = await call('/v1/b/NOT-AN-ID', { headers: { cookie: zoe.cookie } })
    expect(nope).toEqual([nope[1], nope[1]])
    expect([nope[0][0], bad.status]).toEqual([404, 404])
  })

  it('the owner gets it too, by token or by cookie', async () => {
    const { john, b } = await launchPlan()
    expect((await call(`/v1/b/${b}`, { headers: bearer(john.token) })).status).toBe(200)
    expect((await call(`/v1/b/${b}`, { headers: { cookie: john.cookie } })).status, 'a session cookie with no token').toBe(200)
  })

  it('a stranger asking for a private board of someone else gets 404, not an empty board of their own', async () => {
    const [john, zoe] = await accounts('john', 'zoe')
    const b = newBoardId()
    await john.push(b, [title('Private'), shape('box', { type: 'rectangle' })])
    expect((await call(`/v1/b/${b}`, { headers: { cookie: zoe.cookie } })).status).toBe(404)
    expect((await call(`/v1/b/${b}?rev=1`, { headers: { cookie: zoe.cookie } })).status).toBe(404)
  })

  it('signed out is 401, and so is a bad token', async () => {
    const { b } = await launchPlan()
    expect((await call(`/v1/b/${b}`)).status).toBe(401)
    expect((await call(`/v1/b/${b}`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401)
  })

  it('?rev= at the board\'s rev is 204; behind it, the board', async () => {
    const { john, maya, b } = await launchPlan()
    const at = (rev: number) => call(`/v1/b/${b}?rev=${rev}`, { headers: { cookie: maya.cookie } })
    expect((await at(1)).status).toBe(204)
    await john.push(b, [shape('two', { type: 'ellipse' })])
    const r = await at(1)
    expect(r.status).toBe(200)
    expect(SharedBoardView.parse(await r.json()).rev).toBe(2)
    expect((await at(2)).status).toBe(204)
  })
})

describe('GET /v1/b/<id>/f/<name>', () => {
  it('serves a file the board draws, to a member; another file, or a stranger, gets 404', async () => {
    const [john, maya, zoe] = await accounts('john', 'maya', 'zoe')
    const b = newBoardId()
    const [drawn, other] = [await john.upload('drawn'), await john.upload('not drawn')]
    await john.push(b, [title('Pics'), shape('pic', { type: 'image', fileId: drawn.slice(0, 64) })])
    await share(b, john.userId)
    await member(b, maya.email, maya.userId)
    const get = (who: { cookie: string }, name: string) => call(`/v1/b/${b}/f/${name}`, { headers: { cookie: who.cookie } })
    const ok = await get(maya, drawn)
    expect([ok.status, await ok.text()]).toEqual([200, 'drawn'])
    expect((await get(maya, other)).status).toBe(404)
    expect((await get(zoe, drawn)).status).toBe(404)
    expect((await call(`/v1/b/${b}/f/${drawn}`)).status).toBe(401)
  })
})

describe('the page /b/<id>', () => {
  it('is the viewer, titled friday, with no board data and no referrer', async () => {
    const { b } = await launchPlan()
    const r = await call(`/b/${b}`)
    expect(r.status).toBe(200)
    const html = await r.text()
    expect(html).toContain('<title>friday</title>')
    expect(html).not.toContain('Launch plan')
    expect(r.headers.get('referrer-policy')).toBe('no-referrer')
    expect(r.headers.get('cache-control')).toBe('no-store')
  })
})

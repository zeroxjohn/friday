import { env } from 'cloudflare:workers'
import { BoardId, encodeElement, FileName, PROTOCOL, PROTOCOL_HEADER, PullResponse, ZKey } from '@friday/sync'
import type { Op } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { access, boardFile, boardStub } from '../src/share/access'
import { readBoard } from '../src/share/view'
import { BASE, bearer, browserSignIn, call, desktopSignIn } from './sign-in'

// What sharing v2's units build on (docs/share-v2.md): the D1 tables, who may reach a board, who pushed a record,
// which files a board draws, the two ways a reader signs in, and the routes that are not built yet.

afterEach(() => vi.restoreAllMocks())

const PROTO = { [PROTOCOL_HEADER]: String(PROTOCOL) }
const newBoardId = () => BoardId.parse(Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36))
const sha = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')

async function account(name: string) {
  const email = `${name}-${crypto.randomUUID()}@example.com`
  const cookie = await browserSignIn(email)
  const { accessToken, user } = await desktopSignIn(cookie)
  const headers = { ...bearer(accessToken), ...PROTO }
  return {
    userId: user.id, email, cookie, headers,
    push: (board: string, ops: Op[]) => call(`/v1/boards/${board}/push`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ commandId: crypto.randomUUID(), ops }) }),
    pull: async (board: string) => PullResponse.parse(await (await call(`/v1/boards/${board}/pull?after=0`, { headers })).json()),
    /** Uploads a PNG of these bytes to this account's files, and returns its name. */
    upload: async (text: string) => {
      const bytes = new TextEncoder().encode(text)
      const name = FileName.parse([...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('') + '.png')
      expect((await call(`/v1/files/${name}`, { method: 'PUT', headers: { ...headers, 'content-length': String(bytes.length) }, body: bytes })).status).toBe(200)
      return name
    },
  }
}
/** One after another: browserSignIn reads its code from the console, and two at once would read each other's. */
async function accounts(...names: string[]) {
  const made = []
  for (const name of names) made.push(await account(name))
  return made
}
const share = (boardId: string, ownerId: string) => env.DB.prepare('insert into board_share (board_id, owner_id, created_at) values (?, ?, 1)').bind(boardId, ownerId).run()
const member = (boardId: string, email: string, userId: string | null) =>
  env.DB.prepare('insert into board_member (board_id, email, user_id, invited_at, joined_at) values (?, ?, ?, 1, ?)').bind(boardId, email, userId, userId ? 2 : null).run()
const shape = (id: string, body: Record<string, unknown>, base = 0, deleted = false) =>
  ({ kind: 'el', id, base, deleted, data: encodeElement({ z: ZKey.parse('a1'), el: JSON.stringify({ id, ...body }) }) }) as Op

describe('access', () => {
  it('a board nobody shared belongs to whoever asks', async () => {
    const john = await account('john')
    expect(await access(env, john.userId, newBoardId())).toEqual({ ownerId: john.userId, role: 'owner' })
  })

  it('on a shared board: the owner is the owner, a member reaches the owner\'s board, and nobody else gets in', async () => {
    const [john, maya, leo, zoe] = await accounts('john', 'maya', 'leo', 'zoe')
    const b = newBoardId()
    await share(b, john.userId)
    await member(b, maya.email, maya.userId)
    await member(b, leo.email, null)
    expect(await access(env, john.userId, b)).toEqual({ ownerId: john.userId, role: 'owner' })
    expect(await access(env, maya.userId, b)).toEqual({ ownerId: john.userId, role: 'member' })
    expect(await access(env, leo.userId, b), 'an open invite is not access').toBeNull()
    expect(await access(env, zoe.userId, b)).toBeNull()
  })

  it('a member reads, through the stub access gives, what the owner pushed', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = newBoardId()
    expect((await john.push(b, [shape('box', { type: 'rectangle' })])).status).toBe(200)
    await share(b, john.userId)
    await member(b, maya.email, maya.userId)
    const a = (await access(env, maya.userId, b))!
    const page = await boardStub(env, a, b).pull({ userId: a.ownerId, boardId: b }, PullResponse.shape.rev.parse(0))
    expect(page.records.map((r) => [r.kind, r.id])).toEqual([['el', 'box']])
  })

  it('removing the share removes its members and invites, and the id is a private board again', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = newBoardId()
    await share(b, john.userId)
    await member(b, maya.email, maya.userId)
    await member(b, 'leo@example.com', null)
    await env.DB.prepare('delete from board_share where board_id = ?').bind(b).run()
    expect((await env.DB.prepare('select count(*) as n from board_member where board_id = ?').bind(b).first<{ n: number }>())!.n).toBe(0)
    expect(await access(env, maya.userId, b), 'the id is free again: a private board of whoever asks').toEqual({ ownerId: maya.userId, role: 'owner' })
  })

  it('a shared board does not let people join by its link until its owner says so', async () => {
    const john = await account('john')
    const b = newBoardId()
    await share(b, john.userId)
    expect((await env.DB.prepare('select join_by_link as on_ from board_share where board_id = ?').bind(b).first<{ on_: number }>())!.on_).toBe(0)
  })
})

describe('who pushed a record', () => {
  it('a pull names the account behind each version', async () => {
    const john = await account('john')
    const b = newBoardId()
    expect((await john.push(b, [shape('box', { type: 'rectangle' })])).status).toBe(200)
    expect((await john.pull(b)).records).toMatchObject([{ kind: 'el', id: 'box', rev: 1, by: john.userId }])
  })
})

describe('the files a board draws', () => {
  it('the board\'s Durable Object says yes for a file a live shape names, and no after the shape is deleted', async () => {
    const john = await account('john')
    const b = newBoardId()
    const [drawn, other] = [sha(), sha()]
    await john.push(b, [shape('pic', { type: 'image', fileId: drawn })])
    const owner = { userId: john.userId, boardId: b }
    const stub = boardStub(env, { ownerId: john.userId, role: 'owner' }, b)
    expect(await stub.draws(owner, drawn)).toBe(true)
    expect(await stub.draws(owner, other)).toBe(false)
    await john.push(b, [shape('pic', { type: 'image', fileId: drawn }, 1, true)])
    expect(await stub.draws(owner, drawn)).toBe(false)
  })
})

describe('a file of a board', () => {
  it('is served while the board draws it, from the owner or a member who has it, and from nobody else', async () => {
    const [john, maya, zoe] = await accounts('john', 'maya', 'zoe')
    const b = newBoardId()
    const [johns, mayas, zoes, unused] = [await john.upload('from john'), await maya.upload('from maya'), await zoe.upload('from zoe'), await john.upload('not on the board')]
    await john.push(b, [johns, mayas, zoes].map((name, i) => shape('pic' + i, { type: 'image', fileId: name.slice(0, 64) })))
    await share(b, john.userId)
    await member(b, maya.email, maya.userId)
    const file = async (name: FileName) => {
      const r = await boardFile(env, john.userId, b, name)
      return r ? new TextDecoder().decode(await r.arrayBuffer()) : null
    }
    expect(await file(johns)).toBe('from john')
    expect(await file(mayas), 'a member has it').toBe('from maya')
    expect(await file(zoes), 'only a person who is not on the board has it').toBeNull()
    expect(await file(unused), 'the owner has it, but the board does not draw it').toBeNull()
    await john.push(b, [shape('pic0', { type: 'image', fileId: johns.slice(0, 64) }, 1, true)])
    expect(await file(johns), 'its shape is deleted').toBeNull()
  })
})

describe('a board read for a view', () => {
  it('has the title, the live shapes and the files the owner or a member has', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = newBoardId()
    const [johns, mayas] = [await john.upload('john, for the view'), await maya.upload('maya, for the view')]
    await john.push(b, [
      { kind: 'board', id: 'title', base: 0, deleted: false, data: JSON.stringify('Launch plan') } as Op,
      shape('one', { type: 'image', fileId: johns.slice(0, 64) }),
      shape('two', { type: 'image', fileId: mayas.slice(0, 64) }),
      shape('gone', { type: 'rectangle' }),
    ])
    await john.push(b, [shape('gone', { type: 'rectangle' }, 1, true)])
    expect((await readBoard(env, john.userId, b)).files, 'before the board is shared, only the owner\'s files').toEqual([johns])
    await share(b, john.userId)
    await member(b, maya.email, maya.userId)
    const view = await readBoard(env, john.userId, b)
    expect({ title: view.title, rev: view.rev, ids: view.elements.map((e) => (JSON.parse(e) as { id: string }).id) }).toEqual({ title: 'Launch plan', rev: 2, ids: ['one', 'two'] })
    expect(view.files).toEqual([johns, mayas].sort())
  })
})

describe('an offline link row', () => {
  it('is a stored copy until it is made live', async () => {
    const john = await account('john')
    await env.DB.prepare('insert into snapshot (id, user_id, board_id, title, rev, frozen_at, created_at) values (?, ?, ?, ?, 1, 1, 1)').bind('k7Qm2xVpR4ab', john.userId, newBoardId(), 'Old link').run()
    expect((await env.DB.prepare('select live from snapshot where id = ?').bind('k7Qm2xVpR4ab').first<{ live: number }>())!.live).toBe(0)
  })
})

// One test per unit: the unit that builds a route deletes its test here and writes its own.
describe('routes that wait for their unit', () => {
  const b = 'b0ard'
  /** An owner or member route asks for the app's token first, then says it is not built. */
  async function waits(routes: [method: string, path: string][]) {
    const john = await account('john')
    for (const [method, path] of routes) {
      expect((await call(path, { method })).status, method + ' ' + path + ' signed out').toBe(401)
      expect((await call(path, { method, headers: { cookie: john.cookie } })).status, method + ' ' + path + ' with a cookie only').toBe(401)
      expect((await call(path, { method, headers: john.headers })).status, method + ' ' + path).toBe(501)
    }
  }

  it('unit 1: the people of a board', () =>
    waits([['GET', `/v1/boards/${b}/people`], ['PUT', `/v1/boards/${b}/people`], ['PUT', `/v1/boards/${b}/people/maya%40lumen.co`], ['DELETE', `/v1/boards/${b}/people/me`]]))

  it('unit 2: the offline link of a board', () => waits([['GET', `/v1/boards/${b}/link`], ['PUT', `/v1/boards/${b}/link`], ['DELETE', `/v1/boards/${b}/link`]]))

  it('unit 5: a preview route lets in the app\'s token or the browser\'s session, and nobody signed out', async () => {
    const john = await account('john')
    for (const path of [`/v1/b/${b}`, `/v1/b/${b}/f/${sha()}.png`]) {
      expect((await call(path)).status, path + ' signed out').toBe(401)
      expect((await call(path, { headers: { authorization: 'Bearer nope' } })).status, path + ' with a bad token').toBe(401)
      expect((await call(path, { headers: { cookie: john.cookie } })).status, path + ' with a session cookie').toBe(501)
      expect((await call(path, { headers: bearer(john.headers.authorization.slice(7)) })).status, path + ' with a token').toBe(501)
    }
  })

  it('unit 1: the join call lets in the app\'s token, and the browser\'s session only from a friday page', async () => {
    const john = await account('john')
    const join = (headers: Record<string, string> = {}) => call(`/v1/b/${b}/join`, { method: 'POST', headers }).then((r) => r.status)
    expect(await join(), 'signed out').toBe(401)
    expect(await join({ cookie: john.cookie }), 'a session cookie with no origin').toBe(403)
    expect(await join({ cookie: john.cookie, origin: 'https://other.example' }), 'a session cookie from another site').toBe(403)
    expect(await join({ cookie: john.cookie, origin: new URL(BASE).origin }), 'a session cookie from a friday page').toBe(501)
    expect(await join({ authorization: john.headers.authorization }), 'the app').toBe(501)
  })

  it('unit 6: the live socket\'s address answers, and the board routes around it still work', async () => {
    const john = await account('john')
    expect((await call(`/v1/boards/${b}/live`, { headers: { upgrade: 'websocket' } })).status).toBe(501)
    expect((await call(`/v1/boards/${b}/pull?after=0`, { headers: john.headers })).status).toBe(200)
  })
})

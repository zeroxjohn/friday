import { env } from 'cloudflare:workers'
import { BoardPeople, SHARE_LIMITS } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BASE, call } from './sign-in'
import { accounts, cloudBoard, newBoardId, type Account } from './share-helpers'

afterEach(() => vi.restoreAllMocks())

/** The join call as the app makes it (its token), with this body. */
const join = (who: Account, b: string, body?: unknown) =>
  call('/v1/b/' + b + '/join', { method: 'POST', headers: { authorization: who.headers.authorization, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.status)
const unverified = (who: Account) => env.DB.prepare('update "user" set "emailVerified" = 0 where id = ?').bind(who.userId).run()
const onBoard = async (who: Account, b: string) => (await who.send('GET', '/v1/boards/' + b + '/pull?after=0')).status === 200
async function linkOn(owner: Account, b: string) {
  const p = BoardPeople.parse(await (await owner.people('PUT', b, undefined, { joinByLink: true })).json())
  return /#k=([0-9A-Za-z]{22})$/.exec(p.joinUrl!)![1]
}

describe('joining a shared board', () => {
  it('binds an open invite for a verified email at the join call, and not for an unverified one', async () => {
    const [john, maya, leo] = await accounts('john', 'maya', 'leo')
    const b = await cloudBoard(john)
    await john.people('PUT', b, maya.email)
    await john.people('PUT', b, leo.email)
    await unverified(leo)
    expect(await join(maya, b)).toBe(204)
    expect(await onBoard(maya, b)).toBe(true)
    expect(await join(leo, b)).toBe(404)
    expect(await onBoard(leo, b)).toBe(false)
    expect(await join(maya, b), 'already on it').toBe(204)
    expect(await join(john, b), 'the owner').toBe(204)
  })

  it('binds an open invite at the library read for a verified email only', async () => {
    const [john, maya, leo] = await accounts('john', 'maya', 'leo')
    const b = await cloudBoard(john)
    await john.people('PUT', b, maya.email)
    await john.people('PUT', b, leo.email)
    await unverified(leo)
    expect((await maya.library()).boards.some((r) => r.id === b)).toBe(true)
    expect((await leo.library()).boards.some((r) => r.id === b)).toBe(false)
    const p = BoardPeople.parse(await (await john.people('GET', b)).json())
    expect({ members: p.members.map((m) => m.id), invites: p.invites.map((i) => i.email) }).toEqual({ members: [maya.userId], invites: [leo.email] })
  })

  it('lets a signed-in person in by the join link with its key while the switch is on, and nobody after it is off', async () => {
    const [john, maya, leo] = await accounts('john', 'maya', 'leo')
    const b = await cloudBoard(john)
    expect(await join(maya, b, {}), 'a board that is not shared').toBe(404)
    const key = await linkOn(john, b)
    expect(await join(maya, b), 'no key').toBe(404)
    expect(await join(maya, b, { key: key.slice(1) + (key[0] === 'a' ? 'b' : 'a') }), 'a wrong key').toBe(404)
    expect(await join(maya, b, { key: 'short' }), 'not a key').toBe(400)
    expect(await join(maya, b, { key })).toBe(204)
    expect(await onBoard(maya, b)).toBe(true)
    expect((await env.DB.prepare('select email from board_member where board_id = ? and user_id = ?').bind(b, maya.userId).first<{ email: string }>())!.email).toBe(maya.email)

    await john.people('PUT', b, undefined, { joinByLink: false })
    expect(await join(leo, b, { key })).toBe(404)
    expect(await onBoard(maya, b), 'turning it off removes nobody').toBe(true)
  })

  it('ends the old join link on Reset link, and keeps the members', async () => {
    const [john, maya, leo] = await accounts('john', 'maya', 'leo')
    const b = await cloudBoard(john)
    const old = await linkOn(john, b)
    expect(await join(maya, b, { key: old })).toBe(204)
    const p = BoardPeople.parse(await (await john.people('PUT', b, undefined, { resetJoinKey: true })).json())
    const key = /#k=(.+)$/.exec(p.joinUrl!)![1]
    expect(await join(leo, b, { key: old })).toBe(404)
    expect(await onBoard(maya, b)).toBe(true)
    expect(await join(leo, b, { key })).toBe(204)
  })

  it('answers quota on a full board', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = await cloudBoard(john)
    const key = await linkOn(john, b)
    for (let i = 0; i < SHARE_LIMITS.members; i++) await env.DB.prepare('insert into board_member (board_id, email, invited_at) values (?, ?, 1)').bind(b, 'p' + i + '@lumen.co').run()
    expect(await join(maya, b, { key })).toBe(413)
  })

  it('answers 404 for a board id nobody shared, and 204 to its owner', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = await cloudBoard(john)
    expect(await join(maya, b)).toBe(404)
    expect(await join(john, b)).toBe(204)
    expect(await join(john, newBoardId())).toBe(404)
    expect(await join(john, 'Not-An-Id')).toBe(404)
  })

  it('takes a browser session only from a friday page', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = await cloudBoard(john)
    const key = await linkOn(john, b)
    const body = JSON.stringify({ key })
    const cookie = (origin?: string) => call('/v1/b/' + b + '/join', { method: 'POST', headers: { cookie: maya.cookie, 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body }).then((r) => r.status)
    expect(await cookie('https://other.example')).toBe(403)
    expect(await cookie()).toBe(403)
    expect(await onBoard(maya, b)).toBe(false)
    expect(await cookie(new URL(BASE).origin)).toBe(204)
    expect(await onBoard(maya, b)).toBe(true)
    expect((await call('/v1/b/' + b + '/join', { method: 'POST' })).status, 'signed out').toBe(401)
  })
})

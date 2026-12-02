import { env } from 'cloudflare:workers'
import { BoardPeople, SHARE_LIMITS, SyncError } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoardDO } from '../src/sync/board'
import { BASE, call } from './sign-in'
import { accounts, cloudBoard, newBoardId, shape, shareRow, type Account } from './share-helpers'

afterEach(() => vi.restoreAllMocks())

const people = async (r: Response) => {
  expect(r.status).toBe(200)
  return BoardPeople.parse(await r.json())
}
async function refused(r: Response, status: number, code: SyncError['error']['code']) {
  expect(r.status).toBe(status)
  expect(SyncError.parse(await r.json()).error.code).toBe(code)
}
const invite = (owner: Account, b: string, email: string) => owner.people('PUT', b, email)
/** Every invite mail the dev Worker printed while fn ran. */
async function mails(fn: () => Promise<unknown>) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await fn()
  const sent = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[dev email]'))
  log.mockRestore()
  return sent
}

describe('the people of a board', () => {
  it('runs the example: John invites Maya, she gets the board, both edit it, and John removes her', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = await cloudBoard(john)
    const invited = await people(await invite(john, b, maya.email.toUpperCase()))
    expect(invited).toMatchObject({ role: 'owner', owner: { id: john.userId, email: john.email }, members: [], joinByLink: false })
    expect(invited.joinUrl, 'the board link works from the first invite').toMatch(/#k=[0-9A-Za-z]{22}$/)
    expect(invited.invites.map((i) => i.email)).toEqual([maya.email])
    expect(invited.url).toBe(new URL('/b/' + b, env.BASE_URL).href)

    const row = (await maya.library()).boards.find((r) => r.id === b)
    expect(row).toMatchObject({ title: 'friday architecture', shared: { role: 'member', owner: { id: john.userId }, members: [{ id: maya.userId, email: maya.email }] } })
    expect((await john.library()).boards.find((r) => r.id === b)?.shared).toMatchObject({ role: 'owner', members: [{ id: maya.userId }] })

    expect((await maya.pull(b)).records.map((r) => r.id)).toContain('box')
    expect((await maya.push(b, [shape('arrow', { type: 'arrow' })])).status).toBe(200)
    expect((await john.pull(b)).records.find((r) => r.id === 'arrow')?.by).toBe(maya.userId)

    const kick = vi.spyOn(BoardDO.prototype, 'kick')
    expect((await people(await john.people('DELETE', b, maya.email))).members).toEqual([])
    expect(kick).toHaveBeenCalledWith(maya.userId)
    expect((await maya.send('GET', `/v1/boards/${b}/pull?after=0`)).status).toBe(404)
    expect((await maya.library()).boards.find((r) => r.id === b)).toBeUndefined()
  })

  it('answers 404 to a stranger, and lets a member read but not invite, remove or set the switch', async () => {
    const [john, maya, zoe] = await accounts('john', 'maya', 'zoe')
    const b = await cloudBoard(john)
    await invite(john, b, maya.email)
    await maya.library()
    for (const [method, who, body] of [['GET'], ['PUT', 'leo@lumen.co'], ['DELETE', maya.email], ['PUT', undefined, { joinByLink: true }], ['DELETE', 'me']] as const) {
      await refused(await zoe.people(method, b, who, body), 404, 'not-found')
    }
    expect((await people(await maya.people('GET', b))).role).toBe('member')
    expect((await people(await maya.people('GET', b))).joinUrl).toBeNull()
    await refused(await maya.people('PUT', b, 'leo@lumen.co'), 403, 'forbidden')
    await refused(await maya.people('DELETE', b, john.email), 403, 'forbidden')
    await refused(await maya.people('PUT', b, undefined, { joinByLink: true }), 403, 'forbidden')
  })

  it('lets a member leave, and not the owner', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = await cloudBoard(john)
    await invite(john, b, maya.email)
    await maya.library()
    await refused(await john.people('DELETE', b, 'me'), 403, 'forbidden')
    expect((await maya.people('DELETE', b, 'me')).status).toBe(204)
    expect((await maya.send('GET', '/v1/boards/' + b + '/pull?after=0')).status, 'nobody is left, and she still gets 404').toBe(404)
    expect(await shareRow(b), 'the row stays, so the id stays John\'s').toMatchObject({ ownerId: john.userId })
  })

  it('refuses an invite of the owner, of a bad address, and of a board that is not in the cloud', async () => {
    const [john] = await accounts('john')
    const b = await cloudBoard(john)
    await refused(await invite(john, b, john.email), 400, 'bad-request')
    await refused(await invite(john, b, 'not an email'), 400, 'bad-request')
    await refused(await invite(john, newBoardId(), 'maya@lumen.co'), 404, 'not-found')
    expect(await shareRow(b)).toBeNull()
  })

  it('sends the invite mail once, and keeps the invite when the send fails', async () => {
    const [john] = await accounts('john')
    const b = await cloudBoard(john, 'Launch plan')
    const sent = await mails(() => invite(john, b, 'maya@lumen.co'))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('to=maya@lumen.co')
    expect(sent[0]).toContain('Launch plan')
    expect(sent[0]).toContain(new URL('/b/' + b, env.BASE_URL).href)
    expect(await mails(() => invite(john, b, 'Maya@Lumen.co')), 'a second invite of the same email').toEqual([])

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {
      throw new Error('the mail service is down')
    })
    expect((await people(await invite(john, b, 'leo@lumen.co'))).invites.map((i) => i.email)).toEqual(['maya@lumen.co', 'leo@lumen.co'])
    expect(error).toHaveBeenCalled()
  })

  it('counts open invites toward the 20 people of a board', async () => {
    const [john] = await accounts('john')
    const b = await cloudBoard(john)
    await invite(john, b, 'first@lumen.co')
    for (let i = 1; i < SHARE_LIMITS.members; i++) await env.DB.prepare('insert into board_member (board_id, email, invited_at) values (?, ?, 1)').bind(b, `p${i}@lumen.co`).run()
    await refused(await invite(john, b, 'one-too-many@lumen.co'), 413, 'quota')
    expect((await people(await invite(john, b, 'first@lumen.co'))).invites, 'an invite already there is not a new person').toHaveLength(SHARE_LIMITS.members)
  })

  it('takes 30 invites an hour from one account, and more after the hour', async () => {
    const [john] = await accounts('john-rate')
    const b = await cloudBoard(john)
    await env.DB.prepare('insert into "rateLimit" (id, key, count, "lastRequest") values (?1, ?1, ?2, ?3)').bind('friday:invites:' + john.userId, SHARE_LIMITS.invitesPerHour, Date.now()).run()
    await refused(await invite(john, b, 'maya@lumen.co'), 429, 'rate-limited')
    await env.DB.prepare('update "rateLimit" set "lastRequest" = ? where key = ?').bind(Date.now() - 3_600_001, 'friday:invites:' + john.userId).run()
    expect((await people(await invite(john, b, 'maya@lumen.co'))).invites).toHaveLength(1)
  })

  it('shows a board as shared in its owner\'s library only while someone else is on it', async () => {
    const [john] = await accounts('john')
    const b = await cloudBoard(john)
    const sharedNow = async () => (await john.library()).boards.find((r) => r.id === b)?.shared
    expect((await john.send('PUT', `/v1/boards/${b}/link`)).status).toBe(200)
    await people(await john.people('PUT', b, undefined, { joinByLink: true }))
    expect(await sharedNow(), 'the offline link and the switch alone').toBeUndefined()
    await invite(john, b, 'maya@lumen.co')
    expect(await sharedNow()).toMatchObject({ role: 'owner', members: [] })
    await john.people('DELETE', b, 'maya@lumen.co')
    expect(await sharedNow(), 'after the last removal').toBeUndefined()
  })

  it('keeps the board shared after the last removal, with the switch off or on', async () => {
    const [john] = await accounts('john')
    const b = await cloudBoard(john)
    await invite(john, b, 'maya@lumen.co')
    expect(await shareRow(b)).toMatchObject({ ownerId: john.userId, joinByLink: 0 })
    await john.people('DELETE', b, 'maya@lumen.co')
    expect(await shareRow(b)).toMatchObject({ ownerId: john.userId, joinByLink: 0 })

    const on = await people(await john.people('PUT', b, undefined, { joinByLink: true }))
    expect(on.joinUrl).toMatch(new RegExp('^' + new URL('/b/' + b, env.BASE_URL).href + '#k=[0-9A-Za-z]{22}$'))
    await invite(john, b, 'maya@lumen.co')
    await john.people('DELETE', b, 'maya@lumen.co')
    expect(await shareRow(b)).toMatchObject({ joinByLink: 1 })
    const off = await people(await john.people('PUT', b, undefined, { joinByLink: false }))
    expect(off).toMatchObject({ joinByLink: false, joinUrl: on.joinUrl })
    expect(await shareRow(b)).toMatchObject({ ownerId: john.userId, joinByLink: 0 })
  })

  it('keeps the join key when the switch goes off and on, and makes a new one on Reset link', async () => {
    const [john] = await accounts('john')
    const b = await cloudBoard(john)
    await invite(john, b, 'maya@lumen.co')
    const first = (await people(await john.people('PUT', b, undefined, { joinByLink: true }))).joinUrl
    await john.people('PUT', b, undefined, { joinByLink: false })
    expect((await people(await john.people('PUT', b, undefined, { joinByLink: true }))).joinUrl).toBe(first)
    const reset = await people(await john.people('PUT', b, undefined, { resetJoinKey: true }))
    expect(reset.joinUrl).not.toBe(first)
    expect(reset.invites.map((i) => i.email), 'nobody is removed').toEqual(['maya@lumen.co'])
    await refused(await john.people('PUT', b, undefined, {}), 400, 'bad-request')
  })
})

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
    const [john, maya, leo] = await accounts('john', 'maya', 'leo-unverified')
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
    const [john, maya, leo] = await accounts('john', 'maya', 'leo-unverified')
    const b = await cloudBoard(john)
    await john.people('PUT', b, maya.email)
    await john.people('PUT', b, leo.email)
    await unverified(leo)
    expect((await maya.library()).boards.some((r) => r.id === b)).toBe(true)
    expect((await leo.library()).boards.some((r) => r.id === b)).toBe(false)
    const p = BoardPeople.parse(await (await john.people('GET', b)).json())
    expect({ members: p.members.map((m) => m.id), invites: p.invites.map((i) => i.email) }).toEqual({ members: [maya.userId], invites: [leo.email] })
  })

  it('lets a signed-in person in by the join link with its key, to edit while the switch is on and to view while it is off', async () => {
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

    expect((await maya.push(b, [shape('maya')])).status).toBe(200)

    await john.people('PUT', b, undefined, { joinByLink: false })
    expect(await join(leo, b, { key })).toBe(204)
    expect(await onBoard(leo, b)).toBe(true)
    expect(await onBoard(maya, b), 'turning it off removes nobody').toBe(true)
    for (const who of [leo, maya]) {
      await refused(await who.push(b, [shape('no')]), 403, 'forbidden')
      expect((await who.library()).boards.find((r) => r.id === b)?.shared?.role).toBe('viewer')
      expect((await people(await who.people('GET', b))).role).toBe('viewer')
    }

    await john.people('PUT', b, undefined, { joinByLink: true })
    expect((await leo.push(b, [shape('leo')])).status, 'switch on: link visitors edit again').toBe(200)
  })

  it('lets an invited person edit whatever the switch says, even after opening the link', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = await cloudBoard(john)
    await invite(john, b, maya.email)
    const key = /#k=(.+)$/.exec((await people(await john.people('GET', b))).joinUrl!)![1]
    expect(await join(maya, b, { key })).toBe(204)
    expect((await maya.push(b, [shape('maya')])).status).toBe(200)
    expect((await maya.library()).boards.find((r) => r.id === b)?.shared?.role).toBe('member')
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

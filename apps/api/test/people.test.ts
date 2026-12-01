import { env } from 'cloudflare:workers'
import { BoardPeople, SHARE_LIMITS, SyncError } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoardDO } from '../src/sync/board'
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
    expect(invited).toMatchObject({ role: 'owner', owner: { id: john.userId, email: john.email }, members: [], joinByLink: false, joinUrl: null })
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
    const [john] = await accounts('john')
    const b = await cloudBoard(john)
    await env.DB.prepare('insert into "rateLimit" (id, key, count, "lastRequest") values (?1, ?1, ?2, ?3)').bind('friday:invites:' + john.userId, SHARE_LIMITS.invitesPerHour, Date.now()).run()
    await refused(await invite(john, b, 'maya@lumen.co'), 429, 'rate-limited')
    await env.DB.prepare('update "rateLimit" set "lastRequest" = ? where key = ?').bind(Date.now() - 3_600_001, 'friday:invites:' + john.userId).run()
    expect((await people(await invite(john, b, 'maya@lumen.co'))).invites).toHaveLength(1)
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
    expect(off).toMatchObject({ joinByLink: false, joinUrl: null })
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

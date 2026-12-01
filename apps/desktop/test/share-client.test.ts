// Sharing v2's calls from the app to friday-api (docs/share-v2.md): what each one sends, and what the Share card gets back.
import { describe, expect, it } from 'vitest'
import { PROTOCOL, PROTOCOL_HEADER } from '@friday/sync'
import { ShareService, type ShareDeps } from '../src/main/share'

const john = { id: 'u-john', name: 'John Nguyen', email: 'john@jxhn.xyz', image: null }
const maya = { id: 'u-maya', name: 'Maya Chen', email: 'maya@lumen.co', image: null }
const people = { role: 'owner', owner: john, members: [maya], invites: [{ email: 'leo@lumen.co', invitedAt: 5 }], url: 'https://friday.test/b/b1', joinByLink: false, joinUrl: null }
const live = { kind: 'live', id: 'k7Qm2xVpR4ab', url: 'https://friday.test/s/k7Qm2xVpR4ab' }

function service(answer: (method: string, path: string) => Response, over: Partial<ShareDeps> = {}) {
  const sent: string[] = []
  const headers: Headers[] = []
  const steps: string[] = []
  const bodies: unknown[] = []
  const s = new ShareService({
    api: 'https://friday.test',
    fetch: async (url, init) => {
      const line = (init?.method ?? 'GET') + ' ' + url.pathname
      sent.push(line)
      steps.push('fetch')
      headers.push(new Headers(init?.headers))
      bodies.push(init?.body)
      return answer(init?.method ?? 'GET', url.pathname)
    },
    token: async () => 't1',
    flush: async () => { steps.push('flush') },
    filesRoot: '/nowhere',
    open: () => {},
    failed: () => {},
    ...over,
  })
  return { s, sent, headers, steps, bodies }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('ShareService, sharing v2', () => {
  it('reads the people of a board with the token and the protocol', async () => {
    const { s, sent, headers } = service(() => json(people))
    expect(await s.people('b1')).toEqual({ ok: true, value: people })
    expect(sent).toEqual(['GET /v1/boards/b1/people'])
    expect([headers[0].get('authorization'), headers[0].get(PROTOCOL_HEADER)]).toEqual(['Bearer t1', String(PROTOCOL)])
  })

  it('invites and removes by the email as one address, however it was typed', async () => {
    const { s, sent } = service(() => json(people))
    expect(await s.invite({ boardId: 'b1', email: ' Leo@Lumen.co ' })).toEqual({ ok: true, value: people })
    expect(await s.remove({ boardId: 'b1', email: 'LEO@lumen.co' })).toEqual({ ok: true, value: people })
    expect(sent).toEqual(['PUT /v1/boards/b1/people/leo%40lumen.co', 'DELETE /v1/boards/b1/people/leo%40lumen.co'])
  })

  it('does not send what is not an email address', async () => {
    const { s, sent } = service(() => json(people))
    expect(await s.invite({ boardId: 'b1', email: 'leo' })).toEqual({ ok: false, error: 'That is not an email address.', code: 'refused' })
    expect(await s.remove({ boardId: 'b1', email: 'me' })).toMatchObject({ ok: false, code: 'refused' })
    expect(sent).toEqual([])
  })

  it('leaves a board, then syncs once so the board goes from this device', async () => {
    const { s, sent, steps } = service(() => new Response(null, { status: 204 }))
    expect(await s.leave('b1')).toEqual({ ok: true, value: null })
    expect(sent).toEqual(['DELETE /v1/boards/b1/people/me'])
    expect(steps).toEqual(['fetch', 'flush'])
  })

  it('does not sync after a leave the server refused', async () => {
    const { s, steps } = service(() => json({ error: { code: 'forbidden', message: 'the owner cannot leave' } }, 403))
    expect(await s.leave('b1')).toEqual({ ok: false, error: 'The owner cannot leave.', code: 'refused' })
    expect(steps).toEqual(['fetch'])
  })

  it('turns "Anyone with the link can join" on and off, and sends only the switch', async () => {
    const { s, sent, bodies } = service(() => json({ ...people, joinByLink: true }))
    expect(await s.setJoinByLink({ boardId: 'b1', on: true })).toEqual({ ok: true, value: { ...people, joinByLink: true } })
    await s.setJoinByLink({ boardId: 'b1', on: false })
    expect(sent).toEqual(['PUT /v1/boards/b1/people', 'PUT /v1/boards/b1/people'])
    expect(bodies).toEqual(['{"joinByLink":true}', '{"joinByLink":false}'])
  })

  it('resets the join link with only the reset in the body', async () => {
    const joined = { ...people, joinByLink: true, joinUrl: 'https://friday.test/b/b1#k=0123456789abcdefABCDEF' }
    const { s, sent, bodies } = service(() => json(joined))
    expect(await s.resetBoardLink('b1')).toEqual({ ok: true, value: joined })
    expect(sent).toEqual(['PUT /v1/boards/b1/people'])
    expect(bodies).toEqual(['{"resetJoinKey":true}'])
  })

  it('reads the link of a board: a live one, a stored one from 0.20.0, or none', async () => {
    const stored = { ...live, kind: 'stored', storedAt: 9, expiresAt: null }
    for (const link of [live, stored, null]) expect(await service(() => json({ link })).s.link('b1')).toEqual({ ok: true, value: link })
  })

  it('makes the link only after this device sent its edits', async () => {
    const { s, sent, steps } = service(() => json({ link: live }))
    expect(await s.makeLink('b1')).toEqual({ ok: true, value: live })
    expect(sent).toEqual(['PUT /v1/boards/b1/link'])
    expect(steps).toEqual(['flush', 'fetch'])
  })

  it('stops the link, and a board with no link is not an error', async () => {
    const { s, sent } = service(() => json({ link: null }))
    expect(await s.stopLink('b1')).toEqual({ ok: true, value: null })
    expect(sent).toEqual(['DELETE /v1/boards/b1/link'])
  })

  it('says to sign in when there is no account, and reports a server that is not ready as one to try again', async () => {
    expect(await service(() => json(people), { token: async () => null }).s.people('b1')).toMatchObject({ ok: false, code: 'signed-out' })
    expect(await service(() => json({ error: { code: 'not-found', message: 'this part of sharing is not built yet' } }, 501)).s.makeLink('b1')).toMatchObject({ ok: false, code: 'offline' })
    expect(await service(() => json({ error: { code: 'rate-limited', message: 'too many invites this hour' } }, 429)).s.invite({ boardId: 'b1', email: 'a@b.co' }))
      .toEqual({ ok: false, error: 'Too many invites this hour.', code: 'refused' })
  })
})

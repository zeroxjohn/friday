// The sync HTTP client: every answer of friday-api's sync routes becomes one outcome the engine switches on.
import { describe, expect, it } from 'vitest'
import { PROTOCOL, PROTOCOL_HEADER } from '@friday/sync'
import { SyncClient } from '../src/main/sync/client'

describe('SyncClient', () => {
  const answer = (status: number, body: unknown) => new SyncClient('http://friday.test', async () => new Response(JSON.stringify(body), { status })).library('t')
  it('turns every answer into one outcome', async () => {
    expect(await answer(200, { userId: 'u1', boards: [] })).toEqual({ kind: 'ok', value: { userId: 'u1', boards: [] } })
    expect(await answer(503, {})).toEqual({ kind: 'offline' })
    expect(await answer(429, {})).toEqual({ kind: 'offline' })
    expect(await answer(401, {})).toEqual({ kind: 'unauthorized' })
    expect(await answer(426, {})).toEqual({ kind: 'upgrade-required' })
    expect(await answer(400, { error: { code: 'upgrade-required', message: '' } })).toEqual({ kind: 'upgrade-required' })
    expect(await answer(413, { error: { code: 'too-large', message: '' } })).toEqual({ kind: 'rejected', code: 'too-large' })
    expect(await answer(403, 'no')).toEqual({ kind: 'rejected', code: 'bad-request' })
    expect(await new SyncClient('http://friday.test', async () => { throw new TypeError('fetch failed') }).library('t')).toEqual({ kind: 'offline' })
    expect(await answer(200, { userId: 'u1' })).toEqual({ kind: 'offline' })
  })

  it('sends the protocol and the token on every route', async () => {
    const sent: [string, string | undefined, Headers][] = []
    const c = new SyncClient('http://friday.test', async (url, init) => {
      sent.push([String(url), init?.method, new Headers(init?.headers)])
      return new Response('{}', { status: 400 })
    })
    await c.push('t1', 'b1', '{}')
    await c.pull('t1', 'b1', 42)
    await c.library('t1')
    expect(sent.map(([url, method, h]) => [url, method ?? 'GET', h.get('authorization'), h.get(PROTOCOL_HEADER)])).toEqual([
      ['http://friday.test/v1/boards/b1/push', 'POST', 'Bearer t1', String(PROTOCOL)],
      ['http://friday.test/v1/boards/b1/pull?after=42', 'GET', 'Bearer t1', String(PROTOCOL)],
      ['http://friday.test/v1/library', 'GET', 'Bearer t1', String(PROTOCOL)],
    ])
  })
})

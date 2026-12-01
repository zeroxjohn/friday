import { describe, expect, it } from 'vitest'
import { afterClose, bearerOf, LIVE, LIVE_CLOSE, LiveBell, LiveHello, liveProtocols, liveUrl, retryDelay } from '../src/live'
import { BoardId, PROTOCOL } from '../src/protocol'

describe('the live doorbell contract', () => {
  it('addresses the board over wss, and over ws for a dev server', () => {
    const b = BoardId.parse('0mh1abc2de')
    expect(liveUrl('https://friday.jxhn.xyz', b)).toBe('wss://friday.jxhn.xyz/v1/boards/0mh1abc2de/live')
    expect(liveUrl('http://localhost:8787', b)).toBe('ws://localhost:8787/v1/boards/0mh1abc2de/live')
  })

  it('the server finds the token the app offered, and none for a page', () => {
    const token = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ1MSJ9.c2lnLV8'
    expect(liveProtocols(token)).toEqual(['friday.live.v1', 'bearer.' + token])
    expect(bearerOf(liveProtocols(token).join(', '))).toBe(token)
    expect(bearerOf('bearer.' + token + ',friday.live.v1')).toBe(token)
    expect(bearerOf(LIVE.subprotocol)).toBeNull()
    expect(bearerOf('bearer.')).toBeNull()
    expect(bearerOf(null)).toBeNull()
  })

  it('waits 1, 2, 5, 15, then 30 s for ever, each within 20 percent', () => {
    expect([0, 1, 2, 3, 4, 5, 40].map((n) => retryDelay(n, () => 0.5))).toEqual([1000, 2000, 5000, 15000, 30000, 30000, 30000])
    expect(retryDelay(0, () => 0)).toBe(800)
    expect(retryDelay(4, () => 1)).toBe(36000)
    expect(retryDelay(-3, () => 0.5)).toBe(1000)
    for (let i = 0; i < 50; i++) {
      const d = retryDelay(2)
      expect(d).toBeGreaterThanOrEqual(4000)
      expect(d).toBeLessThanOrEqual(6000)
    }
  })

  it('reconnects after a lost connection, gets a new token when refused, and stops when removed or too old', () => {
    expect(afterClose(undefined)).toBe('retry')
    expect(afterClose(1006)).toBe('retry')
    expect(afterClose(LIVE_CLOSE.expired)).toBe('retry')
    expect(afterClose(LIVE_CLOSE.full)).toBe('retry')
    expect(afterClose(LIVE_CLOSE.unauthorized)).toBe('fresh-token')
    expect(afterClose(LIVE_CLOSE.removed)).toBe('stop')
    expect(afterClose(LIVE_CLOSE.upgradeRequired)).toBe('stop')
  })

  it('a hello names the protocol, and a bell says where the board is and who is here', () => {
    expect(LiveHello.parse({ type: 'hello', protocol: PROTOCOL })).toEqual({ type: 'hello', protocol: PROTOCOL })
    expect(LiveHello.safeParse({ type: 'hello', protocol: PROTOCOL + 1 }).success).toBe(false)
    const bell = { type: 'bell', epoch: 'epoch-0001', rev: 42, presence: ['u-john', 'u-maya'] }
    expect(LiveBell.parse(bell)).toEqual(bell)
    expect(LiveBell.safeParse({ type: 'bell', rev: 42, presence: [] }).success).toBe(false)
  })

  it('polls every 3 s while the socket is down, and gives up on a silent socket only after two missed answers', () => {
    expect(LIVE.pollMs).toBe(3000)
    expect(LIVE.keepAlive.deadMs).toBeGreaterThan(2 * LIVE.keepAlive.everyMs)
  })
})

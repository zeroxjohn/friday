import { LIVE, LIVE_CLOSE, liveProtocols, liveUrl, PROTOCOL } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Live, type LiveSocket } from '../src/main/sync/live'

// The app's side of the live doorbell (docs/share-v2.md section 4), with a fake socket and timers run by hand.

afterEach(() => vi.restoreAllMocks())

class FakeSocket implements LiveSocket {
  sent: string[] = []
  closedWith: number | undefined | null = null
  onopen: LiveSocket['onopen'] = null
  onmessage: LiveSocket['onmessage'] = null
  onclose: LiveSocket['onclose'] = null
  onerror: LiveSocket['onerror'] = null
  constructor(readonly url: string, readonly protocols: string[]) {}
  send(data: string) { this.sent.push(data) }
  close(code?: number) { this.closedWith = code }
  /** The server side. */
  open() { this.onopen?.({}) }
  ring(rev: number, presence: string[] = ['john']) { this.onmessage?.({ data: JSON.stringify({ type: 'bell', epoch: 'epoch-01', rev, presence }) }) }
  drop(code: number) { this.onclose?.({ code }) }
}

function setup() {
  let clock = 0
  const timers: { at: number; fn: () => void; ms: number }[] = []
  const sockets: FakeSocket[] = []
  const rang: string[] = []
  const tokens: boolean[] = []
  const live = new Live({
    api: 'https://friday.example',
    token: async (fresh) => {
      tokens.push(fresh)
      return fresh ? 'fresh-token' : 'token'
    },
    rang: (id) => rang.push(id),
    now: () => clock,
    later: (fn, ms) => {
      const t = { at: clock + ms, fn, ms }
      timers.push(t)
      return () => { timers.splice(timers.indexOf(t) >>> 0, timers.includes(t) ? 1 : 0) }
    },
    socket: (url, protocols) => {
      const s = new FakeSocket(url, protocols)
      sockets.push(s)
      return s
    },
  })
  /** Moves the clock by ms and runs each timer that falls due, in order. */
  const advance = async (ms: number) => {
    const end = clock + ms
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      timers.splice(timers.indexOf(due), 1)
      clock = due.at
      due.fn()
      await flush()
    }
    clock = end
  }
  const flush = () => new Promise<void>((r) => setTimeout(r, 0))
  const last = () => sockets[sockets.length - 1]
  return { live, timers, sockets, rang, tokens, advance, flush, last }
}

describe('Live', () => {
  it('opens one socket for the watched board, with the token, and says hello on open', async () => {
    const t = setup()
    t.live.watch('b')
    await t.flush()
    expect(t.sockets).toHaveLength(1)
    expect(t.last().url).toBe(liveUrl('https://friday.example', 'b' as never))
    expect(t.last().protocols).toEqual(liveProtocols('token'))
    t.last().open()
    expect(t.last().sent).toEqual([JSON.stringify({ type: 'hello', protocol: PROTOCOL })])
    t.live.watch('b')
    await t.flush()
    expect(t.sockets, 'the same id again changes nothing').toHaveLength(1)
  })

  it('bell is null before the first bell and after a close, and rang fires on each bell and each change', async () => {
    const t = setup()
    t.live.watch('b')
    await t.flush()
    t.last().open()
    expect(t.live.bell('b')).toBeNull()
    t.last().ring(7, ['john', 'maya'])
    expect(t.live.bell('b')).toEqual({ type: 'bell', epoch: 'epoch-01', rev: 7, presence: ['john', 'maya'] })
    expect(t.live.here('b')).toEqual(['john', 'maya'])
    expect(t.live.bell('other')).toBeNull()
    t.last().ring(8, ['john'])
    expect(t.rang).toEqual(['b', 'b'])
    t.last().drop(1006)
    expect(t.live.bell('b')).toBeNull()
    expect(t.live.here('b')).toEqual([])
    expect(t.rang, 'down is a change').toEqual(['b', 'b', 'b'])
  })

  it('reconnects after 1, 2, 5, 15, 30, 30 s with jitter, and only a bell resets the count', async () => {
    const t = setup()
    vi.spyOn(Math, 'random').mockReturnValue(1)
    t.live.watch('b')
    await t.flush()
    const delays: number[] = []
    for (let i = 0; i < 6; i++) {
      t.last().open()
      t.last().onmessage?.({ data: LIVE.keepAlive.answer })
      t.last().drop(1006)
      delays.push(t.timers.find((x) => x.ms !== LIVE.keepAlive.deadMs && x.ms !== LIVE.keepAlive.everyMs)!.ms)
      await t.advance(delays[i])
    }
    expect(delays).toEqual([1_200, 2_400, 6_000, 18_000, 36_000, 36_000])
    t.last().open()
    t.last().ring(1)
    vi.spyOn(Math, 'random').mockReturnValue(0)
    t.last().drop(1006)
    expect(t.timers.map((x) => x.ms), 'a bell resets it, spread down by 20%').toEqual([800])
  })

  it('4401 asks for a fresh token; 4403 and 4426 stop for this board', async () => {
    const t = setup()
    t.live.watch('b')
    await t.flush()
    t.last().drop(LIVE_CLOSE.unauthorized)
    await t.advance(30_000)
    expect(t.tokens).toEqual([false, true])
    expect(t.last().protocols).toEqual(liveProtocols('fresh-token'))
    for (const code of [LIVE_CLOSE.removed, LIVE_CLOSE.upgradeRequired]) {
      const u = setup()
      u.live.watch('b')
      await u.flush()
      u.last().drop(code)
      await u.advance(10 * 60_000)
      expect(u.sockets, String(code)).toHaveLength(1)
      expect(u.timers, String(code)).toEqual([])
    }
  })

  it('pings every 30 s, and 75 s with no frame closes the socket and reconnects', async () => {
    const t = setup()
    t.live.watch('b')
    await t.flush()
    t.last().open()
    t.last().ring(1)
    await t.advance(60_000)
    expect(t.last().sent.filter((f) => f === LIVE.keepAlive.send)).toHaveLength(2)
    t.last().onmessage?.({ data: LIVE.keepAlive.answer })
    await t.advance(74_999)
    expect(t.live.bell('b'), 'a pong keeps it alive').not.toBeNull()
    await t.advance(1)
    const dead = t.sockets[0]
    expect(dead.closedWith).toBe(1000)
    expect(t.live.bell('b')).toBeNull()
    await t.advance(1_200)
    expect(t.sockets).toHaveLength(2)
  })

  it('watching another board closes the first socket; watch(null) and stop close it and leave no timer', async () => {
    const t = setup()
    t.live.watch('a')
    await t.flush()
    t.last().open()
    t.last().ring(3)
    t.live.watch('b')
    await t.flush()
    expect(t.sockets[0].closedWith).toBe(1000)
    expect(t.rang, 'a went down').toEqual(['a', 'a'])
    expect(t.live.bell('a')).toBeNull()
    expect(t.sockets.map((s) => s.url)).toEqual([liveUrl('https://friday.example', 'a' as never), liveUrl('https://friday.example', 'b' as never)])
    t.last().open()
    t.last().drop(1006)
    t.live.watch(null)
    expect(t.timers, 'watch(null) cancels the retry').toEqual([])
    t.live.watch('c')
    await t.flush()
    t.last().open()
    t.last().ring(1)
    t.live.stop()
    expect(t.last().closedWith).toBe(1000)
    expect(t.timers).toEqual([])
    expect(t.live.bell('c')).toBeNull()
  })

  it('a socket\'s late events, and a token that comes after the board changed, do nothing', async () => {
    const t = setup()
    t.live.watch('a')
    t.live.watch('b')
    await t.flush()
    expect(t.sockets.map((s) => s.url)).toEqual([liveUrl('https://friday.example', 'b' as never)])
  })
})

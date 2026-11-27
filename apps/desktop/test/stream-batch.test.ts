// The lever for FRID-79 item 15 (chat streaming sent one IPC message and one reducer update per token). It drives the fake
// agent through the host's delta batching with 2,000 tokens and counts what the main process receives (one text.delta
// becomes one ChatEvent send to the page, service.ts onHostEvent) and the reducer updates that follow, before (no
// batching) and after. Run it with: pnpm --filter @friday/desktop exec vitest run test/stream-batch.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatEvent } from '../src/bridge/types'
import { batchDeltas } from '../src/main/agents/batch'
import { SCENARIOS, fakeFactory } from '../src/main/agents/fake'
import type { HostMessage, ProviderEvent } from '../src/main/agents/protocol'
import { allMessages, applyEvent, emptyChat, type ChatState } from '../src/renderer/agent/chat'

afterEach(() => vi.useRealTimers())

const B = 'b1'
const TOKENS = 2000
const SAY = Array.from({ length: TOKENS }, (_, i) => 'tok' + i).join(' ')
const event = (sessionId: string, e: ProviderEvent): HostMessage => ({ type: 'event', sessionId, event: e })
const delta = (itemId: string, text: string, parentCallId: string | null = null, sessionId = 's1'): HostMessage => event(sessionId, { type: 'text.delta', itemId, text, parentCallId })
const idle = (): ChatState => ({ ...emptyChat(B), snapshot: { boardId: B, cards: [], session: null, messages: [], runs: [], toolCalls: [], links: [], approvals: [], usage: null } })

/** What the service forwards to the page for each message the host sent (service.ts onHostEvent): a delta per text.delta, a message per text.done. */
const toPage = (m: HostMessage): ChatEvent[] => {
  if (m.type !== 'event') return []
  const e = m.event
  if (e.type === 'text.delta') return [{ type: 'delta', boardId: B, messageId: 'r:' + e.itemId, text: e.text }]
  if (e.type === 'text.done') return [{ type: 'message', boardId: B, message: { id: 'r:' + e.itemId, sessionId: 's1', seq: 1, role: 'assistant', runId: null, createdAt: 1, text: e.text, streaming: false, selection: [] } }]
  return []
}

async function stream(batched: boolean, tokenMs: number) {
  vi.useFakeTimers()
  const received: HostMessage[] = []
  const batch = batchDeltas((m) => received.push(m))
  const post = batched ? batch.send : (m: HostMessage) => received.push(m)
  SCENARIOS['stream-' + TOKENS] = { steps: [{ say: SAY }], delayMs: tokenMs }
  const session = await fakeFactory('stream-' + TOKENS).open(
    { sessionId: 's1', provider: 'claude', executable: 'fake', env: {}, cwd: '/tmp', resume: null, model: null, permissionMode: 'ask', instructions: '', mcp: { name: 'x', url: 'http://x', headers: {} } },
    { event: (e) => post(event('s1', e)), approve: () => Promise.resolve('allow') },
  )
  const turn = session.turn({ text: 'hi', handoff: null })
  await vi.advanceTimersByTimeAsync(TOKENS * tokenMs + 1000)
  await turn
  let state = idle()
  let reducerUpdates = 0
  let pageSends = 0
  let streamed = ''
  for (const m of received) for (const e of toPage(m)) {
    pageSends++
    const next = applyEvent(state, e)
    if (next !== state) reducerUpdates++
    state = next
    if (e.type === 'delta') streamed += e.text
  }
  return { received, pageSends, reducerUpdates, streamed, final: allMessages(state).map((m) => m.text), types: received.map((m) => (m.type === 'event' ? m.event.type : m.type)).filter((t) => t !== 'text.delta') }
}

describe('streaming 2,000 tokens through the agent host', () => {
  it.each([[2], [20]])('sends far fewer messages with the same transcript at %i ms per token', async (tokenMs) => {
    const before = await stream(false, tokenMs)
    const after = await stream(true, tokenMs)
    console.log(`tokens ${TOKENS} at ${tokenMs} ms: host to main messages ${before.received.length} -> ${after.received.length}, page sends ${before.pageSends} -> ${after.pageSends}, reducer updates ${before.reducerUpdates} -> ${after.reducerUpdates}`)
    expect(before.pageSends).toBe(TOKENS + 1)
    expect(after.streamed).toBe(before.streamed)
    expect(after.final).toEqual(before.final)
    expect(after.final).toEqual([SAY])
    expect(after.types).toEqual(before.types)
    expect(after.reducerUpdates).toBe(after.pageSends)
    if (tokenMs === 2) expect(after.pageSends).toBeLessThan(TOKENS / 4)
    expect(after.pageSends).toBeLessThanOrEqual(before.pageSends)
  })
})

describe('batchDeltas', () => {
  const run = (fn: (send: (m: HostMessage) => void) => void) => {
    vi.useFakeTimers()
    const out: HostMessage[] = []
    const b = batchDeltas((m) => out.push(m))
    fn(b.send)
    return { out, advance: (ms: number) => vi.advanceTimersByTime(ms) }
  }

  it('joins consecutive deltas of one message and sends them once a frame', () => {
    const { out, advance } = run((send) => { send(delta('a', 'Hel')); send(delta('a', 'lo ')); send(delta('a', 'there')) })
    expect(out).toEqual([])
    advance(15)
    expect(out).toEqual([])
    advance(1)
    expect(out).toEqual([delta('a', 'Hello there')])
  })

  it('does not join across items, parent calls or sessions, and keeps their order', () => {
    const { out, advance } = run((send) => {
      send(delta('a', '1')); send(delta('a', '2'))
      send(delta('b', '3'))
      send(delta('b', '4', 'task1'))
      send(delta('b', '5', 'task1', 's2'))
      send(delta('a', '6'))
    })
    advance(16)
    expect(out).toEqual([delta('a', '12'), delta('b', '3'), delta('b', '4', 'task1'), delta('b', '5', 'task1', 's2'), delta('a', '6')])
  })

  it('sends the held text before any other message, at once', () => {
    const tool = event('s1', { type: 'tool.started', callId: 'c', name: 'Read', input: {}, parentCallId: null })
    const finished = event('s1', { type: 'turn.finished', status: 'completed', usage: null, model: null, error: null, providerRef: null })
    const reply: HostMessage = { type: 'reply', reqId: 1, ok: false, error: 'boom' }
    const approval: HostMessage = { type: 'approval', reqId: 2, sessionId: 's1', request: { approvalId: 'x', callId: null, parentCallId: null, tool: 'Bash', title: 't', detail: 'd', input: {} } }
    const { out } = run((send) => {
      send(delta('a', 'x')); send(tool)
      send(delta('a', 'y')); send(approval)
      send(delta('a', 'z')); send(reply)
      send(delta('a', 'w')); send(finished)
    })
    expect(out).toEqual([delta('a', 'x'), tool, delta('a', 'y'), approval, delta('a', 'z'), reply, delta('a', 'w'), finished])
  })

  it('does not fire the timer again after an early flush', () => {
    const { out, advance } = run((send) => { send(delta('a', 'x')); send({ type: 'log', level: 'info', message: 'm' }); send(delta('a', 'y')) })
    advance(100)
    expect(out.map((m) => m.type)).toEqual(['event', 'log', 'event'])
  })
})

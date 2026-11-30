import { describe, expect, it } from 'vitest'
import type { ChatMessage, ChatRun, ChatSnapshot, ProviderUsage } from '../src/bridge/types'
import { applyEvent, emptyChat, type ChatState } from '../src/renderer/agent/chat'
import { agentRows, contextWindow, isFolded, placeHover, railPath, shortDuration, STATUS_WORDS, THREAD_OLD_MS, threadGroups, usageRows } from '../src/renderer/agent/card'
import { clampCardHeight, LIST_MIN } from '../src/renderer/agent/resize'
import { windowMeter } from '../src/renderer/ui/planUsage'

const B = 'board-1'
const snap = (over: Partial<ChatSnapshot> = {}): ChatSnapshot => ({ boardId: B, cards: [], session: null, messages: [], runs: [], toolCalls: [], links: [], approvals: [], usage: null, ...over })
const loaded = (over: Partial<ChatSnapshot> = {}): ChatState => ({ ...emptyChat(B), snapshot: snap(over) })
const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: 'm', sessionId: 's', seq: 1, role: 'assistant', runId: 'turn', createdAt: 1, text: '', streaming: false, selection: [], ...over })
const run = (over: Partial<ChatRun>): ChatRun => ({
  id: 'turn', sessionId: 's', parentRunId: null, ordinal: 1, kind: 'turn', title: 'What does this do?', status: 'completed', providerRef: null, baseRev: 0, endRev: null,
  createdAt: 1000, startedAt: 1000, endedAt: 80_000, model: null, usage: null, error: null, worktreeId: null, baseSha: null, endSha: null, cardId: null, ...over,
})
const session = { id: 's', boardId: B, provider: 'claude' as const, model: 'claude-sonnet-5-5', permissionMode: 'ask' as const, status: 'idle' as const, nativeRef: null, error: null, createdAt: 0, updatedAt: 0 }

const s = loaded({
  session,
  runs: [
    run({}),
    run({ id: 'sub', kind: 'subagent', parentRunId: 'turn', ordinal: 2, title: '  Check   the retry policy ', startedAt: 2000, endedAt: 21_000 }),
    run({ id: 'turn2', ordinal: 3, title: '', status: 'running', startedAt: 90_000, createdAt: 90_000, endedAt: null, model: 'claude-opus-5-5[1m]' }),
    run({ id: 'fail', kind: 'subagent', parentRunId: 'turn2', ordinal: 4, title: 'Trace it', status: 'failed', startedAt: 91_000, endedAt: 95_000 }),
    run({ id: 'stop', kind: 'subagent', parentRunId: 'turn2', ordinal: 5, title: 'Queued', status: 'queued', startedAt: null, createdAt: 92_000, endedAt: null }),
  ],
  messages: [
    msg({ id: 'a1', text: 'First.' }),
    msg({ id: 'a2', createdAt: 70_000, seq: 2, text: 'The consumer retries\n three times.' }),
    msg({ id: 's1', runId: 'sub', createdAt: 20_000, text: 'Three retries.' }),
    msg({ id: 'e', role: 'system', createdAt: 79_000, seq: 3, text: 'Error' }),
    msg({ id: 'u', role: 'user', runId: null, text: 'Hi' }),
  ],
})

describe('agentRows', () => {
  it("offer Stop only for a turn working on this device, never for another device's", () => {
    const mine = agentRows(loaded({ session, runs: [run({ status: 'running', endedAt: null })] }), 100_000)[0]
    const theirs = agentRows(loaded({ session, runs: [run({ status: 'running', endedAt: null, remote: true })] }), 100_000)[0]
    expect([mine.status, mine.stop]).toEqual(['working', true])
    expect([theirs.status, theirs.stop]).toEqual(['working', false])
    expect(agentRows(s, 100_000).find((r) => r.id === 'turn')!.stop).toBe(false)
  })
  const rows = agentRows(s, 100_000)
  it('lists every turn and subagent, newest first', () => {
    expect(rows.map((r) => r.id)).toEqual(['stop', 'fail', 'turn2', 'sub', 'turn'])
  })
  it('gives each row a title, a status, a duration, a model and the last output', () => {
    expect(rows.find((r) => r.id === 'turn')).toEqual({ id: 'turn', kind: 'turn', title: 'What does this do?', status: 'completed', ms: 79_000, model: 'claude-sonnet-5-5', name: null, preview: 'The consumer retries three times.', hidden: false, stop: false })
    expect(rows.find((r) => r.id === 'sub')).toEqual({ id: 'sub', kind: 'subagent', title: 'Check the retry policy', status: 'completed', ms: 19_000, model: null, name: null, preview: 'Three retries.', hidden: false, stop: false })
  })
  it('a running turn works to now; a queued one has no time yet; no title reads Turn', () => {
    expect(rows.find((r) => r.id === 'turn2')).toMatchObject({ title: 'Turn', status: 'working', ms: 10_000, model: 'claude-opus-5-5[1m]', preview: null })
    expect(rows.find((r) => r.id === 'stop')).toMatchObject({ status: 'working', ms: null })
    expect(rows.find((r) => r.id === 'fail')).toMatchObject({ status: 'failed', ms: 4000 })
  })
  it('an interrupted run is Stopped', () => {
    expect(agentRows(loaded({ runs: [run({ status: 'interrupted' })] }), 0)[0].status).toBe('stopped')
    expect(STATUS_WORDS).toEqual({ working: 'Working', completed: 'Completed', failed: 'Failed', stopped: 'Stopped' })
  })
  it('the preview follows the text still streaming', () => {
    const x = applyEvent(s, { type: 'delta', boardId: B, messageId: 'turn2:msg_1', text: 'Writing now' }, 99_000)
    expect(agentRows(x, 100_000).find((r) => r.id === 'turn2')?.preview).toBe('Writing now')
  })
  it('is empty before the snapshot', () => expect(agentRows(emptyChat(B), 0)).toEqual([]))
  it("gives a card's first turn the thread's name once it has one; its title stays the question, and later turns have none", () => {
    const c = { id: 'c1', boardId: B, anchor: [], at: null, size: null, scale: 1, createdAt: 0, dismissed: false, name: 'Loss functions' }
    const x = loaded({ ...s.snapshot!, cards: [c], runs: s.snapshot!.runs.map((r) => (r.id === 'turn' || r.id === 'turn2' ? { ...r, cardId: 'c1' } : r)) })
    const rows = agentRows(x, 100_000)
    expect(rows.find((r) => r.id === 'turn')).toMatchObject({ name: 'Loss functions', title: 'What does this do?' })
    expect(rows.find((r) => r.id === 'turn2')?.name).toBeNull()
    expect(agentRows(loaded({ ...x.snapshot!, cards: [{ ...c, name: null }] }), 100_000).find((r) => r.id === 'turn')?.name).toBeNull()
  })
  it('marks the rows of a turn whose answer card is hidden, and its subagents', () => {
    const card = (id: string, dismissed: boolean) => ({ id, boardId: B, anchor: [], at: null, size: null, scale: 1, createdAt: 0, dismissed, name: null })
    const x = loaded({ ...s.snapshot!, cards: [card('c1', true), card('c2', false)], runs: s.snapshot!.runs.map((r) => (r.id === 'turn' ? { ...r, cardId: 'c1' } : r.id === 'turn2' ? { ...r, cardId: 'c2' } : r)) })
    expect(agentRows(x, 100_000).map((r) => [r.id, r.hidden])).toEqual([['stop', false], ['fail', false], ['turn2', false], ['sub', true], ['turn', true]])
  })
})

describe('usageRows', () => {
  const usage: ProviderUsage = { fiveHour: { usedPercent: 76.4, resetsAt: null }, sevenDay: { usedPercent: 52, resetsAt: null }, checkedAt: 0, error: null }
  const tokens = { inputTokens: 3000, outputTokens: 900, cacheReadTokens: 150_000, cacheWriteTokens: 0, costUsd: null, durationMs: null }
  it('shows the plan windows as what is left, and, and hides what is missing', () => {
    expect(usageRows(usage, loaded())).toEqual([
      { id: 'session', label: 'Session left', percent: 24, text: '24%', level: undefined, title: '5-hour window: 24% left' },
      { id: 'weekly', label: 'Weekly left', percent: 48, text: '48%', level: undefined, title: '7-day window: 48% left' },
    ])
    expect(usageRows({ ...usage, fiveHour: null }, loaded()).map((r) => r.id)).toEqual(['weekly'])
    expect(usageRows(null, loaded())).toEqual([])
  })
  it("shows the latest turn's context only when the model's window is known", () => {
    const withWindow = loaded({ runs: [run({ usage: { ...tokens, inputTokens: 1 }, endedAt: 5 }), run({ id: 't2', model: 'claude-opus-5-5[1m]', usage: tokens, endedAt: 9 })] })
    expect(usageRows(null, withWindow)).toEqual([{ id: 'context', label: 'Context', percent: 15, text: '153k / 1M', level: undefined, title: 'Context: 153k / 1M used' }])
    expect(usageRows(null, loaded({ runs: [run({ model: 'claude-sonnet-5-5', usage: tokens })] }))).toEqual([])
    expect(usageRows(null, loaded({ session: { ...session, model: 'x[1m]' }, runs: [run({ usage: tokens })] }))[0].id).toBe('context')
  })
  it('clamps percentages', () => {
    expect(usageRows({ ...usage, fiveHour: { usedPercent: 140, resetsAt: null }, sevenDay: { usedPercent: -3, resetsAt: null } }, loaded()).map((r) => r.percent)).toEqual([0, 100])
  })
  it('shows the same number, level and hover as Settings → Providers for the same reading', () => {
    const resetsAt = Date.UTC(2026, 10, 28, 22, 4)
    for (const used of [0, 3.4, 52, 76.4, 79.6, 80, 94.6, 95, 99.5, 100, 140, -3]) {
      const reading: ProviderUsage = { fiveHour: { usedPercent: used, resetsAt }, sevenDay: { usedPercent: 100 - used, resetsAt: null }, checkedAt: 0, error: null }
      const rows = usageRows(reading, loaded())
      // the Providers tab formats each window through windowMeter(label, window) and shows its text, level and title
      const providers = [windowMeter('5-hour window', reading.fiveHour!), windowMeter('7-day window', reading.sevenDay!)]
      expect(rows.map((r) => ({ text: r.text, level: r.level, title: r.title, percent: r.percent }))).toEqual(providers.map((m) => ({ text: m.text, level: m.level, title: m.title, percent: m.left })))
    }
  })
  it('levels a window by what is left: 20% or less is low, 5% or less is empty', () => {
    const level = (used: number) => windowMeter('w', { usedPercent: used, resetsAt: null }).level
    expect([level(70), level(80), level(94), level(95), level(100)]).toEqual([undefined, 'low', 'low', 'empty', 'empty'])
  })
  it('knows a window only from the model id', () => {
    expect([contextWindow('claude-opus-5-5[1m]'), contextWindow('claude-opus-5-5'), contextWindow(null)]).toEqual([1_000_000, null, null])
  })
})

describe('words and places', () => {
  it('formats a short duration', () => {
    expect([0, 19_900, 60_000, 245_000, 3_700_000].map(shortDuration)).toEqual(['0s', '19s', '1m', '4m', '1h'])
    expect([86_399_000, 86_400_000, 3 * 86_400_000 + 5_000].map(shortDuration)).toEqual(['23h', '1d', '3d'])
  })
  it('draws the rail straight beside each stretch and 45° where the depth changes', () => {
    expect(railPath([{ x: 20, top: 0, bot: 32 }, { x: 20, top: 34, bot: 66 }], 6)).toBe('M20 0 L20 32 L20 34 L20 66')
    expect(railPath([{ x: 20, top: 0, bot: 32 }, { x: 32, top: 32, bot: 88 }, { x: 20, top: 90, bot: 122 }], 6))
      .toBe('M20 0 L20 26 L32 38 L32 82 L20 96 L20 122')
    // a reply group folding to almost nothing: its side of the jog takes no more than half of it
    expect(railPath([{ x: 20, top: 0, bot: 32 }, { x: 21, top: 32, bot: 34 }], 6)).toBe('M20 0 L20 26 L21 33 L21 34')
  })
  it('puts the hover card left of its row, clamped into the window', () => {
    const view = { w: 1440, h: 900 }, size = { w: 280, h: 120 }
    expect(placeHover({ x: 1150, y: 300, w: 260, h: 32 }, size, view)).toEqual({ x: 862, y: 300 })
    expect(placeHover({ x: 1150, y: 850, w: 260, h: 32 }, size, view).y).toBe(900 - 8 - 120)
    expect(placeHover({ x: 100, y: 300, w: 260, h: 32 }, size, view)).toEqual({ x: 368, y: 300 })
    expect(placeHover({ x: 100, y: 300, w: 1300, h: 32 }, size, view).x).toBe(1440 - 8 - 280)
  })
})

describe('threadGroups', () => {
  const x = loaded({ ...s.snapshot!, runs: [
    ...s.snapshot!.runs.map((r) => (r.id === 'turn' ? { ...r, cardId: 'c1' } : r.id === 'turn2' ? { ...r, cardId: 'c2' } : r)),
    run({ id: 'reply', ordinal: 6, title: 'And the DLQ?', cardId: 'c1', createdAt: 96_000, startedAt: 96_000, endedAt: 99_000 }),
    run({ id: 'old', ordinal: 0, title: 'Before cards', createdAt: 10, startedAt: 10, endedAt: 20 }),
  ] })
  const g = threadGroups(x, 100_000)
  it('makes a thread of each card\'s first ask, its replies under it oldest first, the latest asked first, and leaves subagents out', () => {
    expect(g.map((t) => [t.main.id, t.replies.map((r) => r.id)])).toEqual([['turn', ['reply']], ['turn2', []], ['old', []]])
  })
  it('is empty before the snapshot', () => expect(threadGroups(emptyChat(B), 0)).toEqual([]))
})

describe('isFolded', () => {
  const t = (replies: number, latest: number) => ({ main: { id: 'm' } as never, replies: Array.from({ length: replies }, () => ({}) as never), latest })
  const now = 10 * 24 * 3600_000
  it('never folds a thread without replies', () => expect(isFolded(t(0, 0), now, { m: true })).toBe(false))
  it('starts open with up to 3 recent replies, folded with more', () => {
    expect(isFolded(t(3, now - 60_000), now, {})).toBe(false)
    expect(isFolded(t(4, now - 60_000), now, {})).toBe(true)
  })
  it('starts folded when nobody touched it for a day', () => {
    expect(isFolded(t(1, now - THREAD_OLD_MS + 1), now, {})).toBe(false)
    expect(isFolded(t(1, now - THREAD_OLD_MS - 1), now, {})).toBe(true)
  })
  it("keeps the person's own choice over the default", () => {
    expect(isFolded(t(9, now), now, { m: false })).toBe(false)
    expect(isFolded(t(1, now), now, { m: true })).toBe(true)
  })
  it('gives each thread when it was last asked or replied to', () => {
    const x = loaded({ runs: [run({ id: 'a', cardId: 'c', ordinal: 1, startedAt: 10 }), run({ id: 'b', cardId: 'c', ordinal: 2, startedAt: 50 })] })
    expect(threadGroups(x, 100)[0].latest).toBe(50)
  })
})


describe('clampCardHeight', () => {
  it('keeps a height between the old card (its chrome plus the 232px list) and the cap', () => {
    expect(clampCardHeight(500, 150, 630)).toBe(500)
    expect(clampCardHeight(100, 150, 630)).toBe(150 + LIST_MIN)
    expect(clampCardHeight(900, 150, 630)).toBe(630)
  })
  it('gives way to the cap in a window too short for the old height', () => expect(clampCardHeight(300, 150, 300)).toBe(300))
  it('rounds to whole pixels, and End (Infinity) is the cap', () => {
    expect(clampCardHeight(400.6, 150, 630)).toBe(401)
    expect(clampCardHeight(Infinity, 150, 630)).toBe(630)
  })
})

import { describe, expect, it } from 'vitest'
import type { ChatEvent, ChatMessage, ChatRun, ChatSnapshot, ChatToolCall } from '../src/bridge/types'
import { allMessages, applyEvent, compactNumber, emptyChat, formatDuration, lastExchange, liveTurn, logOf, runDuration, subagents, toolTitle, type ChatState } from '../src/renderer/agent/chat'
import { chipLabel, foldChips, placePopover } from '../src/renderer/agent/ask'

const B = 'board-1'
const snap = (over: Partial<ChatSnapshot> = {}): ChatSnapshot => ({ boardId: B, session: null, messages: [], runs: [], toolCalls: [], links: [], approvals: [], usage: null, ...over })
const loaded = (over: Partial<ChatSnapshot> = {}): ChatState => ({ ...emptyChat(B), snapshot: snap(over) })
const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: 'm', sessionId: 's', seq: 1, role: 'user', runId: null, createdAt: 1, text: '', streaming: false, selection: [], ...over })
const run = (over: Partial<ChatRun>): ChatRun => ({
  id: 'r', sessionId: 's', parentRunId: null, ordinal: 1, kind: 'turn', title: 't', status: 'running', providerRef: null, baseRev: 0, endRev: null,
  createdAt: 1, startedAt: 1, endedAt: null, model: null, usage: null, error: null, worktreeId: null, baseSha: null, endSha: null, ...over,
})
const tool = (over: Partial<ChatToolCall>): ChatToolCall => ({ id: 't', runId: 'r', messageId: null, name: 'mcp__friday-board__board_read', label: 'board.read', summary: 'read the board', board: true, status: 'running', input: {}, output: null, sceneRev: null, startedAt: 2, endedAt: null, ...over })
const fold = (s: ChatState, events: ChatEvent[]) => events.reduce((x, e) => applyEvent(x, e, 100), s)

describe('applyEvent', () => {
  it('ignores events for another board and before the snapshot', () => {
    const s = loaded()
    expect(applyEvent(s, { type: 'message', boardId: 'other', message: msg({}) })).toBe(s)
    const empty = emptyChat(B)
    expect(applyEvent(empty, { type: 'message', boardId: B, message: msg({}) })).toBe(empty)
  })

  it('upserts messages, runs and tool calls by id', () => {
    const s = fold(loaded(), [
      { type: 'message', boardId: B, message: msg({ id: 'a', text: 'one' }) },
      { type: 'message', boardId: B, message: msg({ id: 'a', text: 'two' }) },
      { type: 'run', boardId: B, run: run({ id: 'r1' }), usage: null },
      { type: 'run', boardId: B, run: run({ id: 'r1', status: 'completed', endedAt: 9 }), usage: null },
      { type: 'tool', boardId: B, toolCall: tool({ id: 't1' }) },
      { type: 'tool', boardId: B, toolCall: tool({ id: 't1', status: 'completed' }) },
    ])
    expect(s.snapshot!.messages.map((m) => m.text)).toEqual(['two'])
    expect(s.snapshot!.runs.map((r) => r.status)).toEqual(['completed'])
    expect(s.snapshot!.toolCalls.map((t) => t.status)).toEqual(['completed'])
  })

  it('appends deltas into a provisional message until the stored one arrives', () => {
    let s = fold(loaded(), [
      { type: 'delta', boardId: B, messageId: 'run-1:msg_3', text: 'Hello ' },
      { type: 'delta', boardId: B, messageId: 'run-1:msg_3', text: 'there ' },
    ])
    const live = allMessages(s)
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject({ id: 'run-1:msg_3', text: 'Hello there ', streaming: true, runId: 'run-1', role: 'assistant', createdAt: 100 })
    s = applyEvent(s, { type: 'message', boardId: B, message: msg({ id: 'run-1:msg_3', role: 'assistant', runId: 'run-1', text: 'Hello there' }) })
    expect(allMessages(s)).toEqual([expect.objectContaining({ text: 'Hello there', streaming: false })])
    expect(s.streamed).toEqual({})
  })

  it('a delta after the message is done changes nothing', () => {
    const s = loaded({ messages: [msg({ id: 'x', text: 'done' })] })
    expect(applyEvent(s, { type: 'delta', boardId: B, messageId: 'x', text: 'more' })).toBe(s)
  })

  it('adds a finished turn\'s usage once', () => {
    const u = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.01, durationMs: 100 }
    const s = fold(loaded({ usage: u }), [
      { type: 'run', boardId: B, run: run({ id: 'r1' }), usage: null },
      { type: 'run', boardId: B, run: run({ id: 'r1', usage: u }), usage: u },
      { type: 'run', boardId: B, run: run({ id: 'r1', status: 'completed', usage: u }), usage: u },
      { type: 'run', boardId: B, run: run({ id: 'r1', status: 'completed', usage: u }), usage: u },
    ])
    expect(s.snapshot!.usage).toMatchObject({ inputTokens: 20, outputTokens: 10, costUsd: 0.02 })
  })

  it('keeps links unique and drops resolved approvals', () => {
    const link = { id: 'l', boardId: B, fromKind: 'message', fromId: 'm', toKind: 'element', toId: 'e', role: 'selection', anchor: null, createdAt: 1 } as const
    const approval = { id: 'a', boardId: B, sessionId: 's', runId: null, toolCallId: null, tool: 'Bash', title: 'Run', detail: 'ls', input: {}, createdAt: 1 }
    const s = fold(loaded(), [
      { type: 'link', boardId: B, link }, { type: 'link', boardId: B, link },
      { type: 'approval', boardId: B, approval }, { type: 'approval.resolved', boardId: B, approvalId: 'a', decision: 'allow' },
    ])
    expect(s.snapshot!.links).toHaveLength(1)
    expect(s.snapshot!.approvals).toHaveLength(0)
  })
})

describe('subagents and logs', () => {
  const s = loaded({
    runs: [run({ id: 'turn', createdAt: 1 }), run({ id: 'sub2', kind: 'subagent', parentRunId: 'turn', startedAt: 30, ordinal: 3 }), run({ id: 'sub1', kind: 'subagent', parentRunId: 'turn', startedAt: 20, ordinal: 2, status: 'completed', endedAt: 25 })],
    messages: [msg({ id: 'u', createdAt: 10, selection: ['e1'] }), msg({ id: 'a', role: 'assistant', runId: 'turn', createdAt: 40, seq: 3 }), msg({ id: 's1', role: 'assistant', runId: 'sub1', createdAt: 22, seq: 2 })],
    toolCalls: [tool({ id: 'task', name: 'Task', label: 'Subagent', runId: 'turn', startedAt: 19 }), tool({ id: 'read', runId: 'turn', startedAt: 15 }), tool({ id: 'subread', runId: 'sub1', startedAt: 21 })],
  })

  it('lists subagents oldest first', () => {
    expect(subagents(s).map((r) => r.id)).toEqual(['sub1', 'sub2'])
  })

  it('the main log shows each subagent as one row and hides its messages, tool calls and the Task row', () => {
    expect(logOf(s, null).map((i) => i.kind + ':' + (i.kind === 'message' ? i.message.id : i.kind === 'tool' ? i.tool.id : i.run.id)))
      .toEqual(['message:u', 'tool:read', 'subagent:sub1', 'subagent:sub2', 'message:a'])
  })

  it("a subagent's log is its own messages and tool calls", () => {
    expect(logOf(s, 'sub1').map((i) => (i.kind === 'message' ? i.message.id : i.kind === 'tool' ? i.tool.id : i.run.id))).toEqual(['subread', 's1'])
    expect(logOf(s, 'sub2')).toEqual([])
  })

  it('in the same millisecond, text comes before the subagent it started', () => {
    const t = loaded({ runs: [run({ id: 'turn' }), run({ id: 'sub', kind: 'subagent', startedAt: 50 })], messages: [msg({ id: 'say', role: 'assistant', runId: 'turn', createdAt: 50, seq: 9 })] })
    expect(logOf(t, null).map((i) => i.kind)).toEqual(['message', 'subagent'])
  })

  it('the latest exchange: the last question, its tool calls in words once each, its subagents and its replies', () => {
    expect(lastExchange(loaded())).toBeNull()
    const x = fold(s, [
      { type: 'tool', boardId: B, toolCall: tool({ id: 'read2', runId: 'turn', startedAt: 41, status: 'completed' }) },
      { type: 'tool', boardId: B, toolCall: tool({ id: 'patch', runId: 'turn', startedAt: 42, label: 'board.apply_patch', status: 'completed' }) },
    ])
    const ex = lastExchange(x)!
    expect(ex.user.id).toBe('u')
    expect(ex.activity).toEqual(['Reading the board', 'Read the board', 'Edited the board'])
    expect(ex.subagents).toBe(2)
    expect(ex.replies.map((m) => m.id)).toEqual(['a'])
    const next = applyEvent(x, { type: 'message', boardId: B, message: msg({ id: 'u2', createdAt: 60, seq: 4 }) })
    expect(lastExchange(next)).toMatchObject({ user: { id: 'u2' }, activity: [], subagents: 0, replies: [] })
  })

  it('finds the live turn', () => {
    expect(liveTurn(s)?.id).toBe('turn')
    expect(liveTurn(loaded())).toBeNull()
  })
})

describe('durations and words', () => {
  it('measures a run from start to end, or to now while it runs', () => {
    expect(runDuration({ status: 'completed', createdAt: 0, startedAt: 1000, endedAt: 26_000 }, 99_000)).toBe(25_000)
    expect(runDuration({ status: 'running', createdAt: 0, startedAt: 1000, endedAt: null }, 4000)).toBe(3000)
    expect(runDuration({ status: 'queued', createdAt: 0, startedAt: null, endedAt: null }, 4000)).toBeNull()
  })
  it('formats durations', () => {
    expect([0, 999, 42_000, 65_000, 3_725_000].map(formatDuration)).toEqual(['0s', '0s', '42s', '1m 05s', '1h 02m'])
  })
  it('names board tools in words, by status', () => {
    expect(toolTitle({ label: 'board.read', status: 'running' })).toBe('Reading the board')
    expect(toolTitle({ label: 'board.apply_patch', status: 'completed' })).toBe('Edited the board')
    expect(toolTitle({ label: 'Run a command', status: 'completed' })).toBe('Run a command')
  })
  it('compacts token counts', () => {
    expect([12, 1200, 18_400, 1_284_000, 18_400_000].map(compactNumber)).toEqual(['12', '1.2k', '18k', '1.3M', '18M'])
  })
})

describe('placePopover', () => {
  const area = { x: 0, y: 0, w: 1000, h: 800 }
  const size = { w: 400, h: 160 }
  it('goes below the anchor, centred', () => {
    expect(placePopover({ x: 300, y: 100, w: 200, h: 100 }, size, area)).toEqual({ x: 200, y: 212, side: 'below' })
  })
  it('flips above when below has no room', () => {
    expect(placePopover({ x: 300, y: 600, w: 200, h: 100 }, size, area)).toEqual({ x: 200, y: 428, side: 'above' })
  })
  it('clamps into the area', () => {
    expect(placePopover({ x: 900, y: 100, w: 200, h: 100 }, size, area).x).toBe(1000 - 12 - 400)
    expect(placePopover({ x: -300, y: 100, w: 100, h: 100 }, size, area).x).toBe(12)
  })
  it('with neither side free, stays below and clamps', () => {
    const p = placePopover({ x: 300, y: 0, w: 200, h: 790 }, size, area)
    expect(p.y).toBe(800 - 12 - 160)
  })
  it('keeps the side it took while that side still fits', () => {
    expect(placePopover({ x: 300, y: 300, w: 200, h: 100 }, size, area, 12, 12, 'above')).toMatchObject({ y: 300 - 12 - 160, side: 'above' })
    expect(placePopover({ x: 300, y: 100, w: 200, h: 100 }, size, area, 12, 12, 'above')).toMatchObject({ side: 'below' })
  })
  it('centres without an anchor', () => {
    expect(placePopover(null, size, area)).toEqual({ x: 300, y: 800 / 3 - 80, side: 'center' })
  })
})

describe('chips', () => {
  it('use the label, a text element\'s text, or the type', () => {
    expect(chipLabel({ type: 'rectangle' }, '  Queue\n consumer ')).toBe('Queue consumer')
    expect(chipLabel({ type: 'text', text: 'Note' })).toBe('Note')
    expect(chipLabel({ type: 'freedraw' })).toBe('Drawing')
    expect(chipLabel({ type: 'ellipse' }, '')).toBe('Ellipse')
  })
  it('fold past the limit into +N', () => {
    expect(foldChips([1, 2, 3], 3)).toEqual({ shown: [1, 2, 3], more: 0 })
    expect(foldChips([1, 2, 3, 4, 5], 3)).toEqual({ shown: [1, 2], more: 3 })
  })
})

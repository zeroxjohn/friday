import { describe, expect, it } from 'vitest'
import type { ChatMessage, ChatRun, ChatSnapshot, ChatToolCall } from '../src/bridge/types'
import { applyEvent, emptyChat, type ChatState } from '../src/renderer/agent/chat'
import { formatStepTime, stepsOf, turnLine, turnsOf } from '../src/renderer/agent/steps'

const B = 'board-1'
const snap = (over: Partial<ChatSnapshot> = {}): ChatSnapshot => ({ boardId: B, session: null, messages: [], runs: [], toolCalls: [], links: [], approvals: [], usage: null, ...over })
const loaded = (over: Partial<ChatSnapshot> = {}): ChatState => ({ ...emptyChat(B), snapshot: snap(over) })
const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: 'm', sessionId: 's', seq: 1, role: 'assistant', runId: 'turn', createdAt: 1, text: '', streaming: false, selection: [], ...over })
const run = (over: Partial<ChatRun>): ChatRun => ({
  id: 'turn', sessionId: 's', parentRunId: null, ordinal: 1, kind: 'turn', title: 'What does this do?', status: 'running', providerRef: null, baseRev: 0, endRev: null,
  createdAt: 1, startedAt: 1, endedAt: null, model: null, usage: null, error: null, worktreeId: null, baseSha: null, endSha: null, ...over,
})
const tool = (over: Partial<ChatToolCall>): ChatToolCall => ({ id: 't', runId: 'turn', messageId: null, name: 'mcp__friday-board__board_read', label: 'board.read', summary: 'read the board', board: true, status: 'completed', input: {}, output: null, sceneRev: null, startedAt: 2, endedAt: 402, ...over })

// a turn that read the board, started two subagents (one still running, with a read of its own), and edited the board
const s = loaded({
  runs: [
    run({}),
    run({ id: 'sub1', kind: 'subagent', parentRunId: 'turn', ordinal: 2, title: 'Check the retry policy', status: 'completed', startedAt: 10, endedAt: 12_010 }),
    run({ id: 'sub2', kind: 'subagent', parentRunId: 'turn', ordinal: 3, title: '  ', startedAt: 10 }),
  ],
  toolCalls: [
    tool({ id: 'read' }),
    tool({ id: 'task1', name: 'Task', label: 'Task', startedAt: 9 }),
    tool({ id: 'subread', runId: 'sub2', startedAt: 11, status: 'running', endedAt: null }),
    tool({ id: 'patch', label: 'board.apply_patch', startedAt: 30, status: 'failed', endedAt: 31 }),
  ],
  messages: [
    msg({ id: 'a1', createdAt: 5, text: 'I will check two things.' }),
    msg({ id: 's1', runId: 'sub1', createdAt: 11, text: 'Three retries.' }),
    msg({ id: 'a2', createdAt: 40, seq: 2, text: 'It retries three times.' }),
  ],
})

describe('stepsOf', () => {
  it("lists a turn's tool calls and subagents in words, in order, without the Task call", () => {
    expect(stepsOf(s, 'turn')).toEqual([
      { id: 'read', label: 'Read the board', status: 'done', ms: 400 },
      { id: 'sub1', runId: 'sub1', label: 'Started subagent “Check the retry policy”', status: 'done', ms: 12_000, detail: [] },
      { id: 'sub2', runId: 'sub2', label: 'Started subagent “Subagent”', status: 'running', ms: null, detail: ['Reading the board'] },
      { id: 'patch', label: 'Edited the board', status: 'error', ms: 1 },
    ])
  })
  it("lists a subagent's own steps", () => {
    expect(stepsOf(s, 'sub2').map((x) => x.label)).toEqual(['Reading the board'])
    expect(stepsOf(s, 'nope')).toEqual([])
    expect(stepsOf(emptyChat(B), 'turn')).toEqual([])
  })
  it('maps statuses: queued is pending, interrupted and denied are errors', () => {
    const x = loaded({
      runs: [run({}), run({ id: 'q', kind: 'subagent', parentRunId: 'turn', status: 'queued', startedAt: null, createdAt: 3 }), run({ id: 'i', kind: 'subagent', parentRunId: 'turn', status: 'interrupted', startedAt: 4, endedAt: 9 })],
      toolCalls: [tool({ id: 'd', status: 'denied', startedAt: 5 })],
    })
    expect(stepsOf(x, 'turn').map((t) => t.id + ':' + t.status)).toEqual(['q:pending', 'i:error', 'd:error'])
  })
  it('stays live: a tool event updates its step', () => {
    const next = applyEvent(s, { type: 'tool', boardId: B, toolCall: tool({ id: 'subread', runId: 'sub2', startedAt: 11, status: 'completed', endedAt: 20 }) })
    expect(stepsOf(next, 'turn')[2].detail).toEqual(['Read the board'])
  })
})

describe('turnsOf', () => {
  it('lists turns newest first, each with its steps, its last answer and its error', () => {
    const x = loaded({
      ...s.snapshot!,
      runs: [...s.snapshot!.runs, run({ id: 'turn2', ordinal: 9, startedAt: 100, createdAt: 100, title: 'And then?' })],
      messages: [...s.snapshot!.messages, msg({ id: 'err', role: 'system', runId: 'turn2', createdAt: 101, text: 'Claude Code stopped.' })],
    })
    const turns = turnsOf(x)
    expect(turns.map((t) => t.run.id)).toEqual(['turn2', 'turn'])
    expect(turns[0]).toMatchObject({ steps: [], answer: null, error: { id: 'err' } })
    expect(turns[1].answer?.id).toBe('a2')
    expect(turns[1].steps).toHaveLength(4)
  })
  it('the answer is the text still streaming', () => {
    const x = applyEvent(s, { type: 'delta', boardId: B, messageId: 'turn:msg_7', text: 'Writing' }, 50)
    expect(turnsOf(x)[0].answer).toMatchObject({ id: 'turn:msg_7', text: 'Writing', streaming: true })
  })
  it('is empty before the snapshot', () => expect(turnsOf(emptyChat(B))).toEqual([]))
})

describe('turnLine', () => {
  const t = turnsOf(s)[0]
  it('while running: the running step, live', () => {
    expect(turnLine(t, 0)).toEqual({ text: 'Started subagent “Subagent”', live: true, tone: 'running' })
    expect(turnLine({ ...t, steps: [] }, 0)).toMatchObject({ text: 'Thinking', live: true })
    expect(turnLine({ ...t, steps: [], answer: msg({ streaming: true }) }, 0)).toMatchObject({ text: 'Writing the answer' })
  })
  it('done: how long it worked and how many steps, and how many failed', () => {
    const done = { ...t, run: run({ status: 'completed', startedAt: 0, endedAt: 12_400 }) }
    expect(turnLine(done, 0)).toEqual({ text: 'Worked for 12s · 4 steps, 1 failed', live: false, tone: 'error' })
    expect(turnLine({ ...done, steps: [t.steps[0]] }, 0).text).toBe('Worked for 12s · 1 step')
    expect(turnLine({ ...done, run: run({ status: 'completed', startedAt: 0, endedAt: 300 }), steps: [] }, 0).text).toBe('Done')
  })
  it('failed or stopped', () => {
    expect(turnLine({ ...t, run: run({ status: 'failed', endedAt: 5 }) }, 0)).toMatchObject({ text: 'Stopped at: Edited the board', tone: 'error' })
    expect(turnLine({ ...t, steps: [], run: run({ status: 'failed', endedAt: 5 }) }, 0).text).toBe('Failed')
    expect(turnLine({ ...t, run: run({ status: 'interrupted', endedAt: 5 }) }, 0).text).toBe('Stopped')
  })
})

it('formats step times as Kokonut does', () => {
  expect([0, 420, 9_949, 10_000, 64_600].map(formatStepTime)).toEqual(['0.0s', '0.4s', '9.9s', '10s', '65s'])
})

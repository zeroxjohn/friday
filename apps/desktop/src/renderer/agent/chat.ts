// The board's coordinator chat as the page holds it: the stored snapshot, kept current by ChatEvents. Pure, so the
// reducer, the subagent grouping and the durations are unit-tested (test/agent-chat.test.ts) without React or Electron.
import type { ChatEvent, ChatMessage, ChatRun, ChatSnapshot, ChatToolCall } from '../../bridge/types'

export interface ChatState {
  boardId: string | null
  snapshot: ChatSnapshot | null
  /** Text still arriving, by message id, and when its first piece came. The stored message replaces it when done. */
  streamed: Record<string, { text: string; at: number }>
}

export const emptyChat = (boardId: string | null = null): ChatState => ({ boardId, snapshot: null, streamed: {} })

const upsert = <T extends { id: string }>(list: T[], row: T): T[] =>
  list.some((x) => x.id === row.id) ? list.map((x) => (x.id === row.id ? row : x)) : [...list, row]

/** Apply one live change. Events for another board, or before the snapshot arrived, change nothing. */
export function applyEvent(s: ChatState, e: ChatEvent, now = Date.now()): ChatState {
  if (e.boardId !== s.boardId || !s.snapshot) return s
  const snap = s.snapshot
  switch (e.type) {
    case 'session':
      return { ...s, snapshot: { ...snap, session: e.session } }
    case 'message': {
      const streamed = { ...s.streamed }
      const pending = streamed[e.message.id]
      delete streamed[e.message.id]
      // a message main re-sends while it still streams keeps the longer text
      const message = e.message.streaming && pending && pending.text.length > e.message.text.length ? { ...e.message, text: pending.text } : e.message
      return { ...s, streamed, snapshot: { ...snap, messages: upsert(snap.messages, message) } }
    }
    case 'delta': {
      const stored = snap.messages.find((m) => m.id === e.messageId)
      if (stored && !stored.streaming) return s
      const prev = s.streamed[e.messageId]
      return { ...s, streamed: { ...s.streamed, [e.messageId]: { text: (prev?.text ?? stored?.text ?? '') + e.text, at: prev?.at ?? now } } }
    }
    case 'run': {
      const prev = snap.runs.find((r) => r.id === e.run.id)
      const finished = e.run.kind === 'turn' && !isLive(e.run) && (!prev || isLive(prev))
      const usage = finished && e.usage ? addUsage(snap.usage, e.usage) : snap.usage
      const next = { ...s, snapshot: { ...snap, runs: upsert(snap.runs, e.run), usage } }
      return isLive(e.run) ? next : endStreams(next, e.run.id)
    }
    case 'tool':
      return { ...s, snapshot: { ...snap, toolCalls: upsert(snap.toolCalls, e.toolCall) } }
    case 'link':
      return snap.links.some((l) => l.id === e.link.id) ? s : { ...s, snapshot: { ...snap, links: [...snap.links, e.link] } }
    case 'approval':
      return { ...s, snapshot: { ...snap, approvals: upsert(snap.approvals, e.approval) } }
    case 'approval.resolved':
      return { ...s, snapshot: { ...snap, approvals: snap.approvals.filter((a) => a.id !== e.approvalId) } }
    case 'card': {
      const cards = snap.cards ?? []
      return { ...s, snapshot: { ...snap, cards: upsert(cards, e.card) } }
    }
    case 'card.deleted': {
      const runs = new Set(e.runIds)
      const gone = (id: string | null) => !!id && runs.has(id)
      const messages = new Set(allMessages(s).filter((m) => gone(m.runId)).map((m) => m.id))
      const tools = new Set(snap.toolCalls.filter((t) => gone(t.runId)).map((t) => t.id))
      const linked = (kind: string, id: string) => (kind === 'run' && runs.has(id)) || (kind === 'message' && messages.has(id)) || (kind === 'tool_call' && tools.has(id))
      const streamed = Object.fromEntries(Object.entries(s.streamed).filter(([id]) => !messages.has(id)))
      return {
        ...s, streamed,
        snapshot: {
          ...snap,
          cards: (snap.cards ?? []).filter((c) => c.id !== e.cardId),
          runs: snap.runs.filter((r) => !runs.has(r.id)),
          messages: snap.messages.filter((m) => !messages.has(m.id)),
          toolCalls: snap.toolCalls.filter((t) => !tools.has(t.id)),
          links: snap.links.filter((l) => !linked(l.fromKind, l.fromId) && !linked(l.toKind, l.toId)),
        },
      }
    }
  }
}

/**
 * A run that ended streams nothing more: its messages still marked streaming become done, with the text that arrived,
 * so no caret outlives the run. Text that only ever streamed (no stored row yet) is kept as a stored message.
 */
function endStreams(s: ChatState, runId: string): ChatState {
  const snap = s.snapshot!
  const open = (m: ChatMessage) => m.runId === runId && (m.streaming || !!s.streamed[m.id])
  const known = new Set(snap.messages.map((m) => m.id))
  const orphans = allMessages(s).filter((m) => !known.has(m.id) && m.runId === runId)
  if (!snap.messages.some(open) && !orphans.length) return s
  const streamed = { ...s.streamed }
  const done = (m: ChatMessage): ChatMessage => { const text = streamed[m.id]?.text ?? m.text; delete streamed[m.id]; return { ...m, text, streaming: false } }
  const messages = [...snap.messages.map((m) => (open(m) ? done(m) : m)), ...orphans.map(done)]
  return { ...s, streamed, snapshot: { ...snap, messages } }
}

function addUsage(a: ChatSnapshot['usage'], b: NonNullable<ChatSnapshot['usage']>): ChatSnapshot['usage'] {
  if (!a) return { ...b }
  return {
    inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    costUsd: a.costUsd === null && b.costUsd === null ? null : (a.costUsd ?? 0) + (b.costUsd ?? 0),
    durationMs: a.durationMs === null && b.durationMs === null ? null : (a.durationMs ?? 0) + (b.durationMs ?? 0),
  }
}

/**
 * Every message, the stored ones and the ones still streaming. A streaming message main has not stored yet gets a
 * provisional row: its id is "<runId>:<itemId>" (service.ts messageFor), so it belongs to that run.
 */
export function allMessages(s: ChatState): ChatMessage[] {
  const snap = s.snapshot
  if (!snap) return []
  const stored = snap.messages.map((m) => (s.streamed[m.id] ? { ...m, text: s.streamed[m.id].text, streaming: true } : m))
  const known = new Set(snap.messages.map((m) => m.id))
  const pending = Object.entries(s.streamed).filter(([id]) => !known.has(id)).map(([id, p]): ChatMessage => {
    const cut = id.lastIndexOf(':')
    const runId = cut > 0 ? id.slice(0, cut) : null
    return { id, sessionId: snap.session?.id ?? '', seq: Number.MAX_SAFE_INTEGER, role: 'assistant', runId: runId && runId !== 'x' ? runId : null, createdAt: p.at, text: p.text, streaming: true, selection: [] }
  })
  return [...stored, ...pending]
}

/** The Claude Task subagents, oldest first. */
export const subagents = (s: ChatState): ChatRun[] =>
  (s.snapshot?.runs ?? []).filter((r) => r.kind === 'subagent').sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt) || a.ordinal - b.ordinal)

export const isLive = (r: Pick<ChatRun, 'status'>) => r.status === 'running' || r.status === 'queued'

/** A run's time so far: from start to end, or to now while it runs. Null before it starts. */
export function runDuration(r: Pick<ChatRun, 'startedAt' | 'endedAt' | 'status' | 'createdAt'>, now: number): number | null {
  const start = r.startedAt ?? (isLive(r) ? null : r.createdAt)
  if (start === null) return null
  const end = r.endedAt ?? (isLive(r) ? now : start)
  return Math.max(0, end - start)
}

/** "0s", "42s", "1m 05s", "1h 02m". Seconds floor, so a live clock ticks once a second. */
export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  if (m < 60) return m + 'm ' + String(s % 60).padStart(2, '0') + 's'
  return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm'
}

/** Tool names whose row the subagent's own row already shows. */
export const SUBAGENT_TOOLS = new Set(['Task', 'Agent'])

export type LogItem =
  | { kind: 'message'; at: number; message: ChatMessage }
  | { kind: 'tool'; at: number; tool: ChatToolCall }
  | { kind: 'subagent'; at: number; run: ChatRun }

/**
 * What one view shows, in time order. runId null: the main chat (every turn; a subagent is one row, its own messages
 * and tool calls stay in its log). A subagent's id: that subagent's log.
 */
export function logOf(s: ChatState, runId: string | null): LogItem[] {
  const snap = s.snapshot
  if (!snap) return []
  const runs = new Map(snap.runs.map((r) => [r.id, r]))
  const inScope = (id: string | null) => {
    if (runId !== null) return id === runId
    return !id || runs.get(id)?.kind !== 'subagent'
  }
  const items: LogItem[] = []
  for (const m of allMessages(s)) if (inScope(m.runId)) items.push({ kind: 'message', at: m.createdAt, message: m })
  for (const t of snap.toolCalls) if (inScope(t.runId) && !SUBAGENT_TOOLS.has(t.name)) items.push({ kind: 'tool', at: t.startedAt, tool: t })
  if (runId === null) for (const r of snap.runs) if (r.kind === 'subagent') items.push({ kind: 'subagent', at: r.startedAt ?? r.createdAt, run: r })
  return items.sort((a, b) => a.at - b.at || rank(a) - rank(b) || seqOf(a) - seqOf(b))
}
/** Within the same millisecond: the person's message, then text (stored when it is done), a tool call, a subagent. */
const rank = (i: LogItem) => (i.kind === 'message' ? (i.message.role === 'user' ? 0 : 1) : i.kind === 'tool' ? 2 : 3)
const seqOf = (i: LogItem) => (i.kind === 'message' ? i.message.seq : 0)

/** The turn that is running, if one is. */
export const liveTurn = (s: ChatState): ChatRun | null =>
  (s.snapshot?.runs ?? []).find((r) => r.kind === 'turn' && isLive(r)) ?? null

/** Board tool labels from main (store.ts describeTool) in words, while running and when done. */
const TOOL_WORDS: Record<string, [string, string]> = {
  'board.read': ['Reading the board', 'Read the board'],
  'board.apply_patch': ['Editing the board', 'Edited the board'],
  'board.add_note': ['Adding a note', 'Added a note'],
  'board.create': ['Making a board', 'Made a board'],
  link: ['Linking shapes', 'Linked shapes'],
  'notebook.create': ['Making a notebook', 'Made a notebook'],
  'notebook.add_cell': ['Adding a cell', 'Added a cell'],
  'notebook.edit': ['Editing a cell', 'Edited a cell'],
  'notebook.run': ['Running', 'Ran'],
  'notebook.read': ['Reading the notebook', 'Read the notebook'],
}
export function toolTitle(t: Pick<ChatToolCall, 'label' | 'status'>): string {
  const w = TOOL_WORDS[t.label]
  if (!w) return t.label
  return t.status === 'running' ? w[0] : w[1]
}

/** "1.2k", "18.4M": token counts for the header. */
export function compactNumber(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return (n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '') + 'k'
  return (n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0).replace(/\.0$/, '') + 'M'
}

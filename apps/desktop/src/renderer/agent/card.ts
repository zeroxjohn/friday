// The agent card's data, from the chat state and the provider status: the agent rows, the usage rows and where a hover
// card goes. Pure, so it is unit-tested (test/agent-card.test.ts) without React or Electron.
import type { ChatRun, ProviderUsage } from '../../bridge/types'
import { allMessages, compactNumber, type ChatState } from './chat'
import { modelShort, ROLE_STEP } from '../../shared/roles'
import { windowMeter } from '../ui/planUsage'

export type AgentStatus = 'working' | 'completed' | 'failed' | 'stopped'

export interface AgentRow {
  id: string
  kind: 'turn' | 'subagent'
  title: string
  status: AgentStatus
  /** Start to end, or to now while it works. Null before it starts. */
  ms: number | null
  /** The model it ran on, when the run or (for a turn) the session names one. */
  model: string | null
  /** The thread's short name (FRID-111), on its card's first turn once the namer gave one; null on every other row. */
  name: string | null
  /** The run's last assistant message, on one line. */
  preview: string | null
  /** Its turn's answer card is hidden from the board (×). A click on the row shows it again. */
  hidden: boolean
  /** Another device runs it: no Stop here. */
  remote?: true
}

/** A turn this device can stop: working here. Another device's run is shown, never driven. */
export const canStop = (r: AgentRow) => r.status === 'working' && !r.remote

export const STATUS_WORDS: Record<AgentStatus, string> = { working: 'Working', completed: 'Completed', failed: 'Failed', stopped: 'Stopped' }

/** A drawing step's row says what it did and on which model: "Planned · Opus", "Drawing · Sonnet", "Fixed · Haiku". */
export function stepTitle(r: ChatRun, status: AgentStatus): string | null {
  if (!r.role || r.role === 'coordinator') return null
  const short = modelShort(r.model)
  return ROLE_STEP[r.role][status === 'working' ? 'doing' : 'done'] + (short ? ' · ' + short : '')
}

const statusOf = (r: ChatRun): AgentStatus =>
  r.status === 'running' || r.status === 'queued' ? 'working' : r.status === 'completed' ? 'completed' : r.status === 'failed' ? 'failed' : 'stopped'

/** Every agent that worked on the board, coordinator turns and subagents, newest first. */
export function agentRows(s: ChatState, now: number): AgentRow[] {
  const snap = s.snapshot
  if (!snap) return []
  const last = new Map<string, string>()
  for (const m of allMessages(s).sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq)) {
    const text = m.text.replace(/\s+/g, ' ').trim()
    if (m.role === 'assistant' && m.runId && text) last.set(m.runId, text)
  }
  const hiddenCards = new Set((snap.cards ?? []).filter((c) => c.dismissed).map((c) => c.id))
  const hidden = new Set(snap.runs.filter((r) => r.kind === 'turn' && r.cardId && hiddenCards.has(r.cardId)).map((r) => r.id))
  const cards = new Map((snap.cards ?? []).map((c) => [c.id, c]))
  const firstTurn = new Map<string, ChatRun>()
  for (const r of snap.runs) if (r.kind === 'turn' && r.cardId) {
    const f = firstTurn.get(r.cardId)
    if (!f || r.createdAt < f.createdAt || (r.createdAt === f.createdAt && r.ordinal < f.ordinal)) firstTurn.set(r.cardId, r)
  }
  return [...snap.runs]
    .sort((a, b) => (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt) || b.ordinal - a.ordinal)
    .map((r) => {
      const status = statusOf(r)
      const start = r.startedAt ?? (status === 'working' ? null : r.createdAt)
      const name = r.title.replace(/\s+/g, ' ').trim()
      const step = stepTitle(r, status)
      return {
        id: r.id, kind: r.kind, status,
        title: step ?? (name || (r.kind === 'turn' ? 'Turn' : 'Subagent')),
        ms: start === null ? null : Math.max(0, (r.endedAt ?? (status === 'working' ? now : start)) - start),
        name: (r.cardId && firstTurn.get(r.cardId) === r && cards.get(r.cardId)?.name) || null,
        model: r.model ?? (r.kind === 'turn' ? snap.session?.model ?? null : null),
        // a step's own messages stay in its session; its hover shows what it worked on
        preview: last.get(r.id) ?? (step ? name || null : null),
        hidden: hidden.has(r.kind === 'subagent' ? r.parentRunId ?? '' : r.id),
        ...(r.remote && { remote: r.remote }),
      }
    })
}

/** What a thread's row says: its short name once the namer gave one (FRID-111), else the turn's question (its run title). */
export const rowTitle = (r: AgentRow): string => r.name ?? r.title

/** One thread: the first ask on an answer card, and the replies on that card after it, oldest first, as the card shows them. */
export interface ThreadGroup {
  main: AgentRow
  replies: AgentRow[]
  /** When it was last asked or replied to. */
  latest: number
}

/** A thread folds its replies by default when it has more than this many, or when nobody touched it for THREAD_OLD_MS. */
export const FOLD_REPLIES = 3
export const THREAD_OLD_MS = 24 * 3600_000

/** Whether a thread's replies start folded: the person's own choice for it when they made one, else by size and age. */
export function isFolded(t: ThreadGroup, now: number, chosen: Record<string, boolean>): boolean {
  if (t.replies.length === 0) return false
  return chosen[t.main.id] ?? (t.replies.length > FOLD_REPLIES || now - t.latest > THREAD_OLD_MS)
}

/**
 * The board's threads, the one most recently asked or replied to first. A turn without an answer card (from before
 * cards) is a thread of its own. Subagents are not threads: they do not show here.
 */
export function threadGroups(s: ChatState, now: number): ThreadGroup[] {
  const runs = s.snapshot?.runs ?? []
  const rows = new Map(agentRows(s, now).map((r) => [r.id, r]))
  const byCard = new Map<string, ChatRun[]>()
  for (const r of runs) {
    if (r.kind !== 'turn') continue
    const key = r.cardId ?? 'run:' + r.id
    byCard.set(key, [...(byCard.get(key) ?? []), r])
  }
  const latest = (t: ChatRun[]) => Math.max(...t.map((r) => r.startedAt ?? r.createdAt))
  return [...byCard.values()]
    .map((t) => t.sort((a, b) => a.ordinal - b.ordinal))
    .sort((a, b) => latest(b) - latest(a) || b[b.length - 1].ordinal - a[a.length - 1].ordinal)
    .map((t) => ({ main: rows.get(t[0].id)!, replies: t.slice(1).map((r) => rows.get(r.id)!), latest: latest(t) }))
}

/** "19s", "4m", "2h", "3d": a row's duration, as t3's agent rows show it. */
export function shortDuration(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return s + 's'
  const m = Math.floor(s / 60)
  if (m < 60) return m + 'm'
  const h = Math.floor(m / 60)
  return h < 24 ? h + 'h' : Math.floor(h / 24) + 'd'
}

/** One stretch of the threads rail: its x and the visible top and bottom of the rows beside it, in list pixels. */
export interface RailSeg { x: number; top: number; bot: number }

/**
 * The threads rail as one SVG path, like a docs "On this page" outline: straight down beside each stretch, and a
 * diagonal from one x to the next where the depth changes. The diagonal takes jog pixels from the end of the stretch
 * above and jog from the start of the stretch below (each no more than half its stretch), so a 12px step with jog 6 is 45°.
 */
export function railPath(segs: RailSeg[], jog: number): string {
  let d = ''
  segs.forEach((s, i) => {
    const prev = segs[i - 1], next = segs[i + 1], half = (s.bot - s.top) / 2
    const y0 = s.top + (prev && prev.x !== s.x ? Math.min(jog, half) : 0)
    const y1 = s.bot - (next && next.x !== s.x ? Math.min(jog, half) : 0)
    d += (i ? ' L' : 'M') + r1(s.x) + ' ' + r1(y0) + ' L' + r1(s.x) + ' ' + r1(y1)
  })
  return d
}
const r1 = (n: number) => Math.round(n * 10) / 10

/**
 * A model's context window, only where the model id itself states it: Claude Code marks the 1M-token window with a
 * "[1m]" suffix. Anything else is unknown here, and the context row hides.
 */
export const contextWindow = (model: string | null): number | null => (model && /\[1m\]$/i.test(model) ? 1_000_000 : null)

export interface UsageRow {
  id: 'session' | 'weekly' | 'context'
  label: string
  /** How far the bar fills, 0 to 100: what is left of a plan window, what is used of the context. */
  percent: number
  /** The number as shown: "76%" for a plan window (as Settings → Providers shows it), "153k / 1M" for the context. */
  text: string
  level: 'low' | 'empty' | undefined
  title: string
}

const pct = (n: number) => Math.round(Math.max(0, Math.min(100, n)))

/**
 * The usage rows: the Claude plan's 5-hour session and weekly windows (what is left, formatted by windowMeter, the same
 * as Settings → Providers), then the context of the latest turn (its input
 * and cache tokens against the model's window). A row whose number is not known is left out.
 */
export function usageRows(usage: ProviderUsage | null, s: ChatState): UsageRow[] {
  const rows: UsageRow[] = []
  for (const [id, label, name, w] of [['session', 'Session left', '5-hour window', usage?.fiveHour], ['weekly', 'Weekly left', '7-day window', usage?.sevenDay]] as const) {
    if (!w) continue
    const m = windowMeter(name, w)
    rows.push({ id, label, percent: m.left, text: m.text, level: m.level, title: m.title })
  }
  const snap = s.snapshot
  const turn = snap?.runs.filter((r) => r.kind === 'turn' && r.usage).sort((a, b) => (b.endedAt ?? b.createdAt) - (a.endedAt ?? a.createdAt))[0]
  const window = contextWindow(turn ? turn.model ?? snap?.session?.model ?? null : null)
  if (turn?.usage && window) {
    const used = turn.usage.inputTokens + turn.usage.cacheReadTokens + turn.usage.cacheWriteTokens
    const percent = pct((used / window) * 100)
    const text = compactNumber(used) + ' / ' + compactNumber(window).toUpperCase()
    rows.push({ id: 'context', label: 'Context', percent, text, level: percent >= 95 ? 'empty' : percent >= 80 ? 'low' : undefined, title: 'Context: ' + text + ' used' })
  }
  return rows
}

export interface Rect { x: number; y: number; w: number; h: number }

/** The hover card beside its row: on the left of it (the card sits at the right edge), else on the right, clamped. */
export function placeHover(row: Rect, size: { w: number; h: number }, view: { w: number; h: number }, gap = 8, margin = 8): { x: number; y: number } {
  const left = row.x - gap - size.w
  const x = left >= margin ? left : Math.min(row.x + row.w + gap, view.w - margin - size.w)
  const y = Math.max(margin, Math.min(row.y, view.h - margin - size.h))
  return { x: Math.max(margin, x), y }
}

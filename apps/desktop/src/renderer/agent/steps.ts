// The agent panel's activity, built from the chat state: one entry per coordinator turn, newest first, with its steps
// in words and its answer. Pure, so it is unit-tested (test/agent-steps.test.ts) without React or Electron.
import type { ChatMessage, ChatRun, ChatToolCall } from '../../bridge/types'
import { allMessages, formatDuration, isLive, runDuration, SUBAGENT_TOOLS, toolTitle, type ChatState } from './chat'

export type StepStatus = 'pending' | 'running' | 'done' | 'error'

export interface Step {
  id: string
  label: string
  status: StepStatus
  /** How long it took, once it has ended. */
  ms: number | null
  /** A subagent's step: its run id, so the row opens its log. */
  runId?: string
  /** A running subagent's own steps, in words: the latest ones show under it. */
  detail?: string[]
}

export interface Turn {
  run: ChatRun
  steps: Step[]
  /** The coordinator's last message in the turn: its answer, or the text it is writing now. */
  answer: ChatMessage | null
  /** The last system message in the turn: an error. */
  error: ChatMessage | null
}

const toolStatus = (t: ChatToolCall): StepStatus => (t.status === 'running' ? 'running' : t.status === 'completed' ? 'done' : 'error')
const runStatus = (r: ChatRun): StepStatus =>
  r.status === 'queued' ? 'pending' : r.status === 'running' ? 'running' : r.status === 'completed' ? 'done' : 'error'

/**
 * A run's steps, in the order they started: its tool calls ("Read the board") and the subagents it started
 * ("Started subagent “Check the retry policy”"). A subagent's Task tool call is its subagent step, so it is not a step
 * of its own.
 */
export function stepsOf(s: ChatState, runId: string): Step[] {
  const snap = s.snapshot
  if (!snap) return []
  const items: { at: number; ord: number; step: Step }[] = []
  for (const t of snap.toolCalls) {
    if (t.runId !== runId || SUBAGENT_TOOLS.has(t.name)) continue
    items.push({ at: t.startedAt, ord: 0, step: { id: t.id, label: toolTitle(t), status: toolStatus(t), ms: t.endedAt == null ? null : Math.max(0, t.endedAt - t.startedAt) } })
  }
  for (const r of snap.runs) {
    if (r.kind !== 'subagent' || r.parentRunId !== runId) continue
    const ms = isLive(r) ? null : runDuration(r, 0)
    items.push({
      at: r.startedAt ?? r.createdAt, ord: r.ordinal,
      step: { id: r.id, runId: r.id, label: 'Started subagent “' + (r.title.trim() || 'Subagent') + '”', status: runStatus(r), ms, detail: stepsOf(s, r.id).map((x) => x.label) },
    })
  }
  return items.sort((a, b) => a.at - b.at || a.ord - b.ord).map((i) => i.step)
}

/** Every coordinator turn, newest first, with its steps, its answer and its error. */
export function turnsOf(s: ChatState): Turn[] {
  const snap = s.snapshot
  if (!snap) return []
  const messages = allMessages(s).sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq)
  return snap.runs
    .filter((r) => r.kind === 'turn')
    .sort((a, b) => (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt) || b.ordinal - a.ordinal)
    .map((run) => {
      const own = messages.filter((m) => m.runId === run.id)
      return {
        run, steps: stepsOf(s, run.id),
        answer: own.findLast((m) => m.role === 'assistant') ?? null,
        error: own.findLast((m) => m.role === 'system') ?? null,
      }
    })
}

/**
 * One line for a turn, as Kokonut's agent steps title it: the running step while it works ("Reading the board"), then
 * "Worked for 12s · 3 steps", or where it stopped. live: the line is the running step's label, shown with a wave.
 */
export function turnLine(t: Turn, now: number): { text: string; live: boolean; tone: 'running' | 'done' | 'error' } {
  const { run, steps } = t
  const failed = steps.find((x) => x.status === 'error')
  if (isLive(run)) {
    const running = steps.findLast((x) => x.status === 'running')
    return { text: running?.label ?? (t.answer?.streaming ? 'Writing the answer' : run.status === 'queued' ? 'Queued' : 'Thinking'), live: true, tone: 'running' }
  }
  if (run.status === 'failed') return { text: failed ? 'Stopped at: ' + failed.label : 'Failed', live: false, tone: 'error' }
  if (run.status === 'interrupted') return { text: 'Stopped', live: false, tone: 'error' }
  const ms = runDuration(run, now)
  const count = steps.length === 0 ? '' : ' · ' + steps.length + (steps.length === 1 ? ' step' : ' steps')
  const errors = steps.filter((x) => x.status === 'error').length
  return { text: (ms != null && ms >= 1000 ? 'Worked for ' + formatDuration(ms) : 'Done') + count + (errors ? ', ' + errors + ' failed' : ''), live: false, tone: errors ? 'error' : 'done' }
}

/** A step's time as Kokonut shows it: "0.4s" under ten seconds, "12s" after. */
export const formatStepTime = (ms: number) => (ms < 10_000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms / 1000) + 's')

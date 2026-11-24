// A replay adapter for tests and for the e2e run. It is a test double at the same seam t3code fakes (its
// ClaudeAgentSdkQueryRunner testkit and Codex replay fixtures): the harness is replaced, friday's own code — the agent
// host, the service, the store, the board tools, the canvas and the panel — runs unchanged.
// Selected with FRIDAY_AGENT_FAKE=<scenario>. It never runs a model and never spends a token.
import type { ApprovalDecision, ChatUsage, ModelOption } from '../../bridge/types'
import type { OpenOptions, ProviderEvent, ProviderSession, ProviderSessionFactory, SessionSink } from './protocol'
import type { BoardToolName } from './boardTools'

type Step =
  | { say: string }
  | { tool: BoardToolName; args?: Record<string, unknown>; fail?: boolean }
  | { ask: { tool: string; title: string; detail: string } }
  | { subagent: { title: string; say: string } }
  | { fail: string }

export interface Scenario { steps: Step[]; model?: string; usage?: ChatUsage }

const USAGE: ChatUsage = { inputTokens: 1200, outputTokens: 180, cacheReadTokens: 400, cacheWriteTokens: 0, costUsd: 0.0042, durationMs: 1800 }

export const SCENARIOS: Record<string, Scenario> = {
  /** The smallest useful turn: read the board, answer, add a note. This is what the e2e drives. */
  greet: {
    steps: [
      { tool: 'board_read', args: {} },
      { say: 'I read the board. The "Consumer" box says it retries. I will put a note next to it.' },
      { tool: 'board_add_note', args: { text: 'Retries: 3, from config/queue.ts', near: 'consumer' } },
      { say: 'Done: the note is next to Consumer.' },
    ],
  },
  /** A turn that changes a shape, so the canvas and the undo step are exercised. */
  edit: {
    steps: [
      { tool: 'board_apply_patch', args: { baseRev: 0, put: [{ id: 'consumer', width: 240, height: 90 }], summary: 'Widened the Consumer box' } },
      { say: 'Widened Consumer.' },
    ],
  },
  /** A shell command, which asks the person first. */
  approval: {
    steps: [
      { ask: { tool: 'Bash', title: 'Run a shell command', detail: 'npm test -- retry' } },
      { say: 'The command passed.' },
    ],
  },
  /** A subagent with its own tool call and answer. */
  subagent: {
    steps: [
      { subagent: { title: 'Check the retry config', say: 'config/queue.ts sets retries: 3.' } },
      { tool: 'board_add_note', args: { text: 'Retries: 3 (checked by a subagent)', near: 'consumer' } },
      { say: 'A subagent checked the config: three retries.' },
    ],
  },
  /** A tool that fails, so the panel shows a failed row. */
  failure: { steps: [{ tool: 'board_read', args: {}, fail: true }, { say: 'I could not read the board.' }] },
}

const boardCallId = (i: number) => 'toolu_fake_' + i

export function fakeFactory(scenarioName: string): ProviderSessionFactory {
  const scenario = SCENARIOS[scenarioName] ?? SCENARIOS.greet
  return {
    id: 'claude',
    async open(o: OpenOptions, sink: SessionSink): Promise<ProviderSession> {
      const resume = o.resume?.kind === 'claude' ? o.resume : null
      sink.event({ type: 'session.ready', resume: { kind: 'claude', sessionId: resume?.sessionId ?? 'fake-session-' + o.sessionId, cwd: o.cwd }, model: scenario.model ?? 'fake-sonnet' })
      let interrupted = false
      return {
        async turn() {
          interrupted = false
          let i = 0
          for (const step of scenario.steps) {
            if (interrupted) break
            i++
            if ('say' in step) {
              const itemId = 'msg_fake_' + i
              const words = step.say.split(' ')
              for (const w of words) sink.event({ type: 'text.delta', itemId, text: w + ' ', parentCallId: null })
              sink.event({ type: 'text.done', itemId, text: step.say, parentCallId: null })
            } else if ('tool' in step) {
              const callId = boardCallId(i)
              const name = 'mcp__friday__' + step.tool
              sink.event({ type: 'tool.started', callId, name, input: step.args ?? {}, parentCallId: null })
              const r = await sink.callTool(step.tool, step.args ?? {}, callId)
              sink.event({ type: 'tool.finished', callId, output: r.text, status: r.isError || step.fail ? 'failed' : 'completed' })
            } else if ('ask' in step) {
              const callId = boardCallId(i)
              sink.event({ type: 'tool.started', callId, name: step.ask.tool, input: { command: step.ask.detail }, parentCallId: null })
              const decision: ApprovalDecision = await sink.approve({ approvalId: 'approval-' + o.sessionId + '-' + i, callId, parentCallId: null, tool: step.ask.tool, title: step.ask.title, detail: step.ask.detail, input: { command: step.ask.detail } })
              sink.event({ type: 'tool.finished', callId, output: decision === 'deny' ? 'denied by the person' : 'ok', status: decision === 'deny' ? 'denied' : 'completed' })
            } else if ('subagent' in step) {
              const callId = boardCallId(i)
              sink.event({ type: 'tool.started', callId, name: 'Task', input: { description: step.subagent.title }, parentCallId: null })
              sink.event({ type: 'subagent.started', callId, title: step.subagent.title, parentCallId: null })
              sink.event({ type: 'text.done', itemId: 'msg_fake_sub_' + i, text: step.subagent.say, parentCallId: callId })
              sink.event({ type: 'subagent.finished', callId, status: 'completed', usage: null })
              sink.event({ type: 'tool.finished', callId, output: step.subagent.say, status: 'completed' })
            }
          }
          sink.event({
            type: 'turn.finished', status: interrupted ? 'interrupted' : 'completed', usage: { ...(scenario.usage ?? USAGE) },
            model: scenario.model ?? 'fake-sonnet', error: null, providerRef: 'turn_fake',
          })
        },
        async interrupt() { interrupted = true },
        async setModel() {},
        async setPermissionMode() {},
        async close() {},
      }
    },
    async models(): Promise<ModelOption[]> {
      return [{ id: null, label: 'Default', description: 'The fake harness' }, { id: 'fake-sonnet', label: 'Fake Sonnet', description: null }]
    },
  } as ProviderSessionFactory
}

/** Every event a scenario produces, for a unit test that wants the stream without the plumbing. */
export async function replay(scenario: string, sink: SessionSink): Promise<ProviderEvent[]> {
  const seen: ProviderEvent[] = []
  const spy: SessionSink = { ...sink, event: (e) => { seen.push(e); sink.event(e) } }
  const f = fakeFactory(scenario)
  const s = await f.open(
    { sessionId: 'replay', provider: 'claude', executable: 'fake', env: {}, cwd: '/tmp', resume: null, model: null, permissionMode: 'ask', instructions: '' },
    spy,
  )
  await s.turn({ text: 'hi', handoff: null })
  return seen
}

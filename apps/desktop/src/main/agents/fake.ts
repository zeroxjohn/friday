// A replay adapter for tests and for the e2e run. It is a test double at the same seam t3code fakes (its
// ClaudeAgentSdkQueryRunner testkit and Codex replay fixtures): the harness is replaced, friday's own code — the agent
// host, the service, the store, the board tools, the canvas and the panel — runs unchanged.
// Selected with FRIDAY_AGENT_FAKE=<scenario>. It never runs a model and never spends a token. Its board tool calls go to
// friday's friday-board MCP server over HTTP, as Claude Code's and Codex's do, so the server is under test too.
import type { ApprovalDecision, ChatUsage, ModelOption } from '../../bridge/types'
import type { OpenOptions, ProviderEvent, ProviderSession, ProviderSessionFactory, SessionSink } from './protocol'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { BoardToolName } from '../mcp/tools'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

type Step =
  | { say: string; /** Stream it a word at a time, this many ms apart (step1-ui: the panel's streaming caret). */ wordMs?: number }
  /** A pause, so a screenshot can catch a run while it is running. */
  | { wait: number }
  | { tool: BoardToolName; args?: Record<string, unknown>; fail?: boolean; withoutCallId?: boolean }
  | { ask: { tool: string; title: string; detail: string } }
  /** tools and ms (step1-ui only): the subagent's own tool calls, each taking ms, before it answers. */
  | { subagent: { title: string; say: string; tools?: { name: string; input: Record<string, unknown> }[]; ms?: number } }
  | { fail: string }
  /** A file edit in the session's cwd, as Claude Code's Write tool would make it (accept-edits: no approval). */
  | { write: { path: string; text: string } }

/** subagentSteps: what a session friday started with delegate runs instead of steps. */
export interface Scenario { steps: Step[]; subagentSteps?: Step[]; model?: string; usage?: ChatUsage }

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
  /**
   * break-ui's worst case for the chat panel (test/chat-break-ui.mjs): every value at a realistic limit at once. An
   * unbreakable URL, a 180-character code line, Vietnamese and Arabic, a long tool summary, a failed call, a subagent
   * with a long title, a long shell command waiting for approval, a long model id and very large usage numbers.
   */
  worst: {
    model: 'claude-opus-5-5-20261101[1m]',
    usage: { inputTokens: 1_284_000, outputTokens: 96_512, cacheReadTokens: 18_400_000, cacheWriteTokens: 2_048_000, costUsd: 1284.37, durationMs: 3_600_000 },
    steps: [
      { subagent: { title: 'Read services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts and the three call sites in platform-engineering-shared-services', say: 'All three call sites pass maxAttempts: 3. The jitter is full jitter (AWS style), capped at 30 s.' } },
      { tool: 'board_read', args: {} },
      { say: 'The retry policy lives in https://github.com/northwind-industries-holdings/platform-engineering-shared-services/blob/main/services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts#L120-L184 and `QueueConsumerRetryPolicyConfigurationProvider.resolveMaxAttemptsForDeadLetterRouting()` reads it.\n\n- Hàng đợi tiêu thụ thử lại 3 lần trước khi chuyển sang hàng đợi thư chết.\n- يعيد المستهلك المحاولة ثلاث مرات قبل نقل الرسالة إلى قائمة الرسائل الميتة.\n- 🧵 The note goes next to Consumer.\n\n```ts\nexport const retryPolicy = { maxAttempts: 3, baseDelayMs: 250, maxDelayMs: 30_000, jitter: "full", deadLetterQueue: "arn:aws:sqs:eu-central-1:123456789012:platform-engineering-queue-consumer-dead-letters" }\n```' },
      { tool: 'board_add_note', args: { text: 'Retries: 3 (maxAttempts in exponential-backoff-with-jitter.ts), full jitter capped at 30 s, then the dead-letter queue platform-engineering-queue-consumer-dead-letters' } },
      { tool: 'board_read', args: {}, fail: true },
      { ask: { tool: 'Bash', title: 'Run a shell command', detail: 'cd ~/src/northwind-industries-holdings/platform-engineering-shared-services && git log --since="2026-01-01" --format="%h %an %s" -- services/queue-consumer/src/retry/exponential-backoff-with-jitter.ts | grep -iE "retry|backoff|jitter|dead.?letter" | head -n 200' } },
      { say: 'Done.' },
    ],
  },
  /** A long chat: 120 steps in one turn, for scrolling and the cost of rendering a long history. */
  long: {
    steps: Array.from({ length: 60 }, (_, i): Step[] => [
      { tool: 'board_read', args: {} },
      { say: 'Step ' + (i + 1) + ': read the board again and checked the Consumer box. Nothing changed since the last read.' },
    ]).flat(),
  },
  /** The call reaches friday without its call id (no _meta toolUseId), so the service matches it by name and input. */
  mcp: { steps: [{ tool: 'board_read', args: {}, withoutCallId: true }, { say: 'Read it.' }] },
  /**
   * A project board: the coordinator delegates a change; the subagent, in its worktree, edits a file and notes it on the
   * board with a link to the lines.
   */
  delegate: {
    steps: [
      { tool: 'delegate', args: { task: 'Change the retry in config/queue.ts to exponential backoff.', title: 'Implement backoff', elementIds: ['consumer'] } },
      { say: 'A subagent is changing the retry in its own worktree.' },
    ],
    subagentSteps: [
      { write: { path: 'config/queue.ts', text: 'export const retry = { kind: "backoff", baseMs: 200, factor: 2, max: 5 }\n' } },
      { tool: 'board_add_note', args: { text: 'Backoff: 200 ms × 2ⁿ, max 5', near: 'consumer', code: { path: 'config/queue.ts', startLine: 1, endLine: 1 } } },
      { say: 'Changed config/queue.ts to exponential backoff.' },
    ],
  },
  /**
   * The AI step 1 UI's e2e and screenshots (test/ai-step1-e2e.mjs): a streamed answer, two subagents that each take a
   * few seconds and make their own tool calls, and a note on the board.
   */
  'step1-ui': {
    steps: [
      { tool: 'board_read', args: {} },
      { say: 'Queue consumer pulls jobs off the queue and retries a failed job. I will check the retry policy and the dead-letter path in parallel.', wordMs: 45 },
      { subagent: { title: 'Check the retry policy in config/queue.ts', ms: 1400, say: 'config/queue.ts sets maxAttempts: 3 with a fixed 500 ms delay.', tools: [{ name: 'Read', input: { file_path: 'config/queue.ts' } }, { name: 'Grep', input: { pattern: 'maxAttempts' } }] } },
      { subagent: { title: 'Trace where failed jobs go after the last retry', ms: 1400, say: 'After the third failure the job moves to the dead-letter queue.', tools: [{ name: 'Grep', input: { pattern: 'deadLetter' } }, { name: 'Read', input: { file_path: 'src/queue/consumer.ts' } }] } },
      { tool: 'board_add_note', args: { text: 'Retries: 3 × 500 ms, then dead letters', near: 'consumer' } },
      { say: 'Queue consumer retries a failed job three times, 500 ms apart, then sends it to the dead-letter queue. I put a note next to it on the board.', wordMs: 45 },
    ],
  },
  /** A tool that fails, so the panel shows a failed row. */
  failure: { steps: [{ tool: 'board_read', args: {}, fail: true }, { say: 'I could not read the board.' }] },
}

const boardCallId = (i: number) => 'toolu_fake_' + i
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function fakeFactory(scenarioName: string): ProviderSessionFactory {
  const scenario = SCENARIOS[scenarioName] ?? SCENARIOS.greet
  return {
    id: 'claude',
    async open(o: OpenOptions, sink: SessionSink): Promise<ProviderSession> {
      const resume = o.resume?.kind === 'claude' ? o.resume : null
      sink.event({ type: 'session.ready', resume: { kind: 'claude', sessionId: resume?.sessionId ?? 'fake-session-' + o.sessionId, cwd: o.cwd }, model: scenario.model ?? 'fake-sonnet' })
      let interrupted = false
      let client: Client | null = null
      const callTool = async (name: BoardToolName, args: Record<string, unknown>, callId: string | null) => {
        if (!client) {
          client = new Client({ name: 'friday-fake', version: '1' })
          await client.connect(new StreamableHTTPClientTransport(new URL(o.mcp.url), { requestInit: { headers: o.mcp.headers } }))
        }
        try {
          const r = await client.callTool({ name, arguments: args, ...(callId ? { _meta: { 'claudecode/toolUseId': callId } } : {}) })
          const content = (r.content ?? []) as { type: string; text?: string }[]
          return { text: content.map((c) => c.text ?? '').join(''), isError: r.isError === true }
        } catch (err) {
          return { text: err instanceof Error ? err.message : String(err), isError: true }
        }
      }
      return {
        async turn() {
          interrupted = false
          let i = 0
          const steps = o.instructions.startsWith('You are a subagent') && scenario.subagentSteps ? scenario.subagentSteps : scenario.steps
          for (const step of steps) {
            if (interrupted) break
            i++
            if ('say' in step) {
              const itemId = 'msg_fake_' + i
              const words = step.say.split(' ')
              for (const w of words) {
                if (step.wordMs) await sleep(step.wordMs)
                sink.event({ type: 'text.delta', itemId, text: w + ' ', parentCallId: null })
              }
              sink.event({ type: 'text.done', itemId, text: step.say, parentCallId: null })
            } else if ('tool' in step) {
              const callId = boardCallId(i)
              const name = 'mcp__' + o.mcp.name + '__' + step.tool
              sink.event({ type: 'tool.started', callId, name, input: step.args ?? {}, parentCallId: null })
              const r = await callTool(step.tool, step.args ?? {}, step.withoutCallId ? null : callId)
              sink.event({ type: 'tool.finished', callId, output: r.text, status: r.isError || step.fail ? 'failed' : 'completed' })
            } else if ('wait' in step) {
              await sleep(step.wait)
            } else if ('ask' in step) {
              const callId = boardCallId(i)
              sink.event({ type: 'tool.started', callId, name: step.ask.tool, input: { command: step.ask.detail }, parentCallId: null })
              const decision: ApprovalDecision = await sink.approve({ approvalId: 'approval-' + o.sessionId + '-' + i, callId, parentCallId: null, tool: step.ask.tool, title: step.ask.title, detail: step.ask.detail, input: { command: step.ask.detail } })
              sink.event({ type: 'tool.finished', callId, output: decision === 'deny' ? 'denied by the person' : 'ok', status: decision === 'deny' ? 'denied' : 'completed' })
            } else if ('write' in step) {
              const callId = boardCallId(i)
              const file = join(o.cwd, step.write.path)
              sink.event({ type: 'tool.started', callId, name: 'Write', input: { file_path: file }, parentCallId: null })
              mkdirSync(dirname(file), { recursive: true })
              writeFileSync(file, step.write.text)
              sink.event({ type: 'tool.finished', callId, output: 'ok', status: 'completed' })
            } else if ('subagent' in step) {
              const callId = boardCallId(i)
              sink.event({ type: 'tool.started', callId, name: 'Task', input: { description: step.subagent.title }, parentCallId: null })
              sink.event({ type: 'subagent.started', callId, title: step.subagent.title, parentCallId: null })
              for (const [j, t] of (step.subagent.tools ?? []).entries()) {
                const subCall = callId + '_' + j
                sink.event({ type: 'tool.started', callId: subCall, name: t.name, input: t.input, parentCallId: callId })
                await sleep(step.subagent.ms ?? 0)
                sink.event({ type: 'tool.finished', callId: subCall, output: 'ok', status: 'completed' })
              }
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
        async close() { await client?.close().catch(() => {}) },
      }
    },
    async models(): Promise<ModelOption[]> {
      return [{ id: null, label: 'Default', description: 'The fake harness' }, { id: 'fake-sonnet', label: 'Fake Sonnet', description: null }]
    },
  } as ProviderSessionFactory
}

/** Every event a scenario produces, for a unit test that wants the stream without the plumbing. */
export async function replay(scenario: string, sink: SessionSink, mcp: OpenOptions['mcp']): Promise<ProviderEvent[]> {
  const seen: ProviderEvent[] = []
  const spy: SessionSink = { ...sink, event: (e) => { seen.push(e); sink.event(e) } }
  const f = fakeFactory(scenario)
  const s = await f.open(
    { sessionId: 'replay', provider: 'claude', executable: 'fake', env: {}, cwd: '/tmp', resume: null, model: null, permissionMode: 'ask', instructions: '', mcp },
    spy,
  )
  await s.turn({ text: 'hi', handoff: null })
  return seen
}

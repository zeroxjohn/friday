// A replay adapter for tests and for the e2e run. It is a test double at the same seam t3code fakes (its
// ClaudeAgentSdkQueryRunner testkit and Codex replay fixtures): the harness is replaced, friday's own code — the agent
// host, the service, the store, the board tools, the canvas and the panel — runs unchanged.
// Selected with FRIDAY_AGENT_FAKE=<scenario>. It never runs a model and never spends a token. Its board tool calls go to
// friday's friday-board MCP server over HTTP, as Claude Code's and Codex's do, so the server is under test too.
import type { ApprovalDecision, ChatUsage, ModelOption } from '../../bridge/types'
import type { CompleteOptions, CompleteResult, OpenOptions, ProviderEvent, ProviderSession, ProviderSessionFactory, SessionSink } from './protocol'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { BoardToolName } from '../mcp/tools'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

type Step =
  | { say: string }
  | { tool: BoardToolName; args?: Record<string, unknown>; fail?: boolean; withoutCallId?: boolean }
  | { ask: { tool: string; title: string; detail: string } }
  /** A Claude Task subagent: its steps run inside it (tools and text carry its callId), then it answers with say. */
  | { subagent: { title: string; say: string; steps?: Step[] } }
  /** A pause of n delay units (Scenario.delayMs, or FRIDAY_AGENT_FAKE_DELAY_MS). */
  | { wait: number }
  /** board_apply_patch: a labelled rectangle 40 units right of the first selected element (below: under it, to the left), against the last read's rev. */
  | { draw: { label: string; below?: boolean } }
  | { fail: string }
  /** A file edit in the session's cwd, as Claude Code's Write tool would make it (accept-edits: no approval). */
  | { write: { path: string; text: string } }

/** subagentSteps: what a session friday started with delegate runs instead of steps. */
export interface Scenario {
  steps: Step[]; subagentSteps?: Step[]; model?: string; usage?: ChatUsage
  /**
   * Steps for friday's drawing steps (draw), by the step's role: its instructions start "You are the planner" and so on.
   * In a step's args, "$box:<node>" is the box id the last board_layout returned for that plan node ("$box:<node>-label" its
   * label), and "$rev" the last rev.
   */
  byRole?: Partial<Record<'planner' | 'drawer' | 'fixer', Step[]>>
  /** Steps for a turn whose prompt matches (a case-insensitive regular expression), checked in order before steps. */
  byPrompt?: { match: string; steps: Step[] }[]
  /** The pause after each streamed word, and the unit of a wait step. FRIDAY_AGENT_FAKE_DELAY_MS overrides it. Default 0. */
  delayMs?: number
}

/** The box ids the last board_layout returned, by plan node: shared, so a fixer step can name what the drawer drew. */
let boxes: Record<string, string> = {}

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
  /** Says back the prompt the turn got ("$prompt" in a say step), so a check can read the context friday sent. */
  echo: { steps: [{ say: 'Prompt: $prompt' }] },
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
   * AI step 1 (the chat panel's e2e): read the board, stream an answer, run a Task subagent for about a second with two
   * tool calls and a reply, draw a labelled box next to the selection, and answer. FRIDAY_AGENT_FAKE_DELAY_MS=0 runs it
   * at once.
   */
  step1: {
    delayMs: 50,
    steps: [
      { tool: 'board_read', args: {} },
      { say: 'I read the board. The selected box is the queue consumer: it takes jobs off the queue and retries a failed one.' },
      {
        subagent: {
          title: 'Check what the consumer connects to',
          steps: [
            { tool: 'board_read', args: { focus: ['consumer'] } },
            { wait: 8 },
            { say: 'The consumer has no outgoing arrow yet.' },
            { tool: 'board_read', args: {} },
            { wait: 8 },
          ],
          say: 'Nothing is connected to the consumer. A dead-letter queue would sit to its right.',
        },
      },
      { draw: { label: 'Dead-letter queue' } },
      { say: 'I added a "Dead-letter queue" box to the right of the consumer.' },
    ],
  },
  /**
   * The AI step 1 UI's e2e and screenshots (test/ai-step1-e2e.mjs): a streamed answer, two subagents that each take a
   * second or two with their own board reads, and a labelled box drawn next to the selection.
   */
  'step1-ui': {
    delayMs: 45,
    steps: [
      { tool: 'board_read', args: {} },
      { say: 'Queue consumer pulls jobs off the queue and retries a failed job. I will check the retry path and the dead-letter path in parallel.' },
      {
        subagent: {
          title: 'Check the retry policy around the consumer',
          steps: [{ tool: 'board_read', args: { focus: ['consumer'] } }, { wait: 40 }, { say: 'The consumer retries three times.' }, { wait: 40 }],
          say: 'The board says the consumer retries a job three times, 500 ms apart.',
        },
      },
      {
        subagent: {
          title: 'Trace where failed jobs go after the last retry',
          steps: [{ tool: 'board_read', args: {} }, { wait: 40 }, { say: 'No arrow leaves the consumer.' }, { wait: 40 }],
          say: 'Nothing catches a job after its last retry: there is no dead-letter queue yet.',
        },
      },
      { draw: { label: 'Dead-letter queue' } },
      { say: 'Queue consumer retries a failed job three times, 500 ms apart, then drops it, so I drew a box for a dead-letter queue next to it.' },
    ],
  },
  /**
   * The answer cards' e2e (test/answer-cards-e2e.mjs), the FRID-46 mock's story: a question answered in markdown, long
   * enough for a "Full answer" (cardReply.ts) with a code block in it, a follow-up, a whole-board question, and an edit that adds a box.
   */
  cards: {
    delayMs: 30,
    byPrompt: [
      { match: 'safer', steps: [{ tool: 'board_read', args: {} }, { say: 'Not by itself. Tries 4 and 5 add 64 s and 256 s, so one failing job holds its partition for about 5 minutes. Keep 3 tries and add a dead-letter queue.' }] },
      { match: 'dead-letter', steps: [{ tool: 'board_read', args: {} }, { draw: { label: 'Dead-letter queue', below: true } }, { say: 'I added a Dead-letter queue under Queue consumer.' }] },
      { match: 'riskiest', steps: [{ tool: 'board_read', args: {} }, { say: 'The Jobs queue. Every job goes through it and it has one consumer, so one slow charge holds up all the jobs behind it.' }] },
    ],
    steps: [
      { tool: 'board_read', args: {} },
      { say: 'The consumer reads `maxAttempts = 3` from the **Jobs queue** config. A charge that fails on a network error is tried again after 1 s, then 4 s, then 16 s.\n\n- **Why 3:** three tries cover a typical payment-provider blip of under 20 s without holding up the queue.\n- **After the third:** the job is dropped, because nothing on this board catches it.\n\nA dead-letter queue would keep it for a person to look at, with one line in the consumer:\n\n```ts\nqueue.onFailed((job) => deadLetters.add(job, { reason: job.error }))\n```' },
    ],
  },
  /** A tool that fails, so the panel shows a failed row. */
  /** draw: the coordinator hands a drawing to the planner, the drawer and (when the check finds problems) the fixer. */
  draw: {
    steps: [
      { tool: 'draw', args: { request: 'A graph of four nodes, every pair connected.', title: '4-node graph' } },
      { say: 'Drew a 4-node fully connected graph.' },
    ],
    byRole: {
      planner: [
        { tool: 'plan_submit', args: { plan: { title: 'Four nodes', sections: [{ id: 'g', nodes: [{ id: 'a' }, { id: 'b', label: 'B' }] }] } } },
        { tool: 'plan_submit', args: { plan: { title: 'Four nodes', layout: 'network', directed: false, sections: [{ id: 'g', nodes: ['a', 'b', 'c', 'd'].map((n) => ({ id: n, label: 'Node ' + n.toUpperCase() })) }], edges: [['a', 'b'], ['a', 'c'], ['a', 'd'], ['b', 'c'], ['b', 'd'], ['c', 'd']].map(([from, to]) => ({ from, to })) } } },
        { say: 'Planned 4 boxes and 6 lines.' },
      ],
      drawer: [{ tool: 'board_layout', args: {} }, { say: 'Drew the graph.' }],
      fixer: [{ say: 'Layout ok.' }],
    },
  },
  /** draw, where the drawer's words overflow a box and the fixer keeps patching: friday stops it after 2 rounds. */
  'draw-fix': {
    steps: [{ tool: 'draw', args: { request: 'Two boxes.' } }, { say: 'Drew it; one overlap is left.' }],
    byRole: {
      planner: [{ tool: 'plan_submit', args: { plan: { sections: [{ id: 's', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }], edges: [{ from: 'a', to: 'b' }] } } }, { say: 'Planned.' }],
      drawer: [
        { tool: 'board_layout', args: {} },
        { tool: 'board_apply_patch', args: { baseRev: '$rev', put: [{ id: '$box:b-label', text: 'B, now with a name far too long for the box it was sized for' }], summary: 'Renamed B' } },
        { say: 'Drew it.' },
      ],
      fixer: [
        { tool: 'board_apply_patch', args: { baseRev: '$rev', put: [{ id: '$box:b', x: 12, y: 12 }] } },
        { tool: 'board_apply_patch', args: { baseRev: '$rev', put: [{ id: '$box:b', x: 14, y: 14 }] } },
        { tool: 'board_apply_patch', args: { baseRev: '$rev', put: [{ id: '$box:b', x: 400, y: 400 }] } },
        { say: 'Left: B overlaps A.' },
      ],
    },
  },
  /** draw, where the drawer's words overflow six boxes: friday lays the plan out again instead of calling the fixer. */
  'draw-relayout': {
    steps: [{ tool: 'draw', args: { request: 'Six steps in a row.' } }, { say: 'Drew it.' }],
    byRole: {
      planner: [{ tool: 'plan_submit', args: { plan: { sections: [{ id: 's', nodes: ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => ({ id: n, label: 'Step ' + n.toUpperCase() })) }], edges: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'f']].map(([from, to]) => ({ from, to })) } } }, { say: 'Planned.' }],
      drawer: [
        { tool: 'board_layout', args: {} },
        { tool: 'board_apply_patch', args: { baseRev: '$rev', put: ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => ({ id: '$box:' + n + '-label', text: 'Step ' + n.toUpperCase() + ', renamed with far more words than its box can hold' })), summary: 'Renamed the steps' } },
        { say: 'Drew it.' },
      ],
      fixer: [{ say: 'Layout ok.' }],
    },
  },
  failure: { steps: [{ tool: 'board_read', args: {}, fail: true }, { say: 'I could not read the board.' }] },
}

const boardCallId = (n: string) => 'toolu_fake_' + n

const revOf = (text: string): number | null => {
  try {
    const rev = (JSON.parse(text) as { rev?: unknown }).rev
    return typeof rev === 'number' ? rev : null
  } catch {
    return null
  }
}

/** The draw step's patch: a box with a bound label, 40 units right of the first selected element in the prompt. */
function drawPatch(label: string, n: string, baseRev: number, prompt: string, below = false): Record<string, unknown> {
  const m = /^- \S+: \S+.*, x (-?\d+), y (-?\d+), (\d+) × (\d+)$/m.exec(prompt)
  const [x, y, w, h] = m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : [0, 0, 0, 0]
  const id = 'fake_box_' + n
  return {
    baseRev,
    put: [
      { id, type: 'rectangle', x: below ? x - 254 : x + w + 40, y: below ? y + h + 152 : y, width: below ? 216 : 200, height: below ? 72 : 80, ...(below ? { backgroundColor: '#ffc9c9', fillStyle: 'solid' } : {}) },
      { id: id + '_label', type: 'text', text: label, containerId: id },
    ],
    summary: 'Added ' + label,
  }
}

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
      const unit = Number(process.env.FRIDAY_AGENT_FAKE_DELAY_MS ?? scenario.delayMs ?? 0) || 0
      const pause = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve())
      let lastRev = 0
      let prompt = ''
      const fill = (args: Record<string, unknown>) => JSON.parse(JSON.stringify(args)
        .replace(/"\$rev"/g, String(lastRev)).replace(/\$box:([\w-]+)/g, (_, k: string) => boxes[k] ?? (k.endsWith('-label') && boxes[k.slice(0, -6)] ? boxes[k.slice(0, -6)] + '-label' : k))) as Record<string, unknown>
      /** parent: the Task's callId inside a subagent. prefix keeps a subagent's ids apart from its turn's. */
      const run = async (steps: Step[], parent: string | null, prefix: string) => {
        let i = 0
        for (const step of steps) {
          if (interrupted) break
          i++
          const n = prefix + i
          if ('say' in step) {
            const itemId = 'msg_fake_' + n, said = step.say.replace('$prompt', prompt)
            for (const w of said.split(' ')) {
              sink.event({ type: 'text.delta', itemId, text: w + ' ', parentCallId: parent })
              await pause(unit)
            }
            sink.event({ type: 'text.done', itemId, text: said, parentCallId: parent })
          } else if ('wait' in step) {
            await pause(step.wait * unit)
          } else if ('tool' in step || 'draw' in step) {
            const callId = boardCallId(n)
            const tool = 'tool' in step ? step.tool : 'board_apply_patch'
            const args = 'tool' in step ? fill(step.args ?? {}) : drawPatch(step.draw.label, n, lastRev, prompt, step.draw.below)
            sink.event({ type: 'tool.started', callId, name: 'mcp__' + o.mcp.name + '__' + tool, input: args, parentCallId: parent })
            const r = await callTool(tool, args, 'tool' in step && step.withoutCallId ? null : callId)
            const rev = revOf(r.text)
            if (rev != null) lastRev = rev
            if (tool === 'board_layout' && !r.isError) boxes = (JSON.parse(r.text) as { boxes?: Record<string, string> }).boxes ?? {}
            sink.event({ type: 'tool.finished', callId, output: r.text, status: r.isError || ('fail' in step && step.fail) ? 'failed' : 'completed' })
          } else if ('ask' in step) {
            const callId = boardCallId(n)
            sink.event({ type: 'tool.started', callId, name: step.ask.tool, input: { command: step.ask.detail }, parentCallId: parent })
            const decision: ApprovalDecision = await sink.approve({ approvalId: 'approval-' + o.sessionId + '-' + n, callId, parentCallId: parent, tool: step.ask.tool, title: step.ask.title, detail: step.ask.detail, input: { command: step.ask.detail } })
            sink.event({ type: 'tool.finished', callId, output: decision === 'deny' ? 'denied by the person' : 'ok', status: decision === 'deny' ? 'denied' : 'completed' })
          } else if ('write' in step) {
            const callId = boardCallId(n)
            const file = join(o.cwd, step.write.path)
            sink.event({ type: 'tool.started', callId, name: 'Write', input: { file_path: file }, parentCallId: parent })
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, step.write.text)
            sink.event({ type: 'tool.finished', callId, output: 'ok', status: 'completed' })
          } else if ('subagent' in step) {
            const callId = boardCallId(n)
            sink.event({ type: 'tool.started', callId, name: 'Task', input: { description: step.subagent.title }, parentCallId: parent })
            // Claude Code reports a Task twice: its tool_use block, then the system task_started message
            sink.event({ type: 'subagent.started', callId, title: step.subagent.title, parentCallId: parent })
            sink.event({ type: 'subagent.started', callId, title: step.subagent.title, parentCallId: parent })
            await run(step.subagent.steps ?? [], callId, n + '_')
            sink.event({ type: 'text.done', itemId: 'msg_fake_sub_' + n, text: step.subagent.say, parentCallId: callId })
            sink.event({ type: 'subagent.finished', callId, status: interrupted ? 'interrupted' : 'completed', usage: null })
            sink.event({ type: 'tool.finished', callId, output: step.subagent.say, status: 'completed' })
          }
        }
      }
      return {
        async turn(input) {
          interrupted = false
          prompt = input.text
          const role = /^You are the (planner|drawer|fixer)/.exec(o.instructions)?.[1] as 'planner' | 'drawer' | 'fixer' | undefined
          const steps = role && scenario.byRole?.[role] ? scenario.byRole[role]!
            : o.instructions.startsWith('You are a subagent') && scenario.subagentSteps ? scenario.subagentSteps
            : scenario.byPrompt?.find((p) => new RegExp(p.match, 'i').test(input.text))?.steps ?? scenario.steps
          await run(steps, null, '')
          sink.event({
            type: 'turn.finished', status: interrupted ? 'interrupted' : 'completed', usage: { ...(scenario.usage ?? USAGE) },
            model: o.model ?? scenario.model ?? 'fake-sonnet', error: null, providerRef: 'turn_fake',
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
    // the namer only where a test asks for it (FRIDAY_AGENT_FAKE_NAMER=1), so other runs keep each thread's first question
    ...(process.env.FRIDAY_AGENT_FAKE_NAMER === '1' ? { complete: fakeComplete } : {}),
  } as ProviderSessionFactory
}

/**
 * The fake namer: a new thread is named after the first three words of its first question; a later reply renames it
 * (after its own first three words) only when its question says "new topic", else KEEP.
 */
export function fakeName(prompt: string): string {
  const qs = [...prompt.matchAll(/^(New )?Q: (.*)$/gm)]
  const three = (q: string) => q.replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean).slice(0, 3).join(' ')
  const latest = qs.find((m) => m[1])
  if (!latest) return 'Fake ' + three(qs[0]?.[2] ?? 'thread')
  return /new topic/i.test(latest[2]) ? 'Fake ' + three(latest[2].replace(/new topic:?/i, '')) : 'KEEP'
}

export async function fakeComplete(o: CompleteOptions): Promise<CompleteResult> {
  return { text: fakeName(o.prompt), usage: { ...USAGE, inputTokens: 300, outputTokens: 6 }, model: 'fake-haiku' }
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

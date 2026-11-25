// The Claude adapter. It runs the person's own Claude Code, the way t3code runs it: the Agent SDK's query() with
// `pathToClaudeCodeExecutable` set to the binary the ProviderRegistry found, so the CLI does its own sign-in and the
// person's subscription covers it (docs/provider-auth.md §5 and §6; t3code ClaudeAdapterV2.ts:1211-1225, 2584-2630).
// Streaming input keeps one CLI alive for the whole chat, so a session can be interrupted and its model changed
// between turns (t3code ClaudeAdapterV2.ts:2012-2050, 2174).
import { randomUUID } from 'node:crypto'
import type { ApprovalDecision, ChatUsage, ModelOption, PermissionMode } from '../../bridge/types'
import { BOARD_TOOL_NAMES } from '../mcp/tools'
import { SessionLostError, type OpenOptions, type ProviderEvent, type ProviderSession, type ProviderSessionFactory, type SessionSink } from './protocol'

/** The piece of the SDK this adapter uses. A test passes a fake of exactly this shape (test/coordinator-fake-sdk.ts). */
export interface ClaudeQuery extends AsyncIterable<Record<string, unknown>> {
  interrupt(): Promise<unknown>
  setModel?(model?: string): Promise<void>
  setPermissionMode?(mode: string): Promise<void>
}

export interface ClaudeSdk {
  query(p: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }): ClaudeQuery
}

export const CLAUDE_CONVERSATION_NOT_FOUND = 'No conversation found with session ID:'

/** The permission mode a friday mode asks Claude Code for. t3code's map is ClaudeAdapterV2.ts:3639-3660. */
export const permissionModeFor = (mode: PermissionMode): string =>
  mode === 'full-access' ? 'bypassPermissions' : mode === 'accept-edits' ? 'acceptEdits' : 'default'

let sdk: Promise<ClaudeSdk> | null = null
/** Loaded on the first turn, not at launch: a missing SDK must not stop friday from drawing. */
export function loadClaudeSdk(): Promise<ClaudeSdk> {
  sdk ??= import('@anthropic-ai/claude-agent-sdk').then((m) => m as unknown as ClaudeSdk)
  return sdk
}

/** A queue an async iterable reads: the SDK's streaming-input prompt. One per live session. */
function messageQueue() {
  const queue: unknown[] = []
  let wake: (() => void) | null = null
  let closed = false
  const push = (m: unknown) => { queue.push(m); wake?.(); wake = null }
  const close = () => { closed = true; wake?.(); wake = null }
  return {
    push,
    close,
    iterable: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (queue.length) { yield queue.shift(); continue }
          if (closed) return
          await new Promise<void>((r) => (wake = r))
        }
      },
    } as AsyncIterable<unknown>,
  }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** The turn's usage from a result message. costUsd is what the CLI reports for the session; the caller keeps deltas. */
export function usageFrom(result: Record<string, unknown>): ChatUsage {
  const u = (result.usage ?? {}) as Record<string, unknown>
  return {
    inputTokens: num(u.input_tokens),
    outputTokens: num(u.output_tokens),
    cacheReadTokens: num(u.cache_read_input_tokens),
    cacheWriteTokens: num(u.cache_creation_input_tokens),
    costUsd: typeof result.total_cost_usd === 'number' ? result.total_cost_usd : null,
    durationMs: typeof result.duration_ms === 'number' ? result.duration_ms : null,
  }
}

/** SDK message helpers, narrowed by shape rather than by importing 10 000 lines of types. */
type Msg = Record<string, unknown>
const parentOf = (m: Msg) => (typeof m.parent_tool_use_id === 'string' ? m.parent_tool_use_id : null)
const contentOf = (m: Msg): Msg[] => {
  const message = m.message as Record<string, unknown> | undefined
  return Array.isArray(message?.content) ? (message.content as Msg[]) : typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : []
}

export function makeClaudeFactory(loadSdk: () => Promise<ClaudeSdk> = loadClaudeSdk): ProviderSessionFactory {
  return {
    id: 'claude',
    open: (o, sink) => openClaude(o, sink, loadSdk),
    models: async (o) => modelsViaSdk(o, loadSdk),
  }
}

export const claudeFactory = makeClaudeFactory()

async function openClaude(o: OpenOptions, sink: SessionSink, loadSdk: () => Promise<ClaudeSdk>): Promise<ProviderSession> {
  const { query } = await loadSdk()
  const queue = messageQueue()
  const resume = o.resume?.kind === 'claude' ? o.resume : null
  const sessionId = resume?.sessionId ?? randomUUID()
  let mode = o.permissionMode
  let model = o.model
  let interruptRequested = false
  let lastCost: number | null = null
  let turn: { resolve: () => void; reject: (e: Error) => void } | null = null
  let lost = false
  /** Streaming text keys, per lane (the parent Task's callId, or '' for the coordinator itself). */
  const streamMessage = new Map<string, string>()
  const streamItem = new Map<string, string>()
  const streamedBlocks = new Map<string, number>()
  const doneBlocks = new Map<string, number>()

  // A fixed tool set (o.tools): the built-ins in it are the session's whole built-in set (`tools`), which a Task
  // subagent inherits too, so it gets no shell or file tools either; the board tools outside it are removed from the
  // model's context (disallowedTools apply to subagents as well); and strictMcpConfig ignores any other MCP server.
  const isBoard = (n: string) => (BOARD_TOOL_NAMES as readonly string[]).includes(n)
  const mcpName = (n: string) => `mcp__${o.mcp.name}__${n}`
  const only = o.tools ? { builtins: o.tools.filter((n) => !isBoard(n)), board: o.tools.filter(isBoard) } : null
  const allowed = only ? new Set([...only.builtins, ...only.board.map(mcpName)]) : null
  const disallowed = [...(o.disallowedTools ?? []), ...(only ? BOARD_TOOL_NAMES.filter((n) => !only.board.includes(n)).map(mcpName) : [])]

  const options: Record<string, unknown> = {
    model: model ?? undefined,
    cwd: o.cwd,
    env: o.env,
    pathToClaudeCodeExecutable: o.executable,
    permissionMode: permissionModeFor(mode),
    ...(mode === 'full-access' ? { allowDangerouslySkipPermissions: true } : {}),
    includePartialMessages: true,
    ...(resume ? { resume: sessionId } : { sessionId }),
    // The board tools are friday's friday-board MCP server: Claude Code connects to it over HTTP and lists its tools
    // itself. They never ask: `mcp__<server>` allows every tool the server offers, whatever it offers. Everything else
    // follows the mode.
    allowedTools: allowed ? [...allowed] : [`mcp__${o.mcp.name}`],
    ...(only ? { tools: only.builtins, strictMcpConfig: true } : {}),
    mcpServers: { [o.mcp.name]: { type: 'http', url: o.mcp.url, headers: o.mcp.headers } },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: o.instructions },
    settingSources: o.settingSources ?? [],
    ...(o.additionalDirectories?.length ? { additionalDirectories: o.additionalDirectories } : {}),
    ...(disallowed.length ? { disallowedTools: disallowed } : {}),
    canUseTool: async (name: string, input: Record<string, unknown>) => {
      if (allowed && !allowed.has(name)) return { behavior: 'deny' as const, message: 'friday gives this chat only these tools: ' + [...allowed].join(', ') + '.' }
      if (disallowed.includes(name)) return { behavior: 'deny' as const, message: 'friday does not let this agent use ' + name + ' here.' }
      const decision: ApprovalDecision = await sink.approve({
        approvalId: randomUUID(),
        callId: null,
        parentCallId: null,
        tool: name,
        title: titleFor(name),
        detail: detailFor(name, input),
        input,
      })
      if (decision === 'deny') return { behavior: 'deny' as const, message: 'The person denied this tool call in friday.' }
      return { behavior: 'allow' as const, updatedInput: input }
    },
  }

  const q = query({ prompt: queue.iterable, options })

  const finishTurn = (e: ProviderEvent & { type: 'turn.finished' }) => {
    const t = turn
    turn = null
    sink.event(e)
    t?.resolve()
  }

  const consume = async () => {
    try {
      for await (const raw of q) {
        const m = raw as Msg
        const parent = parentOf(m)
        switch (m.type) {
          case 'system': {
            if (m.subtype === 'init') {
              sink.event({ type: 'session.ready', resume: { kind: 'claude', sessionId: String(m.session_id ?? sessionId), cwd: o.cwd }, model: typeof m.model === 'string' ? m.model : model })
            } else if (m.subtype === 'task_started' && typeof m.tool_use_id === 'string') {
              sink.event({ type: 'subagent.started', callId: m.tool_use_id, title: String(m.description ?? m.prompt ?? 'Subagent'), parentCallId: null })
            } else if (m.subtype === 'task_notification' && typeof m.task_id === 'string') {
              const st = m.status === 'completed' ? 'completed' : m.status === 'stopped' ? 'interrupted' : 'failed'
              sink.event({ type: 'subagent.finished', callId: String(m.tool_use_id ?? m.task_id), status: st, usage: null })
            }
            break
          }
          case 'stream_event': {
            // Partial text. Every stream_event has a uuid of its own, so the item is the API message id plus the text
            // block's ordinal in it: the same key the complete assistant message gets below, so the row updates in place.
            const ev = (m.event ?? {}) as Msg
            const delta = (ev.delta ?? {}) as Msg
            const lane = parent ?? ''
            if (ev.type === 'message_start') {
              const id = ((ev.message ?? {}) as Msg).id
              if (typeof id === 'string') streamMessage.set(lane, id)
            } else if (ev.type === 'content_block_start' && ((ev.content_block ?? {}) as Msg).type === 'text') {
              const id = streamMessage.get(lane) ?? String(m.uuid)
              const n = streamedBlocks.get(id) ?? 0
              streamedBlocks.set(id, n + 1)
              streamItem.set(lane, id + ':' + n)
            } else if (ev.type === 'content_block_delta' && delta.type === 'text_delta' && typeof delta.text === 'string') {
              const itemId = streamItem.get(lane) ?? (streamMessage.get(lane) ?? String(m.uuid)) + ':0'
              sink.event({ type: 'text.delta', itemId, text: delta.text, parentCallId: parent })
            }
            break
          }
          case 'assistant': {
            for (const block of contentOf(m)) {
              if (block.type === 'text' && typeof block.text === 'string' && block.text) {
                const id = typeof (m.message as Msg | undefined)?.id === 'string' ? String((m.message as Msg).id) : String(m.uuid)
                const n = doneBlocks.get(id) ?? 0
                doneBlocks.set(id, n + 1)
                sink.event({ type: 'text.done', itemId: id + ':' + n, text: block.text, parentCallId: parent })
              } else if (block.type === 'tool_use' && typeof block.id === 'string') {
                const name = String(block.name)
                sink.event({ type: 'tool.started', callId: block.id, name, input: block.input ?? {}, parentCallId: parent })
                if (name === 'Task' || name === 'Agent') {
                  const input = (block.input ?? {}) as Msg
                  sink.event({ type: 'subagent.started', callId: block.id, title: String(input.description ?? input.prompt ?? 'Subagent'), parentCallId: parent })
                }
              }
            }
            break
          }
          case 'user': {
            for (const block of contentOf(m)) {
              if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
              const text = typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? contentOf({ message: { content: block.content } }).map((b) => (typeof b.text === 'string' ? b.text : '')).join('\n') : ''
              sink.event({ type: 'tool.finished', callId: block.tool_use_id, output: text, status: block.is_error ? 'failed' : 'completed' })
            }
            break
          }
          case 'result': {
            const errors = Array.isArray(m.errors) ? (m.errors as string[]) : []
            const notFound = errors.some((e) => e.includes(CLAUDE_CONVERSATION_NOT_FOUND))
            if (notFound) { lost = true; throw new SessionLostError(errors.find((e) => e.includes(CLAUDE_CONVERSATION_NOT_FOUND)) ?? CLAUDE_CONVERSATION_NOT_FOUND) }
            const usage = usageFrom(m)
            const cost = usage.costUsd
            const turnUsage = { ...usage, costUsd: cost == null ? null : Math.max(0, cost - (lastCost ?? 0)) }
            if (cost != null) lastCost = cost
            const failed = m.is_error === true || (m.subtype !== 'success' && m.subtype !== undefined)
            finishTurn({
              type: 'turn.finished',
              status: interruptRequested ? 'interrupted' : failed ? 'failed' : 'completed',
              usage: turnUsage,
              model,
              error: failed ? (errors[0] ?? String(m.result ?? 'The turn failed.')) : null,
              providerRef: typeof m.uuid === 'string' ? m.uuid : null,
            })
            interruptRequested = false
            break
          }
          default:
            break
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const isLost = lost || err instanceof SessionLostError || message.includes(CLAUDE_CONVERSATION_NOT_FOUND)
      const e = isLost ? new SessionLostError(message) : new Error(message)
      if (turn) { const t = turn; turn = null; t.reject(e) } else sink.event({ type: 'turn.finished', status: 'failed', usage: null, model, error: message, providerRef: null })
    }
  }
  void consume()

  return {
    turn: (input) => new Promise<void>((resolve, reject) => {
      turn = { resolve, reject }
      interruptRequested = false
      const text = input.handoff ? `${input.handoff}\n\n${input.text}` : input.text
      queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: sessionId })
    }),
    async interrupt() {
      interruptRequested = true
      await q.interrupt()
    },
    async setModel(m) {
      model = m
      await q.setModel?.(m ?? undefined)
    },
    async setPermissionMode(m) {
      mode = m
      await q.setPermissionMode?.(permissionModeFor(m))
    },
    async close() {
      queue.close()
      try { await q.interrupt() } catch { /* already gone */ }
    },
  }
}

/** "Run a shell command", "Write a file", for the approval card. */
export function titleFor(name: string): string {
  switch (name) {
    case 'Bash': return 'Run a shell command'
    case 'Write': return 'Write a file'
    case 'Edit': return 'Edit a file'
    case 'MultiEdit': return 'Edit files'
    case 'NotebookEdit': return 'Edit a notebook'
    case 'WebFetch': return 'Read a web page'
    case 'Task':
    case 'Agent': return 'Start a subagent'
    default: return name
  }
}

export function detailFor(name: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  const one = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 160)
  if (name === 'Bash') return one(s('command'))
  if (name === 'Write' || name === 'Edit' || name === 'MultiEdit') return one(s('file_path') + (s('file_paths') ? ' ' + s('file_paths') : ''))
  if (name === 'WebFetch') return one(s('url'))
  return one(JSON.stringify(input))
}

/** The models Claude Code offers, from a query that sends no prompt (t3code ClaudeAdapterV2.ts:520-540). */
async function modelsViaSdk(o: { executable: string; env: Record<string, string> }, loadSdk: () => Promise<ClaudeSdk>): Promise<ModelOption[]> {
  const fallback: ModelOption[] = [
    { id: null, label: 'Default', description: 'The CLI\'s own default model' },
    { id: 'sonnet', label: 'Sonnet', description: null },
    { id: 'opus', label: 'Opus', description: null },
    { id: 'haiku', label: 'Haiku', description: 'The cheapest' },
  ]
  try {
    const { query } = await loadSdk()
    const never = { async *[Symbol.asyncIterator]() { /* no prompt reaches the API */ } } as AsyncIterable<unknown>
    const q = query({ prompt: never, options: { pathToClaudeCodeExecutable: o.executable, env: o.env, settingSources: [], permissionMode: 'default' } }) as ClaudeQuery & { supportedModels?: () => Promise<{ value?: string; displayName?: string; description?: string; id?: string }[]> }
    const list = await q.supportedModels?.()
    await q.interrupt().catch(() => {})
    if (!list?.length) return fallback
    return [{ id: null, label: 'Default', description: 'The CLI\'s own default model' }, ...list.map((m) => ({ id: m.value ?? m.id ?? null, label: m.displayName ?? m.value ?? m.id ?? 'Model', description: m.description ?? null }))]
  } catch {
    return fallback
  }
}

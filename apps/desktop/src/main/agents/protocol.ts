// The contract between friday and a harness adapter. One adapter per CLI (claude.ts: the Claude Agent SDK pointed at
// the person's own claude binary; codex.ts: `codex app-server` over JSON-RPC). Adapters run in the agent host, a
// utility process (host.ts), the way t3code runs its adapters in a backend process apart from Electron's main process
// (apps/desktop/src/backend/DesktopBackendConfiguration.ts:574, ELECTRON_RUN_AS_NODE). An adapter knows the wire
// protocol only. It never touches friday.db: it reports ProviderEvents and asks for approvals, and the main process
// stores and answers (coordinator/service.ts). The board tools are not the adapter's: they are friday's "friday-board"
// MCP server (main/mcp/server.ts), which the harness connects to like any MCP server and discovers tools from.
// docs/coordinator.md and docs/board-mcp.md have the design.
import type { ApprovalDecision, ChatUsage, ModelOption, PermissionMode, ProviderId, ToolStatus } from '../../bridge/types'
import type { Effort } from '../../shared/roles'

/** The native session to resume, as the adapter stored it in sessions.provider_resume. Opaque to everything else. */
export type NativeResume =
  | { kind: 'claude'; sessionId: string; cwd: string }
  | { kind: 'codex'; threadId: string; cwd: string }
  | { kind: 'antigravity'; sessionId: string; cwd: string }

export interface OpenOptions {
  /** friday's session id (sessions.id). */
  sessionId: string
  provider: ProviderId
  /** The binary the ProviderRegistry found (provider_bindings.executable). */
  executable: string
  /** The full child environment: the search path as PATH, the config folder variable only when it is not the default. */
  env: Record<string, string>
  /** The board's working folder: a scratch folder, the project folder, or a subagent's worktree. */
  cwd: string
  /** Claude Code settingSources. Omitted: none (the CLI loads no CLAUDE.md, settings or .mcp.json). */
  settingSources?: ('user' | 'project' | 'local')[]
  /** More folders the agent may read and write without leaving its cwd's rules. */
  additionalDirectories?: string[]
  /**
   * Only friday's board server: no MCP server from the person's settings, plugins or claude.ai connectors. A step with no
   * built-in tools has no tool search, so every connector's tools would load in full (300k+ tokens a request).
   */
  onlyBoardMcp?: boolean
  /** The harness's built-in tools, by name; [] for none (a drawing step needs only the board tools). Omitted: all. */
  builtinTools?: string[]
  /** Tools the agent may not use at all, by the harness's own name (a reading subagent gets no file edits). */
  disallowedTools?: string[]
  /** null: start a new native session. */
  resume: NativeResume | null
  /** null: the CLI's default model. */
  model: string | null
  /** The reasoning effort (Agent SDK options.effort). null or omitted: the model's default. */
  effort?: Effort | null
  /** Claude Code's fast mode (settings.fastMode), for a model that has it. Omitted: off. */
  fast?: boolean
  permissionMode: PermissionMode
  /** friday's coordinator instructions, appended to the harness's own system prompt. */
  instructions: string
  /** The friday-board MCP server for this session: its name, URL and headers (the token, and the session id). */
  mcp: BoardMcpAccess
}

/** How a harness reaches friday's board tools: streamable HTTP on localhost (docs/board-mcp.md). */
export interface BoardMcpAccess { name: string; url: string; headers: Record<string, string> }

/**
 * One event from the harness. Ids are the harness's own: callId is Claude's tool_use id or Codex's item id.
 * parentCallId is set inside a subagent: the callId of the tool call (Claude Task/Agent, Codex collab spawn) that runs it.
 */
export type ProviderEvent =
  /** The native session exists; store resume so the next launch can resume it. */
  | { type: 'session.ready'; resume: NativeResume; model: string | null }
  | { type: 'text.delta'; itemId: string; text: string; parentCallId: string | null }
  /** The complete text of one assistant message (after its deltas, or alone when the harness sends no deltas). */
  | { type: 'text.done'; itemId: string; text: string; parentCallId: string | null }
  | { type: 'tool.started'; callId: string; name: string; input: unknown; parentCallId: string | null }
  | { type: 'tool.finished'; callId: string; output: unknown; status: Exclude<ToolStatus, 'running'> }
  | { type: 'subagent.started'; callId: string; title: string; parentCallId: string | null }
  | { type: 'subagent.finished'; callId: string; status: 'completed' | 'failed' | 'interrupted'; usage: ChatUsage | null }
  /** Running totals while a turn is in progress (Claude reports usage per assistant message). */
  | { type: 'usage'; usage: ChatUsage }
  /** providerRef: the harness's id for the turn (Codex turnId, Claude the result message uuid). */
  | { type: 'turn.finished'; status: 'completed' | 'failed' | 'interrupted'; usage: ChatUsage | null; model: string | null; error: string | null; providerRef: string | null }

export interface ApprovalRequest {
  /** Unique in the session; the adapter's own request id is fine. */
  approvalId: string
  callId: string | null
  parentCallId: string | null
  tool: string
  title: string
  detail: string
  input: unknown
}

/** What the adapter calls back into friday for. */
export interface SessionSink {
  event(e: ProviderEvent): void
  /** Resolves when the person answers (or the turn is interrupted: deny). */
  approve(r: ApprovalRequest): Promise<ApprovalDecision>
}

export interface TurnInput {
  text: string
  /** Set after the native session was lost: friday's own summary of the conversation so far, sent ahead of text. */
  handoff: string | null
}

export interface ProviderSession {
  /** Runs one turn. Events flow to the sink; resolves after turn.finished. Throws SessionLostError when the native session is gone. */
  turn(input: TurnInput): Promise<void>
  interrupt(): Promise<void>
  setModel(model: string | null): Promise<void>
  setPermissionMode(mode: PermissionMode): Promise<void>
  close(): Promise<void>
}

export interface ProviderSessionFactory {
  id: ProviderId
  open(o: OpenOptions, sink: SessionSink): Promise<ProviderSession>
  models(o: { executable: string; env: Record<string, string> }): Promise<ModelOption[]>
  /** One prompt, one reply, no tools and no session kept (a thread's name). Only Claude has it. */
  complete?(o: CompleteOptions): Promise<CompleteResult>
}

/** A one-shot call: the system prompt replaces the harness's own, so the call costs only what it sends. */
export interface CompleteOptions {
  executable: string
  env: Record<string, string>
  cwd: string
  model: string
  system: string
  prompt: string
}

export interface CompleteResult { text: string; usage: ChatUsage | null; model: string | null }

/**
 * The native session cannot be resumed (Claude: "No conversation found with session ID", Codex: thread/resume fails).
 * The caller opens a fresh session and sends a handoff built from friday's own messages (t3code
 * ProviderTurnStartService.ts:1788-1800).
 */
export class SessionLostError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionLostError'
  }
}

/** Messages between the main process and the agent host (utility process). */
export type HostRequest =
  | { type: 'open'; reqId: number; options: OpenOptions }
  | { type: 'turn'; reqId: number; sessionId: string; input: TurnInput }
  | { type: 'interrupt'; reqId: number; sessionId: string }
  | { type: 'setModel'; reqId: number; sessionId: string; model: string | null }
  | { type: 'setPermissionMode'; reqId: number; sessionId: string; mode: PermissionMode }
  | { type: 'close'; reqId: number; sessionId: string }
  | { type: 'models'; reqId: number; provider: ProviderId; executable: string; env: Record<string, string> }
  | { type: 'complete'; reqId: number; provider: ProviderId; options: CompleteOptions }

/** Answers to the host's own requests (approvals). */
export type HostAnswer = { type: 'approval.answer'; reqId: number; decision: ApprovalDecision }

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, Extract<keyof T, K>> : never
/** A request before the host's client numbers it. */
export type HostRequestInput = DistributiveOmit<HostRequest, 'reqId'>

export type HostMessage =
  | { type: 'reply'; reqId: number; ok: true; value?: unknown }
  | { type: 'reply'; reqId: number; ok: false; error: string; lost?: boolean }
  | { type: 'event'; sessionId: string; event: ProviderEvent }
  | { type: 'approval'; reqId: number; sessionId: string; request: ApprovalRequest }
  | { type: 'log'; level: 'info' | 'error'; message: string }
  | HostAnswer

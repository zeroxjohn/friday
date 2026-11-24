// The Codex app-server wire protocol, trimmed by hand from `codex app-server generate-ts` (Codex CLI 0.172.0):
// JSON-RPC over stdio, one JSON object per line. Only the fields friday reads or writes are typed here; the rest of
// each frame is ignored. codex.ts is the adapter, docs/coordinator.md the design.

/** One line from the app-server: a response (id with result or error), a notification (method), or a request to us. */
export interface Frame {
  id?: number
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export type Obj = Record<string, unknown>

export const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
export const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
export const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)

/** Unstable API surface (model/list among them) is gated on this capability. CodexAdapterV2.ts:341. */
export const CLIENT_CAPABILITIES = { experimentalApi: true } as const

/** Who we say we are. friday already introduces itself this way for the sign-in check (providers/adapters.ts interview). */
export const clientInfo = (version: string) => ({ name: 'friday', title: 'friday', version })

export type AskForApproval =
  | 'untrusted'
  | 'on-request'
  | 'never'
  | { granular: { sandbox_approval: boolean; rules: boolean; skill_approval: boolean; request_permissions: boolean; mcp_elicitations: boolean } }

export type ApprovalsReviewer = 'user' | 'auto_review' | 'guardian_subagent'

export type SandboxPolicy =
  | { type: 'dangerFullAccess' }
  | { type: 'readOnly'; networkAccess: boolean }
  | { type: 'workspaceWrite'; writableRoots: string[]; networkAccess: boolean; excludeTmpdirEnvVar: boolean; excludeSlashTmp: boolean }

/** thread/start params we send; thread/resume takes the same fields plus threadId. */
export interface ThreadParams {
  cwd: string
  model?: string
  developerInstructions?: string
  approvalPolicy: AskForApproval
  approvalsReviewer: ApprovalsReviewer
  /** Dotted Codex config keys, mcp_servers.<name> among them. */
  config: Obj
}

/** turn/start params we send. approvalPolicy and sandboxPolicy apply to this turn and the ones after it. */
export interface TurnParams {
  threadId: string
  input: { type: 'text'; text: string; text_elements: [] }[]
  cwd: string
  approvalPolicy: AskForApproval
  approvalsReviewer: ApprovalsReviewer
  sandboxPolicy: SandboxPolicy
  summary: 'auto'
  model?: string
}

export type CommandExecutionDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'
export type FileChangeDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'

export interface CommandApprovalParams {
  threadId: string
  turnId: string
  itemId: string
  /** Set only for subcommand and stdin approvals; itemId alone repeats. */
  approvalId?: string | null
  reason?: string | null
  command?: string | null
  cwd?: string | null
}

export interface FileChangeApprovalParams {
  threadId: string
  turnId: string
  itemId: string
  reason?: string | null
  grantRoot?: string | null
}

export interface PermissionsApprovalParams {
  threadId: string
  turnId: string
  itemId: string
  cwd: string
  reason: string | null
  permissions: Obj
}

/** Token counts as Codex reports them, per turn (last) and for the thread (total). */
export interface TokenUsageBreakdown {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}

/** Item types we act on. Everything else (plan, reasoning, webSearch, imageView …) is ignored by the adapter. */
export const ITEM = {
  agentMessage: 'agentMessage',
  commandExecution: 'commandExecution',
  fileChange: 'fileChange',
  mcpToolCall: 'mcpToolCall',
  collabAgentToolCall: 'collabAgentToolCall',
  subAgentActivity: 'subAgentActivity',
} as const

export const SERVER_REQUEST = {
  command: 'item/commandExecution/requestApproval',
  fileChange: 'item/fileChange/requestApproval',
  permissions: 'item/permissions/requestApproval',
  /** Codex answers a command approval for an exec that also asks for network with one of these. */
  legacyExec: 'execCommandApproval',
  legacyPatch: 'applyPatchApproval',
} as const

export const NOTIFICATION = {
  itemStarted: 'item/started',
  itemCompleted: 'item/completed',
  agentDelta: 'item/agentMessage/delta',
  turnStarted: 'turn/started',
  turnCompleted: 'turn/completed',
  tokenUsage: 'thread/tokenUsage/updated',
  serverRequestResolved: 'serverRequest/resolved',
} as const

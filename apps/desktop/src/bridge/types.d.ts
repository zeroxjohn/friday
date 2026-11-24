// The page's view of the desktop shell: one global, window.fridayDesktop, grouped by namespace.
export interface OpenedFile { path: string; name: string; text: string }
export interface DocState { path: string | null; name: string; dirty: boolean }
export type Theme = 'light' | 'dark'
export type MenuCommand =
  | 'new' | 'open' | 'save' | 'saveAs' | 'undo' | 'redo' | 'duplicate' | 'delete' | 'selectAll'
  | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'zoomFit' | 'theme' | 'help' | 'sidebar' | 'findBoard' | 'settings'

/** One row of the boards list. thumbnail is a data: URL or null. Times are epoch ms. */
export interface BoardSummary {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  rev: number
  elementCount: number
  activity: string
  thumbnail: string | null
  deletedAt: number | null
  /** The coordinator's last message on this board, for the sidebar's preview line. Null when the board has no chat. */
  chat: { text: string; at: number } | null
}

/** An open board: elements is one JSON array (in draw order) so the page parses it once; z[i] is elements[i]'s key. */
export interface BoardData {
  board: BoardSummary
  rev: number
  viewport: { scrollX: number; scrollY: number; zoom: number } | null
  elements: string
  z: string[]
}

export interface ElementPut { id: string; z: string; el: Record<string, unknown> }

/** A scene change against baseRev. put replaces whole elements; del tombstones them. */
export interface PatchArgs {
  id: string
  baseRev: number
  put: ElementPut[]
  del: string[]
  activity?: string
  actor?: string
  commandId?: string
}

export interface PatchResult {
  rev: number
  updatedAt: number
  elementCount: number
  activity: string
  /** Elements another writer changed after baseRev: their stored state (null when deleted). Not applied. */
  conflicts: { id: string; z: string | null; el: Record<string, unknown> | null }[]
}

export type ProviderId = 'claude' | 'codex'
/** unknown: not installed, never checked, or the CLI could not say. */
export type ProviderAuth = 'signed-in' | 'signed-out' | 'unknown'
/** What the CLI reports about its login. Never a token: an email, a plan name, how it signed in. */
export interface ProviderAccount { email: string | null; plan: string | null; method: string | null; org: string | null }

/** One harness as friday last saw it (a provider_bindings row plus the adapter's static facts). */
export interface ProviderStatus {
  id: ProviderId
  name: string
  bindingId: string
  installed: boolean
  executable: string | null
  version: string | null
  configDir: string | null
  auth: ProviderAuth
  account: ProviderAccount | null
  /** A short sentence when the check could not finish. */
  problem: string | null
  install: { command: string; url: string }
  checkedAt: number | null
  checking: boolean
}

/** terminal: the sign-in runs in a terminal inside friday. external: it opened in Terminal.app. */
export type LoginStart = { mode: 'terminal'; terminalId: string; command: string } | { mode: 'external'; command: string }

// ---------- the coordinator: one chat per board, run on the person's own harness (docs/coordinator.md) ----------

/** ask: friday asks before shell commands and file writes (board tools never ask). The other two hand more to the CLI. */
export type PermissionMode = 'ask' | 'accept-edits' | 'full-access'
export type ApprovalDecision = 'allow' | 'allow-session' | 'deny'
export type SessionStatus = 'idle' | 'starting' | 'running' | 'awaiting-approval' | 'error'
export type RunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'interrupted'
export type ToolStatus = 'running' | 'completed' | 'failed' | 'denied'

/** What one turn or one session cost. costUsd is what the CLI reports (API-equivalent on a plan); null when it says nothing. */
export interface ChatUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number | null
  durationMs: number | null
}

/** A sessions row of kind 'coordinator', tied to one board. */
export interface ChatSession {
  id: string
  boardId: string
  provider: ProviderId
  model: string | null
  permissionMode: PermissionMode
  status: SessionStatus
  /** The CLI's own session id (Claude) or thread id (Codex), once known. */
  nativeRef: string | null
  error: string | null
  createdAt: number
  updatedAt: number
}

export interface ChatMessage {
  id: string
  sessionId: string
  seq: number
  role: 'user' | 'assistant' | 'system'
  runId: string | null
  createdAt: number
  text: string
  /** true while text is still arriving. */
  streaming: boolean
  /** user messages: the element ids that were selected when it was sent. */
  selection: string[]
}

/** A turn (one user message to completion) or a subagent inside it (parentRunId). */
export interface ChatRun {
  id: string
  sessionId: string
  parentRunId: string | null
  ordinal: number
  kind: 'turn' | 'subagent'
  title: string
  status: RunStatus
  providerRef: string | null
  baseRev: number | null
  endRev: number | null
  createdAt: number
  startedAt: number | null
  endedAt: number | null
  model: string | null
  usage: ChatUsage | null
  error: string | null
}

export interface ChatToolCall {
  id: string
  runId: string
  messageId: string | null
  /** As the harness names it: Bash, Read, mcp__friday__board_read, commandExecution, … */
  name: string
  /** Short display name: "board.read", "Bash", "Edit file". */
  label: string
  /** One line about the call: the command, the path, the note text. */
  summary: string
  board: boolean
  status: ToolStatus
  input: unknown
  output: unknown
  sceneRev: number | null
  startedAt: number
  endedAt: number | null
}

/** What a link target looked like when the link was made, so the link reads after the element is gone. */
export interface LinkAnchor { type: string; bounds: { x: number; y: number; w: number; h: number }; text: string | null; rev: number }

export interface ChatLink {
  id: string
  boardId: string
  fromKind: 'message' | 'run' | 'tool_call' | 'element'
  fromId: string
  toKind: 'message' | 'run' | 'tool_call' | 'element'
  toId: string
  /** mentions, created, edited, selection */
  role: string
  anchor: LinkAnchor | null
  createdAt: number
}

/** A tool call the harness wants permission for. Answer with coordinator.answer. */
export interface ChatApproval {
  id: string
  boardId: string
  sessionId: string
  runId: string | null
  toolCallId: string | null
  tool: string
  /** "Run a shell command", "Write a file", … */
  title: string
  /** The command or the path, one line. */
  detail: string
  input: unknown
  createdAt: number
}

export interface ChatSnapshot {
  boardId: string
  session: ChatSession | null
  messages: ChatMessage[]
  runs: ChatRun[]
  toolCalls: ChatToolCall[]
  links: ChatLink[]
  approvals: ChatApproval[]
  /** Sum of every finished turn. */
  usage: ChatUsage | null
}

/** Live changes. Each carries the whole row (upsert), except delta, which appends to a streaming message. */
export type ChatEvent =
  | { type: 'session'; boardId: string; session: ChatSession }
  | { type: 'message'; boardId: string; message: ChatMessage }
  | { type: 'delta'; boardId: string; messageId: string; text: string }
  | { type: 'run'; boardId: string; run: ChatRun; usage: ChatUsage | null }
  | { type: 'tool'; boardId: string; toolCall: ChatToolCall }
  | { type: 'link'; boardId: string; link: ChatLink }
  | { type: 'approval'; boardId: string; approval: ChatApproval }
  | { type: 'approval.resolved'; boardId: string; approvalId: string; decision: ApprovalDecision }

/** An agent changed the scene through the board tools. The page applies it as one undo step. */
export interface SceneEvent { boardId: string; rev: number; put: ElementPut[]; del: string[]; runId: string | null; label: string }

export interface ModelOption { id: string | null; label: string; description: string | null }

export interface CoordinatorSettings {
  /** Set CLAUDE_CODE_ENTRYPOINT=friday for Claude Code. Off (unset) by default: the CLI runs as it does in Terminal. */
  claudeEntrypoint: boolean
}

export interface FridayDesktop {
  version: number
  features: readonly string[]
  app: { info(): Promise<{ version: string; electron: string; platform: string }> }
  file: {
    open(): Promise<OpenedFile | null>
    save(args: { path: string | null; text: string; suggestedName?: string }): Promise<{ path: string; name: string } | null>
    pending(): Promise<OpenedFile | null>
    onOpened(fn: (f: OpenedFile) => void): () => void
  }
  boards: {
    list(): Promise<{ boards: BoardSummary[]; trash: BoardSummary[]; activeId: string | null }>
    create(args: { title?: string; elements?: unknown[]; viewport?: BoardData['viewport']; source?: string; activity?: string }): Promise<BoardSummary>
    open(id: string): Promise<BoardData>
    rename(args: { id: string; title: string }): Promise<BoardSummary>
    duplicate(id: string): Promise<BoardSummary>
    trash(id: string): Promise<boolean>
    restore(id: string): Promise<BoardSummary | null>
    purge(id: string): Promise<boolean>
    patch(args: PatchArgs): Promise<PatchResult>
    setView(args: { id: string; viewport: BoardData['viewport']; thumbnail?: Uint8Array }): void
    /** First run only: the old localStorage autosave becomes a board, once. Null when it was already imported. */
    importAutosave(args: { title: string; elements: unknown[]; viewport?: BoardData['viewport'] }): Promise<BoardSummary | null>
    /** Whether this library still has to get a built-in board, once. existing: a board from an earlier build to show instead. */
    seed(name: 'architecture'): Promise<{ due: boolean; existing: string | null }>
    /** Main asks the page to write pending changes now (before quit); the page answers with flushed(). */
    onFlush(fn: () => void): () => void
    flushed(): void
  }
  /** The person's own harness CLIs (Claude Code, Codex): detection, sign-in status, and their sign-in flow. */
  providers: {
    /** What friday last saw. Runs nothing. */
    list(): Promise<ProviderStatus[]>
    /** Detect the CLI and ask who is signed in. Spends no tokens. */
    check(id: ProviderId | 'all'): Promise<ProviderStatus[]>
    /** Start the CLI's own sign-in. cols and rows size the terminal. */
    login(args: { id: ProviderId; cols: number; rows: number }): Promise<LoginStart>
    /** Run the CLI's own sign-out, then check again. The CLI is signed out everywhere, its terminal use included. */
    logout(id: ProviderId): Promise<ProviderStatus>
    input(args: { terminalId: string; data: string }): void
    resize(args: { terminalId: string; cols: number; rows: number }): void
    /** Stop a sign-in terminal. */
    cancel(terminalId: string): Promise<boolean>
    onData(fn: (e: { terminalId: string; data: string }) => void): () => void
    onExit(fn: (e: { terminalId: string; code: number | null }) => void): () => void
    onChanged(fn: (s: ProviderStatus[]) => void): () => void
  }
  /** The board's coordinator chat on the person's own Claude Code or Codex. */
  coordinator: {
    /** Everything stored for the board's chat. session is null until the first message. */
    open(boardId: string): Promise<ChatSnapshot>
    /** Start a turn. selection: element ids selected on the canvas, linked to the message and named in the prompt. */
    send(args: { boardId: string; text: string; selection?: string[] }): Promise<{ runId: string }>
    interrupt(boardId: string): Promise<boolean>
    answer(args: { approvalId: string; decision: ApprovalDecision }): Promise<boolean>
    /** Pick the harness, the model (null: the CLI's default) or the permission mode. Creates the session when needed. */
    configure(args: { boardId: string; provider?: ProviderId; model?: string | null; permissionMode?: PermissionMode }): Promise<ChatSession>
    models(provider: ProviderId): Promise<ModelOption[]>
    settings(): Promise<CoordinatorSettings>
    setSettings(s: Partial<CoordinatorSettings>): Promise<CoordinatorSettings>
    onEvent(fn: (e: ChatEvent) => void): () => void
    onScene(fn: (e: SceneEvent) => void): () => void
  }
  doc: { setState(s: DocState): void }
  theme: { set(t: Theme): void }
  menu: { onCommand(fn: (id: MenuCommand) => void): () => void }
  window: { onFullscreen(fn: (on: boolean) => void): () => void }
  perf: { mark(name: string): void; report(data: Record<string, unknown>): Promise<boolean>; quit(): void }
}

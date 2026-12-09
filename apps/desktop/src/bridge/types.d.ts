// The page's view of the desktop shell: one global, window.fridayDesktop, grouped by namespace.
export interface OpenedFile { path: string; name: string; text: string }
export interface DocState { path: string | null; name: string; dirty: boolean }
import type { ModelRoles, RoleId } from '../shared/roles'
export type { ModelRoles, RoleId }
import type { CellPatch, CompleteReply, EnvInfo, InspectReply, NotebookAskScope, NotebookDoc, NotebookEvent } from '../shared/notebook'
export type { CellPatch, CompleteReply, EnvInfo, InspectReply, NotebookDoc, NotebookEvent }
import type { VideoNow } from '../shared/webEmbed'
export type { VideoNow }

export type Theme = 'light' | 'dark'
export type MenuCommand =
  | 'new' | 'open' | 'save' | 'saveAs' | 'undo' | 'redo' | 'duplicate' | 'delete' | 'selectAll'
  | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'zoomFit' | 'theme' | 'help' | 'sidebar' | 'findBoard' | 'settings' | 'insertImage'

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
  /** The project (code folder) the board's agents run in. Null: a board without code. */
  projectId: string | null
  /** The people of a shared board, as the account's library last said (docs/share-v2.md). Null: only this account has the board. */
  shared: import('@friday/sync').BoardShared | null
}

/** A folder on this machine that boards can run their agents in. Git is optional. */
export interface ProjectSummary {
  id: string
  title: string
  rootPath: string
  /** The normalized origin URL, e.g. github.com/zeroxjohn/friday. Null when the folder is not a git repo or has no origin. */
  repoKey: string | null
  git: boolean
  /** The branch the folder has checked out, when it is a git repo and not detached. */
  branch: string | null
  /** The folder was not found at rootPath the last time friday looked. Agents do not start until it is relinked. */
  missing: boolean
  /** Worktrees with work that is not merged or discarded yet. */
  openWorktrees: number
  createdAt: number
  updatedAt: number
}

export type WorktreeStatus = 'creating' | 'ready' | 'merged' | 'discarded' | 'removed' | 'missing'

/**
 * A writing subagent's checkout: a git worktree on its own branch (friday/<slug>), made from the HEAD of the project's
 * checkout. removed: the folder was cleaned up and the work lives on as the branch.
 */
export interface WorktreeSummary {
  id: string
  projectId: string
  boardId: string | null
  runId: string | null
  title: string
  branch: string
  path: string
  baseSha: string
  endSha: string | null
  targetBranch: string | null
  mergeSha: string | null
  prUrl: string | null
  /** The pull request as gh last reported it. */
  prState: 'open' | 'merged' | 'closed' | null
  /** Files the last merge dry run found in conflict; null when it was clean or never ran. */
  conflictFiles: string[] | null
  /** The merge can be undone: the checkout's HEAD before it is kept at refs/friday/pre-merge/<id>. */
  undoable: boolean
  status: WorktreeStatus
  /** The folder exists on disk. */
  onDisk: boolean
  /** The change against baseSha, committed and uncommitted. */
  files: number
  additions: number
  deletions: number
  createdAt: number
  closedAt: number | null
}

/** What Merge, Open PR and Discard answer. A refusal says why in a sentence and changes nothing. */
export type LandResult =
  | { ok: true; worktree: WorktreeSummary; url?: string }
  | { ok: false; reason: 'busy' | 'dirty' | 'conflict' | 'detached' | 'other-branch' | 'no-remote' | 'no-gh' | 'gone' | 'error'; message: string; files?: string[] }

/** The merge dry run (git merge-tree --write-tree): it writes nothing in the checkout. */
export interface DryRun { clean: boolean; files: string[]; target: string | null; message: string }

/** Worktrees on disk: the size is a warning above maxBytes, never a reason to delete (landing-changes.md §7.12). */
export interface WorktreeStorage { bytes: number; maxBytes: number; over: boolean; count: number; landed: number }

export type RelinkResult =
  | { ok: true; project: ProjectSummary; repaired: number }
  | { ok: false; reason: 'cancelled' | 'not-found' | 'mismatch' | 'needs-confirm' | 'taken'; message: string }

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

export type ProviderId = 'claude' | 'codex' | 'antigravity'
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
  /** User-configured CLI path, when overridden in Settings (null: auto-locate). */
  customExecutable?: string | null
  version: string | null
  configDir: string | null
  auth: ProviderAuth
  account: ProviderAccount | null
  /** A short sentence when the check could not finish. */
  problem: string | null
  install: { command: string; url: string }
  checkedAt: number | null
  checking: boolean
  /** The plan's usage windows, when the CLI could report them (a signed-in Claude Code or Antigravity). Null otherwise. */
  usage: ProviderUsage | null
  /** A usage read is running for this provider. */
  usageChecking: boolean
}

/** One plan window: how much of it is used, 0 to 100, and when it resets (ms since 1970). */
export interface UsageWindow { usedPercent: number; resetsAt: number | null }

/** One pool of models that a plan meters on its own (Antigravity: Gemini, or Claude and GPT), under the CLI's name for it. */
export interface UsageGroup { name: string; fiveHour: UsageWindow | null; sevenDay: UsageWindow | null }

/**
 * What the CLI reports about its plan limits (Claude Code's /usage through the Agent SDK, `agy usage --json`). It asks
 * the usage endpoint itself; friday never reads the login. error: why the read failed, in a sentence.
 * groups: every pool, when the plan has more than one; fiveHour and sevenDay are then the pool with the least left.
 */
export interface ProviderUsage { fiveHour: UsageWindow | null; sevenDay: UsageWindow | null; checkedAt: number; error: string | null; groups?: UsageGroup[] }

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
  /** The account (user id) that wrote it, when it came through sync (docs/share-v2.md): on a shared board, whose message it is. Absent: written on this device. */
  by?: string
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
  /** The model the run ran on, as Claude Code resolved it (claude-opus-5-5). */
  model: string | null
  /** The model role it ran as (shared/roles.ts), its effort and fast mode. null for a run from before roles. */
  role?: RoleId | null
  effort?: string | null
  fast?: boolean
  usage: ChatUsage | null
  error: string | null
  /** The answer card this turn shows in (null for a subagent, and for a turn from before answer cards). */
  cardId: string | null
  /** Another device runs it (sync, docs/sync.md 4.6): this one shows it as it arrives and never stops or ends it. */
  remote?: true
  /** The account (user id) whose run it is, when it came through sync (docs/share-v2.md). Absent: started on this device. */
  by?: string
  /** A subagent run in a project board: its worktree, and its code before and after (base_sha..end_sha). */
  worktreeId: string | null
  baseSha: string | null
  endSha: string | null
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
  fromKind: 'message' | 'run' | 'tool_call' | 'element' | 'code_ref'
  fromId: string
  toKind: 'message' | 'run' | 'tool_call' | 'element' | 'code_ref'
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

/**
 * An answer card: a floating view of the coordinator turns asked about the same shapes (runs whose cardId is its id).
 * It is not a board element. anchor: the element ids it was asked about, empty for a whole-board question. at: its
 * top-left in board units once the person dragged or resized it; null while friday places it beside its shapes. size:
 * its width and height in board units once the person resized it; null while its answer sets its size. scale: its
 * content's scale, fonts included, from a corner resize (1 until then). A hidden card keeps all three, so showCard brings
 * it back where it was.
 */
export interface AnswerCard {
  id: string
  boardId: string
  anchor: string[]
  at: [number, number] | null
  size: [number, number] | null
  scale: number
  createdAt: number
  dismissed: boolean
  /** The thread's short name, from a small model (FRID-111); null until its first reply is named. */
  name: string | null
}

export interface ChatSnapshot {
  boardId: string
  /** The board's answer cards, oldest first: hidden ones too, with dismissed set. */
  cards: AnswerCard[]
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
  | { type: 'card'; boardId: string; card: AnswerCard }
  /** A thread was deleted for good: its card and these runs (with their messages and tool calls) are gone. */
  | { type: 'card.deleted'; boardId: string; cardId: string; runIds: string[] }
  | { type: 'approval.resolved'; boardId: string; approvalId: string; decision: ApprovalDecision }

/**
 * An agent changed the scene through the board tools (boards.onExternalChange). The page applies it as one undo step.
 * from 'sync': another device's change, pulled by sync. The page applies it as no undo step.
 */
/** kept: sync put a copy of this device's version of the notebook with this title beside it (docs/sync.md 3.2). */
export interface SceneEvent { boardId: string; rev: number; put: ElementPut[]; del: string[]; runId: string | null; label: string; from?: 'sync'; kept?: string }

export interface ModelOption { id: string | null; label: string; description: string | null }

export interface CoordinatorSettings {
  /** Set CLAUDE_CODE_ENTRYPOINT=friday for Claude Code. Off (unset) by default: the CLI runs as it does in Terminal. */
  claudeEntrypoint: boolean
}

/** An image to keep: the bytes as imported, the pixel size the page decoded, and a render copy when one is due. */
export interface FilePut {
  bytes: Uint8Array
  name: string
  width: number
  height: number
  /** WebP, at most RENDER_EDGE px on its long side (shared/images.ts). */
  render?: Uint8Array
}

/** A document to keep (docs/files.md): the bytes as dropped and the name they came with. */
export interface DocPut {
  bytes: Uint8Array
  name: string
}

/**
 * A document's page images (main/files/preview.ts): the page count when known, how many pages have an image, page 1's
 * size in px, and where the pages came from: a PDF's own, the PDF LibreOffice made of an Office document, or Quick
 * Look's page 1. Missing via: a list made before friday kept it.
 */
export interface DocPreview {
  pages: number | null
  rendered: number
  width: number
  height: number
  via?: 'pdf' | 'converted' | 'quicklook'
}

/** A stored file (main/files/store.ts). id is the sha256 of the stored bytes. render: a render copy exists. */
export interface FileMeta {
  id: string
  kind: import('../shared/images').ImageKind | import('../shared/docs').DocKind
  mimeType: string
  size: number
  render: boolean
}

export type UpdateAvailable = { status: 'available'; version: string; url: string }
export type UpdateState = UpdateAvailable | { status: 'current'; version: string } | { status: 'error'; message: string }

export interface FridayDesktop {
  version: number
  features: readonly string[]
  /** hostname: this machine's name (os.hostname()), for the agent card. */
  app: {
    info(): Promise<{ version: string; electron: string; platform: string; hostname: string }>
    /** The newest release when it is newer than this build, else null (src/main/update.ts). */
    update(): Promise<UpdateAvailable | null>
    /** Each check's result. manual: the person chose Check for Updates…, so "up to date" and errors are shown too. */
    onUpdate(fn: (e: { state: UpdateState; manual: boolean }) => void): () => void
    /** CHANGELOG.md's text, for Settings → What's new. */
    changelog(): Promise<string>
  }
  file: {
    open(): Promise<OpenedFile | null>
    save(args: { path: string | null; text: string; suggestedName?: string }): Promise<{ path: string; name: string } | null>
    pending(): Promise<OpenedFile | null>
    onOpened(fn: (f: OpenedFile) => void): () => void
  }
  boards: {
    list(): Promise<{ boards: BoardSummary[]; trash: BoardSummary[]; activeId: string | null; projects: ProjectSummary[] }>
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
    /**
     * Whether this library still has to get a built-in board. existing: a board from an earlier build to show instead,
     * or with replace, an unedited older copy to reseed. title: the name for a new copy beside an edited older one.
     */
    seed(name: 'architecture'): Promise<{ due: boolean; existing: string | null; replace?: boolean; title?: string }>
    /** Replace an unedited older copy of a built-in board in place. Null when it was edited meanwhile. */
    reseed(args: { name: 'architecture'; id: string; elements: unknown[] }): Promise<BoardSummary | null>
    /** Main asks the page to write pending changes now (before quit); the page answers with flushed(). */
    onFlush(fn: () => void): () => void
    flushed(): void
    /** The board changed outside the page (an agent on friday's board MCP server). Main already stored it; the page shows it as one undo step. */
    onExternalChange(fn: (e: SceneEvent) => void): () => void
    /** Main asks the page to open this board: a friday://board/<id> link, once the board is in friday.db. */
    onShow(fn: (boardId: string) => void): () => void
  }
  providers: {
    /** What friday last saw. Runs nothing. */
    list(): Promise<ProviderStatus[]>
    /** Detect the CLI and ask who is signed in. Spends no tokens. */
    check(id: ProviderId | 'all'): Promise<ProviderStatus[]>
    /** Start the CLI's own sign-in. cols and rows size the terminal. */
    login(args: { id: ProviderId; cols: number; rows: number }): Promise<LoginStart>
    /** Run the CLI's own sign-out, then check again. The CLI is signed out everywhere, its terminal use included. */
    logout(id: ProviderId): Promise<ProviderStatus>
    /** Set or clear (null) a custom binary path for a provider, then re-check. */
    setPath(args: { id: ProviderId; path: string | null }): Promise<ProviderStatus>
    /** Models offered by a connected provider (discovered from the CLI, or a fallback list). */
    models(id: ProviderId): Promise<ModelOption[]>
    input(args: { terminalId: string; data: string }): void
    resize(args: { terminalId: string; cols: number; rows: number }): void
    /** Stop a sign-in terminal. */
    cancel(terminalId: string): Promise<boolean>
    onData(fn: (e: { terminalId: string; data: string }) => void): () => void
    onExit(fn: (e: { terminalId: string; code: number | null }) => void): () => void
    onChanged(fn: (s: ProviderStatus[]) => void): () => void
  }
  /** Project boards: boards whose agents run in a code folder (docs/project-boards.md). */
  projects: {
    list(): Promise<ProjectSummary[]>
    /** The native folder dialog. Null when cancelled. */
    pickFolder(): Promise<string | null>
    /** A new board in the folder at path: the folder's project is found or made (one project per folder). */
    createBoard(args: { path: string; title?: string }): Promise<{ board: BoardSummary; project: ProjectSummary }>
    /** Look at the folder again: sets or clears missing. */
    check(projectId: string): Promise<ProjectSummary>
    /**
     * Point a moved project at its new folder. path omitted: the folder dialog. The folder must have the same origin URL
     * or the same first commit; a folder without git needs confirm. Repairs the project's worktrees after.
     */
    relink(args: { projectId: string; path?: string; confirm?: boolean }): Promise<RelinkResult>
    /** The board's agents stop using the project. Its worktrees stay until merged or discarded. */
    detach(boardId: string): Promise<BoardSummary>
    /** Open (not merged or discarded) worktrees, newest first; all: closed ones too. */
    worktrees(args: { projectId: string; all?: boolean }): Promise<WorktreeSummary[]>
    /** Merge the worktree's branch into the branch the project's checkout has, then remove the worktree. */
    merge(worktreeId: string): Promise<LandResult>
    /** Push the branch and open a pull request with gh. */
    openPr(worktreeId: string): Promise<LandResult>
    /** Remove the worktree and delete its branch. Uncommitted files are kept first at refs/friday/snapshots/<id>. */
    discard(worktreeId: string): Promise<LandResult>
    /** Would Merge be clean? Writes nothing in the checkout. */
    dryRun(worktreeId: string): Promise<DryRun>
    /** Undo a local merge: reset to the saved HEAD while the merge is still HEAD and the checkout is clean, else git revert -m 1. */
    undoMerge(worktreeId: string): Promise<LandResult>
    /** Size on disk of every open worktree, against the warning limit. */
    storage(): Promise<WorktreeStorage>
    /** Remove the folders of landed (merged, PR merged) and discarded worktrees now. */
    cleanUp(): Promise<{ removed: number }>
    /** A project or a worktree changed (missing, relinked, merged, cleaned up). */
    onChanged(fn: (projects: ProjectSummary[]) => void): () => void
  }
  /**
   * AI step 1: the board's coordinator chat (docs/coordinator.md §3). One Claude session per board; it reads the board
   * and edits it through BoardStore.patch. A subagent's log is the snapshot's messages and toolCalls whose runId is that
   * subagent's run (runs with kind 'subagent').
   */
  coordinator: {
    /** The board's chat as stored: session, messages, runs (turns and subagents), tool calls, links. Starts nothing. */
    open(boardId: string): Promise<ChatSnapshot>
    /**
     * One turn. selection: the element ids selected when the person sent it; they go to the agent as context. cardId: a
     * follow-up in that answer card; without it the turn opens a new card anchored to the selection. videos: where each
     * selected YouTube player is now, by element id, read from the player when the person sent the turn. notebook: the
     * text picked inside a notebook card (its cells, code lines or output), when the person asked about that.
     */
    send(args: { boardId: string; text: string; selection?: string[]; cardId?: string; videos?: Record<string, VideoNow>; notebook?: NotebookAskScope; scale?: number }): Promise<{ runId: string; cardId: string }>
    /** Hide an answer card from the board. It stays in friday.db with its turns; showCard brings it back. */
    dismissCard(cardId: string): Promise<boolean>
    /** Show a hidden answer card on the board again. */
    showCard(cardId: string): Promise<boolean>
    /**
     * Delete a thread for good: its answer card, turns, replies, subagents, messages and tool calls leave friday.db, and a
     * 'card.deleted' event follows. False for an unknown card or one with a turn still working.
     */
    deleteCard(cardId: string): Promise<boolean>
    /** Keep a card where the person dragged it: at, its top-left in board units. */
    moveCard(args: { cardId: string; at: [number, number] }): Promise<boolean>
    /** Keep a card at the size the person resized it to: at, its top-left, and size, its width and height, in board units; scale, its content's. */
    resizeCard(args: { cardId: string; at: [number, number]; size: [number, number]; scale: number }): Promise<boolean>
    /** Stop the running turn and its subagents. */
    interrupt(boardId: string): Promise<boolean>
    /** The model, effort and fast mode of each model role (coordinator, planner, drawer, fixer). */
    roles(): Promise<ModelRoles>
    /** Change roles; the rest keep theirs. Returns every role as stored. A running chat takes it at its next turn. */
    setRoles(roles: Partial<ModelRoles>): Promise<ModelRoles>
    /** Every live change, for every board: filter by boardId. */
    onEvent(fn: (e: ChatEvent) => void): () => void
  }
  /** Image and document files for boards, content-addressed (docs/images.md, docs/files.md). Read them at friday-file://<id>/display, /original or /p<N>. */
  files: {
    /** Store an image; a repeat of the same bytes returns the file stored before. Rejects an empty, unknown or oversized file. */
    put(args: FilePut): Promise<FileMeta>
    /** HEIC/HEIF or TIFF to PNG bytes (macOS sips), for the page to decode. */
    convert(bytes: Uint8Array): Promise<Uint8Array>
    /** The native picker for images and documents, several at once. A file over the size limit comes back with no bytes. */
    pick(): Promise<{ name: string; size: number; bytes: Uint8Array | null }[]>
    /** Store a Word, PowerPoint, Excel, OpenDocument, RTF or PDF file. Rejects an empty, unknown or oversized file with a sentence. */
    putDoc(args: DocPut): Promise<FileMeta>
    /** Open a copy of a stored document, under its name, in the default app. error is a sentence, or null. */
    open(args: { id: string; name: string }): Promise<{ error: string | null }>
    /** A stored document's page images, made on first ask (Quick Look, PDFKit, or LibreOffice when installed). Read them at friday-file://<id>/p<N>. */
    preview(id: string): Promise<DocPreview>
    /** The bytes main read for board_add_files, taken once by the token main gave the page. Rejects an unknown token. */
    staged(token: string): Promise<Uint8Array>
    /** Show a copy of a stored document, under its name, in the macOS Quick Look panel. error is a sentence, or null. */
    quickLook(args: { id: string; name: string }): Promise<{ error: string | null }>
    /** True when LibreOffice is on this Mac, so Office documents get every page (docs/files.md). */
    converter(): Promise<boolean>
  }
  /** Notebook cards: cells in a real .ipynb, one Python kernel per board, uv environments (captain drive handoffs/notebook-spec.md). */
  notebook: {
    create(args: { boardId: string; title?: string }): Promise<NotebookDoc>
    /** at: the board showing it and the path its element holds. A notebook shown on another board moves there. */
    open(notebookId: string, at?: { boardId?: string; path?: string }): Promise<NotebookDoc>
    patch(args: { notebookId: string; patch: CellPatch }): Promise<NotebookDoc>
    /** Renames the notebook and its .ipynb; answers why, changing nothing, when another file has that name. */
    rename(args: { notebookId: string; title: string }): Promise<{ doc: NotebookDoc } | { error: string }>
    /** Writes the notebook now (⌘S); after an outside change, keeps the page's version. */
    save(notebookId: string): Promise<void>
    /** After an outside change, takes the file's version. */
    reload(notebookId: string): Promise<NotebookDoc>
    /** Shows the .ipynb in Finder. */
    reveal(notebookId: string): Promise<void>
    /** Resolves when the cell finishes; outputs arrive as 'output' events while it runs. */
    run(args: { boardId: string; notebookId: string; cellId: string }): Promise<{ ok: boolean; executionCount: number | null; error: string | null }>
    interrupt(boardId: string): Promise<boolean>
    restart(boardId: string): Promise<boolean>
    complete(args: { boardId: string; code: string; cursor: number }): Promise<CompleteReply>
    /** Shift+Tab: the kernel's signature and docstring for the name at the cursor (a UTF-16 offset), or text null. */
    inspect(args: { boardId: string; code: string; cursor: number }): Promise<InspectReply>
    env(boardId: string): Promise<EnvInfo>
    install(args: { boardId: string; packages: string[] }): Promise<{ ok: boolean; error: string | null }>
    setOwnEnv(args: { boardId: string; own: boolean }): Promise<EnvInfo>
    /** Every notebook event, for every board: filter by boardId or notebookId. */
    onEvent(fn: (e: NotebookEvent) => void): () => void
    /** Stops the board's running uv (an install, or the env's first preparation). */
    cancelInstall(boardId: string): Promise<boolean>
    /**
     * The notebook's terminal: the running one with what it printed so far (replay), or a new shell in the board's folder
     * with the board's env active (made first if needed). cols and rows size it.
     */
    termOpen(args: { notebookId: string; cols: number; rows: number }): Promise<{ replay: string; shell: string; cwd: string; envDir: string; fresh: boolean }>
    termInput(args: { notebookId: string; data: string }): void
    termResize(args: { notebookId: string; cols: number; rows: number }): void
    /** Ends the notebook's shell. */
    termClose(notebookId: string): Promise<boolean>
    /** Every terminal's output and exit: filter by notebookId. */
    onTerm(fn: (e: { type: 'data'; notebookId: string; data: string } | { type: 'exit'; notebookId: string; code: number | null }) => void): () => void
  }
  /** Web elements' guest pages (docs/embeds.md). onEscape: Esc was pressed in the guest with this webContents id. */
  web: {
    onEscape(fn: (webContentsId: number) => void): () => void; onZoom(fn: (e: { id: number; step: 1 | -1 | 0 }) => void): () => void
    /** ⌘E was pressed in the guest with this webContents id: open the ask box about the page. */
    onAsk(fn: (webContentsId: number) => void): () => void
    /** A JPEG of the guest page with this webContents id, for its still picture; null when it is not a web element's guest or shows nothing. */
    capture(webContentsId: number): Promise<Uint8Array | null>
  }
  doc: { setState(s: DocState): void }
  theme: { set(t: Theme): void }
  menu: { onCommand(fn: (id: MenuCommand) => void): () => void }
  window: { onFullscreen(fn: (on: boolean) => void): () => void }
  /** The optional friday account (main/auth). Signed out is the default and changes nothing in the app. */
  auth: {
    status(): Promise<AuthStatus>
    /** Opens the sign-in page in the default browser; the friday:// callback finishes it. */
    signIn(): Promise<AuthStatus>
    cancel(): Promise<AuthStatus>
    signOut(): Promise<AuthStatus>
    /** This account's signed-in devices, this one marked current. null: friday-api could not be reached. */
    devices(): Promise<AuthDevice[] | null>
    /** Signs a device out by its session id; returns the list after. */
    revoke(sessionId: string): Promise<AuthDevice[]>
    onChanged(fn: (s: AuthStatus) => void): () => void
  }
  /** Board sync (main/sync, docs/sync.md): runs only while signed in; friday.db stays the main copy either way. */
  sync: {
    status(): Promise<SyncStatus>
    onChanged(fn: (s: SyncStatus) => void): () => void
    /** On the open board, another device's version of count shapes won over this device's, which event seq keeps. */
    onConflict(fn: (c: SyncConflict) => void): () => void
    /** Put the shapes event seq keeps back, as the person's own edit. Once per event: false when nothing was put back. */
    restore(boardId: string, seq: number): Promise<boolean>
    /** A file another device sent (fileId, the sha256 elements name) is in the file store now. */
    onFile(fn: (fileId: string) => void): () => void
    /** The accounts (user ids) that have this shared board open now, this one included. Empty when the board is not the open one or its live socket is down (docs/share-v2.md). */
    presence(boardId: string): Promise<string[]>
    /** The accounts on the open shared board changed. */
    onPresence(fn: (p: { boardId: string; here: string[] }) => void): () => void
    /** This account is no longer on a shared board (its owner removed it, or stopped sharing): the board left this device. */
    onRemoved(fn: (b: { boardId: string; title: string; ownerName: string }) => void): () => void
  }
  /** Snapshot links (main/share.ts, docs/share.md): a frozen copy of a board anyone with the link can view in a browser. */
  share: {
    /** The board's links, and its rev in the account's index (past a link's rev: the board changed since). */
    list(boardId: string): Promise<ShareResult<import('@friday/sync').SnapshotList>>
    /** Pushes what this device has not sent yet, then freezes the board behind a new link. */
    create(a: { boardId: string; expiresAt: number | null; allowImport: boolean }): Promise<ShareResult<import('@friday/sync').Snapshot>>
    /** refreeze: the same link shows the board as it is now. */
    update(a: { id: string; expiresAt?: number | null; allowImport?: boolean; refreeze?: true }): Promise<ShareResult<import('@friday/sync').Snapshot>>
    /** The link stops working at once and its copy is deleted. */
    revoke(id: string): Promise<ShareResult<null>>
    /** Import a copy (friday://import?snapshot=…) could not make the board: the sentence to show. */
    onFailed(fn: (message: string) => void): () => void
    // Sharing v2 (docs/share-v2.md). The four members above are friday 0.20.0's and go when the Share card stops calling them.
    /** Everyone on the board: the owner, the members and the open invites, with the board link and its switch. A board that is not shared has only its owner. */
    people(boardId: string): Promise<ShareResult<import('@friday/sync').BoardPeople>>
    /** Owner only. Invites an email; a second invite of the same email changes nothing. The first invite makes the board shared. */
    invite(a: { boardId: string; email: string }): Promise<ShareResult<import('@friday/sync').BoardPeople>>
    /** Owner only. Removes a member or an open invite. That person's next sync call answers 404, also when nobody is left on the board. */
    remove(a: { boardId: string; email: string }): Promise<ShareResult<import('@friday/sync').BoardPeople>>
    /** A member leaves: the board goes from this account's library on every device. */
    leave(boardId: string): Promise<ShareResult<null>>
    /** Owner only. "Anyone with the link can join": on, a signed-in person who opens the join link (BoardPeople.joinUrl) becomes a member. Off removes nobody. */
    setJoinByLink(a: { boardId: string; on: boolean }): Promise<ShareResult<import('@friday/sync').BoardPeople>>
    /** Owner only. Reset link: a new join link (BoardPeople.joinUrl); the old one answers "not found" from now on. Nobody on the board is removed. */
    resetBoardLink(boardId: string): Promise<ShareResult<import('@friday/sync').BoardPeople>>
    /** The board's offline link, or null when it has none. */
    link(boardId: string): Promise<ShareResult<import('@friday/sync').ShareLink | null>>
    /** Pushes what this device has not sent yet, then returns the board's offline link, made now if there was none (and made live if it was a 0.20.0 link). */
    makeLink(boardId: string): Promise<ShareResult<import('@friday/sync').ShareLink>>
    /** The link answers "not found" from now on. No link is not an error. */
    stopLink(boardId: string): Promise<ShareResult<null>>
    /** A copy from an offline link is a board of this account now (friday://import?snapshot=…): the page opens it and says whose board it came from. */
    onOpened(fn: (c: { boardId: string; title: string; ownerName: string }) => void): () => void
  }
  perf: { mark(name: string): void; report(data: Record<string, unknown>): Promise<boolean>; quit(): void }
}

/** A share call's outcome. error is a sentence for the dialog; signed-out: the account is needed first. */
export type ShareResult<T> = { ok: true; value: T } | { ok: false; error: string; code: 'signed-out' | 'offline' | 'refused' }

export interface AuthUser { id: string; email: string; name: string }
/** persisted: false when the OS has no keychain, so the sign-in lasts only until friday quits. */
export interface AuthStatus { state: 'signed-out' | 'signing-in' | 'signed-in'; user?: AuthUser; error?: string; persisted: boolean }
/** Sync's state, shown in Settings -> Account. blocked stays until sign-out (other-account) or an update (upgrade-required). */
export type SyncState =
  | { state: 'off' }
  | { state: 'idle'; at: number }
  | { state: 'syncing' }
  | { state: 'offline'; retryAt: number }
  | { state: 'blocked'; reason: 'other-account' | 'upgrade-required' }
/** A board that syncs only in part. main/sync/engine.ts names the kinds; the page words the ones it knows. */
export interface SyncProblem { boardId: string; problem: string; count?: number }
export interface SyncStatus { engine: SyncState; problems: SyncProblem[] }
export interface SyncConflict { boardId: string; seq: number; count: number }
export interface AuthDevice { id: string; deviceId: string; name: string; platform: string; createdAt: number; lastSeenAt: number; current: boolean }

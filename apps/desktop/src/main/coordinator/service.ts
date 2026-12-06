// The coordinator's service: one chat per board, and the loop between the page, friday.db and a harness.
// It owns the turn (one user message to completion), maps the harness's events onto rows, answers the harness's
// approvals, and runs the board tools that reach friday's friday-board MCP server (main/mcp/server.ts), on the same
// compare-and-set path the page uses. No page drives it any more: this class is the internal API a future UI calls
// (docs/coordinator.md, "The internal API").
// The adapter contract is agents/protocol.ts; t3code's equivalents are ProviderTurnStartService.ts (a turn),
// ProviderRuntimeRecoveryService.ts (a run orphaned by a restart) and the projection writes in orchestration-v2.
import type {
  ApprovalDecision, ChatApproval, ChatEvent, ChatUsage, ChatSnapshot, CoordinatorSettings, ModelOption, PermissionMode, ProviderId,
  RunStatus, SceneEvent,
} from '../../bridge/types'
import type { BoardMcpAccess, CompleteOptions, CompleteResult, OpenOptions, ProviderEvent } from '../agents/protocol'
import { BOARD_TOOL_NAMES, boardToolName, type BoardToolName } from '../mcp/tools'
import { parsePlan, type DiagramPlan } from '../diagram/plan'
import { DRAWER_INSTRUCTIONS, FIXER_INSTRUCTIONS, FIX_ROUNDS, PLANNER_INSTRUCTIONS } from '../diagram/prompts'
import { fixRound } from '../diagram/rounds'
import { FIXES, lintLayout } from './lint'
import type { BoardStore } from '../boards/store'
import type { WorktreeRow } from '../projects/worktrees'
import type { ProviderRegistry } from '../providers/registry'
import { BoardTools, notebookAskContext, type FileImporter, type Snapshotter, type ToolResult } from './boardTools'
import type { NotebookAskScope } from '../../shared/notebook'
import { fitCardReply, splitHeadline } from './cardReply'
import { NAMER_MODEL, NAMER_SYSTEM, namingPrompt, parseName } from './naming'
import { anchorOf, getElement, readScene } from './elements'
import { wordsOf, type ShapeLike } from '../../shared/shapes'
import { clock, type VideoNow } from '../../shared/webEmbed'
import { COORDINATOR_INSTRUCTIONS, projectCoordinatorInstructions, subagentInstructions } from './instructions'
import type { SessionPlace } from './cwd'
import { gitMaybe } from '../projects/git'
import type { Projects } from '../projects/projects'
import type { WorktreeManager } from '../projects/worktrees'
import { CoordinatorStore, type ResumeState } from './store'
import { normalizeRoles, roleKey, roleProvider, type ModelRoles, type RoleId, type RoleModel } from '../../shared/roles'

/** The settings key that holds the model roles (shared/roles.ts), as JSON. */
export const ROLES_SETTING = 'model.roles'

/** This many layout problems after the drawer, or one with a shape that is not the drawing's, and friday lays the plan out again. */
export const RELAYOUT_AT = 6

/** What the service needs from the agent host (agents/hostClient.ts). A test passes a fake with the same methods. */
export interface AgentHostLike {
  open(o: OpenOptions): Promise<unknown>
  turn(sessionId: string, input: { text: string; handoff: string | null }): Promise<unknown>
  interrupt(sessionId: string): Promise<unknown>
  setModel(sessionId: string, model: string | null): Promise<unknown>
  setPermissionMode(sessionId: string, mode: PermissionMode): Promise<unknown>
  close(sessionId: string): Promise<void>
  models(provider: ProviderId, executable: string, env: Record<string, string>): Promise<unknown>
  /** A one-shot call (a thread's name); null when the harness has none. Omitted: threads keep their first question as their name. */
  complete?(provider: ProviderId, options: CompleteOptions): Promise<CompleteResult | null>
}

export interface ServiceDeps {
  boards: () => BoardStore
  coord: () => CoordinatorStore
  host: () => AgentHostLike
  registry: () => Pick<ProviderRegistry, 'launch'>
  /** The folder a board's session runs in (cwd.ts): never friday's own data folder. */
  cwd: (boardId: string) => string
  emit: (e: ChatEvent) => void
  emitScene: (e: SceneEvent) => void
  /** The friday-board MCP server as a session reaches it (its headers carry the session id). Null before it starts. */
  mcp: (sessionId: string) => BoardMcpAccess | null
  /** Where a board's coordinator runs and what it loads (cwd.ts). Omitted: cwd(boardId), a scratch folder, no settings. */
  place?: (boardId: string) => SessionPlace
  /** Project boards: delegate makes worktrees here, and a subagent's run ends with its work committed. */
  projects?: () => Projects
  worktrees?: () => WorktreeManager
  /** board_snapshot's picture, drawn by the page. Omitted: no window, and board_snapshot says so. */
  snapshot?: Snapshotter
  /** board_add_files: the project folder, the person's view and the page's import. Omitted: the tool says it needs the window. */
  importer?: FileImporter
}

/**
 * A board's coordinator runs with full access, as t3code's "Full access" does (ClaudeAdapterV2.ts:3750-3751,
 * 3814: bypassPermissions + allowDangerouslySkipPermissions): friday's page cannot answer an approval prompt yet,
 * so nothing may wait on one. docs/coordinator.md §3 names the risk.
 */
export const COORDINATOR_PERMISSION_MODE: PermissionMode = 'full-access'

/** File-editing tools: a reading subagent never gets them (project-boards.md §4.1). */
export const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

interface Live {
  boardId: string
  sessionId: string
  /** coordinator: the board's chat. run: a subagent friday started with delegate, in a session of its own. */
  kind: 'coordinator' | 'run'
  parentSessionId: string | null
  /** The folder the open native session runs in. A different one needs a new native session (project-boards.md §3). */
  cwd: string | null
  /** A writing subagent's worktree. */
  worktreeId: string | null
  /** A subagent's run outcome, held until its worktree work is committed (finishSubagent). */
  finalStatus: RunStatus | null
  provider: ProviderId
  resume: ResumeState | null
  open: boolean
  runId: string | null
  /** The last assistant message of the current run: a link points from it. */
  lastAssistantId: string | null
  chain: Promise<unknown>
  approvals: Map<string, (d: ApprovalDecision) => void>
  alwaysAllow: Set<string>
  subagentRuns: Map<string, string>
  /** itemId → the message row id the streaming text is being written into. */
  streaming: Map<string, string>
  /** "name\u0000input" → the tool call row waiting for its board-tool work. */
  pendingCalls: Map<string, string>
  /**
   * "name\u0000input" → a row a board-tool call made before the harness reported the call (the MCP request can beat the
   * tool.started event: they travel by different routes). tool.started adopts it instead of adding a second row.
   */
  earlyCalls: Map<string, string>
  /** The harness's callId → the row it was adopted into. */
  callRows: Map<string, string>
  interruptRequested: boolean
  /** The role selection the open native session was started with (roles.ts roleKey): another one needs a new process. */
  roleKey: string | null
  /** A drawing step (draw): its role, the plan it works from, where it draws, its fix rounds and what it put. */
  step: {
    role: Exclude<RoleId, 'coordinator'>; plan: DiagramPlan | null; near: string | null; fixRounds: number; touched: Set<string>
    /** What board_layout answered: the box ids by plan node, and the region. */
    drawn: { boxes: Record<string, string>; region: unknown } | null
  } | null
}

/** One drawing step's outcome. */
interface StepResult { live: Live; runId: string; status: RunStatus; error: string | null }

const HANDOFF_MESSAGES = 24
const MAX_SELECTION_LINES = 50
const HANDOFF_CHARS = 6000

export class CoordinatorService {
  private live = new Map<string, Live>()
  /** Boards with a draw running, and when it started: one drawing at a time per board. */
  private drawing = new Map<string, number>()
  /** Cached model catalogues per provider + executable, so Settings does not cold-start `agy` repeatedly. */
  private modelCache = new Map<ProviderId, { key: string; models: ModelOption[] }>()
  private tools: BoardTools
  private recovering = false
  /** friday is quitting: the library is about to close, so a turn that ends now must not write to it. */
  private closed = false

  constructor(private deps: ServiceDeps) {
    this.tools = new BoardTools({ boards: deps.boards, coord: deps.coord, scene: (e) => deps.emitScene(e), snapshot: deps.snapshot, importer: deps.importer })
  }

  /** A run left "running" by a quit or a crash is interrupted, not still working (t3code ProviderRuntimeRecoveryService). */
  recover() {
    if (this.recovering) return
    this.recovering = true
    try {
      const n = this.deps.coord().recover()
      if (n) console.log('[friday] coordinator: marked ' + n + ' interrupted run(s) from the last session')
    } finally {
      this.recovering = false
    }
  }

  // ---------- reading ----------

  open(boardId: string): ChatSnapshot {
    const coord = this.deps.coord()
    const found = coord.session(boardId)
    const session = found?.session ?? null
    const live = session ? this.live.get(session.id) : undefined
    const chat = coord.chat(boardId)
    return {
      boardId,
      cards: coord.cards(boardId),
      session: session && live ? { ...session, status: this.live.get(session.id)!.runId ? 'running' as const : session.status } : session,
      messages: chat.messages,
      runs: chat.runs,
      toolCalls: chat.toolCalls,
      links: coord.links(boardId),
      approvals: live ? [...live.approvals.keys()].map((id) => this.approvals.get(id)).filter((a): a is ChatApproval => !!a) : [],
      usage: chat.usage,
    }
  }

  /**
   * Chat rows another device wrote are in friday.db now (sync, docs/sync.md 4.9): the page gets the events a turn here
   * sends, so the agent panel and the answer cards update without a reload. A run arrives with its usage once it ended.
   */
  synced(boardId: string, rows: { put: { kind: string; id: string }[]; del: { kind: string; id: string; card: string | null }[] }) {
    const coord = this.deps.coord()
    for (const { kind, id } of rows.put) {
      const card = kind === 'card' ? coord.card(id) : null
      const session = kind === 'session' ? coord.session(boardId)?.session : null
      const run = kind === 'run' ? coord.run(id) : null
      const message = kind === 'message' ? coord.message(id) : null
      const toolCall = kind === 'tool' ? coord.toolCall(id) : null
      const link = kind === 'link' ? coord.link(id) : null
      if (card) this.deps.emit({ type: 'card', boardId, card })
      if (session?.id === id) this.deps.emit({ type: 'session', boardId, session })
      if (run) this.deps.emit({ type: 'run', boardId, run, usage: run.status === 'running' || run.status === 'queued' ? null : run.usage })
      if (message) this.deps.emit({ type: 'message', boardId, message })
      if (toolCall) this.deps.emit({ type: 'tool', boardId, toolCall })
      if (link) this.deps.emit({ type: 'link', boardId, link })
    }
    for (const d of rows.del) {
      if (d.kind === 'card') this.deps.emit({ type: 'card.deleted', boardId, cardId: d.id, runIds: rows.del.filter((r) => r.kind === 'run' && r.card === d.id).map((r) => r.id) })
    }
  }

  /** The tool call rows for a chat, with their display names, as the page wants them. */
  private approvals = new Map<string, ChatApproval>()

  // ---------- settings and configuration ----------

  configure(a: { boardId: string; provider?: ProviderId; model?: string | null; permissionMode?: PermissionMode }) {
    const coord = this.deps.coord()
    const found = coord.ensureSession(a.boardId, a.provider)
    const session = found.session
    const live = this.liveFor(found.session.id, a.boardId, session.provider, found.resume)
    if (a.provider && a.provider !== session.provider) {
      // a different harness means a different native session: friday's transcript is the only history that carries over
      void this.deps.host().close(session.id)
      live.open = false
      live.resume = null
      live.provider = a.provider
      const binding = coord.ensureSession(a.boardId, a.provider).bindingId
      coord.setSession(session.id, { bindingId: binding, resume: null })
    }
    const resume: ResumeState = { native: live.resume?.native ?? null, model: a.model !== undefined ? a.model : (live.resume?.model ?? null), permissionMode: a.permissionMode ?? live.resume?.permissionMode ?? COORDINATOR_PERMISSION_MODE }
    live.resume = resume
    coord.setSession(session.id, { resume })
    if (live.open) {
      if (a.model !== undefined) void this.deps.host().setModel(session.id, a.model)
      if (a.permissionMode) void this.deps.host().setPermissionMode(session.id, a.permissionMode)
    }
    const after = coord.session(a.boardId)!.session
    this.deps.emit({ type: 'session', boardId: a.boardId, session: after })
    return after
  }

  async models(provider: ProviderId): Promise<ModelOption[]> {
    const launch = await this.deps.registry().launch(provider)
    if (!launch) return [{ id: null, label: 'Default', description: null }]
    const cached = this.modelCache.get(provider)
    if (cached && cached.key === launch.executable) return cached.models
    try {
      const list = (await this.deps.host().models(provider, launch.executable, launch.env)) as ModelOption[]
      if (list.length > 1) this.modelCache.set(provider, { key: launch.executable, models: list })
      return list
    } catch {
      return [{ id: null, label: 'Default', description: null }]
    }
  }

  /** Clear cached model catalogues (called when a provider's sign-in or path changes). */
  clearModelCache(provider?: ProviderId) {
    if (provider) this.modelCache.delete(provider)
    else this.modelCache.clear()
  }

  settings(): CoordinatorSettings {
    return { claudeEntrypoint: this.deps.coord() ? this.getSetting() : false }
  }

  setSettings(s: Partial<CoordinatorSettings>): CoordinatorSettings {
    if (typeof s.claudeEntrypoint === 'boolean') this.deps.boards().setSetting('coordinator.entrypoint', s.claudeEntrypoint ? '1' : '0')
    return this.settings()
  }

  /** The model roles as stored, with the defaults (shared/roles.ts DEFAULT_ROLES) for anything not set. */
  roles(): ModelRoles {
    return normalizeRoles(this.deps.boards().getSetting(ROLES_SETTING))
  }

  /** Change some roles. A chat that is open takes the new coordinator role at its next turn. */
  setRoles(patch: Partial<ModelRoles>): ModelRoles {
    const next = normalizeRoles({ ...this.roles(), ...patch })
    this.deps.boards().setSetting(ROLES_SETTING, JSON.stringify(next))
    return next
  }

  /** What a session opens with for a role: Claude takes model, effort and fast; Antigravity takes model and effort (thought_level). */
  private roleOptions(provider: ProviderId, r: RoleModel) {
    if (provider === 'claude') return { model: r.model, effort: r.effort, fast: r.fast }
    if (provider === 'antigravity') return { model: r.model, effort: r.effort, fast: undefined }
    return { model: null, effort: null, fast: undefined }
  }

  /** Target provider for a role: honours Antigravity/Claude roles while keeping an explicit Codex session on Codex. */
  private providerForRole(current: ProviderId, r: RoleModel): ProviderId {
    const wanted = roleProvider(r)
    if (current === 'codex' && wanted === 'claude') return 'codex'
    return wanted
  }

  private missingMessage(provider: ProviderId): string {
    const name = provider === 'antigravity' ? 'Antigravity' : provider === 'codex' ? 'Codex' : 'Claude Code'
    return `${name} is not installed. Open Settings (⌘,) to configure it.`
  }

  private getSetting(): boolean {
    return this.deps.boards().getSetting('coordinator.entrypoint') === '1'
  }

  // ---------- a turn ----------

  /** scale: a new card's content scale, for the zoom it was asked at (answers.ts cardScale); a follow-up keeps its card's. */
  async send(a: { boardId: string; text: string; selection?: string[]; cardId?: string; videos?: Record<string, VideoNow>; notebook?: NotebookAskScope; scale?: number }): Promise<{ runId: string; cardId: string }> {
    const text = a.text.trim()
    if (!text) throw new Error('Type a message first.')
    const coord = this.deps.coord()
    const board = this.deps.boards().get(a.boardId)
    if (!board) throw new Error('That board is gone.')
    const found = coord.ensureSession(a.boardId)
    const session = found.session
    const live = this.liveFor(session.id, a.boardId, session.provider, found.resume)
    const rev = (this.deps.boards().db.prepare('SELECT rev FROM boards WHERE id = ?').get(a.boardId) as { rev: number } | undefined)?.rev ?? 0

    const selection = (a.selection ?? []).slice(0, 200)
    // a follow-up stacks in its card; any other turn opens a card anchored to what it was asked about
    const prior = a.cardId ? coord.card(a.cardId) : null
    if (a.cardId && (!prior || prior.boardId !== a.boardId || prior.dismissed)) throw new Error('That answer card is closed.')
    const card = prior ?? coord.addCard({ boardId: a.boardId, anchor: selection, scale: a.scale })
    const run = coord.addRun({ sessionId: session.id, boardId: a.boardId, kind: 'turn', baseRev: rev, title: text.replace(/\s+/g, ' ').slice(0, 80), bindingId: found.bindingId, cardId: card.id })
    const user = coord.addMessage({ sessionId: session.id, role: 'user', text, selection, runId: run.id })
    for (const id of selection) {
      const el = getElement(this.deps.boards(), a.boardId, id)
      if (!el) continue
      coord.addLink({ boardId: a.boardId, fromKind: 'message', fromId: user.id, toKind: 'element', toId: id, role: 'selection', anchor: anchorOf(el, rev) })
      const link = coord.links(a.boardId).find((l) => l.fromKind === 'message' && l.fromId === user.id && l.toId === id)
      if (link) this.deps.emit({ type: 'link', boardId: a.boardId, link })
    }
    live.runId = run.id
    live.lastAssistantId = user.id
    live.interruptRequested = false

    if (!prior) this.deps.emit({ type: 'card', boardId: a.boardId, card })
    this.deps.emit({ type: 'message', boardId: a.boardId, message: user })
    this.deps.emit({ type: 'run', boardId: a.boardId, run, usage: null })
    this.setStatus(a.boardId, live, 'starting')

    const picked = a.notebook ? await notebookAskContext(a.boardId, a.notebook) : ''
    const prompt = [text, selection.length ? this.selectionContext(a.boardId, selection, a.videos) : '', picked].filter(Boolean).join('\n\n')
    live.chain = live.chain.then(() => this.drive(live, run.id, prompt)).catch((err: Error) => this.failRun(live, run.id, err.message))
    return { runId: run.id, cardId: card.id }
  }

  /** Each card's naming, one call after another, so two quick replies never name a thread out of order. */
  private naming = new Map<string, Promise<void>>()

  /**
   * Name a card's thread after a reply (naming.ts): its first reply names it, a later one renames it only when the
   * small model judges the topic moved a lot. It never holds up a turn, and a failure keeps the name it had.
   */
  nameThread(cardId: string): Promise<void> {
    const next = (this.naming.get(cardId) ?? Promise.resolve()).then(() => this.renameIfMoved(cardId)).catch((err: Error) => console.error('[friday] naming: ' + err.message))
    this.naming.set(cardId, next)
    return next
  }

  private async renameIfMoved(cardId: string) {
    const coord = this.deps.coord(), host = this.deps.host()
    const card = coord.card(cardId)
    const chain = coord.cardChain(cardId)
    if (!card || !host.complete || chain.length === 0 || chain.length <= coord.namedTurns(cardId)) return
    const launch = await this.deps.registry().launch('claude')
    if (!launch) return
    const turns = chain.map((t) => ({ question: t.question, headline: splitHeadline(t.reply).headline }))
    const t0 = Date.now()
    const out = await host.complete('claude', {
      executable: launch.executable, env: launch.env, cwd: this.deps.cwd(card.boardId),
      model: NAMER_MODEL, system: NAMER_SYSTEM, prompt: namingPrompt(turns, card.name),
    })
    if (!out) return
    const verdict = parseName(out.text)
    const u = out.usage
    console.log('[friday] naming: ' + (card.name === null ? 'named' : 'checked') + ' a thread of ' + turns.length + ' repl' + (turns.length === 1 ? 'y' : 'ies')
      + ' → ' + JSON.stringify(out.text.trim().slice(0, 60)) + (u ? ' · in ' + u.inputTokens + ', cache ' + (u.cacheReadTokens + u.cacheWriteTokens) + ', out ' + u.outputTokens + (u.costUsd != null ? ', $' + u.costUsd.toFixed(5) : '') : '') + ' · ' + (Date.now() - t0) + ' ms')
    if (!verdict) return
    const named = coord.nameCard(cardId, 'name' in verdict ? verdict.name : card.name, turns.length)
    if (named) this.deps.emit({ type: 'card', boardId: named.boardId, card: named })
  }

  /**
   * The person dragged a card: it stays at at (its top-left in board units) and friday never places it again. False for
   * a hidden or unknown card.
   */
  moveCard(a: { cardId: string; at: [number, number] }): boolean {
    const card = this.deps.coord().moveCard(a.cardId, a.at)
    if (!card || card.dismissed) return false
    this.deps.emit({ type: 'card', boardId: card.boardId, card })
    return true
  }

  /**
   * The person resized a card: it keeps that size and its content's scale, and stays at at (both in board units). friday
   * never sizes or places it again. False for a hidden or unknown card.
   */
  resizeCard(a: { cardId: string; at: [number, number]; size: [number, number]; scale?: number }): boolean {
    const card = this.deps.coord().resizeCard(a.cardId, a.at, a.size, a.scale ?? 1)
    if (!card || card.dismissed) return false
    this.deps.emit({ type: 'card', boardId: card.boardId, card })
    return true
  }

  /** Hide an answer card from the board. It stays in friday.db, and its turns stay in the chat and in the agent card. */
  dismissCard(cardId: string): boolean {
    const card = this.deps.coord().dismissCard(cardId)
    if (!card) return false
    this.deps.emit({ type: 'card', boardId: card.boardId, card })
    return true
  }

  /**
   * Delete a thread for good (the agent card's Delete): its answer card, its turns and their replies, subagents, messages
   * and tool calls leave friday.db. False for an unknown card, or one with a turn still working (stop it first).
   */
  deleteCard(cardId: string): boolean {
    const gone = this.deps.coord().deleteCard(cardId)
    if (!gone) return false
    this.deps.emit({ type: 'card.deleted', boardId: gone.boardId, cardId, runIds: gone.runIds })
    return true
  }

  /** Show a hidden answer card on the board again (a click on its turn's row in the agent card). */
  showCard(cardId: string): boolean {
    const card = this.deps.coord().showCard(cardId)
    if (!card) return false
    this.deps.emit({ type: 'card', boardId: card.boardId, card })
    return true
  }

  /**
   * The selection as the model reads it: the ids, then one line per element (type, label, bounds), so a question about
   * the selection needs no board_read. "- consumer: rectangle "Consumer", x 0, y 0, 160 × 80". A web element adds its
   * address, and a video where the person is in it: videos (read from the player at send), else its last saved time.
   * "- w1: web "Intro to X", x 0, y 0, 640 × 404, YouTube video https://youtu.be/abc, at 12:34 of 45:10, paused"
   */
  private selectionContext(boardId: string, ids: string[], videos: Record<string, VideoNow> = {}): string {
    const rows = readScene(this.deps.boards(), boardId).rows.map((r) => r.el)
    const byId = new Map(rows.map((el) => [String(el.id), el]))
    const shapes = rows as unknown as ShapeLike[], shapeById = byId as unknown as Map<string, ShapeLike>
    // a shape's label is the words written in it: its bound text, or the grouped texts inside it (title / subtitle)
    const labelOf = (el: Record<string, unknown>) => {
      const own = typeof el.text === 'string' ? el.text : el.type === 'web' && typeof el.title === 'string' ? el.title : ''
      const t = (own || wordsOf(el as unknown as ShapeLike, shapeById, shapes).join(' / ')).replace(/\s+/g, ' ').trim()
      return t ? ' "' + (t.length > 80 ? t.slice(0, 79) + '…' : t) + '"' : ''
    }
    const n = (v: unknown) => Math.round(typeof v === 'number' && Number.isFinite(v) ? v : 0)
    const lines = ids.slice(0, MAX_SELECTION_LINES).map((id) => {
      const el = byId.get(id)
      if (!el) return '- ' + id + ': not on the board any more'
      const line = '- ' + id + ': ' + String(el.type) + labelOf(el) + ', x ' + n(el.x) + ', y ' + n(el.y) + ', ' + n(el.width) + ' × ' + n(el.height)
      if (el.type !== 'web') return line
      if (el.kind !== 'youtube') return line + ', web page ' + String(el.url ?? '')
      const now = videos[id], saved = Number(el.videoTime) || 0
      const at = now ? ', at ' + clock(now.time) + (now.duration ? ' of ' + clock(now.duration) : '') + (now.playing ? ', playing' : ', paused')
        : saved > 0 ? ', at ' + clock(saved) + ' when last saved' : ''
      return line + ', YouTube video ' + String(el.url ?? '') + at
    })
    if (ids.length > MAX_SELECTION_LINES) lines.push('- and ' + (ids.length - MAX_SELECTION_LINES) + ' more (ids above)')
    return '(Selected on the board: ' + ids.join(', ') + ')\n' + lines.join('\n')
  }

  private async drive(live: Live, runId: string, text: string) {
    if (this.closed) return
    const coord = this.deps.coord()
    const host = this.deps.host()
    const role = this.roles().coordinator
    const targetProvider = this.providerForRole(live.provider, role)
    let handoff: string | null = null
    if (live.provider !== targetProvider) {
      if (live.open) await host.close(live.sessionId)
      live.open = false
      live.provider = targetProvider
      live.resume = live.resume ? { ...live.resume, native: null } : null
      coord.setSession(live.sessionId, { bindingId: coord.bindingFor(targetProvider), resume: live.resume })
      if (coord.messages(live.sessionId).length > 1) handoff = this.handoff(live.sessionId)
    }
    const launch = await this.deps.registry().launch(live.provider)
    if (!launch) throw new Error(this.missingMessage(live.provider))
    const mcp = this.deps.mcp(live.sessionId)
    if (!mcp) throw new Error("friday's board server is not running, so the coordinator has no board tools.")
    const env: Record<string, string> = { ...launch.env }
    if (live.provider === 'claude' && this.getSetting()) env.CLAUDE_CODE_ENTRYPOINT = 'friday'
    else delete env.CLAUDE_CODE_ENTRYPOINT
    const place = this.place(live.boardId)
    if (place.missing) throw new Error('The project folder ' + place.cwd + ' is missing. Locate it in the sidebar, or detach the board from the project.')
    // Claude Code's own tools, every one of them, and the board tools. delegate needs a project folder to put a worktree
    // in, so a board without a project does not offer it.
    const where = {
      cwd: place.cwd, settingSources: place.settingSources, additionalDirectories: place.additionalDirectories,
      // the coordinator hands diagram work on with draw: the planner's and the drawer's tools are not its own
      disallowedTools: [...(place.mode === 'project' ? [] : ['delegate']), 'plan_submit', 'board_layout'].map((t) => `mcp__${mcp.name}__${t}`),
      instructions: place.mode === 'project' ? projectCoordinatorInstructions({ title: place.projectTitle ?? '', root: place.cwd }) : COORDINATOR_INSTRUCTIONS,
    }
    if (live.resume && live.resume.permissionMode !== COORDINATOR_PERMISSION_MODE && !live.open) {
      // a chat from before full access was the default still holds 'ask', and nothing in the page can answer an approval
      live.resume = { ...live.resume, permissionMode: COORDINATOR_PERMISSION_MODE }
      coord.setSession(live.sessionId, { resume: live.resume })
    }
    // the cwd is part of the native session's identity: a board that moved into (or out of) a project, or a project
    // folder that was relinked, gets a new native session with friday's own transcript as the handoff
    const nativeCwd = (live.resume?.native as { cwd?: string } | null | undefined)?.cwd ?? coord.sessionCwd(live.sessionId)
    const moved = live.open ? live.cwd !== place.cwd : !!nativeCwd && nativeCwd !== place.cwd
    if (moved) {
      if (live.open) await host.close(live.sessionId)
      live.open = false
      live.resume = live.resume ? { ...live.resume, native: null } : null
      if (live.resume) coord.setSession(live.sessionId, { resume: live.resume })
      if (coord.messages(live.sessionId).length > 1) handoff = this.handoff(live.sessionId).replace('The CLI session that held this chat is gone', 'The chat moved to a new working folder (' + place.cwd + ')')
    }
    // the coordinator runs on its role (Settings → Models). Effort and fast mode are fixed when the CLI starts, so a
    // changed role reopens the native session, resumed: the conversation carries over (t3code canApplyClaudeSelectionLive)
    const opts = this.roleOptions(live.provider, role)
    if (live.open && live.roleKey !== roleKey(role)) {
      await host.close(live.sessionId)
      live.open = false
    }
    if (!live.open) {
      await host.open({
        sessionId: live.sessionId, provider: live.provider, executable: launch.executable, env, ...where,
        resume: (live.resume?.native ?? null) as OpenOptions['resume'], ...opts,
        permissionMode: live.resume?.permissionMode ?? COORDINATOR_PERMISSION_MODE, mcp,
      })
      live.open = true
      live.roleKey = roleKey(role)
      live.cwd = place.cwd
      coord.setSession(live.sessionId, { cwd: place.cwd })
    }
    coord.updateRun(runId, { status: 'running', startedAt: Date.now(), ...(live.provider === 'claude' || live.provider === 'antigravity' ? { role: { ...role, role: 'coordinator' as const } } : {}) })
    this.deps.emit({ type: 'run', boardId: live.boardId, run: coord.runs(live.sessionId).find((r) => r.id === runId)!, usage: null })
    this.setStatus(live.boardId, live, 'running')
    try {
      await host.turn(live.sessionId, { text, handoff })
    } catch (err) {
      if ((err as { lost?: boolean }).lost) {
        // The native session is gone. Start a fresh one and hand over friday's own transcript (t3code
        // ProviderTurnStartService.ts:1788-1800, strategy "full_thread_summary").
        live.open = false
        live.resume = live.resume ? { ...live.resume, native: null } : null
        if (live.resume) coord.setSession(live.sessionId, { resume: live.resume })
        handoff = this.handoff(live.sessionId)
        await host.open({
          sessionId: live.sessionId, provider: live.provider, executable: launch.executable, env, ...where,
          resume: null, ...opts, permissionMode: live.resume?.permissionMode ?? COORDINATOR_PERMISSION_MODE, mcp,
        })
        live.open = true
        await host.turn(live.sessionId, { text, handoff })
        return
      }
      throw err
    } finally {
      const run = coord.runs(live.sessionId).find((r) => r.id === runId)
      if (run && (run.status === 'running' || run.status === 'queued')) coord.updateRun(runId, { status: 'completed', endedAt: Date.now() })
      if (live.runId === runId) live.runId = null
      this.setStatus(live.boardId, live, 'idle')
    }
  }

  private failRun(live: Live, runId: string, message: string) {
    if (this.closed) return
    try {
      this.recordFailure(live, runId, message)
    } catch (err) {
      // the library may already be closed (friday quitting mid-turn); the run is marked interrupted at the next launch
      console.error('[friday] could not record a failed run', err)
    }
  }

  private recordFailure(live: Live, runId: string, message: string) {
    const coord = this.deps.coord()
    this.endSubagents(live, 'failed')
    coord.updateRun(runId, { status: 'failed', endedAt: Date.now(), error: message })
    const sys = coord.addMessage({ sessionId: live.sessionId, role: 'system', text: message, runId })
    this.deps.emit({ type: 'message', boardId: live.boardId, message: sys })
    const run = coord.runs(live.sessionId).find((r) => r.id === runId)
    if (run) this.deps.emit({ type: 'run', boardId: live.boardId, run, usage: null })
    this.setStatus(live.boardId, live, 'error')
    this.deps.emit({ type: 'session', boardId: live.boardId, session: { ...coord.session(live.boardId)!.session, status: 'error', error: message } })
    live.runId = null
  }

  /** A short summary of friday's own transcript, sent when a native session is gone. */
  private handoff(sessionId: string): string {
    const messages = this.deps.coord().messages(sessionId).slice(-HANDOFF_MESSAGES)
    const lines: string[] = []
    let used = 0
    for (const m of messages) {
      const who = m.role === 'user' ? 'Person' : m.role === 'assistant' ? 'You' : 'friday'
      const line = who + ': ' + m.text.replace(/\s+/g, ' ').trim()
      if (used + line.length > HANDOFF_CHARS) break
      used += line.length
      lines.push(line)
    }
    return 'The CLI session that held this chat is gone, so friday started a new one. This is the chat so far, from friday\'s own records:\n\n' + lines.join('\n') + '\n\nContinue from here.'
  }

  // ---------- interrupt and approvals ----------

  async interrupt(boardId: string): Promise<boolean> {
    const found = this.deps.coord().session(boardId)
    if (!found) return false
    const live = this.live.get(found.session.id)
    if (!live) return false
    live.interruptRequested = true
    for (const [id, resolve] of live.approvals) {
      resolve('deny')
      live.approvals.delete(id)
      this.approvals.delete(id)
      this.deps.emit({ type: 'approval.resolved', boardId, approvalId: id, decision: 'deny' })
    }
    try { await this.deps.host().interrupt(live.sessionId) } catch { /* the host may be gone */ }
    // stopping the coordinator stops the subagents it started (t3code: thread-sidebar.md:289-301)
    for (const child of this.live.values()) {
      if (child.parentSessionId !== live.sessionId) continue
      child.interruptRequested = true
      for (const [id, resolve] of child.approvals) { resolve('deny'); child.approvals.delete(id); this.approvals.delete(id) }
      try { await this.deps.host().interrupt(child.sessionId) } catch { /* gone */ }
    }
    return true
  }

  answer(a: { approvalId: string; decision: ApprovalDecision }): boolean {
    const approval = this.approvals.get(a.approvalId)
    if (!approval) return false
    const live = this.live.get(approval.sessionId)
    const resolve = live?.approvals.get(a.approvalId)
    if (!live || !resolve) return false
    if (a.decision === 'allow-session' && live) live.alwaysAllow.add(approval.tool)
    live.approvals.delete(a.approvalId)
    this.approvals.delete(a.approvalId)
    this.deps.emit({ type: 'approval.resolved', boardId: approval.boardId, approvalId: a.approvalId, decision: a.decision })
    resolve(a.decision)
    this.setStatus(live.boardId, live, 'running')
    return true
  }

  // ---------- the host's events ----------

  /** An event from the harness for one chat. Called by the agent host client (and by a test's fake host). */
  onHostEvent(sessionId: string, e: ProviderEvent) {
    const live = this.live.get(sessionId)
    if (!live) return
    const coord = this.deps.coord()
    switch (e.type) {
      case 'session.ready': {
        const resume: ResumeState = {
          native: e.resume, model: e.model ?? live.resume?.model ?? null,
          permissionMode: live.resume?.permissionMode ?? COORDINATOR_PERMISSION_MODE,
        }
        live.resume = resume
        coord.setSession(sessionId, { resume })
        if (live.kind === 'run') return
        const session = coord.session(live.boardId)?.session
        if (session) this.deps.emit({ type: 'session', boardId: live.boardId, session })
        return
      }
      case 'text.delta': {
        const messageId = this.messageFor(live, e.itemId, e.parentCallId)
        this.deps.emit({ type: 'delta', boardId: live.boardId, messageId, text: e.text })
        return
      }
      case 'text.done': {
        const messageId = this.messageFor(live, e.itemId, e.parentCallId)
        const runId = e.parentCallId ? live.subagentRuns.get(e.parentCallId) ?? live.runId : live.runId
        // a reply on the card leads with its headline: the rest is stored under "Full answer", which the card shows as Details
        const text = e.parentCallId || live.kind === 'run' ? e.text : fitCardReply(e.text)
        const existing = coord.messages(sessionId).find((m) => m.id === messageId)
        if (existing) {
          // the streaming message already exists only in the page: replace it with the stored row
          this.deps.emit({ type: 'message', boardId: live.boardId, message: { ...existing, text } })
          return
        }
        const row = coord.addMessage({ id: messageId, sessionId, role: 'assistant', text, runId })
        live.streaming.delete(e.itemId)
        if (!e.parentCallId) live.lastAssistantId = row.id
        this.deps.emit({ type: 'message', boardId: live.boardId, message: row })
        return
      }
      case 'tool.started': {
        const runId = e.parentCallId ? live.subagentRuns.get(e.parentCallId) ?? null : live.runId
        if (!runId) return
        const id = runId + ':' + e.callId
        if (coord.toolCall(id)) return
        const key = (boardToolName(e.name) ?? e.name) + '\u0000' + JSON.stringify(e.input ?? {})
        const early = live.earlyCalls.get(key)
        if (early) {
          live.earlyCalls.delete(key)
          live.callRows.set(e.callId, early)
          return
        }
        const row = coord.addToolCall({ id, runId, name: e.name, input: e.input })
        live.pendingCalls.set(key, row.id)
        this.deps.emit({ type: 'tool', boardId: live.boardId, toolCall: row })
        return
      }
      case 'tool.finished': {
        const id = (live.runId ?? '') + ':' + e.callId
        const sub = [...live.subagentRuns.values()].map((r) => r + ':' + e.callId).find((x) => coord.toolCall(x))
        const rowId = coord.toolCall(id) ? id : sub ?? live.callRows.get(e.callId)
        live.callRows.delete(e.callId)
        // a Task subagent ends when its tool call does, whether or not the harness also reported subagent.finished
        const task = live.subagentRuns.get(e.callId)
        if (task) this.endSubagent(live, task, e.status === 'completed' ? 'completed' : live.interruptRequested ? 'interrupted' : 'failed', null)
        if (!rowId) return
        const row = coord.toolCall(rowId)!
        const sceneRev = typeof e.output === 'string' ? sceneRevOf(e.output) : null
        coord.finishToolCall(rowId, { status: e.status, output: e.output, sceneRev })
        this.deps.emit({ type: 'tool', boardId: live.boardId, toolCall: { ...row, status: e.status, output: e.output, sceneRev: sceneRev ?? row.sceneRev, endedAt: Date.now() } })
        for (const [k, v] of live.pendingCalls) if (v === rowId) live.pendingCalls.delete(k)
        return
      }
      case 'subagent.started': {
        // Claude reports one Task twice (its tool_use block and the system task_started message): one run per callId
        if (live.subagentRuns.has(e.callId)) return
        const parent = e.parentCallId ? live.subagentRuns.get(e.parentCallId) ?? live.runId : live.runId
        const run = coord.addRun({ sessionId, boardId: live.boardId, kind: 'subagent', parentRunId: parent, title: e.title })
        coord.updateRun(run.id, { status: 'running', startedAt: Date.now() })
        live.subagentRuns.set(e.callId, run.id)
        this.deps.emit({ type: 'run', boardId: live.boardId, run: { ...run, status: 'running', startedAt: Date.now() }, usage: null })
        return
      }
      case 'subagent.finished': {
        const runId = live.subagentRuns.get(e.callId)
        if (runId) this.endSubagent(live, runId, e.status, e.usage)
        return
      }
      case 'usage': {
        if (!live.runId) return
        const run = coord.runs(sessionId).find((r) => r.id === live.runId)
        if (run) this.deps.emit({ type: 'run', boardId: live.boardId, run: { ...run, usage: e.usage }, usage: e.usage })
        return
      }
      case 'turn.finished': {
        const runId = live.runId
        if (!runId) return
        const rev = (this.deps.boards().db.prepare('SELECT rev FROM boards WHERE id = ?').get(live.boardId) as { rev: number } | undefined)?.rev ?? null
        if (live.kind === 'run') {
          // a subagent's run stays running until its worktree work is committed (finishSubagent): nothing may merge it before
          live.finalStatus = e.status
          coord.updateRun(runId, { endRev: rev, providerRef: e.providerRef, model: e.model, usage: e.usage, error: e.error })
          return
        }
        coord.updateRun(runId, { status: e.status, endedAt: Date.now(), endRev: rev, providerRef: e.providerRef, model: e.model, usage: e.usage, error: e.error })
        live.runId = null
        this.endSubagents(live, e.status)
        const run = coord.runs(sessionId).find((r) => r.id === runId)
        if (run) this.deps.emit({ type: 'run', boardId: live.boardId, run, usage: e.usage })
        this.setStatus(live.boardId, live, e.status === 'failed' ? 'error' : 'idle')
        if (e.status === 'completed' && run?.cardId) this.nameThread(run.cardId)
        return
      }
    }
  }

  /**
   * A board tool call from friday's own session, through the friday-board MCP server (the request carried the
   * session's X-Friday-Session header). callId is the harness's id for the call when the request names it (Claude Code
   * sends _meta["claudecode/toolUseId"]); without it the call is matched to its tool row by name and input.
   */
  async runBoardTool(sessionId: string, name: string, args: unknown, callId: string | null): Promise<ToolResult> {
    const live = this.live.get(sessionId)
    if (!live) return { text: 'friday: this chat is not open.', isError: true }
    const tool = boardToolName(name)
    if (!tool) return { text: 'friday: no such tool in this app: ' + name, isError: true }
    const key = tool + '\u0000' + JSON.stringify(args ?? {})
    const coord = this.deps.coord()
    const byCall = callId && live.runId ? live.runId + ':' + callId : null
    let toolCallId = (byCall && coord.toolCall(byCall) ? byCall : null) ?? live.pendingCalls.get(key) ?? null
    if (toolCallId && !coord.toolCall(toolCallId)) toolCallId = null
    if (!toolCallId || !live.runId) {
      const runId = live.runId ?? coord.runs(sessionId)[0]?.id
      if (!runId) return { text: 'friday: no run is open for this call.', isError: true }
      // the call arrived before the harness reported it: make its row now, under the harness's id when it is known
      const row = coord.addToolCall({ ...(byCall ? { id: byCall } : {}), runId, name: tool, input: args })
      toolCallId = row.id
      if (!byCall) live.earlyCalls.set(key, row.id)
      this.deps.emit({ type: 'tool', boardId: live.boardId, toolCall: row })
    }
    const before = coord.toolCall(toolCallId)!
    // the fixer's rounds are counted here, not in its prompt: a patch after the last round is refused
    const gate = live.step?.role === 'fixer' && tool === 'board_apply_patch' ? fixRound(live.step.fixRounds, FIX_ROUNDS) : null
    if (gate?.allowed && live.step) live.step.fixRounds = gate.round
    const stage = live.step?.role === 'drawer' ? { role: 'drawer' as const } : gate?.allowed ? { role: 'fixer' as const, round: gate.round, cap: FIX_ROUNDS } : undefined
    const out = tool === 'delegate' ? await this.delegate(live, args, toolCallId)
      : tool === 'draw' ? await this.draw(live, args, toolCallId)
      : tool === 'plan_submit' ? this.submitPlan(live, args)
      : gate && !gate.allowed ? { text: gate.message, isError: true, sceneRev: null }
      : await this.tools.run(name, args, {
        boardId: live.boardId, runId: before.runId, toolCallId, messageId: live.lastAssistantId, code: await this.codeContext(live),
        plan: live.step?.plan ?? undefined, near: live.step?.near ?? null, stage,
      })
    if (live.step && 'putIds' in out && out.putIds) for (const id of out.putIds) live.step.touched.add(id)
    if (live.step && tool === 'board_layout' && !out.isError) {
      const r = JSON.parse(out.text) as { boxes?: Record<string, string>; region?: unknown }
      live.step.drawn = { boxes: r.boxes ?? {}, region: r.region ?? null }
    }
    coord.finishToolCall(toolCallId, { status: out.isError ? 'failed' : 'completed', output: out.text, sceneRev: out.sceneRev })
    const row = coord.toolCall(toolCallId)!
    this.deps.emit({ type: 'tool', boardId: live.boardId, toolCall: row })
    for (const l of coord.links(live.boardId)) if (l.fromKind === 'tool_call' && l.fromId === toolCallId) this.deps.emit({ type: 'link', boardId: live.boardId, link: l })
    live.pendingCalls.delete(key)
    return { text: out.text, isError: out.isError, ...('images' in out && out.images ? { images: out.images } : {}) }
  }

  /** A board tool call from an outside agent (no friday session): it edits the board and records no run. */
  async runOutsideTool(boardId: string, name: string, args: unknown): Promise<ToolResult> {
    if (!this.deps.boards().get(boardId)) return { text: 'friday: no board ' + boardId + '. Open a board in friday, or name one with the X-Friday-Board header.', isError: true }
    const out = await this.tools.run(name, args, { boardId, runId: null, toolCallId: null, messageId: null })
    return { text: out.text, isError: out.isError, ...(out.images ? { images: out.images } : {}) }
  }

  /** The harness asks the person. allow-session answers every later call of that tool without asking. */
  async onHostApproval(sessionId: string, r: { approvalId: string; callId: string | null; tool: string; title: string; detail: string; input: unknown }): Promise<ApprovalDecision> {
    const live = this.live.get(sessionId)
    if (!live) return 'deny'
    if (live.alwaysAllow.has(r.tool)) return 'allow'
    const approval: ChatApproval = {
      id: r.approvalId, sessionId, runId: live.runId, toolCallId: r.callId ? (live.runId ?? '') + ':' + r.callId : null,
      tool: r.tool, title: r.title, detail: r.detail, input: r.input, createdAt: Date.now(), boardId: live.boardId,
    }
    this.approvals.set(approval.id, approval)
    this.deps.emit({ type: 'approval', boardId: live.boardId, approval })
    this.setStatus(live.boardId, live, 'awaiting-approval')
    return new Promise<ApprovalDecision>((resolve) => live.approvals.set(r.approvalId, resolve))
  }

  // ---------- project boards: where sessions run, and subagents in their own sessions ----------

  private place(boardId: string): SessionPlace {
    if (this.deps.place) return this.deps.place(boardId)
    return { mode: 'scratch', cwd: this.deps.cwd(boardId), settingSources: [], additionalDirectories: [], projectId: null, projectTitle: null, missing: false }
  }

  /** What a board tool needs to link a note to code: the session's folder, and the commit a ref points at. */
  private async codeContext(live: Live): Promise<{ projectId: string; dir: string; repoPath: string; commit: string | null; runId: string | null } | undefined> {
    if (live.kind === 'run' && live.worktreeId) {
      const w = this.deps.worktrees?.().row(live.worktreeId)
      return w ? { projectId: w.project_id, dir: w.path, repoPath: w.repo_path, commit: null, runId: live.runId } : undefined
    }
    const place = this.place(live.boardId)
    if (place.mode !== 'project' || !place.projectId || place.missing) return undefined
    return { projectId: place.projectId, dir: place.cwd, repoPath: place.cwd, commit: await gitMaybe(place.cwd, ['rev-parse', 'HEAD']), runId: null }
  }

  /**
   * The delegate tool (project-boards.md §5.2): a subagent in a friday-owned session, so it gets its own cwd, model,
   * permission mode, runs and links. A writer (isolation "worktree", the default) works in a git worktree from the HEAD
   * of the project checkout, with edits accepted there; a reader ("shared") runs in the project folder with edits off.
   * The tool answers at once; the subagent works on.
   */
  private async delegate(live: Live, rawArgs: unknown, toolCallId: string): Promise<{ text: string; isError: boolean; sceneRev: null }> {
    const fail = (text: string) => ({ text, isError: true, sceneRev: null })
    const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>
    if (live.kind !== 'coordinator') return fail('Only the board\'s coordinator can start subagents.')
    const place = this.place(live.boardId)
    if (place.mode !== 'project' || !place.projectId) return fail('This board has no project folder, so there is no code for a subagent to work on. The person can make a project board from the sidebar.')
    if (place.missing) return fail('The project folder ' + place.cwd + ' is missing. The person must locate it first.')
    const task = typeof args.task === 'string' ? args.task.trim() : ''
    if (!task) return fail('task is required.')
    const title = (typeof args.title === 'string' && args.title.trim() ? args.title.trim() : task).replace(/\s+/g, ' ').slice(0, 120)
    const isolation = args.isolation === 'shared' ? 'shared' : 'worktree'
    const elementIds = Array.isArray(args.elementIds) ? args.elementIds.map(String).slice(0, 100) : []
    let worktree: WorktreeRow | null = null
    let dirtyFiles: string[] = []
    if (isolation === 'worktree') {
      const projects = this.deps.projects?.(), worktrees = this.deps.worktrees?.()
      const project = projects?.row(place.projectId)
      if (!project || !worktrees) return fail('friday cannot make worktrees here.')
      try {
        const made = await worktrees.create({ project, boardId: live.boardId, title })
        worktree = made.row
        dirtyFiles = made.dirtyFiles
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err))
      }
    }
    const started = await this.startSubagent({
      boardId: live.boardId, parent: live, parentRunId: live.runId, title, task, worktree, place, elementIds,
      model: typeof args.model === 'string' ? args.model : null, toolCallId,
    })
    return {
      text: JSON.stringify({
        runId: started.runId, isolation, status: 'started',
        ...(worktree ? { branch: worktree.branch, worktreePath: worktree.path, baseSha: worktree.base_sha } : {}),
        ...(dirtyFiles.length ? { warning: dirtyFiles.length + ' uncommitted ' + (dirtyFiles.length === 1 ? 'file is' : 'files are') + ' not in this subagent\'s copy: ' + dirtyFiles.slice(0, 10).join(', ') } : {}),
      }),
      isError: false, sceneRev: null,
    }
  }

  // ---------- draw: the planner, drawer and fixer steps ----------

  /**
   * The coordinator's draw tool. The planner (its role's model) turns the request into a plan; friday lays it out. Each
   * step is a run of its own under the coordinator's turn, with its role and model, so the agent card shows who did
   * what. Returns when the drawing is on the board.
   */
  private async draw(live: Live, rawArgs: unknown, toolCallId: string): Promise<{ text: string; isError: boolean; sceneRev: null }> {
    const fail = (text: string) => ({ text, isError: true, sceneRev: null })
    if (live.kind !== 'coordinator') return fail('Only the board\'s coordinator can call draw.')
    const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>
    const request = typeof args.request === 'string' ? args.request.trim() : ''
    if (!request) return fail('request is required: what to draw, for whom, and the facts it must show.')
    const title = (typeof args.title === 'string' && args.title.trim() ? args.title.trim() : request).replace(/\s+/g, ' ').slice(0, 60)
    const elementIds = Array.isArray(args.elementIds) ? args.elementIds.map(String).slice(0, 100) : []
    const near = elementIds.find((id) => getElement(this.deps.boards(), live.boardId, id)) ?? null
    const started = this.drawing.get(live.boardId)
    if (started !== undefined) {
      return fail('A drawing is already running on this board (started ' + Math.round((Date.now() - started) / 1000) + ' s ago). Do not call draw again: wait for it, then read the board.')
    }
    this.drawing.set(live.boardId, Date.now())
    try {
      return await this.drawSteps(live, toolCallId, { request, title, elementIds, near })
    } finally {
      this.drawing.delete(live.boardId)
    }
  }

  /** The planner, drawer and fixer steps of one draw. */
  private async drawSteps(live: Live, toolCallId: string, o: { request: string; title: string; elementIds: string[]; near: string | null }): Promise<{ text: string; isError: boolean; sceneRev: null }> {
    const fail = (text: string) => ({ text, isError: true, sceneRev: null })
    const { request, title, elementIds, near } = o
    const roles = this.roles()
    const steps: StepResult[] = []

    const planner = await this.runStep(live, {
      role: 'planner', model: roles.planner, title, toolCallId, instructions: PLANNER_INSTRUCTIONS, tools: ['board_read', 'plan_submit'], builtinTools: ['WebSearch', 'WebFetch'],
      task: request + (elementIds.length ? '\n\n' + this.selectionContext(live.boardId, elementIds) : ''), plan: null, near,
    })
    if (!planner.live.step?.plan && planner.status === 'completed') await this.stepTurn(planner, 'friday has no valid plan from you yet. Call plan_submit with the whole plan now.')
    const plan = planner.live.step?.plan ?? null
    steps.push(await this.endStep(planner, plan ? null : 'The planner submitted no valid plan.'))
    if (!plan) return fail('The planner made no valid plan' + (planner.error ? ': ' + planner.error : '.') + ' Nothing was drawn.')

    // the drawer (Sonnet) lays the plan out with board_layout and fills in the details
    const names = plan.sections.flatMap((s) => s.nodes.map((n) => n.label)).join(', ')
    const drawer = await this.runStep(live, {
      role: 'drawer', model: roles.drawer, title, toolCallId, instructions: DRAWER_INSTRUCTIONS, plan, near,
      tools: ['board_read', 'board_snapshot', 'board_layout', 'board_apply_patch'],
      task: 'Draw the plan friday holds: "' + (plan.title ?? title) + '" (' + names + '). The request was:\n' + request,
    })
    const touched = drawer.live.step!.touched
    let drawn = drawer.live.step!.drawn
    steps.push(await this.endStep(drawer, null))
    if (!drawn) {
      // a drawer that never called board_layout still leaves the plan drawn: friday lays it out itself
      const out = await this.tools.run('board_layout', { plan, ...(near ? { near } : {}) }, { boardId: live.boardId, runId: live.runId, toolCallId, messageId: live.lastAssistantId })
      if (out.isError) return fail(out.text)
      for (const id of out.putIds ?? []) touched.add(id)
      const r = JSON.parse(out.text) as { boxes: Record<string, string>; region: unknown }
      drawn = { boxes: r.boxes, region: r.region }
    }

    // the layout check on everything the steps drew. Many problems, or any with a shape that is not this drawing's, mean
    // the drawing is in the wrong place or its words broke the layout: friday lays the plan out again in free space
    // instead of asking the fixer to nudge boxes. A few local problems go to the fixer (Haiku), at most FIX_ROUNDS patches.
    let afterDraw = this.check(live.boardId, touched)
    let relaid = false
    if (afterDraw.length >= RELAYOUT_AT || afterDraw.some((p) => p.ids.some((id) => !touched.has(id)))) {
      const out = await this.relayout(live, toolCallId, plan, near, touched)
      if (!out.ok) return fail(out.text)
      drawn = out.drawn
      relaid = true
      afterDraw = this.check(live.boardId, touched)
    }
    let left = afterDraw
    let rounds = 0
    if (afterDraw.length) {
      const fixer = await this.runStep(live, {
        role: 'fixer', model: roles.fixer, title, toolCallId, instructions: FIXER_INSTRUCTIONS, plan: null, near: null, touched,
        tools: ['board_read', 'board_snapshot', 'board_apply_patch'],
        task: 'The layout check found ' + afterDraw.length + ' problems in the drawing:\n' +
          afterDraw.map((p) => '- ' + p.rule + ': ' + p.what + ' (ids ' + p.ids.join(', ') + ')' + (p.distance !== undefined ? ', ' + p.distance + ' units, at least ' + p.min : '') + '. Fix: ' + FIXES[p.rule]).join('\n'),
      })
      rounds = fixer.live.step!.fixRounds
      steps.push(await this.endStep(fixer, null))
      left = this.check(live.boardId, touched)
    }
    return {
      text: JSON.stringify({
        title, drew: plan.sections.map((s) => ({ section: s.title ?? null, format: s.format, boxes: s.nodes.map((n) => n.label) })),
        boxes: drawn.boxes, region: drawn.region, elements: touched.size,
        layoutCheck: { afterDraw: afterDraw.length, ...(relaid ? { relaid } : {}), ...(afterDraw.length ? { fixRounds: rounds, afterFix: left.length } : {}), left: left.slice(0, 8).map((p) => ({ rule: p.rule, ids: p.ids, what: p.what })) },
        steps: steps.map((s) => this.stepSummary(s)),
      }),
      isError: false, sceneRev: null,
    }
  }

  /** The drawing taken off the board and the plan laid out again by the engine, in free space. touched becomes the new ids. */
  private async relayout(live: Live, toolCallId: string, plan: DiagramPlan, near: string | null, touched: Set<string>) {
    const ctx = { boardId: live.boardId, runId: live.runId, toolCallId, messageId: live.lastAssistantId }
    const rev = readScene(this.deps.boards(), live.boardId).rev
    const gone = await this.tools.run('board_apply_patch', { baseRev: rev, del: [...touched], summary: 'Took the drawing off to lay it out again' }, ctx)
    if (gone.isError) return { ok: false as const, text: gone.text }
    touched.clear()
    const out = await this.tools.run('board_layout', { plan, ...(near ? { near } : {}) }, ctx)
    if (out.isError) return { ok: false as const, text: out.text }
    for (const id of out.putIds ?? []) touched.add(id)
    const r = JSON.parse(out.text) as { boxes: Record<string, string>; region: unknown }
    return { ok: true as const, drawn: { boxes: r.boxes, region: r.region } }
  }

  /** The layout check on what a drawing put (and the shapes near it), as the patch path runs it. */
  private check(boardId: string, touched: ReadonlySet<string>) {
    const els = readScene(this.deps.boards(), boardId).rows.map((r) => r.el)
    const live = new Set(els.map((e) => String(e.id)))
    return lintLayout(els, new Set([...touched].filter((id) => live.has(id)))).problems
  }

  /** plan_submit, from the planner step: the plan is kept on the step when it passes the schema. */
  private submitPlan(live: Live, rawArgs: unknown): { text: string; isError: boolean; sceneRev: null } {
    if (live.step?.role !== 'planner') return { text: 'Only friday\'s planner step submits plans.', isError: true, sceneRev: null }
    const parsed = parsePlan((rawArgs as { plan?: unknown } | null)?.plan)
    if (!parsed.ok) return { text: 'The plan is not valid. Fix these and submit again:\n- ' + parsed.errors.join('\n- '), isError: true, sceneRev: null }
    live.step.plan = parsed.plan
    const boxes = parsed.plan.sections.reduce((n, s) => n + s.nodes.length, 0)
    return { text: 'Saved: ' + parsed.plan.sections.length + ' sections, ' + boxes + ' boxes, ' + parsed.plan.edges.length + ' arrows. Reply with one line and stop.', isError: false, sceneRev: null }
  }

  /**
   * One drawing step: a run under the coordinator's turn (in its session, so the agent card keeps it), and a native
   * session of its own on the step's role, with only the board tools it needs and the built-in tools it is given (the
   * planner's WebSearch and WebFetch for research; none for the others).
   */
  private async runStep(parent: Live, o: {
    role: Exclude<RoleId, 'coordinator'>; model: RoleModel; title: string; toolCallId: string; instructions: string
    tools: BoardToolName[]; builtinTools?: string[]; task: string; plan: DiagramPlan | null; near: string | null; touched?: Set<string>
  }): Promise<StepResult> {
    const coord = this.deps.coord()
    const found = coord.ensureSession(parent.boardId)
    const place = this.place(parent.boardId)
    const stepProvider = this.providerForRole(parent.provider, o.model)
    const stepBindingId = coord.bindingFor(stepProvider) ?? found.bindingId
    const sessionId = coord.addRunSession({ boardId: parent.boardId, parentSessionId: found.session.id, title: o.title, bindingId: stepBindingId, cwd: place.cwd })
    const run = coord.addRun({ sessionId: found.session.id, boardId: parent.boardId, kind: 'subagent', parentRunId: parent.runId, title: o.title, bindingId: stepBindingId })
    const asked = stepProvider === 'claude' || stepProvider === 'antigravity' ? { role: { ...o.model, role: o.role } } : {}
    coord.updateRun(run.id, { status: 'running', startedAt: Date.now(), ...asked })
    coord.addLink({ boardId: parent.boardId, fromKind: 'tool_call', fromId: o.toolCallId, toKind: 'run', toId: run.id, role: 'created', anchor: null })
    const live = this.liveFor(sessionId, parent.boardId, stepProvider, null)
    Object.assign(live, {
      kind: 'run', parentSessionId: found.session.id, cwd: place.cwd, runId: run.id, lastAssistantId: null, finalStatus: null,
      step: { role: o.role, plan: o.plan, near: o.near, fixRounds: 0, touched: o.touched ?? new Set<string>(), drawn: null },
    })
    this.emitRun(parent.boardId, found.session.id, run.id)
    const result: StepResult = { live, runId: run.id, status: 'completed', error: null }
    try {
      const launch = await this.deps.registry().launch(live.provider)
      if (!launch) throw new Error(this.missingMessage(live.provider))
      const mcp = this.deps.mcp(sessionId)
      if (!mcp) throw new Error("friday's board server is not running, so the step has no board tools.")
      const env: Record<string, string> = { ...launch.env }
      if (live.provider === 'claude' && this.getSetting()) env.CLAUDE_CODE_ENTRYPOINT = 'friday'
      else delete env.CLAUDE_CODE_ENTRYPOINT
      await this.deps.host().open({
        sessionId, provider: live.provider, executable: launch.executable, env, cwd: place.cwd, settingSources: [], additionalDirectories: [],
        builtinTools: o.builtinTools ?? [], onlyBoardMcp: true, disallowedTools: BOARD_TOOL_NAMES.filter((t) => !o.tools.includes(t)).map((t) => `mcp__${mcp.name}__${t}`),
        resume: null, ...this.roleOptions(live.provider, o.model), permissionMode: 'full-access', mcp, instructions: o.instructions,
      })
      live.open = true
      await this.deps.host().turn(sessionId, { text: o.task, handoff: null })
      result.status = live.interruptRequested ? 'interrupted' : live.finalStatus ?? 'completed'
    } catch (err) {
      result.status = live.interruptRequested ? 'interrupted' : 'failed'
      result.error = err instanceof Error ? err.message : String(err)
    }
    return result
  }

  /** One more turn in a step's session (a planner that answered without a plan). */
  private async stepTurn(s: StepResult, text: string) {
    try {
      await this.deps.host().turn(s.live.sessionId, { text, handoff: null })
      s.status = s.live.interruptRequested ? 'interrupted' : s.live.finalStatus ?? 'completed'
    } catch (err) {
      s.status = s.live.interruptRequested ? 'interrupted' : 'failed'
      s.error = err instanceof Error ? err.message : String(err)
    }
  }

  /** A step is over: its run ends with its status, and its native session closes. */
  private async endStep(s: StepResult, error: string | null): Promise<StepResult> {
    const coord = this.deps.coord()
    const status: RunStatus = error && s.status === 'completed' ? 'failed' : s.status
    coord.updateRun(s.runId, { status, endedAt: Date.now(), ...(s.error ?? error ? { error: s.error ?? error } : {}) })
    s.status = status
    this.emitRun(s.live.boardId, s.live.parentSessionId!, s.runId)
    await this.deps.host().close(s.live.sessionId)
    this.live.delete(s.live.sessionId)
    return s
  }

  /** A step's role, model, time and cost, for draw's answer. */
  private stepSummary(s: StepResult) {
    const run = this.deps.coord().runs(s.live.parentSessionId!).find((r) => r.id === s.runId)
    const ms = run?.startedAt && run.endedAt ? run.endedAt - run.startedAt : null
    return { role: run?.role ?? s.live.step?.role, model: run?.model ?? null, status: s.status, seconds: ms === null ? null : Math.round(ms / 100) / 10, costUsd: run?.usage?.costUsd ?? null }
  }

  private emitRun(boardId: string, sessionId: string, runId: string) {
    const run = this.deps.coord().runs(sessionId).find((r) => r.id === runId)
    if (run) this.deps.emit({ type: 'run', boardId, run, usage: run.usage })
  }

  /** Opens the subagent's session and runs its one turn in the background. */
  private async startSubagent(a: {
    boardId: string; parent: Live | null; parentRunId: string | null; title: string; task: string; worktree: WorktreeRow | null
    place: SessionPlace; elementIds: string[]; model: string | null; toolCallId: string | null
  }): Promise<{ runId: string; sessionId: string }> {
    const coord = this.deps.coord()
    const found = coord.ensureSession(a.boardId)
    const cwd = a.worktree?.path ?? a.place.cwd
    const sessionId = coord.addRunSession({ boardId: a.boardId, parentSessionId: found.session.id, title: a.title, bindingId: found.bindingId, cwd })
    const run = coord.addRun({ sessionId, boardId: a.boardId, kind: 'subagent', parentRunId: a.parentRunId, title: a.title, bindingId: found.bindingId })
    if (a.worktree) coord.updateRun(run.id, { worktreeId: a.worktree.id, baseSha: a.worktree.base_sha })
    const rev = (this.deps.boards().db.prepare('SELECT rev FROM boards WHERE id = ?').get(a.boardId) as { rev: number } | undefined)?.rev ?? 0
    for (const id of a.elementIds) {
      const el = getElement(this.deps.boards(), a.boardId, id)
      if (el) coord.addLink({ boardId: a.boardId, fromKind: 'run', fromId: run.id, toKind: 'element', toId: id, role: 'about', anchor: anchorOf(el, rev) })
    }
    if (a.toolCallId) coord.addLink({ boardId: a.boardId, fromKind: 'tool_call', fromId: a.toolCallId, toKind: 'run', toId: run.id, role: 'created', anchor: null })
    const live = this.liveFor(sessionId, a.boardId, found.session.provider, null)
    Object.assign(live, { kind: 'run', parentSessionId: found.session.id, cwd, worktreeId: a.worktree?.id ?? null, runId: run.id, lastAssistantId: null, finalStatus: null })
    this.deps.emit({ type: 'run', boardId: a.boardId, run: coord.runs(sessionId).find((r) => r.id === run.id)!, usage: null })
    const board = this.deps.boards().get(a.boardId)
    live.chain = (async () => {
      const launch = await this.deps.registry().launch(live.provider)
      if (!launch) throw new Error(this.missingMessage(live.provider))
      const mcp = this.deps.mcp(sessionId)
      if (!mcp) throw new Error("friday's board server is not running, so the subagent has no board tools.")
      const env: Record<string, string> = { ...launch.env }
      if (live.provider === 'claude' && this.getSetting()) env.CLAUDE_CODE_ENTRYPOINT = 'friday'
      else delete env.CLAUDE_CODE_ENTRYPOINT
      if (a.worktree) await this.deps.worktrees?.().lock(a.worktree.id, 'friday subagent ' + run.id)
      await this.deps.host().open({
        sessionId, provider: live.provider, executable: launch.executable, env, cwd,
        settingSources: a.place.settingSources, additionalDirectories: a.worktree ? [] : a.place.additionalDirectories,
        disallowedTools: a.worktree ? [] : EDIT_TOOLS, resume: null, model: a.model,
        permissionMode: a.worktree ? 'accept-edits' : 'ask', mcp,
        instructions: subagentInstructions({ worktree: a.worktree ? { branch: a.worktree.branch, path: a.worktree.path } : null, projectTitle: a.place.projectTitle ?? '', boardTitle: board?.title ?? '' }),
      })
      live.open = true
      coord.updateRun(run.id, { status: 'running', startedAt: Date.now() })
      this.deps.emit({ type: 'run', boardId: a.boardId, run: coord.runs(sessionId).find((r) => r.id === run.id)!, usage: null })
      await this.deps.host().turn(sessionId, { text: a.task, handoff: null })
    })().then(
      () => this.finishSubagent(live, run.id, live.finalStatus ?? (live.interruptRequested ? 'interrupted' : 'completed'), null),
      (err: Error) => this.finishSubagent(live, run.id, live.interruptRequested ? 'interrupted' : 'failed', err.message),
    )
    return { runId: run.id, sessionId }
  }

  /**
   * A subagent's run ended. Its worktree edits become a commit on its branch (end_sha, refs/friday/runs/<runId>), its
   * code refs are pinned to that commit, and the run gets a 'diff' code ref (base_sha..end_sha) for the board to show.
   */
  private async finishSubagent(live: Live, runId: string, status: RunStatus, error: string | null) {
    if (this.closed) return
    const coord = this.deps.coord()
    try {
      if (live.worktreeId && this.deps.worktrees) {
        const done = await this.deps.worktrees().finish(live.worktreeId, runId)
        const w = this.deps.worktrees().row(live.worktreeId)
        if (done.endSha && w) {
          coord.updateRun(runId, { endSha: done.endSha })
          coord.pinCodeRefs(runId, done.endSha)
          const ref = coord.addCodeRef({ projectId: w.project_id, kind: 'diff', path: '', repoPath: w.repo_path, commitSha: done.endSha, runId, excerpt: done.summary ? done.summary.files + ' files, +' + done.summary.additions + ' −' + done.summary.deletions : null })
          coord.addLink({ boardId: live.boardId, fromKind: 'run', fromId: runId, toKind: 'code_ref', toId: ref, role: 'shows', anchor: null })
        }
      }
    } catch (err) {
      error ??= 'friday could not commit the subagent\'s work: ' + (err instanceof Error ? err.message : String(err))
    }
    coord.updateRun(runId, { status, endedAt: Date.now(), ...(error ? { error } : {}) })
    coord.setSession(live.sessionId, { status: status === 'failed' ? 'error' : 'idle' })
    const run = coord.runs(live.sessionId).find((r) => r.id === runId)
    if (run) this.deps.emit({ type: 'run', boardId: live.boardId, run, usage: run.usage })
    live.runId = null
    await this.deps.host().close(live.sessionId)
    this.live.delete(live.sessionId)
  }

  /**
   * A merge found conflicts and git stopped inside the worktree with the markers (WorktreeManager.conflict). An agent
   * resolves them there, never in the person's checkout (landing-changes.md §7.5); the person then reviews again.
   */
  async resolveConflict(w: WorktreeRow, a: { files: string[]; target: string; prompt: string }): Promise<string | null> {
    if (!w.board_id || !this.deps.boards().get(w.board_id)) return null
    const place = this.place(w.board_id)
    if (place.mode !== 'project' || place.missing) return null
    const started = await this.startSubagent({
      boardId: w.board_id, parent: null, parentRunId: null, title: 'Resolve conflicts: ' + (w.title || w.branch), task: a.prompt,
      worktree: w, place, elementIds: [], model: null, toolCallId: null,
    })
    return started.runId
  }

  /** A board's chat is closed: stop its harness process. */
  async close(boardId: string) {
    const found = this.deps.coord().session(boardId)
    if (!found) return
    const live = this.live.get(found.session.id)
    if (!live) return
    await this.deps.host().close(found.session.id)
    this.live.delete(found.session.id)
  }

  async closeAll() {
    this.closed = true
    for (const [sessionId] of this.live) await this.deps.host().close(sessionId)
    this.live.clear()
  }

  // ---------- helpers ----------

  private liveFor(sessionId: string, boardId: string, provider: ProviderId, resume: ResumeState | null): Live {
    let live = this.live.get(sessionId)
    if (!live) {
      live = {
        boardId, sessionId, kind: 'coordinator', parentSessionId: null, cwd: null, worktreeId: null, finalStatus: null,
        provider, resume, open: false, runId: null, lastAssistantId: null, chain: Promise.resolve(),
        approvals: new Map(), alwaysAllow: new Set(), subagentRuns: new Map(), streaming: new Map(), pendingCalls: new Map(),
        earlyCalls: new Map(), callRows: new Map(), interruptRequested: false, roleKey: null, step: null,
      }
      this.live.set(sessionId, live)
    }
    live.boardId = boardId
    return live
  }

  /** Ends a Task subagent's run once: a later report adds only its usage. */
  private endSubagent(live: Live, runId: string, status: 'completed' | 'failed' | 'interrupted', usage: ChatUsage | null) {
    const coord = this.deps.coord()
    const run = coord.runs(live.sessionId).find((r) => r.id === runId)
    if (!run) return
    const running = run.status === 'running' || run.status === 'queued'
    if (!running && !usage) return
    coord.updateRun(runId, running ? { status, endedAt: Date.now(), ...(usage ? { usage } : {}) } : { usage })
    const after = coord.runs(live.sessionId).find((r) => r.id === runId)
    if (after) this.deps.emit({ type: 'run', boardId: live.boardId, run: after, usage: after.usage })
  }

  /** The turn ended: every Task subagent still running ends with it. */
  private endSubagents(live: Live, status: 'completed' | 'failed' | 'interrupted') {
    for (const runId of live.subagentRuns.values()) this.endSubagent(live, runId, status, null)
    live.subagentRuns.clear()
  }

  private messageFor(live: Live, itemId: string, parentCallId: string | null): string {
    const found = live.streaming.get(itemId)
    if (found) return found
    const runId = parentCallId ? live.subagentRuns.get(parentCallId) ?? live.runId : live.runId
    const id = (runId ?? 'x') + ':' + itemId
    live.streaming.set(itemId, id)
    return id
  }

  private setStatus(boardId: string, live: Live, status: 'idle' | 'starting' | 'running' | 'awaiting-approval' | 'error') {
    this.deps.coord().setSession(live.sessionId, { status })
    if (live.kind === 'run') return
    const session = this.deps.coord().session(boardId)?.session
    if (session) this.deps.emit({ type: 'session', boardId, session: { ...session, status } })
  }
}

const sceneRevOf = (text: string): number | null => {
  try {
    const j = JSON.parse(text) as { rev?: unknown; sceneRev?: unknown }
    return typeof j.rev === 'number' ? j.rev : null
  } catch {
    return null
  }
}

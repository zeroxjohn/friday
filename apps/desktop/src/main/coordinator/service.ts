// The coordinator's service: one chat per board, and the loop between the page, friday.db and a harness.
// It owns the turn (one user message to completion), maps the harness's events onto rows, answers the harness's
// approvals, and runs the board tools that reach friday's friday-board MCP server (main/mcp/server.ts), on the same
// compare-and-set path the page uses. No page drives it any more: this class is the internal API a future UI calls
// (docs/coordinator.md, "The internal API").
// The adapter contract is agents/protocol.ts; t3code's equivalents are ProviderTurnStartService.ts (a turn),
// ProviderRuntimeRecoveryService.ts (a run orphaned by a restart) and the projection writes in orchestration-v2.
import type {
  ApprovalDecision, ChatApproval, ChatEvent, ChatSnapshot, CoordinatorSettings, ModelOption, PermissionMode, ProviderId,
  SceneEvent,
} from '../../bridge/types'
import type { BoardMcpAccess, OpenOptions, ProviderEvent } from '../agents/protocol'
import { boardToolName } from '../mcp/tools'
import type { BoardStore } from '../boards/store'
import type { WorktreeRow } from '../projects/worktrees'
import type { ProviderRegistry } from '../providers/registry'
import { BoardTools, type ToolResult } from './boardTools'
import { anchorOf, getElement } from './elements'
import { COORDINATOR_INSTRUCTIONS } from './instructions'
import { CoordinatorStore, type ResumeState } from './store'

/** What the service needs from the agent host (agents/hostClient.ts). A test passes a fake with the same methods. */
export interface AgentHostLike {
  open(o: OpenOptions): Promise<unknown>
  turn(sessionId: string, input: { text: string; handoff: string | null }): Promise<unknown>
  interrupt(sessionId: string): Promise<unknown>
  setModel(sessionId: string, model: string | null): Promise<unknown>
  setPermissionMode(sessionId: string, mode: PermissionMode): Promise<unknown>
  close(sessionId: string): Promise<void>
  models(provider: ProviderId, executable: string, env: Record<string, string>): Promise<unknown>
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
}

interface Live {
  boardId: string
  sessionId: string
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
}

const HANDOFF_MESSAGES = 24
const HANDOFF_CHARS = 6000

export class CoordinatorService {
  private live = new Map<string, Live>()
  private tools: BoardTools
  private recovering = false
  /** friday is quitting: the library is about to close, so a turn that ends now must not write to it. */
  private closed = false

  constructor(private deps: ServiceDeps) {
    this.tools = new BoardTools({ boards: deps.boards, coord: deps.coord, scene: (e) => deps.emitScene(e) })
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
    return {
      boardId,
      session: session && live ? { ...session, status: this.live.get(session.id)!.runId ? 'running' as const : session.status } : session,
      messages: session ? coord.messages(session.id) : [],
      runs: session ? coord.runs(session.id) : [],
      toolCalls: session ? coord.toolCalls(session.id) : [],
      links: coord.links(boardId),
      approvals: live ? [...live.approvals.keys()].map((id) => this.approvals.get(id)).filter((a): a is ChatApproval => !!a) : [],
      usage: session ? coord.usage(session.id) : null,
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
    const resume: ResumeState = { native: live.resume?.native ?? null, model: a.model !== undefined ? a.model : (live.resume?.model ?? null), permissionMode: a.permissionMode ?? live.resume?.permissionMode ?? 'ask' }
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
    try {
      return (await this.deps.host().models(provider, launch.executable, launch.env)) as ModelOption[]
    } catch {
      return [{ id: null, label: 'Default', description: null }]
    }
  }

  settings(): CoordinatorSettings {
    return { claudeEntrypoint: this.deps.coord() ? this.getSetting() : false }
  }

  setSettings(s: Partial<CoordinatorSettings>): CoordinatorSettings {
    if (typeof s.claudeEntrypoint === 'boolean') this.deps.boards().setSetting('coordinator.entrypoint', s.claudeEntrypoint ? '1' : '0')
    return this.settings()
  }

  private getSetting(): boolean {
    return this.deps.boards().getSetting('coordinator.entrypoint') === '1'
  }

  // ---------- a turn ----------

  async send(a: { boardId: string; text: string; selection?: string[] }): Promise<{ runId: string }> {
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
    const user = coord.addMessage({ sessionId: session.id, role: 'user', text, selection })
    for (const id of selection) {
      const el = getElement(this.deps.boards(), a.boardId, id)
      if (!el) continue
      coord.addLink({ boardId: a.boardId, fromKind: 'message', fromId: user.id, toKind: 'element', toId: id, role: 'selection', anchor: anchorOf(el, rev) })
      const link = coord.links(a.boardId).find((l) => l.fromKind === 'message' && l.fromId === user.id && l.toId === id)
      if (link) this.deps.emit({ type: 'link', boardId: a.boardId, link })
    }
    const run = coord.addRun({ sessionId: session.id, boardId: a.boardId, kind: 'turn', baseRev: rev, title: text.replace(/\s+/g, ' ').slice(0, 80), bindingId: found.bindingId })
    live.runId = run.id
    live.lastAssistantId = user.id
    live.interruptRequested = false

    this.deps.emit({ type: 'message', boardId: a.boardId, message: user })
    this.deps.emit({ type: 'run', boardId: a.boardId, run, usage: null })
    this.setStatus(a.boardId, live, 'starting')

    const prompt = selection.length
      ? text + '\n\n(Selected on the board: ' + selection.join(', ') + ')'
      : text
    live.chain = live.chain.then(() => this.drive(live, run.id, prompt)).catch((err: Error) => this.failRun(live, run.id, err.message))
    return { runId: run.id }
  }

  private async drive(live: Live, runId: string, text: string) {
    if (this.closed) return
    const coord = this.deps.coord()
    const host = this.deps.host()
    const launch = await this.deps.registry().launch(live.provider)
    if (!launch) {
      throw new Error(live.provider === 'codex' ? 'Codex is not installed. Open Settings (⌘,) to install it.' : 'Claude Code is not installed. Open Settings (⌘,) to install it.')
    }
    const mcp = this.deps.mcp(live.sessionId)
    if (!mcp) throw new Error("friday's board server is not running, so the coordinator has no board tools.")
    const env: Record<string, string> = { ...launch.env }
    if (this.getSetting()) env.CLAUDE_CODE_ENTRYPOINT = 'friday'
    else delete env.CLAUDE_CODE_ENTRYPOINT
    // a session that has never run in this process needs its native session opened first
    let handoff: string | null = null
    if (!live.open) {
      await host.open({
        sessionId: live.sessionId, provider: live.provider, executable: launch.executable, env, cwd: this.deps.cwd(live.boardId),
        resume: (live.resume?.native ?? null) as OpenOptions['resume'], model: live.resume?.model ?? null,
        permissionMode: live.resume?.permissionMode ?? 'ask', instructions: COORDINATOR_INSTRUCTIONS, mcp,
      })
      live.open = true
    }
    coord.updateRun(runId, { status: 'running', startedAt: Date.now() })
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
          sessionId: live.sessionId, provider: live.provider, executable: launch.executable, env, cwd: this.deps.cwd(live.boardId),
          resume: null, model: live.resume?.model ?? null, permissionMode: live.resume?.permissionMode ?? 'ask',
          instructions: COORDINATOR_INSTRUCTIONS, mcp,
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
          permissionMode: live.resume?.permissionMode ?? 'ask',
        }
        live.resume = resume
        coord.setSession(sessionId, { resume })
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
        const existing = coord.messages(sessionId).find((m) => m.id === messageId)
        if (existing) {
          // the streaming message already exists only in the page: replace it with the stored row
          this.deps.emit({ type: 'message', boardId: live.boardId, message: { ...existing, text: e.text } })
          return
        }
        const row = coord.addMessage({ id: messageId, sessionId, role: 'assistant', text: e.text, runId })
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
        if (!rowId) return
        const row = coord.toolCall(rowId)!
        const sceneRev = typeof e.output === 'string' ? sceneRevOf(e.output) : null
        coord.finishToolCall(rowId, { status: e.status, output: e.output, sceneRev })
        this.deps.emit({ type: 'tool', boardId: live.boardId, toolCall: { ...row, status: e.status, output: e.output, sceneRev: sceneRev ?? row.sceneRev, endedAt: Date.now() } })
        for (const [k, v] of live.pendingCalls) if (v === rowId) live.pendingCalls.delete(k)
        return
      }
      case 'subagent.started': {
        const parent = e.parentCallId ? live.subagentRuns.get(e.parentCallId) ?? live.runId : live.runId
        const run = coord.addRun({ sessionId, boardId: live.boardId, kind: 'subagent', parentRunId: parent, title: e.title })
        coord.updateRun(run.id, { status: 'running', startedAt: Date.now() })
        live.subagentRuns.set(e.callId, run.id)
        this.deps.emit({ type: 'run', boardId: live.boardId, run: { ...run, status: 'running', startedAt: Date.now() }, usage: null })
        return
      }
      case 'subagent.finished': {
        const runId = live.subagentRuns.get(e.callId)
        if (!runId) return
        coord.updateRun(runId, { status: e.status, endedAt: Date.now(), usage: e.usage })
        const run = coord.runs(sessionId).find((r) => r.id === runId)
        if (run) this.deps.emit({ type: 'run', boardId: live.boardId, run, usage: e.usage })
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
        coord.updateRun(runId, { status: e.status, endedAt: Date.now(), endRev: rev, providerRef: e.providerRef, model: e.model, usage: e.usage, error: e.error })
        live.runId = null
        live.subagentRuns.clear()
        const run = coord.runs(sessionId).find((r) => r.id === runId)
        if (run) this.deps.emit({ type: 'run', boardId: live.boardId, run, usage: e.usage })
        this.setStatus(live.boardId, live, e.status === 'failed' ? 'error' : 'idle')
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
    const out = await this.tools.run(name, args, { boardId: live.boardId, runId: before.runId, toolCallId, messageId: live.lastAssistantId })
    coord.finishToolCall(toolCallId, { status: out.isError ? 'failed' : 'completed', output: out.text, sceneRev: out.sceneRev })
    const row = coord.toolCall(toolCallId)!
    this.deps.emit({ type: 'tool', boardId: live.boardId, toolCall: row })
    for (const l of coord.links(live.boardId)) if (l.fromKind === 'tool_call' && l.fromId === toolCallId) this.deps.emit({ type: 'link', boardId: live.boardId, link: l })
    live.pendingCalls.delete(key)
    return { text: out.text, isError: out.isError }
  }

  /** A board tool call from an outside agent (no friday session): it edits the board and records no run. */
  async runOutsideTool(boardId: string, name: string, args: unknown): Promise<ToolResult> {
    if (!this.deps.boards().get(boardId)) return { text: 'friday: no board ' + boardId + '. Open a board in friday, or name one with the X-Friday-Board header.', isError: true }
    const out = await this.tools.run(name, args, { boardId, runId: null, toolCallId: null, messageId: null })
    return { text: out.text, isError: out.isError }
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

  /** A merge conflict to resolve inside a worktree. Returns the run id of the agent working on it, or null. */
  async resolveConflict(_w: WorktreeRow, _a: { files: string[]; target: string; prompt: string }): Promise<string | null> {
    return null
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
        boardId, sessionId, provider, resume, open: false, runId: null, lastAssistantId: null, chain: Promise.resolve(),
        approvals: new Map(), alwaysAllow: new Set(), subagentRuns: new Map(), streaming: new Map(), pendingCalls: new Map(),
        earlyCalls: new Map(), callRows: new Map(), interruptRequested: false,
      }
      this.live.set(sessionId, live)
    }
    live.boardId = boardId
    return live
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

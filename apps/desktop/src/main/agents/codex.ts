// The Codex adapter: `codex app-server` over JSON-RPC on stdio, mirrored on t3code's CodexAdapterV2
// (~/.capy/work/t3code, commit ccf6ef55, MIT). One app-server child per chat session: initialize once, then
// thread/start (or thread/resume), then one turn/start per friday turn. Board tools reach Codex through the local MCP
// endpoint (mcpHttp.ts), which Codex is told about in its thread config, as t3code does (CodexAdapterV2.ts:1700-1750).
// The native ref friday stores is Codex's own thread id. docs/coordinator.md has the design.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { ApprovalDecision, ChatUsage, ModelOption, PermissionMode } from '../../bridge/types'
import { BOARD_SERVER } from './boardTools'
import { startBoardEndpoint, type BoardEndpoint } from './mcpHttp'
import { SessionLostError } from './protocol'
import type { OpenOptions, ProviderSession, ProviderSessionFactory, SessionSink, TurnInput } from './protocol'
import {
  CLIENT_CAPABILITIES, ITEM, NOTIFICATION, SERVER_REQUEST, arr, clientInfo, num, obj, str,
  type ApprovalsReviewer, type AskForApproval, type CommandApprovalParams, type FileChangeApprovalParams,
  type Obj, type PermissionsApprovalParams, type SandboxPolicy, type ThreadParams, type TurnParams,
} from './codexProtocol'

const VERSION = process.env.npm_package_version ?? '0.0.1'
const KILL_GRACE_MS = 2000

/** Codex's own word for a friday approval decision (CodexAdapterV2.ts:734-741). */
const decisionFor = (d: ApprovalDecision): 'accept' | 'acceptForSession' | 'decline' => (d === 'allow' ? 'accept' : d === 'allow-session' ? 'acceptForSession' : 'decline')

/**
 * friday's permission modes as Codex's approvalPolicy + sandboxPolicy, copied from t3code's runtime-mode table
 * (CodexAdapterV2.ts:850-900). ask: untrusted, read-only sandbox, so shell commands and file writes come back as
 * approval requests. accept-edits: writes inside the board's folder are allowed, commands still ask. full-access:
 * Codex's own danger-full-access sandbox with no prompts; only MCP elicitations stay on.
 */
function policyFor(mode: PermissionMode, cwd: string): { approvalPolicy: AskForApproval; approvalsReviewer: ApprovalsReviewer; sandboxPolicy: SandboxPolicy } {
  switch (mode) {
    case 'ask':
      return { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly', networkAccess: false } }
    case 'accept-edits':
      return {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: false },
      }
    case 'full-access':
      return {
        approvalPolicy: { granular: { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: true } },
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'dangerFullAccess' },
      }
  }
}

const usageOf = (b: Obj): ChatUsage => ({
  inputTokens: num(b.inputTokens) ?? 0,
  outputTokens: num(b.outputTokens) ?? 0,
  cacheReadTokens: num(b.cachedInputTokens) ?? 0,
  cacheWriteTokens: num(b.cacheWriteInputTokens) ?? 0,
  costUsd: null,
  durationMs: null,
})

/** A finished item's status as friday says it; an item still running is reported as failed rather than left open. */
const toolStatus = (status: string | null): 'completed' | 'failed' | 'denied' => (status === 'declined' ? 'denied' : status === 'completed' ? 'completed' : 'failed')

const oneLine = (value: string | null | undefined) => (value ?? '').trim().split('\n')[0]?.slice(0, 300) ?? ''

/** One `codex app-server` child. JSON-RPC out on stdin, one JSON object per line in on stdout. */
class AppServer {
  onNotification: (method: string, params: Obj) => void = () => {}
  onRequest: (method: string, params: Obj, id: number) => void = () => {}
  /** The child died on its own (crash, sign-out, kill); close() does not report through here. */
  onExit: (detail: string) => void = () => {}

  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<number, { resolve: (v: Obj) => void; reject: (e: Error) => void }>()
  private nextId = 1
  private buffer = ''
  private stderr = ''
  private closed = false

  constructor(spec: { executable: string; cwd: string; env: Record<string, string> }) {
    this.child = spawn(spec.executable, ['app-server'], { cwd: spec.cwd, env: spec.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.receive(chunk))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-4000) })
    this.child.stdin.on('error', () => {})
    this.child.on('error', (e) => this.died(e.message))
    this.child.on('exit', (code, signal) => this.died(`codex app-server exited (${signal ?? `code ${code}`})`))
  }

  get alive() { return !this.closed }

  request(method: string, params: object): Promise<Obj> {
    if (this.closed) return Promise.reject(new SessionLostError('The Codex app-server is not running'))
    const id = this.nextId++
    return new Promise<Obj>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params?: Obj) { this.write(params === undefined ? { method } : { method, params }) }

  respond(id: number, result: Obj) { this.write({ id, result }) }

  respondError(id: number, message: string) { this.write({ id, error: { code: -32000, message } }) }

  async close(): Promise<void> {
    const alreadyGone = this.closed && this.child.exitCode !== null
    this.closed = true
    if (alreadyGone) return
    this.child.stdin.end()
    if (this.child.exitCode === null) {
      const exited = new Promise<void>((resolve) => this.child.once('exit', () => resolve()))
      this.child.kill('SIGTERM')
      const force = setTimeout(() => this.child.kill('SIGKILL'), KILL_GRACE_MS)
      await exited
      clearTimeout(force)
    }
    for (const [, p] of this.pending) p.reject(new SessionLostError('The Codex app-server was closed'))
    this.pending.clear()
  }

  private write(message: object) {
    if (this.closed || !this.child.stdin.writable) return
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  private receive(chunk: string) {
    this.buffer += chunk
    for (let i = this.buffer.indexOf('\n'); i >= 0; i = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, i).trim()
      this.buffer = this.buffer.slice(i + 1)
      if (!line) continue
      let frame: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message?: string } }
      try { frame = JSON.parse(line) } catch { continue }
      if (frame.method !== undefined && frame.id !== undefined) this.onRequest(frame.method, obj(frame.params), frame.id)
      else if (frame.method !== undefined) this.onNotification(frame.method, obj(frame.params))
      else if (frame.id !== undefined) {
        const waiting = this.pending.get(frame.id)
        if (!waiting) continue
        this.pending.delete(frame.id)
        if (frame.error) waiting.reject(new Error(frame.error.message ?? 'Codex refused the request'))
        else waiting.resolve(obj(frame.result))
      }
    }
  }

  private died(detail: string) {
    if (this.closed) return
    this.closed = true
    const tail = oneLine(this.stderr)
    const message = tail ? `${detail}: ${tail}` : detail
    for (const [, p] of this.pending) p.reject(new SessionLostError(message))
    this.pending.clear()
    this.onExit(message)
  }
}

/** Handshake both the status check (providers/adapters.ts codexAccount) and this adapter open with. */
async function initialize(app: AppServer): Promise<void> {
  await app.request('initialize', { clientInfo: clientInfo(VERSION), capabilities: CLIENT_CAPABILITIES })
  app.notify('initialized')
}

class CodexSession implements ProviderSession {
  /** The model the person picked, or null for the CLI default. */
  private model: string | null
  /** The model the harness says it will run, which is the CLI default until someone picks one. */
  private readonly defaultModel: string | null
  private mode: PermissionMode
  private turnId: string | null = null
  private settle: (() => void) | null = null
  private usage: ChatUsage | null = null
  /** Codex's thread id for a subagent → the callId that started it, so nested items know their parent. */
  private readonly agents = new Map<string, string>()
  private alive = true

  constructor(
    private readonly app: AppServer,
    private readonly endpoint: BoardEndpoint,
    private readonly sink: SessionSink,
    private readonly options: OpenOptions,
    private readonly threadId: string,
    resolvedModel: string | null,
  ) {
    this.model = options.model
    this.defaultModel = resolvedModel
    this.mode = options.permissionMode
    app.onNotification = (method, params) => this.notification(method, params)
    app.onRequest = (method, params, id) => void this.answer(method, params, id)
    app.onExit = (detail) => this.died(detail)
  }

  async turn(input: TurnInput): Promise<void> {
    if (!this.alive) throw new SessionLostError('The Codex app-server is gone')
    const policy = policyFor(this.mode, this.options.cwd)
    const params: TurnParams = {
      threadId: this.threadId,
      input: [{ type: 'text', text: input.handoff ? `${input.handoff}\n\n${input.text}` : input.text, text_elements: [] }],
      cwd: this.options.cwd,
      approvalPolicy: policy.approvalPolicy,
      approvalsReviewer: policy.approvalsReviewer,
      sandboxPolicy: policy.sandboxPolicy,
      summary: 'auto',
      ...(this.model === null ? {} : { model: this.model }),
    }
    this.usage = null
    this.turnId = null
    const finished = new Promise<void>((resolve) => { this.settle = resolve })
    let started: Obj
    try {
      started = await this.app.request('turn/start', params)
    } catch (e) {
      this.settle = null
      throw e
    }
    this.turnId ??= str(obj(started.turn).id)
    await finished
  }

  async interrupt(): Promise<void> {
    if (this.turnId === null) return
    try {
      await this.app.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId })
    } catch {
      // The turn may have finished first; the turn.finished event is what the caller waits for.
    }
  }

  async setModel(model: string | null): Promise<void> {
    this.model = model
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.mode = mode
  }

  async close(): Promise<void> {
    this.alive = false
    const settle = this.settle
    this.settle = null
    settle?.()
    await this.endpoint.close()
    await this.app.close()
  }

  private parentOf(threadId: string | null): string | null {
    if (threadId === null || threadId === this.threadId) return null
    return this.agents.get(threadId) ?? null
  }

  private notification(method: string, p: Obj): void {
    switch (method) {
      case NOTIFICATION.itemStarted:
        return this.item(obj(p.item), true)
      case NOTIFICATION.itemCompleted:
        return this.item(obj(p.item), false)
      case NOTIFICATION.agentDelta: {
        const text = str(p.delta)
        if (text) this.sink.event({ type: 'text.delta', itemId: str(p.itemId) ?? '', text, parentCallId: this.parentOf(str(p.threadId)) })
        return
      }
      case NOTIFICATION.turnStarted:
        this.turnId ??= str(obj(p.turn).id)
        return
      case NOTIFICATION.tokenUsage: {
        if (str(p.threadId) !== this.threadId) return
        this.usage = usageOf(obj(obj(p.tokenUsage).last))
        this.sink.event({ type: 'usage', usage: this.usage })
        return
      }
      case NOTIFICATION.turnCompleted:
        // A subagent's own thread finishes its turn too; only the root thread's turn ends a friday turn.
        if (str(p.threadId) !== this.threadId) return
        return this.finished(obj(p.turn))
      default:
        return
    }
  }

  private item(item: Obj, started: boolean): void {
    const id = str(item.id)
    if (id === null) return
    const parentCallId = this.parentOf(str(item.threadId) ?? this.threadId)
    switch (str(item.type)) {
      case ITEM.agentMessage:
        if (!started) this.sink.event({ type: 'text.done', itemId: id, text: str(item.text) ?? '', parentCallId })
        return
      case ITEM.commandExecution: {
        const input = { command: str(item.command), cwd: str(item.cwd) }
        if (started) this.sink.event({ type: 'tool.started', callId: id, name: 'commandExecution', input, parentCallId })
        else this.sink.event({ type: 'tool.finished', callId: id, output: { output: str(item.aggregatedOutput), exitCode: num(item.exitCode) }, status: toolStatus(str(item.status)) })
        return
      }
      case ITEM.fileChange: {
        const changes = arr(item.changes)
        if (started) this.sink.event({ type: 'tool.started', callId: id, name: 'fileChange', input: { changes }, parentCallId })
        else this.sink.event({ type: 'tool.finished', callId: id, output: { changes }, status: toolStatus(str(item.status)) })
        return
      }
      case ITEM.mcpToolCall: {
        const name = `${str(item.server) ?? 'mcp'}.${str(item.tool) ?? 'tool'}`
        if (started) this.sink.event({ type: 'tool.started', callId: id, name, input: item.arguments, parentCallId })
        else this.sink.event({ type: 'tool.finished', callId: id, output: item.result ?? item.error ?? null, status: toolStatus(str(item.status)) })
        return
      }
      case ITEM.collabAgentToolCall:
        // A spawn is the subagent's start; its life continues in subAgentActivity items.
        if (started && str(item.tool) === 'spawnAgent') {
          const first = arr(item.receiverThreadIds)[0]
          const agentThread = str(first)
          if (agentThread) this.agents.set(agentThread, id)
          this.sink.event({ type: 'subagent.started', callId: id, title: oneLine(str(item.prompt)) || 'Subagent', parentCallId })
        }
        return
      case ITEM.subAgentActivity: {
        const agentThread = str(item.agentThreadId)
        const kind = str(item.kind)
        if (agentThread === null) return
        if (started && kind === 'started') {
          this.agents.set(agentThread, id)
          this.sink.event({ type: 'subagent.started', callId: id, title: str(item.agentPath) ?? 'Subagent', parentCallId })
        } else if (!started && (kind === 'completed' || kind === 'interrupted')) {
          this.sink.event({
            type: 'subagent.finished',
            callId: this.agents.get(agentThread) ?? id,
            status: kind === 'completed' ? 'completed' : 'interrupted',
            usage: null,
          })
          this.agents.delete(agentThread)
        }
        return
      }
      default:
        return
    }
  }

  private finished(turn: Obj): void {
    const status = str(turn.status)
    this.sink.event({
      type: 'turn.finished',
      status: status === 'completed' ? 'completed' : status === 'interrupted' ? 'interrupted' : 'failed',
      usage: this.usage,
      model: this.model ?? this.defaultModel,
      error: status === 'completed' ? null : (str(obj(turn.error).message) ?? null),
      providerRef: str(turn.id),
    })
    this.turnId = null
    const settle = this.settle
    this.settle = null
    settle?.()
  }

  private async answer(method: string, p: Obj, id: number): Promise<void> {
    try {
      if (method === SERVER_REQUEST.command) {
        const a = p as unknown as CommandApprovalParams
        const decision = await this.ask({
          approvalId: `${a.turnId}:${a.approvalId ?? a.itemId}`,
          callId: a.itemId,
          parentCallId: this.parentOf(a.threadId),
          tool: 'commandExecution',
          title: 'Run a shell command',
          detail: oneLine(a.command) || oneLine(a.reason),
          input: p,
        })
        this.app.respond(id, { decision: decisionFor(decision) })
        return
      }
      if (method === SERVER_REQUEST.fileChange) {
        const a = p as unknown as FileChangeApprovalParams
        const decision = await this.ask({
          approvalId: `${a.turnId}:${a.itemId}`,
          callId: a.itemId,
          parentCallId: this.parentOf(a.threadId),
          tool: 'fileChange',
          title: 'Write files',
          detail: oneLine(a.reason) || oneLine(a.grantRoot) || 'Files in the board folder',
          input: p,
        })
        this.app.respond(id, { decision: decisionFor(decision) })
        return
      }
      if (method === SERVER_REQUEST.permissions) {
        const a = p as unknown as PermissionsApprovalParams
        const asksWrite = JSON.stringify(obj(a.permissions).fileSystem ?? {}).includes('write')
        const decision = await this.ask({
          approvalId: `${a.turnId}:${a.itemId}`,
          callId: a.itemId,
          parentCallId: this.parentOf(a.threadId),
          tool: 'permissions',
          title: asksWrite ? 'Allow writes outside the board folder' : 'Allow more access',
          detail: oneLine(a.reason),
          input: p,
        })
        // PermissionsRequestApprovalResponse: granting means echoing the requested profile back.
        this.app.respond(id, { permissions: decision === 'deny' ? {} : a.permissions, scope: decision === 'allow-session' ? 'session' : 'turn' })
        return
      }
      this.app.respondError(id, `friday does not answer ${method}`)
    } catch (e) {
      this.app.respondError(id, e instanceof Error ? e.message : String(e))
    }
  }

  private async ask(request: Parameters<SessionSink['approve']>[0]): Promise<ApprovalDecision> {
    try {
      return await this.sink.approve(request)
    } catch {
      return 'deny'
    }
  }

  private died(detail: string): void {
    this.alive = false
    void this.endpoint.close()
    const settle = this.settle
    this.settle = null
    if (settle === null) return
    this.sink.event({ type: 'turn.finished', status: 'failed', usage: this.usage, model: this.model, error: detail, providerRef: this.turnId })
    settle()
  }
}

export const codexFactory: ProviderSessionFactory = {
  id: 'codex',
  async open(o: OpenOptions, sink: SessionSink): Promise<ProviderSession> {
    const app = new AppServer({ executable: o.executable, cwd: o.cwd, env: o.env })
    let endpoint: BoardEndpoint | null = null
    try {
      await initialize(app)
      endpoint = await startBoardEndpoint((name, args) => sink.callTool(name, args, null))
      const policy = policyFor(o.permissionMode, o.cwd)
      const thread: ThreadParams = {
        cwd: o.cwd,
        ...(o.model === null ? {} : { model: o.model }),
        ...(o.instructions.trim() ? { developerInstructions: o.instructions } : {}),
        approvalPolicy: policy.approvalPolicy,
        approvalsReviewer: policy.approvalsReviewer,
        config: {
          // The board tools, on the local endpoint. Codex's own mcp_servers.<name>.default_tools_approval_mode takes
          // auto, prompt, writes or approve; auto is the one that does not stop at Codex's approval prompt.
          [`mcp_servers.${BOARD_SERVER}`]: {
            url: endpoint.url,
            http_headers: { Authorization: endpoint.authorization },
            default_tools_approval_mode: 'auto',
          },
          // t3code gives a cold MCP server longer than Codex's 1 s default to start (CodexAdapterV2.ts:1671).
          mcp_optional_startup_grace_ms: 10_000,
        },
      }
      const resume = o.resume?.kind === 'codex' ? o.resume : null
      let opened: Obj
      if (resume) {
        try {
          opened = await app.request('thread/resume', { threadId: resume.threadId, ...thread, excludeTurns: true })
        } catch (e) {
          throw new SessionLostError(`Codex could not resume thread ${resume.threadId}: ${e instanceof Error ? e.message : String(e)}`)
        }
        const resumed = str(obj(opened.thread).id)
        if (resumed !== resume.threadId) throw new SessionLostError(`Codex answered thread/resume with ${resumed ?? 'no thread'}, not ${resume.threadId}`)
      } else {
        opened = await app.request('thread/start', thread)
      }
      const threadId = str(obj(opened.thread).id)
      if (threadId === null) throw new Error('Codex did not name the thread it opened')
      const resolvedModel = str(opened.model) ?? o.model
      sink.event({ type: 'session.ready', resume: { kind: 'codex', threadId, cwd: o.cwd }, model: resolvedModel })
      return new CodexSession(app, endpoint, sink, o, threadId, resolvedModel)
    } catch (e) {
      await endpoint?.close()
      await app.close()
      throw e
    }
  },
  /** Codex's own catalogue (model/list), with Default first. A CLI that cannot list models gets just Default. */
  async models(o: { executable: string; env: Record<string, string> }): Promise<ModelOption[]> {
    const fallback: ModelOption[] = [{ id: null, label: 'Default', description: null }]
    const app = new AppServer({ executable: o.executable, cwd: process.cwd(), env: o.env })
    try {
      await initialize(app)
      const list = await app.request('model/list', { limit: 50 })
      const models = arr(obj(list).data)
        .map(obj)
        .filter((m) => m.hidden !== true)
        .map((m) => ({ id: str(m.model) ?? str(m.id), label: str(m.displayName) ?? str(m.model) ?? str(m.id) ?? '', description: str(m.description) || null }))
        .filter((m): m is ModelOption => m.id !== null)
      return [...fallback, ...models]
    } catch {
      return fallback
    } finally {
      await app.close()
    }
  },
}

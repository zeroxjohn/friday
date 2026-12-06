// The Antigravity adapter: `agy acp` over line-delimited JSON-RPC 2.0 on stdio, mirroring codex.ts and t3code's
// AntigravityAcpSupport.ts / AntigravityProtocol.ts with zero external dependencies. One `agy acp` child per session:
// initialize -> authenticate -> session/new (or session/load / session/resume) -> session/set_config_option ->
// session/prompt per turn. Board tools reach Antigravity through friday's `friday-board` HTTP MCP server in mcpServers.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { tmpdir } from 'node:os'
import type { ApprovalDecision, ChatUsage, ModelOption, PermissionMode } from '../../bridge/types'
import { SessionLostError } from './protocol'
import type { OpenOptions, ProviderSession, ProviderSessionFactory, SessionSink, TurnInput } from './protocol'
import {
  ACP_PROTOCOL_VERSION,
  ACP_STARTUP_TIMEOUT_MS,
  ANTIGRAVITY_AUTH_STDOUT_PREFIX,
  ANTIGRAVITY_FALLBACK_MODELS,
  ANTIGRAVITY_SIGN_IN_REQUIRED,
  acpContentText,
  acpToolStatus,
  acpUsageOf,
  antigravityAppendsSystemPrompt,
  antigravityClientInfo,
  antigravityMcpServers,
  antigravityModelOptions,
  antigravityPermissionMode,
  antigravityPermissionOutcome,
  antigravitySessionMeta,
  antigravitySessionMode,
  currentModelOf,
  extractToolInput,
  extractToolName,
  extractToolOutput,
  findModeConfig,
  findModelConfig,
  findThinkingConfig,
  isAntigravityBoardMcpRequest,
  isAntigravitySignInRequiredError,
  isAntigravitySubagentCall,
  mapEffortToThoughtLevel,
  num,
  obj,
  oneLine,
  sanitizeAntigravityEnv,
  str,
  type Obj,
} from './antigravityProtocol'

const VERSION = process.env.npm_package_version ?? '0.0.1'
const KILL_GRACE_MS = 2000

export class AcpRpcError extends Error {
  constructor(
    public readonly code: number | null,
    message: string,
    public readonly data?: unknown,
  ) {
    super(message)
    this.name = 'AcpRpcError'
  }
}

/** One `agy acp` child process speaking line-delimited JSON-RPC 2.0 on stdio. */
export class AcpServer {
  onNotification: (method: string, params: Obj) => void = () => {}
  onRequest: (method: string, params: Obj, id: number | string) => void = () => {}
  onExit: (detail: string) => void = () => {}
  onAuthUrl: (url: string) => void = () => {}

  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<
    number,
    { resolve: (v: Obj) => void; reject: (e: Error) => void; timer: NodeJS.Timeout | null }
  >()
  private nextId = 1
  private buffer = ''
  private stderr = ''
  private stderrPending = ''
  private closed = false

  constructor(spec: { executable: string; args?: string[]; cwd: string; env: Record<string, string> }) {
    const args = spec.args ?? ['acp']
    this.child = spawn(spec.executable, args, {
      cwd: spec.cwd,
      env: sanitizeAntigravityEnv(spec.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.receiveStdout(chunk))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk: string) => this.receiveStderr(chunk))
    this.child.stdin.on('error', () => {})
    this.child.on('error', (e) => this.died(e.message))
    this.child.on('exit', (code, signal) => this.died(`agy acp exited (${signal ?? `code ${code}`})`))
  }

  get alive() {
    return !this.closed
  }

  request(method: string, params: object, timeoutMs?: number): Promise<Obj> {
    if (this.closed) return Promise.reject(new SessionLostError('The Antigravity ACP server is not running'))
    const id = this.nextId++
    return new Promise<Obj>((resolve, reject) => {
      const timer =
        timeoutMs && timeoutMs > 0
          ? setTimeout(() => {
              const p = this.pending.get(id)
              if (!p) return
              this.pending.delete(id)
              reject(new Error(`Antigravity ACP ${method} timed out after ${Math.round(timeoutMs / 1000)} s`))
            }, timeoutMs)
          : null
      this.pending.set(id, { resolve, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params?: Obj) {
    this.write(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params })
  }

  respond(id: number | string, result: Obj) {
    this.write({ jsonrpc: '2.0', id, result })
  }

  respondError(id: number | string, code: number, message: string) {
    this.write({ jsonrpc: '2.0', id, error: { code, message } })
  }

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
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(new SessionLostError('The Antigravity ACP server was closed'))
    }
    this.pending.clear()
  }

  private write(message: object) {
    if (this.closed || !this.child.stdin.writable) return
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  private receiveStdout(chunk: string) {
    this.buffer += chunk
    for (let i = this.buffer.indexOf('\n'); i >= 0; i = this.buffer.indexOf('\n')) {
      const raw = this.buffer.slice(0, i)
      this.buffer = this.buffer.slice(i + 1)
      const line = raw.trim()
      if (!line) continue
      if (line.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX)) {
        this.onAuthUrl(line.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length).trim())
        continue
      }
      let frame: {
        id?: number | string
        method?: string
        params?: unknown
        result?: unknown
        error?: { code?: number; message?: string; data?: unknown }
      }
      try {
        frame = JSON.parse(line)
      } catch {
        continue
      }
      if (frame.method !== undefined && frame.id !== undefined) {
        this.onRequest(frame.method, obj(frame.params), frame.id)
      } else if (frame.method !== undefined) {
        this.onNotification(frame.method, obj(frame.params))
      } else if (typeof frame.id === 'number') {
        const waiting = this.pending.get(frame.id)
        if (!waiting) continue
        this.pending.delete(frame.id)
        if (waiting.timer) clearTimeout(waiting.timer)
        if (frame.error) {
          waiting.reject(
            new AcpRpcError(
              num(frame.error.code),
              str(frame.error.message) ?? 'Antigravity refused the request',
              frame.error.data,
            ),
          )
        } else {
          waiting.resolve(obj(frame.result))
        }
      }
    }
  }

  private receiveStderr(chunk: string) {
    this.stderr = (this.stderr + chunk).slice(-4000)
    const lines = (this.stderrPending + chunk).split('\n')
    this.stderrPending = lines.pop() ?? ''
    for (const raw of lines) {
      const line = raw.trim()
      if (line.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX)) {
        this.onAuthUrl(line.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length).trim())
      }
    }
  }

  private died(detail: string) {
    if (this.closed) return
    this.closed = true
    const tail = oneLine(this.stderr)
    const message = tail ? `${detail}: ${tail}` : detail
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(new SessionLostError(message))
    }
    this.pending.clear()
    this.onExit(message)
  }
}

async function initializeAcp(server: AcpServer, timeoutMs: number): Promise<Obj> {
  return server.request(
    'initialize',
    {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: antigravityClientInfo(VERSION),
    },
    timeoutMs,
  )
}

async function authenticateAcp(server: AcpServer, timeoutMs: number): Promise<void> {
  try {
    await server.request('authenticate', { methodId: 'oauth-personal' }, timeoutMs)
  } catch (err) {
    if (err instanceof AcpRpcError) {
      // Method not found: agent does not require explicit authenticate.
      if (err.code === -32601) return
      if (isAntigravitySignInRequiredError(err.code, err.message)) {
        throw new Error(ANTIGRAVITY_SIGN_IN_REQUIRED)
      }
    }
    throw err
  }
}

class AntigravitySession implements ProviderSession {
  private model: string | null
  private mode: PermissionMode
  private configOptions: unknown[]
  private alive = true
  private activeTurn = false
  private interruptRequested = false
  private instructionsSent: boolean
  private turnSeq = 0
  private segmentSeq = 0
  private activeItemId: string | null = null
  private activeText = ''
  private usage: ChatUsage | null = null
  /** toolCallId -> { name, subagent } for started tool calls in the current turn. */
  private startedTools = new Map<string, { name: string; subagent: boolean }>()

  constructor(
    private readonly server: AcpServer,
    private readonly sink: SessionSink,
    private readonly options: OpenOptions,
    private readonly sessionId: string,
    initialModel: string | null,
    configOptions: unknown[],
    instructionsViaMeta: boolean,
  ) {
    this.model = initialModel
    this.mode = options.permissionMode
    this.configOptions = configOptions
    this.instructionsSent = instructionsViaMeta
    server.onNotification = (method, params) => this.notification(method, params)
    server.onRequest = (method, params, id) => void this.answer(method, params, id)
    server.onExit = (detail) => this.died(detail)
  }

  async turn(input: TurnInput): Promise<void> {
    if (!this.alive) throw new SessionLostError('The Antigravity ACP server is gone')
    this.turnSeq++
    this.segmentSeq = 0
    this.activeItemId = null
    this.activeText = ''
    this.usage = null
    this.startedTools.clear()
    this.interruptRequested = false
    this.activeTurn = true

    const parts: string[] = []
    if (!this.instructionsSent && this.options.instructions.trim()) {
      parts.push(this.options.instructions.trim())
      this.instructionsSent = true
    }
    if (input.handoff) parts.push(input.handoff)
    parts.push(input.text)
    const text = parts.join('\n\n')

    try {
      const result = await this.server.request('session/prompt', {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text }],
      })
      this.flushText()
      const usageFromResult = result.usage ? acpUsageOf(obj(result.usage)) : null
      if (usageFromResult) this.usage = usageFromResult
      const stopReason = str(result.stopReason)
      const status =
        this.interruptRequested || stopReason === 'cancelled'
          ? 'interrupted'
          : 'completed'
      this.activeTurn = false
      this.sink.event({
        type: 'turn.finished',
        status,
        usage: this.usage,
        model: this.model,
        error: null,
        providerRef: str(result.turnId) ?? null,
      })
    } catch (err) {
      this.flushText()
      const wasActive = this.activeTurn
      this.activeTurn = false
      const message = err instanceof Error ? err.message : String(err)
      if (err instanceof SessionLostError) {
        if (wasActive) {
          this.sink.event({
            type: 'turn.finished',
            status: this.interruptRequested ? 'interrupted' : 'failed',
            usage: this.usage,
            model: this.model,
            error: this.interruptRequested ? null : message,
            providerRef: null,
          })
        }
        throw err
      }
      if (wasActive) {
        this.sink.event({
          type: 'turn.finished',
          status: this.interruptRequested ? 'interrupted' : 'failed',
          usage: this.usage,
          model: this.model,
          error: this.interruptRequested ? null : message,
          providerRef: null,
        })
      }
    }
  }

  async interrupt(): Promise<void> {
    if (!this.activeTurn) return
    this.interruptRequested = true
    try {
      this.server.notify('session/cancel', { sessionId: this.sessionId })
    } catch {
      // Turn may have finished already.
    }
  }

  async setModel(model: string | null): Promise<void> {
    this.model = model
    if (!model) return
    const cfg = findModelConfig(this.configOptions)
    if (cfg) {
      const res = await this.server.request('session/set_config_option', {
        sessionId: this.sessionId,
        configId: cfg.id,
        value: model,
      })
      if (Array.isArray(res.configOptions)) this.configOptions = res.configOptions
    } else {
      await this.server.request('session/set_model', { sessionId: this.sessionId, modelId: model })
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.mode = mode
    const modeCfg = findModeConfig(this.configOptions)
    const desired = antigravitySessionMode(
      antigravityPermissionMode(mode),
      modeCfg?.options.map((o) => o.value) ?? [],
    )
    if (modeCfg && modeCfg.currentValue !== desired) {
      try {
        const res = await this.server.request('session/set_config_option', {
          sessionId: this.sessionId,
          configId: modeCfg.id,
          value: desired,
        })
        if (Array.isArray(res.configOptions)) this.configOptions = res.configOptions
      } catch {
        // Keep local permissionMode enforcement via session/request_permission.
      }
    }
  }

  async close(): Promise<void> {
    this.alive = false
    this.activeTurn = false
    await this.server.close()
  }

  private flushText() {
    if (this.activeItemId !== null && this.activeText) {
      this.sink.event({
        type: 'text.done',
        itemId: this.activeItemId,
        text: this.activeText,
        parentCallId: null,
      })
    }
    this.activeItemId = null
    this.activeText = ''
  }

  private notification(method: string, params: Obj) {
    if (method !== 'session/update') return
    const sid = str(params.sessionId)
    if (sid && sid !== this.sessionId) return
    const update = obj(params.update)
    const kind = str(update.sessionUpdate)
    switch (kind) {
      case 'agent_message_chunk': {
        const delta = acpContentText(update.content)
        if (!delta) return
        const msgId = str(update.messageId)
        if (msgId && this.activeItemId && this.activeItemId !== msgId) {
          this.flushText()
        }
        if (!this.activeItemId) {
          this.activeItemId = msgId ?? `agy-${this.turnSeq}-${++this.segmentSeq}`
          this.activeText = ''
        }
        this.activeText += delta
        this.sink.event({ type: 'text.delta', itemId: this.activeItemId, text: delta, parentCallId: null })
        return
      }
      case 'tool_call':
      case 'tool_call_update': {
        const callId = str(update.toolCallId)
        if (!callId) return
        const title = str(update.title)
        const toolKind = str(update.kind)
        const meta = obj(update._meta)
        const isSubagent = isAntigravitySubagentCall(title, toolKind, meta)
        const existing = this.startedTools.get(callId)
        if (!existing) {
          this.flushText()
          const name = extractToolName(update, this.options.mcp.name)
          const input = extractToolInput(update)
          this.startedTools.set(callId, { name, subagent: isSubagent })
          this.sink.event({ type: 'tool.started', callId, name, input, parentCallId: null })
          if (isSubagent) {
            const rawInput = obj(update.rawInput)
            const subTitle =
              oneLine(str(rawInput.Role) || str(rawInput.Prompt) || str(rawInput.prompt) || title, 120) || 'Subagent'
            this.sink.event({ type: 'subagent.started', callId, title: subTitle, parentCallId: null })
          }
        }
        const terminal = acpToolStatus(str(update.status))
        if (terminal !== null) {
          const tracked = this.startedTools.get(callId)
          this.startedTools.delete(callId)
          this.sink.event({
            type: 'tool.finished',
            callId,
            output: extractToolOutput(update),
            status: terminal,
          })
          if (tracked?.subagent || isSubagent) {
            this.sink.event({
              type: 'subagent.finished',
              callId,
              status: terminal === 'completed' ? 'completed' : this.interruptRequested ? 'interrupted' : 'failed',
              usage: null,
            })
          }
        }
        return
      }
      case 'usage_update': {
        const u = acpUsageOf(update)
        if (u) {
          this.usage = u
          this.sink.event({ type: 'usage', usage: u })
        }
        return
      }
      case 'config_option_update': {
        if (Array.isArray(update.configOptions)) {
          this.configOptions = update.configOptions
          const current = findModelConfig(this.configOptions)?.currentValue
          if (current) this.model = current
        }
        return
      }
      default:
        return
    }
  }

  private async answer(method: string, params: Obj, id: number | string) {
    try {
      if (method === 'session/request_permission') {
        const tc = obj(params.toolCall)
        const isBoardMcp = isAntigravityBoardMcpRequest(params, this.options.mcp.name)
        if (this.mode === 'full-access' || (this.mode === 'accept-edits' && isBoardMcp)) {
          this.server.respond(id, antigravityPermissionOutcome(params, 'allow'))
          return
        }
        const toolName = extractToolName(tc, this.options.mcp.name)
        const decision = await this.ask({
          approvalId: `agy:${str(tc.toolCallId) ?? String(id)}`,
          callId: str(tc.toolCallId),
          parentCallId: null,
          tool: toolName,
          title: oneLine(str(tc.title), 160) || toolName,
          detail: oneLine(JSON.stringify(extractToolInput(tc)), 240),
          input: extractToolInput(tc),
        })
        this.server.respond(id, antigravityPermissionOutcome(params, decision))
        return
      }
      this.server.respondError(id, -32601, `friday does not handle ${method}`)
    } catch (err) {
      this.server.respondError(id, -32000, err instanceof Error ? err.message : String(err))
    }
  }

  private async ask(request: Parameters<SessionSink['approve']>[0]): Promise<ApprovalDecision> {
    try {
      return await this.sink.approve(request)
    } catch {
      return 'deny'
    }
  }

  private died(detail: string) {
    this.alive = false
    if (!this.activeTurn) return
    this.flushText()
    this.activeTurn = false
    this.sink.event({
      type: 'turn.finished',
      status: this.interruptRequested ? 'interrupted' : 'failed',
      usage: this.usage,
      model: this.model,
      error: detail,
      providerRef: null,
    })
  }
}

export function makeAntigravityFactory(opts: { startupTimeoutMs?: number } = {}): ProviderSessionFactory {
  const startupTimeoutMs = opts.startupTimeoutMs ?? ACP_STARTUP_TIMEOUT_MS
  return {
    id: 'antigravity',
    async open(o: OpenOptions, sink: SessionSink): Promise<ProviderSession> {
      const server = new AcpServer({ executable: o.executable, cwd: o.cwd, env: o.env })
      try {
        let authPrompted = false
        server.onAuthUrl = () => {
          authPrompted = true
        }
        const init = await initializeAcp(server, startupTimeoutMs)
        await authenticateAcp(server, startupTimeoutMs)
        if (authPrompted) throw new Error(ANTIGRAVITY_SIGN_IN_REQUIRED)

        const meta = antigravitySessionMeta(init, o.instructions)
        const instructionsViaMeta = meta !== undefined && antigravityAppendsSystemPrompt(init)
        const mcpServers = antigravityMcpServers(o.mcp)
        const extra = {
          ...(o.additionalDirectories?.length ? { additionalDirectories: o.additionalDirectories } : {}),
          ...(meta ? { _meta: meta } : {}),
        }

        const resume = o.resume?.kind === 'antigravity' ? o.resume : null
        let sessionId: string
        let setup: Obj

        if (resume) {
          const caps = obj(init.agentCapabilities)
          const loadSupported = caps.loadSession === true
          const resumeSupported = obj(caps.sessionCapabilities).resume != null
          const method = loadSupported ? 'session/load' : resumeSupported ? 'session/resume' : 'session/load'
          try {
            setup = await server.request(
              method,
              { sessionId: resume.sessionId, cwd: o.cwd, mcpServers, ...extra },
              startupTimeoutMs,
            )
            sessionId = str(setup.sessionId) ?? resume.sessionId
          } catch (err) {
            throw new SessionLostError(
              `Antigravity could not resume session ${resume.sessionId}: ${err instanceof Error ? err.message : String(err)}`,
            )
          }
        } else {
          setup = await server.request('session/new', { cwd: o.cwd, mcpServers, ...extra }, startupTimeoutMs)
          const id = str(setup.sessionId)
          if (!id) throw new Error('Antigravity did not return a sessionId from session/new')
          sessionId = id
        }

        let configOptions = Array.isArray(setup.configOptions) ? setup.configOptions : []
        let resolvedModel = currentModelOf(setup) ?? o.model

        // Apply requested model via session/set_config_option (or session/set_model).
        if (o.model && o.model !== resolvedModel) {
          const modelCfg = findModelConfig(configOptions)
          if (modelCfg) {
            const updated = await server.request(
              'session/set_config_option',
              { sessionId, configId: modelCfg.id, value: o.model },
              startupTimeoutMs,
            )
            if (Array.isArray(updated.configOptions)) configOptions = updated.configOptions
            resolvedModel = findModelConfig(configOptions)?.currentValue ?? o.model
          } else {
            await server.request('session/set_model', { sessionId, modelId: o.model }, startupTimeoutMs)
            resolvedModel = o.model
          }
        }

        // Apply effort -> thought_level mapping after model selection (since thinking options can vary by model).
        if (o.effort) {
          const thinkingCfg = findThinkingConfig(configOptions)
          const mapped = mapEffortToThoughtLevel(o.effort, thinkingCfg)
          if (thinkingCfg && mapped && mapped !== thinkingCfg.currentValue) {
            try {
              const updated = await server.request(
                'session/set_config_option',
                { sessionId, configId: thinkingCfg.id, value: mapped },
                startupTimeoutMs,
              )
              if (Array.isArray(updated.configOptions)) configOptions = updated.configOptions
            } catch {
              // Some models do not support every thought_level; continue with the model's default.
            }
          }
        }

        sink.event({
          type: 'session.ready',
          resume: { kind: 'antigravity', sessionId, cwd: o.cwd },
          model: resolvedModel,
        })
        return new AntigravitySession(server, sink, o, sessionId, resolvedModel, configOptions, instructionsViaMeta)
      } catch (err) {
        await server.close()
        throw err
      }
    },

    async models(o: { executable: string; env: Record<string, string> }): Promise<ModelOption[]> {
      const server = new AcpServer({ executable: o.executable, cwd: tmpdir(), env: o.env })
      try {
        let authPrompted = false
        server.onAuthUrl = () => {
          authPrompted = true
        }
        await initializeAcp(server, startupTimeoutMs)
        await authenticateAcp(server, startupTimeoutMs)
        if (authPrompted) return [...ANTIGRAVITY_FALLBACK_MODELS]
        const setup = await server.request('session/new', { cwd: tmpdir(), mcpServers: [] }, startupTimeoutMs)
        const discovered = antigravityModelOptions(setup)
        if (discovered.length === 0) return [...ANTIGRAVITY_FALLBACK_MODELS]
        return [{ id: null, label: 'Default', description: null }, ...discovered]
      } catch {
        return [...ANTIGRAVITY_FALLBACK_MODELS]
      } finally {
        await server.close()
      }
    },
  }
}

export const antigravityFactory: ProviderSessionFactory = makeAntigravityFactory()

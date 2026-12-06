// The Antigravity ACP wire protocol (JSON-RPC 2.0 over stdio, line-delimited), mirrored from t3code's
// AntigravityAcpSupport.ts and AntigravityProtocol.ts with zero external dependencies.
// Only the fields friday reads or writes are typed here; everything else in a frame is ignored.
import type { ApprovalDecision, ChatUsage, ModelOption, PermissionMode } from '../../bridge/types'
import type { Effort } from '../../shared/roles'
import type { BoardMcpAccess } from './protocol'

export type Obj = Record<string, unknown>

export const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
export const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
export const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)
export const oneLine = (value: string | null | undefined, limit = 300) =>
  (value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit)

export const ACP_PROTOCOL_VERSION = 2
/** `agy acp` is a one-file bundle that unpacks on cold start; give initialize / session setup generous headroom. */
export const ACP_STARTUP_TIMEOUT_MS = 90_000

export const ANTIGRAVITY_AUTH_STDOUT_PREFIX = 'Open the following link to authenticate the ACP server: '
export const ANTIGRAVITY_SIGN_IN_REQUIRED = 'Sign in to Antigravity in Settings (⌘,) before continuing.'
const NATIVE_CLI_NO_BROWSER_PREFIX = 'No browser is available here'

/** Sensible fallback list when `agy acp` cannot be probed dynamically for models. */
export const ANTIGRAVITY_FALLBACK_MODELS: readonly ModelOption[] = [
  { id: null, label: 'Default', description: null },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', description: null },
]

/** `agy acp` 1.5.1 offers every model to every ACP client; older runtimes allowlist editors like Zed. */
const OPEN_MODEL_ACCESS_RELEASE = [1, 5, 1] as const

export function parseAntigravityVersion(version: string | null | undefined): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? '')
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function compareVersions(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

export function antigravityClientInfo(fridayVersion: string, runtimeVersion?: string | null) {
  const parsed = parseAntigravityVersion(runtimeVersion)
  if (parsed && compareVersions(parsed, OPEN_MODEL_ACCESS_RELEASE) < 0) {
    return { name: 'zed', version: '0.0.0' }
  }
  return { name: 'friday', title: 'friday', version: fridayVersion }
}

/** True when the agent advertises `_meta.antigravity.systemPrompt.append` in its initialize response. */
export function antigravityAppendsSystemPrompt(initializeResult: Obj): boolean {
  const caps = obj(initializeResult.agentCapabilities)
  const meta = obj(caps._meta)
  const agy = obj(meta.antigravity)
  return obj(agy.systemPrompt).append === true
}

/** Session `_meta` that appends friday's coordinator instructions when the runtime advertises support. */
export function antigravitySessionMeta(initializeResult: Obj, instructions: string): Obj | undefined {
  if (!instructions.trim() || !antigravityAppendsSystemPrompt(initializeResult)) return undefined
  return { antigravity: { systemPrompt: { append: instructions } } }
}

/** ACP HTTP MCP server entry for friday's `friday-board` server. */
export interface AcpHttpMcpServer {
  type: 'http'
  name: string
  url: string
  headers: { name: string; value: string }[]
}

export function antigravityMcpServers(mcp: BoardMcpAccess): AcpHttpMcpServer[] {
  return [
    {
      type: 'http',
      name: mcp.name,
      url: mcp.url,
      headers: Object.entries(mcp.headers).map(([name, value]) => ({ name, value })),
    },
  ]
}

export interface AcpSelectOption {
  value: string
  name: string
  description: string | null
}

export interface AcpConfigSelect {
  id: string
  category: string | null
  currentValue: string | null
  options: AcpSelectOption[]
}

function flattenSelectOptions(raw: unknown): AcpSelectOption[] {
  const out: AcpSelectOption[] = []
  for (const entry of arr(raw)) {
    const e = obj(entry)
    const value = str(e.value)
    if (value !== null) {
      out.push({ value, name: str(e.name) ?? value, description: str(e.description) })
      continue
    }
    for (const nested of arr(e.options)) {
      const n = obj(nested)
      const v = str(n.value)
      if (v !== null) out.push({ value: v, name: str(n.name) ?? v, description: str(n.description) })
    }
  }
  return out
}

export function parseConfigSelect(raw: unknown): AcpConfigSelect | null {
  const o = obj(raw)
  const id = str(o.id)
  if (!id || o.type !== 'select') return null
  return {
    id,
    category: str(o.category),
    currentValue: str(o.currentValue),
    options: flattenSelectOptions(o.options),
  }
}

export function findModelConfig(configOptions: unknown): AcpConfigSelect | null {
  for (const raw of arr(configOptions)) {
    const c = parseConfigSelect(raw)
    if (c && (c.id === 'model' || c.category === 'model')) return c
  }
  return null
}

export function findThinkingConfig(configOptions: unknown): AcpConfigSelect | null {
  for (const raw of arr(configOptions)) {
    const c = parseConfigSelect(raw)
    if (c && (c.category === 'thought_level' || c.id === 'thought_level')) return c
  }
  return null
}

export function findModeConfig(configOptions: unknown): AcpConfigSelect | null {
  for (const raw of arr(configOptions)) {
    const c = parseConfigSelect(raw)
    if (c && (c.category === 'mode' || c.id === 'mode')) return c
  }
  return null
}

/** Extract available models from ACP `session/new` `configOptions` (or legacy `models.availableModels`). */
export function antigravityModelOptions(setup: Obj): ModelOption[] {
  const modelConfig = findModelConfig(setup.configOptions)
  const seen = new Set<string>()
  const names = new Set<string>()
  const entries: { id: string; name: string; description: string | null }[] = modelConfig
    ? modelConfig.options.map((o) => ({ id: o.value, name: o.name, description: o.description }))
    : arr(obj(setup.models).availableModels)
        .map(obj)
        .flatMap((m) => {
          const id = str(m.modelId) ?? str(m.id)
          return id ? [{ id, name: str(m.name) ?? id, description: str(m.description) }] : []
        })

  const out: ModelOption[] = []
  for (const entry of entries) {
    const id = entry.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const baseName = entry.name.trim() || id
    const label = names.has(baseName) ? `${baseName} (${id})` : baseName
    names.add(baseName)
    out.push({ id, label, description: entry.description })
  }
  return out
}

export function currentModelOf(setup: Obj): string | null {
  const cfg = findModelConfig(setup.configOptions)
  return cfg?.currentValue ?? str(obj(setup.models).currentModelId)
}

const EFFORT_FALLBACKS: Record<Effort, readonly string[]> = {
  low: ['low', 'minimal', 'medium'],
  medium: ['medium', 'high', 'low'],
  high: ['high', 'xhigh', 'medium'],
  xhigh: ['xhigh', 'max', 'high'],
  max: ['max', 'xhigh', 'high'],
}

/**
 * Map friday's Effort (`low`..`max`) to an Antigravity `thought_level` value.
 * When the runtime advertises options, picks the closest supported option; otherwise returns the standard level.
 */
export function mapEffortToThoughtLevel(
  effort: Effort | null | undefined,
  thinking: AcpConfigSelect | null | undefined,
): string | null {
  if (!effort) return null
  const values = thinking?.options.map((o) => o.value) ?? []
  if (values.length === 0) {
    return effort === 'max' ? 'high' : effort
  }
  const byLower = new Map(values.map((v) => [v.toLowerCase(), v]))
  for (const candidate of EFFORT_FALLBACKS[effort]) {
    const match = byLower.get(candidate)
    if (match !== undefined) return match
  }
  return values[0] ?? null
}

/** Friday permission mode → Antigravity mode id. */
export function antigravityPermissionMode(mode: PermissionMode): string {
  switch (mode) {
    case 'full-access':
      return 'yolo'
    case 'accept-edits':
      return 'auto_edit'
    case 'ask':
      return 'default'
  }
}

/**
 * The agy CLI rejects `yolo` and `auto_edit` as session modes; stay in `default` and answer
 * `session/request_permission` from friday's live permissionMode instead (AntigravityAcpSupport.ts:174).
 */
export function antigravitySessionMode(modeId: string, availableModeIds: readonly string[] = []): string {
  if (modeId === 'auto') return availableModeIds.includes('auto') ? 'auto' : 'default'
  return modeId === 'yolo' || modeId === 'auto_edit' ? 'default' : modeId
}

export function isAntigravitySignInRequiredError(code: number | null, message: string): boolean {
  return code === -32000 || (code === -32603 && message.startsWith(NATIVE_CLI_NO_BROWSER_PREFIX))
}

const ANTIGRAVITY_SUBAGENT_TITLES = new Set([
  'Running start_subagent',
  'Run start_subagent?',
  'Running invoke_subagent',
  'Run invoke_subagent?',
  'Run invoke_subagent',
])

export function isAntigravitySubagentCall(title: string | null, kind: string | null, meta: Obj): boolean {
  if (title === null || !ANTIGRAVITY_SUBAGENT_TITLES.has(title)) return false
  if (kind !== null && kind !== 'other') return false
  return meta.is_mcp_tool_call !== true
}

const PROXIED_MCP_TITLE = /^MCP Tool (?<tool>[A-Za-z0-9_]+)\??$/

/** True when a permission request is for friday's own board MCP server (auto-approved in accept-edits / full-access). */
export function isAntigravityBoardMcpRequest(request: Obj, boardServerName: string): boolean {
  const tc = obj(request.toolCall)
  const title = (str(tc.title) ?? '').trim()
  const rawInput = obj(tc.rawInput)
  const proxied = PROXIED_MCP_TITLE.exec(title)?.groups?.tool
  if (proxied) return str(rawInput.ServerName) === boardServerName && str(rawInput.ToolName) === proxied
  if (typeof rawInput.CommandLine === 'string') return false
  const prefix = `mcp_${boardServerName}_`
  const stripped = title.replace(/^(?:Running|Run)\s+/, '').replace(/\?$/, '')
  return stripped.startsWith(prefix) && stripped.length > prefix.length
}

/** Translate a friday ApprovalDecision into an ACP `session/request_permission` response. */
export function antigravityPermissionOutcome(request: Obj, decision: ApprovalDecision): Obj {
  const options = arr(request.options).map(obj)
  const pick = (...kinds: string[]) => {
    for (const kind of kinds) {
      const found = options.find((o) => o.kind === kind && str(o.optionId)?.trim())
      if (found) return str(found.optionId)!
    }
    return null
  }
  const optionId =
    decision === 'allow'
      ? pick('allow_once', 'allow_always')
      : decision === 'allow-session'
        ? pick('allow_always', 'allow_once')
        : pick('reject_once', 'reject_always')
  if (optionId) return { outcome: { outcome: 'selected', optionId } }
  return { outcome: { outcome: 'cancelled' } }
}

/** Normalize an ACP `tool_call` / `tool_call_update` title and metadata into friday's tool name. */
export function extractToolName(update: Obj, boardServerName: string): string {
  const title = (str(update.title) ?? '').trim()
  const rawInput = obj(update.rawInput)
  const meta = obj(update._meta)
  const proxied = PROXIED_MCP_TITLE.exec(title)?.groups?.tool
  if (proxied && str(rawInput.ServerName)) return `${str(rawInput.ServerName)}.${proxied}`
  const stripped = title.replace(/^(?:Running|Run)\s+/, '').replace(/\?$/, '')
  const boardPrefix = `mcp_${boardServerName}_`
  if (stripped.startsWith(boardPrefix)) return `${boardServerName}.${stripped.slice(boardPrefix.length)}`
  if (meta.is_mcp_tool_call === true && str(meta.server) && str(meta.tool)) {
    return `${str(meta.server)}.${str(meta.tool)}`
  }
  const genericMcp = /^mcp_([a-z0-9-]+)_([a-z0-9_]+)$/i.exec(stripped)
  if (genericMcp) return `${genericMcp[1]}.${genericMcp[2]}`
  if (stripped) return stripped
  return str(update.kind) ?? 'tool'
}

export function extractToolInput(update: Obj): unknown {
  const raw = update.rawInput
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw ?? {}
  const record = raw as Obj
  if ('toolSummary' in record) {
    const { toolSummary: _ignored, ...rest } = record
    return rest
  }
  return record
}

export function extractToolOutput(update: Obj): unknown {
  if (update.rawOutput !== undefined) return update.rawOutput
  const parts: string[] = []
  for (const item of arr(update.content)) {
    const c = obj(item)
    if (c.type === 'content' && obj(c.content).type === 'text' && str(obj(c.content).text)) {
      parts.push(str(obj(c.content).text)!)
    } else if (c.type === 'text' && str(c.text)) {
      parts.push(str(c.text)!)
    }
  }
  return parts.length ? parts.join('\n') : null
}

/** Map an ACP tool status to friday's terminal ToolStatus, or null while still running. */
export function acpToolStatus(status: string | null): 'completed' | 'failed' | 'denied' | null {
  switch (status) {
    case 'completed':
      return 'completed'
    case 'cancelled':
    case 'rejected':
    case 'declined':
      return 'denied'
    case 'failed':
    case 'error':
      return 'failed'
    default:
      return null
  }
}

/** Extract display text from an ACP content block (`agent_message_chunk`). */
export function acpContentText(content: unknown): string {
  const c = obj(content)
  if (c.type === 'text' && typeof c.text === 'string') return c.text
  return ''
}

/** Translate ACP `usage_update` or prompt usage object into friday's `ChatUsage`. */
export function acpUsageOf(raw: Obj): ChatUsage | null {
  const costObj = obj(raw.cost)
  const costUsd = num(costObj.amount)
  const input = num(raw.inputTokens) ?? num(raw.input_tokens)
  const output = num(raw.outputTokens) ?? num(raw.output_tokens)
  const cacheRead = num(raw.cachedReadTokens) ?? num(raw.cache_read_tokens) ?? 0
  const cacheWrite = num(raw.cachedWriteTokens) ?? num(raw.cache_write_tokens) ?? 0
  if (input !== null || output !== null) {
    return {
      inputTokens: input ?? 0,
      outputTokens: output ?? 0,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      costUsd,
      durationMs: null,
    }
  }
  const used = num(raw.used)
  if (used !== null) {
    return {
      inputTokens: used,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd,
      durationMs: null,
    }
  }
  return null
}

/** Environment scrubbing matching Antigravity's expectations: no Electron-as-Node or Crashpad leaks, auto-update off. */
export function sanitizeAntigravityEnv(baseEnv: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(baseEnv)) {
    const upper = k.toUpperCase()
    if (upper === 'ELECTRON_RUN_AS_NODE' || upper === 'CHROME_CRASHPAD_PIPE_NAME') continue
    out[k] = v
  }
  out.AGY_CLI_DISABLE_AUTO_UPDATE = '1'
  out.PYTHONUNBUFFERED = '1'
  return out
}

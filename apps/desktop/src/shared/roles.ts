// Model roles: which provider, model, effort and speed each kind of agent work runs on. The coordinator answers and
// delegates; the planner turns a request into a diagram plan; the drawer draws it; the fixer does the layout fix rounds.
// A person changes them in Settings, and friday stores them in its settings table, so each OS user keeps their own.
import type { ProviderId } from '../bridge/types'

export type RoleId = 'coordinator' | 'planner' | 'drawer' | 'fixer'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface RoleModel {
  model: string
  /** null: the model's own default effort. */
  effort: Effort | null
  /** Claude Code's fast mode (settings.fastMode). Only models with fast: true in ROLE_MODEL_OPTIONS take it. */
  fast: boolean
  /** Omitted for Claude (default, backwards compatible with stored settings); 'antigravity' for Antigravity models. */
  provider?: ProviderId
}

export type ModelRoles = Record<RoleId, RoleModel>

export const ROLE_IDS: readonly RoleId[] = ['coordinator', 'planner', 'drawer', 'fixer']
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** The models a role can run on: id as the CLI takes it, the name the card shows, whether fast mode exists, and its provider. */
export const ROLE_MODEL_OPTIONS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', short: 'Opus', fast: true, provider: 'claude' as const },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', short: 'Sonnet', fast: false, provider: 'claude' as const },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', short: 'Haiku', fast: false, provider: 'claude' as const },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', short: 'Fable', fast: true, provider: 'claude' as const },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', short: 'Neon', fast: false, provider: 'antigravity' as const },
] as const

export const DEFAULT_ROLES: ModelRoles = {
  coordinator: { model: 'claude-opus-5-5', effort: 'low', fast: false },
  planner: { model: 'claude-opus-5-5', effort: 'medium', fast: true },
  drawer: { model: 'claude-sonnet-5-5', effort: null, fast: false },
  fixer: { model: 'claude-haiku-5-5', effort: null, fast: false },
}

/** What each role does, in the words Settings shows. */
export const ROLE_TEXT: Record<RoleId, { name: string; what: string }> = {
  coordinator: { name: 'Coordinator', what: 'Answers questions and hands diagram work on' },
  planner: { name: 'Planner', what: 'Plans the diagram: sections, boxes, arrows, pictures' },
  drawer: { name: 'Drawer', what: 'Lays the plan out on the board and adds the details' },
  fixer: { name: 'Fixes', what: 'Fixes what the layout check flags, at most 2 rounds' },
}

/** The step a role's run shows in the agent card: "Planned", or "Planning" while it works. */
export const ROLE_STEP: Record<RoleId, { done: string; doing: string }> = {
  coordinator: { done: 'Answered', doing: 'Answering' },
  planner: { done: 'Planned', doing: 'Planning' },
  drawer: { done: 'Drew', doing: 'Drawing' },
  fixer: { done: 'Fixed', doing: 'Fixing' },
}

const isEffort = (v: unknown): v is Effort => typeof v === 'string' && (EFFORTS as readonly string[]).includes(v)
const isRoleProvider = (v: unknown): v is 'claude' | 'antigravity' => v === 'claude' || v === 'antigravity'
const option = (id: string) => ROLE_MODEL_OPTIONS.find((o) => o.id === id)

/** Infer the provider from a model id when none was stored explicitly. */
export function inferModelProvider(id: string): ProviderId {
  const known = option(id.replace(/\[.*\]$/, ''))
  if (known) return known.provider
  if (/^gemini[-_]/i.test(id)) return 'antigravity'
  return 'claude'
}

/** The provider that runs this role selection. */
export const roleProvider = (r: RoleModel): ProviderId => r.provider ?? inferModelProvider(r.model)

/** "claude-opus-5-5" → "Opus", "claude-sonnet-5-5[1m]" → "Sonnet", "gemini-4-neon" → "Neon". Kept self-contained so entryJs stays lean. */
export function modelShort(id: string | null | undefined): string | null {
  if (!id) return null
  const family = (/(opus|sonnet|haiku|fable|neon)/i.exec(id) ?? /(gemini)/i.exec(id))?.[1]
  return family ? family[0].toUpperCase() + family.slice(1).toLowerCase() : id
}

/** One role from stored JSON: a field that is missing or wrong takes the role's default, and fast needs a model that has it. */
function roleOf(raw: unknown, fallback: RoleModel): RoleModel {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const model = typeof r.model === 'string' && /^[a-z0-9][a-z0-9._\-[\]/]{0,80}$/i.test(r.model) ? r.model : fallback.model
  const effort = r.effort === null ? null : isEffort(r.effort) ? r.effort : 'effort' in r ? fallback.effort : fallback.effort
  const provider = isRoleProvider(r.provider) ? r.provider : inferModelProvider(model)
  const fast = provider === 'claude' && (typeof r.fast === 'boolean' ? r.fast : fallback.fast) && (option(model)?.fast ?? false)
  return provider === 'claude' ? { model, effort, fast } : { model, effort, fast, provider }
}

/** Every role, from what is stored (a JSON string, an object, or nothing): the defaults fill the gaps. */
export function normalizeRoles(raw: unknown): ModelRoles {
  let v = raw
  if (typeof v === 'string') {
    try { v = JSON.parse(v) } catch { v = null }
  }
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  return Object.fromEntries(ROLE_IDS.map((id) => [id, roleOf(o[id], DEFAULT_ROLES[id])])) as ModelRoles
}

/** Two selections that open the same native session: a change to any of these needs a new CLI process. */
export const roleKey = (r: RoleModel) => {
  const p = roleProvider(r)
  return r.model + '|' + (r.effort ?? '') + '|' + (r.fast ? 'fast' : '') + (p === 'claude' ? '' : '|' + p)
}

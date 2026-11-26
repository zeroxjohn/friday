// Model roles: which Claude model, effort and speed each kind of agent work runs on. The coordinator answers and
// delegates; the planner turns a request into a diagram plan; the drawer draws it; the fixer does the layout fix rounds.
// The ids are the ones Claude Code accepts (its supportedModels list, CLI 2.1.331). A person changes them in Settings,
// and friday stores them in its settings table, so each OS user keeps their own.

export type RoleId = 'coordinator' | 'planner' | 'drawer' | 'fixer'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface RoleModel {
  model: string
  /** null: the model's own default effort. */
  effort: Effort | null
  /** Claude Code's fast mode (settings.fastMode). Only models with fast: true in ROLE_MODEL_OPTIONS take it. */
  fast: boolean
}

export type ModelRoles = Record<RoleId, RoleModel>

export const ROLE_IDS: readonly RoleId[] = ['coordinator', 'planner', 'drawer', 'fixer']
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** The models a role can run on: id as the CLI takes it, the name the card shows, and whether fast mode exists for it. */
export const ROLE_MODEL_OPTIONS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', short: 'Opus', fast: true },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', short: 'Sonnet', fast: false },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', short: 'Haiku', fast: false },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', short: 'Fable', fast: true },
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
const option = (id: string) => ROLE_MODEL_OPTIONS.find((o) => o.id === id)

/** "claude-opus-5-5" → "Opus", "claude-sonnet-5-5[1m]" → "Sonnet". Unknown ids keep their own name. */
export function modelShort(id: string | null | undefined): string | null {
  if (!id) return null
  const known = option(id.replace(/\[.*\]$/, ''))
  if (known) return known.short
  const family = /(opus|sonnet|haiku|fable)/i.exec(id)?.[1]
  return family ? family[0].toUpperCase() + family.slice(1).toLowerCase() : id
}

/** One role from stored JSON: a field that is missing or wrong takes the role's default, and fast needs a model that has it. */
function roleOf(raw: unknown, fallback: RoleModel): RoleModel {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const model = typeof r.model === 'string' && /^[a-z0-9][a-z0-9.\-[\]]{0,80}$/i.test(r.model) ? r.model : fallback.model
  const effort = r.effort === null ? null : isEffort(r.effort) ? r.effort : 'effort' in r ? fallback.effort : fallback.effort
  const fast = (typeof r.fast === 'boolean' ? r.fast : fallback.fast) && (option(model)?.fast ?? false)
  return { model, effort, fast }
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

/** Two selections that open the same native session: a change to any of these needs a new Claude Code process. */
export const roleKey = (r: RoleModel) => r.model + '|' + (r.effort ?? '') + '|' + (r.fast ? 'fast' : '')

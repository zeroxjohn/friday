import { useEffect, useState } from 'react'
import type { ModelOption, ProviderId, ProviderStatus } from '../../bridge/types'
import {
  DEFAULT_ROLES, EFFORTS, ROLE_IDS, ROLE_MODEL_OPTIONS, ROLE_TEXT, inferModelProvider,
  type ModelRoles as Roles, type RoleId, type RoleModel,
} from '../../shared/roles'

const desktop = window.fridayDesktop

const fastOf = (model: string) => ROLE_MODEL_OPTIONS.find((o) => o.id === model)?.fast ?? false

interface OptionItem { id: string; label: string; provider: ProviderId }

function mergeOptions(provider: 'claude' | 'antigravity', discovered: ModelOption[]): OptionItem[] {
  const base: OptionItem[] = ROLE_MODEL_OPTIONS.filter((o) => o.provider === provider).map((o) => ({ id: o.id, label: o.label, provider }))
  const seen = new Set(base.map((o) => o.id))
  for (const m of discovered) {
    if (!m.id || seen.has(m.id)) continue
    seen.add(m.id)
    base.push({ id: m.id, label: m.label || m.id, provider })
  }
  return base
}

/**
 * Settings → Models: the provider, model, effort and fast mode of each role. The coordinator answers and hands diagram
 * work on, the planner plans a diagram, the drawer draws it, and Fixes runs the layout fix rounds. A change saves at once.
 */
export function ModelRoles() {
  const [roles, setRoles] = useState<Roles | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [agyModels, setAgyModels] = useState<ModelOption[]>([])

  useEffect(() => {
    let dead = false
    void desktop?.coordinator.roles().then((r) => { if (!dead) setRoles(r) }, () => { if (!dead) setRoles(DEFAULT_ROLES) })
    const loadAgy = (list: ProviderStatus[]) => {
      const agy = list.find((p) => p.id === 'antigravity')
      if (agy?.installed && agy.auth === 'signed-in') {
        void desktop?.providers.models('antigravity').then((m) => { if (!dead) setAgyModels(m) }, () => {})
      }
    }
    void desktop?.providers.list().then(loadAgy, () => {})
    const off = desktop?.providers.onChanged(loadAgy)
    return () => { dead = true; off?.() }
  }, [])
  if (!roles) return null

  const claudeOpts = mergeOptions('claude', [])
  const agyOpts = mergeOptions('antigravity', agyModels)
  const allOpts = [...claudeOpts, ...agyOpts]

  const change = async (id: RoleId, patch: Partial<RoleModel>) => {
    const next: RoleModel = { ...roles[id], ...patch }
    if (!fastOf(next.model) || next.provider === 'antigravity') next.fast = false
    if (next.provider === 'claude') delete next.provider
    setRoles({ ...roles, [id]: next })
    try {
      setRoles(await desktop!.coordinator.setRoles({ [id]: next }))
      setError(null)
    } catch (err) {
      setError(String((err as Error).message))
    }
  }

  return (
    <section className="prov-card prov-roles" aria-labelledby="prov-roles-head">
      <div className="prov-card-head" id="prov-roles-head">Models</div>
      <ul className="prov-list">
        {ROLE_IDS.map((id) => {
          const r = roles[id]
          const text = ROLE_TEXT[id]
          const canFast = fastOf(r.model) && (r.provider ?? inferModelProvider(r.model)) === 'claude'
          return (
            <li key={id} className="prov-role" data-role={id}>
              <div className="prov-account">
                <span className="prov-who">{text.name}</span>
                <span className="prov-status" title={text.what}>{text.what}</span>
              </div>
              <select aria-label={text.name + ' model'} value={r.model} onChange={(e) => {
                const value = e.target.value
                const provider = allOpts.find((o) => o.id === value)?.provider ?? inferModelProvider(value)
                void change(id, { model: value, provider })
              }}>
                <optgroup label="Claude">
                  {claudeOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </optgroup>
                <optgroup label="Antigravity">
                  {agyOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </optgroup>
                {!allOpts.some((o) => o.id === r.model) && <option value={r.model}>{r.model}</option>}
              </select>
              <select aria-label={text.name + ' effort'} value={r.effort ?? ''} onChange={(e) => void change(id, { effort: (e.target.value || null) as RoleModel['effort'] })}>
                <option value="">Default effort</option>
                {EFFORTS.map((e) => <option key={e} value={e}>{e[0].toUpperCase() + e.slice(1)}</option>)}
              </select>
              <button type="button" className="btn prov-fast" aria-pressed={r.fast} disabled={!canFast}
                title={canFast ? 'Fast mode: quicker answers, billed as extra usage' : 'This model has no fast mode'}
                onClick={() => void change(id, { fast: !r.fast })}>Fast</button>
            </li>
          )
        })}
      </ul>
      {error && <p className="prov-problem prov-roles-error" role="alert">{error}</p>}
    </section>
  )
}

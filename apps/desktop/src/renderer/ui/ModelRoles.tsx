import { useEffect, useState } from 'react'
import { EFFORTS, ROLE_IDS, ROLE_MODEL_OPTIONS, ROLE_TEXT, DEFAULT_ROLES, type ModelRoles as Roles, type RoleId, type RoleModel } from '../../shared/roles'

const desktop = window.fridayDesktop

const fastOf = (model: string) => ROLE_MODEL_OPTIONS.find((o) => o.id === model)?.fast ?? false

/**
 * Settings → Models: the model, effort and fast mode of each role. The coordinator answers and hands diagram work on, the
 * planner plans a diagram, the drawer draws it, and Fixes runs the layout fix rounds. A change saves at once.
 */
export function ModelRoles() {
  const [roles, setRoles] = useState<Roles | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let dead = false
    void desktop?.coordinator.roles().then((r) => { if (!dead) setRoles(r) }, () => { if (!dead) setRoles(DEFAULT_ROLES) })
    return () => { dead = true }
  }, [])
  if (!roles) return null

  const change = async (id: RoleId, patch: Partial<RoleModel>) => {
    const next = { ...roles[id], ...patch }
    if (!fastOf(next.model)) next.fast = false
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
          const canFast = fastOf(r.model)
          return (
            <li key={id} className="prov-role" data-role={id}>
              <div className="prov-account">
                <span className="prov-who">{text.name}</span>
                <span className="prov-status" title={text.what}>{text.what}</span>
              </div>
              <select aria-label={text.name + ' model'} value={r.model} onChange={(e) => void change(id, { model: e.target.value })}>
                {ROLE_MODEL_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                {!ROLE_MODEL_OPTIONS.some((o) => o.id === r.model) && <option value={r.model}>{r.model}</option>}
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

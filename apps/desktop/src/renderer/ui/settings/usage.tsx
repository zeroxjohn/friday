import { Icons } from '../icons'
import { Usage } from '../Usage'
import type { SettingsSection } from './section'

/** Settings → Usage: what is left of the Claude plan, the same view as the sidebar's Usage popover. */
export const section: SettingsSection = {
  id: 'usage',
  label: 'Usage',
  order: 30,
  icon: Icons.usage,
  Page: () => (
    <section className="prov-card" aria-labelledby="usage-head">
      <div className="prov-card-head" id="usage-head">Claude Code plan</div>
      <div className="usage-card"><Usage /></div>
    </section>
  ),
}

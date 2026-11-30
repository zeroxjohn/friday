import { Svg } from '../icons'
import { Providers } from '../Providers'
import { ModelRoles } from '../ModelRoles'
import type { SettingsSection } from './section'

/** Settings → General: the CLIs friday runs (Providers) and the model each role uses. */
export const section: SettingsSection = {
  id: 'general',
  label: 'General',
  order: 10,
  // Lucide settings-2
  icon: <Svg size={16}><path d="M14 17H5" /><path d="M19 7h-9" /><circle cx="17" cy="17" r="3" /><circle cx="7" cy="7" r="3" /></Svg>,
  Page: () => <><Providers /><ModelRoles /></>,
}

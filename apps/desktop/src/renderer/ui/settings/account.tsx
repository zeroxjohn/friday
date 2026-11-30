import { Svg } from '../icons'
import { Account } from '../Account'
import type { SettingsSection } from './section'

/** Settings → Account: the optional friday account, sync and the signed-in devices. */
export const section: SettingsSection = {
  id: 'account',
  label: 'Account',
  order: 20,
  // Lucide circle-user
  icon: <Svg size={16}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="10" r="3" /><path d="M7 19.5V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v.5" /></Svg>,
  Page: Account,
}

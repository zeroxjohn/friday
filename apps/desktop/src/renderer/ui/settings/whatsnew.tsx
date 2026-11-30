import { lazy, Suspense } from 'react'
import { Svg } from '../icons'
import type { SettingsSection } from './section'

// the changelog and its page load when the section opens
const WhatsNewPage = lazy(() => import('../whatsnew/WhatsNew').then((m) => ({ default: m.WhatsNewPage })))

/** Settings → What's new: every release from CHANGELOG.md, newest first. */
export const section: SettingsSection = {
  id: 'whats-new',
  label: 'What’s new',
  order: 80,
  // Lucide history
  icon: <Svg size={16}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l4 2" /></Svg>,
  Page: () => <Suspense><WhatsNewPage /></Suspense>,
}

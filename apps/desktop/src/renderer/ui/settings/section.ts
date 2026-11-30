import type { JSX } from 'react'

/**
 * One page of Settings. Each file in this folder exports one as `section`, and Settings lists them by `order`, so a new
 * section is one new file here.
 */
export interface SettingsSection {
  /** Stable id: data-section on the nav item and the page. */
  id: string
  /** The nav item and the breadcrumb: "General". */
  label: string
  /** Nav position, smallest first. */
  order: number
  /** A 16px stroke icon in the nav. */
  icon: JSX.Element
  /** The page. */
  Page(): JSX.Element | null
}

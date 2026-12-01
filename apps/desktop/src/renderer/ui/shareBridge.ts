import type { AuthUser, FridayDesktop } from '../../bridge/types'

/** The v28 share calls the page uses. The four of friday 0.20.0 (list, create, update, revoke) are no longer called. */
export type ShareApi = Pick<FridayDesktop['share'], 'people' | 'invite' | 'remove' | 'leave' | 'setJoinByLink' | 'resetBoardLink' | 'link' | 'makeLink' | 'stopLink'>

const desktop = window.fridayDesktop
const dev = /[?&](e2e|breakui)\b/.test(location.search)
type Fake = { share: ShareApi; me: AuthUser; presence: Record<string, string[]> }
/** The dev toggle's and the e2e's fake (dev/share.ts), read only with ?e2e or ?breakui in the URL. */
export const fakeShare = () => (dev ? ((window as { __fridayFakeShare?: Fake }).__fridayFakeShare ?? null) : null)

export const shareApi = (): ShareApi | null => fakeShare()?.share ?? (desktop?.features.includes('share') ? desktop.share : null)

import type { FridayDesktop, SyncConflict } from '../../bridge/types'
import type { BoardSync } from './sync'

/** What App gives the page's half of sync. */
export interface SyncPage {
  desktop: FridayDesktop
  sync: BoardSync
  say(msg: string, action?: { label: string; run: () => void }): void
  hush(): void
}

/**
 * The page's half of board sync (docs/sync.md section 3): the Restore toast when another device's version of shapes
 * on the open board won. Loaded after the first frame, so launch does not pay for it. Returns a stop.
 */
export function startSyncPage(p: SyncPage) {
  return p.desktop.sync.onConflict((c: SyncConflict) => {
    if (c.boardId !== p.sync.id) return
    p.say(`${c.count.toLocaleString()} shape${c.count === 1 ? ' was' : 's were'} changed on another device`, {
      label: 'Restore',
      run: () => {
        p.hush()
        void p.desktop.sync.restore(c.boardId, c.seq)
      },
    })
  })
}

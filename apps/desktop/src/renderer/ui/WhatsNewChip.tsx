import { lazy, Suspense, useCallback, useState } from 'react'
import { useUnread } from './whatsnew/seen'

// opened from the chip; launch does not need it or the changelog it carries
const WhatsNewPopover = lazy(() => import('./whatsnew/WhatsNew').then((m) => ({ default: m.WhatsNewPopover })))

/** The sidebar's version chip: this build's version, with a dot while its notes are unread. A press opens the notes above it. */
export function WhatsNewChip({ onAll }: { onAll(): void }) {
  const { version, unread } = useUnread()
  const [at, setAt] = useState<{ right: number; y: number } | null>(null)
  const close = useCallback(() => setAt(null), [])
  if (!version) return null
  return (
    <>
      <button type="button" className="wn-chip" aria-label="What’s new" aria-haspopup="dialog" aria-expanded={!!at} title="What’s new" data-unread={unread || undefined}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt((a) => (a ? null : { right: r.right, y: r.top - 8 })) }}>
        {version}{unread && <i className="wn-dot" aria-label="New" />}
      </button>
      {at && <Suspense><WhatsNewPopover right={at.right} y={at.y} onAll={onAll} onClose={close} /></Suspense>}
    </>
  )
}

import { useEffect, useRef, useState } from 'react'
import type { UpdateAvailable } from '../../bridge/types'

const desktop = window.fridayDesktop

/**
 * "friday X is available" with Download and Later (src/main/update.ts). Later hides it until friday restarts; a
 * newer version, or Check for Updates…, shows it again. A manual check also says "newest version" or that it failed.
 */
export function UpdateNotice({ say }: { say: (msg: string) => void }) {
  const [update, setUpdate] = useState<UpdateAvailable | null>(null)
  const later = useRef<string | null>(null)
  // keeps the text while the notice fades out
  const shown = useRef<UpdateAvailable | null>(null)
  if (update) shown.current = update

  useEffect(() => {
    if (!desktop?.app.onUpdate) return
    const offer = (u: UpdateAvailable) => { if (u.version !== later.current) setUpdate(u) }
    void desktop.app.update().then((u) => u && offer(u), () => {})
    return desktop.app.onUpdate(({ state, manual }) => {
      if (state.status === 'available') {
        if (manual) later.current = null
        offer(state)
      } else if (manual) say(state.status === 'current' ? `friday ${state.version} is the newest version` : 'Could not check for updates')
    })
  }, [say])

  const close = () => {
    later.current = shown.current?.version ?? null
    setUpdate(null)
  }
  return (
    <div className="update-notice" data-open={!!update || undefined} role="status" aria-live="polite" inert={!update || undefined}>
      <span>friday {shown.current?.version} is available</span>
      <button className="update-download" onClick={() => { window.open(shown.current?.url); close() }}>Download</button>
      <button onClick={close}>Later</button>
    </div>
  )
}

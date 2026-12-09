import { useEffect, useState } from 'react'
import type { ProviderId, ProviderStatus, UsageWindow } from '../../bridge/types'

// How a plan window is shown, in one place: Settings → General (the Providers meters), the Usage view (Usage.tsx)
// and the agent card all format a window through windowMeter, so the same reading gives the same number, level and hover.

/** A provider's status as friday last read it, and a fresh read when its usage is missing or older than five minutes. */
export function useProvider(id: ProviderId): ProviderStatus | null {
  const [status, setStatus] = useState<ProviderStatus | null>(null)
  useEffect(() => {
    const desktop = window.fridayDesktop
    if (!desktop) return
    let dead = false
    const take = (l: ProviderStatus[]) => { const c = l.find((s) => s.id === id); if (c && !dead) setStatus(c) }
    const off = desktop.providers.onChanged(take)
    void desktop.providers.list().then((l) => {
      take(l)
      const c = l.find((s) => s.id === id)
      if (c && c.auth === 'signed-in' && !c.usageChecking && (!c.usage || Date.now() - c.usage.checkedAt > 300_000)) void desktop.providers.check(id).catch(() => {})
    })
    return () => { dead = true; off() }
  }, [id])
  return status
}

export const useClaude = () => useProvider('claude')

/** "1h", "42m", "6d": the time to a reset, rounded down, never negative. */
export function untilReset(at: number | null, now = Date.now()) {
  if (at === null) return null
  const m = Math.max(0, Math.floor((at - now) / 60_000))
  return m < 60 ? m + 'm' : m < 24 * 60 ? Math.floor(m / 60) + 'h' : Math.floor(m / (24 * 60)) + 'd'
}

export const when = (at: number) => new Date(at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export interface WindowMeter {
  /** What is left of the window, 0 to 100, rounded. */
  left: number
  /** Low gets the warning hue, empty the danger hue. */
  level: 'low' | 'empty' | undefined
  /** The number as shown: "76%". */
  text: string
  /** The hover text: "5-hour window: 76% left, resets Sat, Nov 28, 5:04 PM". */
  title: string
}

/** What is left of a plan window: the percentage, its level, its text and its hover. */
export function windowMeter(label: string, w: UsageWindow): WindowMeter {
  const left = Math.round(Math.max(0, Math.min(100, 100 - w.usedPercent)))
  return {
    left,
    level: left <= 5 ? 'empty' : left <= 20 ? 'low' : undefined,
    text: left + '%',
    title: label + ': ' + left + '% left' + (w.resetsAt ? ', resets ' + when(w.resetsAt) : ''),
  }
}

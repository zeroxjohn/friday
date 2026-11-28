import type { UsageWindow } from '../../bridge/types'

// How a Claude plan window is shown, in one place: Settings → Providers (its meters) and the agent card (its Session
// and Weekly rows) both format a window through windowMeter, so the same reading gives the same number, level and hover.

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

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const month = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const monthYear = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' })
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** Compact age for a sidebar row, as in the Capy sidebar: now, 3m, 6h, 2d, 3w, then a date. */
export function relativeTime(t: number, now: number): string {
  const d = Math.max(0, now - t)
  if (d < MIN) return 'now'
  if (d < HOUR) return Math.floor(d / MIN) + 'm'
  if (d < DAY) return Math.floor(d / HOUR) + 'h'
  if (d < 7 * DAY) return Math.floor(d / DAY) + 'd'
  if (d < 5 * 7 * DAY) return Math.floor(d / (7 * DAY)) + 'w'
  return new Date(t).getFullYear() === new Date(now).getFullYear() ? month.format(t) : monthYear.format(t)
}

export const fullTime = (t: number) => full.format(t)

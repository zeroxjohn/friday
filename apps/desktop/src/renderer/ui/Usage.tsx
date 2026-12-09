import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ProviderStatus, ProviderUsage, UsageGroup } from '../../bridge/types'
import { untilReset, useClaude, useProvider, windowMeter, type WindowMeter } from './planUsage'
import '../styles/settings.css'

export interface PlanRow {
  id: 'session' | 'weekly'
  /** "Session", "Weekly". */
  label: string
  meter: WindowMeter
  /** "Resets in 2h", "Resets in 3d", or null when the CLI gave no reset time. */
  resets: string | null
}

/** The plan's two windows as rows: the 5-hour session, then the week. A window the CLI did not report is left out. */
export function planRows(usage: ProviderUsage | UsageGroup | null, now = Date.now()): PlanRow[] {
  const rows: PlanRow[] = []
  for (const [id, label, name, w] of [['session', 'Session', '5-hour window', usage?.fiveHour], ['weekly', 'Weekly', '7-day window', usage?.sevenDay]] as const) {
    if (!w) continue
    const r = untilReset(w.resetsAt, now)
    rows.push({ id, label, meter: windowMeter(name, w), resets: r === null ? null : 'Resets in ' + r })
  }
  return rows
}

/**
 * What is left of each plan: the 5-hour session and the week, each with its number, a bar and when it resets.
 * The one usage view: the sidebar's Usage popover and Settings → Usage both show it. Antigravity joins Claude Code
 * once it is signed in, with one block for each pool of models it meters on its own.
 */
export function Usage() {
  const claude = useClaude()
  const antigravity = useProvider('antigravity')
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  if (antigravity?.auth !== 'signed-in' || !antigravity.installed) return <Plan status={claude} now={now} />
  return (
    <>
      <h3 className="usage-head">Claude Code</h3>
      <Plan status={claude} now={now} />
      <h3 className="usage-head">Antigravity</h3>
      <Plan status={antigravity} now={now} />
    </>
  )
}

/** One provider's windows, or a sentence on why there are none. */
function Plan({ status, now }: { status: ProviderStatus | null; now: number }) {
  if (!status) return <p className="usage-note">Reading usage…</p>
  if (!status.installed || status.auth !== 'signed-in') return <p className="usage-note">Sign in to {status.name} in Settings → General to see your plan usage.</p>
  const { usage } = status
  const pools = (usage?.groups ?? [usage]).map((g) => ({ name: g && 'name' in g ? g.name : null, rows: planRows(g, now) })).filter((g) => g.rows.length > 0)
  if (pools.length === 0) {
    const why = usage?.error ? 'Usage unavailable: ' + usage.error : status.usageChecking ? 'Reading usage…' : status.name + ' reported no plan usage.'
    return <p className="usage-note">{why}</p>
  }
  return pools.map((pool) => (
    <section key={pool.name} aria-label={pool.name ?? undefined}>
      {pool.name && <h4 className="usage-pool">{pool.name}</h4>}
      <ul className="usage" aria-busy={status.usageChecking || undefined}>
        {pool.rows.map((u) => (
          <li key={u.id} className="usage-row" data-level={u.meter.level} title={u.meter.title}>
            <span className="usage-label">{u.label}</span>
            <span className="usage-num">{u.meter.text} left</span>
            <span className="usage-bar" role="meter" aria-label={u.meter.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={u.meter.left}>
              <i style={{ width: u.meter.left + '%' }} />
            </span>
            {u.resets && <span className="usage-reset">{u.resets}</span>}
          </li>
        ))}
      </ul>
    </section>
  ))
}

/** The sidebar's Usage button opens this above itself. Not a modal: Escape and a press outside close it. */
export function UsagePopover({ x, y, onClose }: { x: number; y: number; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState(x)
  useLayoutEffect(() => {
    setLeft(Math.max(8, Math.min(x, innerWidth - ref.current!.offsetWidth - 8)))
    ref.current!.focus()
  }, [x])
  useEffect(() => {
    const down = (e: Event) => { if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.usage-btn')) onClose() }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [onClose])
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
  }
  return createPortal(
    <div ref={ref} className="usage-pop" role="dialog" aria-labelledby="usage-pop-title" tabIndex={-1} style={{ left, bottom: innerHeight - y }} onKeyDown={onKey}>
      <h2 id="usage-pop-title" className="usage-pop-title">Usage</h2>
      <Usage />
    </div>,
    document.body,
  )
}

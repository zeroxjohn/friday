import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProviderUsage } from '../../bridge/types'
import { Icons } from '../ui/icons'
import { isFolded, placeHover, shortDuration, STATUS_WORDS, threadGroups, rowTitle, usageRows, type AgentRow } from './card'
import { formatDuration, type ChatState } from './chat'
import { readSpring, springTo, type SpringState } from './spring'
import { useNow } from './useAgentChat'

const desktop = window.fridayDesktop
/** The hostname, read once per page, without the ".local" macOS adds to it (t3 shows "jxhn-station"). */
let host: Promise<string | null> | null = null
const hostname = () => (host ??= desktop?.app.info().then((i) => i.hostname?.replace(/\.local$/i, '') || null, () => null) ?? Promise.resolve(null))

/** The Claude plan usage: what friday last read, and a fresh read when that is missing or older than five minutes. */
function usePlanUsage(): ProviderUsage | null {
  const [usage, setUsage] = useState<ProviderUsage | null>(null)
  useEffect(() => {
    if (!desktop) return
    let dead = false
    const take = (l: { id: string; usage: ProviderUsage | null }[]) => { const c = l.find((s) => s.id === 'claude'); if (c && !dead) setUsage(c.usage) }
    const off = desktop.providers.onChanged(take)
    void desktop.providers.list().then((l) => {
      take(l)
      const c = l.find((s) => s.id === 'claude')
      if (c && c.auth === 'signed-in' && !c.usageChecking && (!c.usage || Date.now() - c.usage.checkedAt > 300_000)) void desktop.providers.check('claude').catch(() => {})
    })
    return () => { dead = true; off() }
  }, [])
  return usage
}

/** Each thread's fold the person chose (its first turn's run id → folded), kept across launches. */
const FOLDS_KEY = 'friday.agentCard.folds'
const readFolds = (): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '{}') ?? {} } catch { return {} } }

const HOVER_IN = 200
const HOVER_OUT = 120

/**
 * The agent card (⌘J): a floating card under the toggle at the top right, in the answer cards' style (design C). It shows
 * the machine and the board's project on one muted line, the Claude usage at the answer headline's size, and the board's
 * threads, newest first: a thread is the first ask on an answer card, with its replies indented under it. A thread with
 * replies folds and unfolds on its chevron (or ← and → on its row); a big or old one starts folded, with its reply count.
 * The card grows to 70% of the window and only the threads list scrolls. A row's Stop (a running turn), Hide/Show card
 * and Delete (with a confirm, for good: friday.db forgets it) come up on hover; its
 * hover card has the full title, the model, the status, the time and the last output. It is mounted while open: it scales and fades in from the toggle's corner on a spring, and out the same way,
 * then onClosed unmounts it.
 */
export function AgentCard({ state, open, project, onClosed, onStop, onRow, onHideCard, onShowCard, onDeleteCard }: {
  state: ChatState
  open: boolean
  /** The board's project name; null for a board without a project. */
  project: string | null
  onClosed: () => void
  onStop: () => void
  /** A row was clicked: show that turn's answer card, bringing back a hidden one. A reply (details) also opens its Details. */
  onRow?: (runId: string, details: boolean) => void
  /** A row's Hide card: hide its turn's answer card from the board (×). */
  onHideCard?: (cardId: string) => void
  /** A hidden row's Show card: bring its turn's answer card back where it was. */
  onShowCard?: (cardId: string) => void
  /** A thread's Delete, once confirmed: delete its answer card and every turn on it for good. */
  onDeleteCard?: (cardId: string) => Promise<boolean>
}) {
  const [picked, setPicked] = useState<string | null>(null)
  const ref = useRef<HTMLElement>(null)
  const shown = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  useLayoutEffect(() => {
    const apply = (x: number) => {
      const el = ref.current
      if (!el) return
      const t = Math.max(0, Math.min(1, x))
      el.style.opacity = t.toFixed(3)
      el.style.transform = t >= 1 ? '' : 'scale(' + (0.96 + 0.04 * t).toFixed(4) + ')'
    }
    apply(shown.current.x)
    springTo(shown.current, open ? 1 : 0, apply, { pair: readSpring('--fd-spring-fade', [420, 32]), eps: 0.002, onRest: open ? undefined : onClosed })
  }, [open])
  useEffect(() => () => cancelAnimationFrame(shown.current.raf), [])

  const [machine, setMachine] = useState<string | null>(null)
  useEffect(() => { void hostname().then(setMachine) }, [])
  const usage = usageRows(usePlanUsage(), state)
  const live = (state.snapshot?.runs ?? []).some((r) => r.status === 'running' || r.status === 'queued')
  const now = useNow(live)
  const threads = threadGroups(state, now)
  const runs = state.snapshot?.runs ?? []
  const cardOf = (id: string) => runs.find((x) => x.id === id)?.cardId ?? null

  // ---------- the hover card: after a short delay on a row, kept while the pointer moves onto it ----------
  const [hover, setHover] = useState<{ id: string; rect: DOMRect } | null>(null)
  const timer = useRef(0)
  const later = (ms: number, f: () => void) => { clearTimeout(timer.current); timer.current = window.setTimeout(f, ms) }
  useEffect(() => () => clearTimeout(timer.current), [])
  const hovered = hover && threads.flatMap((t) => [t.main, ...t.replies]).find((r) => r.id === hover.id)
  const pick = (r: AgentRow, details: boolean) => { setPicked(r.id); onRow?.(r.id, details) }

  // ---------- folding: the person's choice per thread wins over the default (isFolded) ----------
  const [folds, setFolds] = useState(readFolds)
  const fold = (id: string, folded: boolean) => setFolds((f) => {
    const next = { ...f, [id]: folded }
    localStorage.setItem(FOLDS_KEY, JSON.stringify(next))
    return next
  })
  const outline = threads.some((t) => t.replies.length > 0)

  // ---------- delete: the row asks first; Cancel (or Esc) keeps it ----------
  const [confirming, setConfirming] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const remove = async (id: string, card: string) => {
    const at = threads.findIndex((t) => t.main.id === id)
    const next = threads[at + 1]?.main.id ?? threads[at - 1]?.main.id
    setConfirming(null)
    if (!(await onDeleteCard?.(card))) return
    if (hover?.id === id) setHover(null)
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('.ac-agent[data-id="' + next + '"]')?.focus())
  }

  const row = (r: AgentRow, details: boolean, replies = 0, folded = false) => {
    const card = cardOf(r.id), toggle = r.hidden ? onShowCard : onHideCard
    if (confirming === r.id && card) return (
      <div className="ac-agent ac-confirm" role="group" aria-label="Delete this thread?" data-id={r.id}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setConfirming(null) } }}>
        <span className="ac-confirm-text">{replies ? 'Delete it and ' + replies + (replies === 1 ? ' reply?' : ' replies?') : 'Delete this thread?'}</span>
        <button type="button" className="btn ac-confirm-btn" data-quiet="" autoFocus onClick={() => setConfirming(null)}>Cancel</button>
        <button type="button" className="btn ac-confirm-btn ac-delete-confirm" data-quiet="" data-danger="" onClick={() => void remove(r.id, card)}>Delete</button>
      </div>
    )
    return (
      <div className="ac-agent" data-id={r.id} data-kind={r.kind} data-reply={details || undefined} data-status={r.status} data-hover={hover?.id === r.id || undefined} data-sel={picked === r.id || undefined} data-hidden={r.hidden || undefined}
        tabIndex={onRow ? 0 : undefined} onClick={onRow && (() => pick(r, details))}
        aria-expanded={replies ? !folded : undefined}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          if (e.key === 'Enter' && onRow) pick(r, details)
          else if (replies && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && folded === (e.key === 'ArrowRight')) { e.preventDefault(); fold(r.id, !folded) }
        }}
        onPointerEnter={(e) => { const el = e.currentTarget; later(hover ? 0 : HOVER_IN, () => setHover({ id: r.id, rect: el.getBoundingClientRect() })) }}
        onPointerLeave={() => later(HOVER_OUT, () => setHover(null))}>
        {!details && outline && (replies
          ? <button type="button" className="ac-fold" aria-expanded={!folded} aria-label={(folded ? 'Show ' : 'Hide ') + replies + (replies === 1 ? ' reply' : ' replies')}
              title={folded ? 'Show replies' : 'Hide replies'} onClick={(e) => { e.stopPropagation(); fold(r.id, !folded) }}>{Icons.chevronRight}</button>
          : <i className="ac-fold" aria-hidden="true" />)}
        <i className="ac-dot" aria-hidden="true" />
        <span className="ac-agent-title">{rowTitle(r)}</span>
        {folded && <span className="ac-replies-n" aria-hidden="true">{replies}</span>}
        {r.hidden && !details && <span className="ac-agent-hidden" title="Hidden from the board. Click to show it.">{Icons.eyeOff}</span>}
        {r.ms !== null && <span className="ac-agent-time">{shortDuration(r.ms)}</span>}
        <span className="ac-tools">
          {r.status === 'working'
            ? <button type="button" className="ac-tool ac-stop" aria-label="Stop this turn" title="Stop this turn" onClick={(e) => { e.stopPropagation(); onStop() }}>{Icons.stop}</button>
            : null}
          {card && toggle && !details && (
            <button type="button" className="ac-tool ac-hide" aria-label={r.hidden ? 'Show card' : 'Hide card'} title={r.hidden ? 'Show card' : 'Hide card'}
              onClick={(e) => { e.stopPropagation(); toggle(card) }}>{r.hidden ? Icons.eye : Icons.eyeOff}</button>
          )}
          {card && onDeleteCard && !details && r.status !== 'working' && (
            <button type="button" className="ac-tool ac-delete" aria-label="Delete thread" title="Delete thread"
              onClick={(e) => { e.stopPropagation(); setConfirming(r.id) }}>{Icons.trash}</button>
          )}
        </span>
        <span className="ac-sr">{STATUS_WORDS[r.status]}{r.hidden ? ', card hidden' : ''}{folded ? ', ' + replies + (replies === 1 ? ' reply' : ' replies') + ' folded' : ''}</span>
      </div>
    )
  }

  return (
    <aside ref={ref} className="panel agent-card" aria-label="Threads" inert={!open || undefined}>
      <p className="ac-where">
        <span className="ac-machine">{machine ?? 'This Mac'}</span><i className="ac-sep" aria-hidden="true" />
        <span className="ac-project" data-muted={!project || undefined}>{project ?? 'No project'}</span>
      </p>
      {usage.length > 0 && (
        <section className="ac-usage-sec" aria-label="Usage">
          {usage.map((u) => (
            <div key={u.id} className="ac-usage" data-level={u.percent >= 95 ? 'full' : u.percent >= 80 ? 'high' : undefined}>
              <div className="ac-usage-top"><span className="ac-usage-label">{u.label}</span><span className="ac-usage-num">{u.detail ?? u.percent + '%'}</span></div>
              <span className="ac-bar" role="meter" aria-label={u.label + ' used'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={u.percent}>
                <i style={{ width: u.percent + '%' }} />
              </span>
            </div>
          ))}
        </section>
      )}
      <section className="ac-agents-sec" aria-label="Threads">
        <h3 className="ac-head"><span className="ac-head-label">Threads</span>{threads.length > 0 && <span className="ac-count">{threads.length}</span>}</h3>
        {threads.length === 0
          ? <p className="ac-empty">None yet. Ask with <kbd>⌘E</kbd>; every ask on this board and its replies show here.</p>
          : (
            <ul ref={listRef} className="ac-agents" data-outline={outline || undefined}>
              {threads.map((t) => {
                const folded = isFolded(t, now, folds)
                return (
                  <li key={t.main.id} className="ac-thread" data-hidden={t.main.hidden || undefined} data-folded={folded || undefined}>
                    {row(t.main, false, t.replies.length, folded)}
                    {t.replies.length > 0 && (
                      <div className="ac-replies-fold" inert={folded || undefined}>
                        <ul className="ac-replies" aria-label="Replies">
                          {t.replies.map((r) => <li key={r.id}>{row(r, true)}</li>)}
                        </ul>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
      </section>
      {hovered && hover && createPortal(
        <HoverCard row={hovered} anchor={hover.rect} onStop={onStop}
          onEnter={() => clearTimeout(timer.current)} onLeave={() => later(HOVER_OUT, () => setHover(null))} />,
        document.body,
      )}
    </aside>
  )
}

/** t3's agent hover card: the full title, the model, the status in its colour with the time, and the last output. */
function HoverCard({ row, anchor, onStop, onEnter, onLeave }: { row: AgentRow; anchor: DOMRect; onStop: () => void; onEnter: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const p = placeHover({ x: anchor.left, y: anchor.top, w: anchor.width, h: anchor.height }, { w: el.offsetWidth, h: el.offsetHeight }, { w: innerWidth, h: innerHeight })
    el.style.left = p.x + 'px'
    el.style.top = p.y + 'px'
  })
  return (
    <div ref={ref} className="ac-hover" role="tooltip" data-status={row.status} onPointerEnter={onEnter} onPointerLeave={onLeave}>
      <p className="ac-hover-title">{rowTitle(row)}</p>
      {row.model && <p className="ac-hover-line"><span className="ac-hover-icon">{Icons.agent}</span><span className="ac-hover-text">{row.model}</span></p>}
      <p className="ac-hover-line ac-hover-status">
        <span className="ac-hover-icon">{row.status === 'completed' ? Icons.check : row.status === 'working' ? <i className="ac-spin" /> : Icons.alert}</span>
        <span className="ac-hover-text">{STATUS_WORDS[row.status]}</span>
        {row.ms !== null && <span className="ac-hover-time">{formatDuration(row.ms)}</span>}
      </p>
      {row.preview && <p className="ac-hover-line ac-hover-preview"><span className="ac-hover-icon" aria-hidden="true">›_</span><span className="ac-hover-text">{row.preview}</span></p>}
      {row.status === 'working' && (
        <button type="button" className="ac-hover-stop" onClick={onStop}>{Icons.stop}Stop this turn</button>
      )}
    </div>
  )
}

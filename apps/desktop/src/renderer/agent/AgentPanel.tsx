import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatRun, ChatToolCall } from '../../bridge/types'
import { Icons } from '../ui/icons'
import { compactNumber, formatDuration, isLive, liveTurn, logOf, runDuration, toolTitle, type ChatState } from './chat'
import { AgentSteps, WaveText } from './AgentSteps'
import { readSpring, springTo, type SpringState } from './spring'
import { turnLine, turnsOf, type Turn } from './steps'
import { useNow } from './useAgentChat'

export type PanelView = { mode: 'overview' } | { mode: 'log'; runId: string }
const viewKey = (v: PanelView) => (v.mode === 'log' ? 'log:' + v.runId : v.mode)

/** The panel's width: App keeps the ask popover and the minimap clear of it. */
export const PANEL_W = 400
export const panelInset = () => Math.min(PANEL_W, window.innerWidth - 32)

interface Props {
  state: ChatState
  open: boolean
  /** The last open or close came from a click (a spring), not from the keyboard (instant), as the boards sidebar does. */
  animate: boolean
  /** Closed, the right edge shows the panel floating over the canvas (App's usePeek), as the boards sidebar's peek. */
  peek: 'open' | 'closing' | null
  onPeekStay: () => void
  onPeekLeave: () => void
  view: PanelView
  onView: (v: PanelView) => void
  onStop: () => void
}

/** The panel's toggle at the top right (App renders it): the panel closes into it and opens out of it. */
const toggleButton = () => document.querySelector<HTMLElement>('.ap-toggles .fd-mt-tool')

/**
 * The agent panel, full height on the right, over the canvas. It shows the session in one line and the board's agent
 * activity: every coordinator turn, newest first, as a row that opens its steps (Kokonut's agent steps, in words) and
 * its answer; a subagent's step opens its log, and the step's title travels to the top bar on a spring while the log
 * fades in. Closing morphs it into its toggle button, opening grows it back out of it. The canvas outside stays usable.
 */
export function AgentPanel(p: Props) {
  const { state, view } = p
  const panelRef = useRef<HTMLElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  // ---------- open and close: the panel morphs into its toggle button and back ----------
  // x is 0 open and 1 closed. The panel's clip-path is an inset that closes in on the button's box, its corners rounding
  // to the button's; the content fades out in the first half and shrinks a little toward the button. A spring on the
  // click, instant from the keyboard and with reduced motion; a second toggle reverses it from where it is.
  const shape = useRef<SpringState>({ x: p.open ? 0 : 1, v: 0, raf: 0 })
  const target = useRef({ t: 0, r: 0, b: 0, l: 0, radius: 0 })
  const measure = () => {
    const el = panelRef.current, btn = toggleButton()
    if (!el || !btn) return
    const a = el.getBoundingClientRect(), b = btn.getBoundingClientRect()
    target.current = { t: b.top - a.top, r: a.right - b.right, b: a.bottom - b.bottom, l: b.left - a.left, radius: parseFloat(getComputedStyle(btn).borderTopLeftRadius) || 0 }
  }
  const applyShape = (x: number) => {
    const el = panelRef.current, inner = innerRef.current
    if (!el || !inner) return
    el.closest<HTMLElement>('.app')?.style.setProperty('--ap-inset', Math.max(0, (1 - x) * el.offsetWidth).toFixed(2) + 'px')
    if (x <= 0) {
      el.style.clipPath = el.style.opacity = inner.style.opacity = inner.style.transform = ''
    } else {
      const g = target.current, px = (n: number) => (n * x).toFixed(2) + 'px'
      el.style.clipPath = 'inset(' + px(g.t) + ' ' + px(g.r) + ' ' + px(g.b) + ' ' + px(g.l) + ' round ' + px(g.radius) + ')'
      // the last fifth fades the shrunken panel out over the button, so it lands without a blink
      el.style.opacity = x > 0.8 ? String(Math.max(0, (1 - x) / 0.2)) : ''
      inner.style.opacity = String(Math.max(0, 1 - x * 2))
      inner.style.transform = 'scale(' + (1 - 0.06 * x).toFixed(4) + ')'
    }
    if (x >= 1) el.dataset.hidden = ''
    else delete el.dataset.hidden
  }
  const first = useRef(true)
  useLayoutEffect(() => {
    measure()
    springTo(shape.current, p.open ? 0 : 1, applyShape, { pair: readSpring('--fd-spring-soft', [260, 24]), animate: !first.current && p.animate, eps: 0.002 })
    first.current = false
  }, [p.open])
  useLayoutEffect(() => {
    // a closed panel keeps hugging the button when the window resizes; an open one needs nothing
    const onResize = () => { if (shape.current.x > 0) { measure(); applyShape(shape.current.x) } }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); cancelAnimationFrame(shape.current.raf) }
  }, [])

  // ---------- the morph between the overview and a log ----------
  const from = useRef<Map<string, DOMRect> | null>(null)
  const morph = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  const go = (v: PanelView) => {
    const m = new Map<string, DOMRect>()
    bodyRef.current?.querySelectorAll<HTMLElement>('[data-morph]').forEach((el) => m.set(el.dataset.morph!, el.getBoundingClientRect()))
    from.current = m
    p.onView(v)
  }
  useLayoutEffect(() => {
    const before = from.current
    from.current = null
    const body = bodyRef.current
    if (!before || !body) return
    const shared: { el: HTMLElement; dx: number; dy: number }[] = []
    body.querySelectorAll<HTMLElement>('[data-morph]').forEach((el) => {
      const r0 = before.get(el.dataset.morph!)
      if (!r0) return
      const r1 = el.getBoundingClientRect()
      shared.push({ el, dx: r0.left - r1.left, dy: r0.top - r1.top })
    })
    const fresh = [...body.querySelectorAll<HTMLElement>('[data-enter]')]
    const apply = (x: number) => {
      for (const s of shared) s.el.style.transform = x <= 0.001 ? '' : 'translate(' + (s.dx * x).toFixed(2) + 'px,' + (s.dy * x).toFixed(2) + 'px)'
      for (const el of fresh) {
        el.style.opacity = x <= 0.001 ? '' : String(1 - Math.min(1, x))
        el.style.transform = x <= 0.001 ? '' : 'translateY(' + (8 * x).toFixed(2) + 'px)'
      }
    }
    morph.current.x = 1
    morph.current.v = 0
    apply(1)
    springTo(morph.current, 0, apply, { pair: readSpring('--fd-spring-soft', [260, 24]), eps: 0.002 })
    return () => cancelAnimationFrame(morph.current.raf)
  }, [viewKey(view)])

  const snap = state.snapshot
  const turns = turnsOf(state)
  const turn = liveTurn(state)
  const now = useNow(!!turn || (snap?.runs ?? []).some(isLive))
  const running = !!turn || snap?.session?.status === 'running' || snap?.session?.status === 'starting'
  const logRun = view.mode === 'log' ? snap?.runs.find((r) => r.id === view.runId) ?? null : null

  // which turns are open: the newest one unless the person closed it, the others only when opened
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [sectionOpen, setSectionOpen] = useState(true)
  const newest = turns[0]?.run.id ?? null
  const isOpen = (id: string) => opened[id] ?? id === newest
  useEffect(() => { setOpened({}); setSectionOpen(true) }, [state.boardId])

  return (
    <aside ref={panelRef} className="agent-panel" aria-label="Agent panel" data-view={view.mode} data-peek={p.peek ?? undefined}
      inert={(!p.open && !p.peek) || undefined}
      onPointerEnter={p.peek ? p.onPeekStay : undefined} onPointerLeave={p.peek ? p.onPeekLeave : undefined}>
      <div ref={innerRef} className="ap-inner">
        <SessionHeader state={state} running={running} onStop={p.onStop} />
        <div ref={bodyRef} className="ap-body">
          {view.mode === 'overview' && (
            <Activity turns={turns} now={now} open={sectionOpen} onOpenSection={() => setSectionOpen((o) => !o)}
              isOpen={isOpen} onToggle={(id) => setOpened((o) => ({ ...o, [id]: !isOpen(id) }))} onLog={(runId) => go({ mode: 'log', runId })} />
          )}
          {view.mode === 'log' && (
            <>
              <div className="ap-bar">
                <button type="button" className="sb-icon ap-back" aria-label="Back to activity" onClick={() => go({ mode: 'overview' })}>{Icons.chevronLeft}</button>
                <span className="ap-agent-id" data-morph={'agent:' + view.runId}>
                  <span className="ap-agent-icon">{Icons.agent}</span>
                  <span className="ap-agent-title" title={logRun?.title}>{logRun?.title.trim() || 'Subagent'}</span>
                </span>
                {logRun && <RunStatus run={logRun} now={now} />}
              </div>
              <Log state={state} runId={view.runId} />
            </>
          )}
        </div>
      </div>
    </aside>
  )
}

/** One quiet line: the state, then the model, the tokens and the cost; Stop while a turn runs. */
function SessionHeader({ state, running, onStop }: { state: ChatState; running: boolean; onStop: () => void }) {
  const snap = state.snapshot
  const session = snap?.session ?? null
  const model = session?.model ?? [...(snap?.runs ?? [])].reverse().find((r) => r.model)?.model ?? null
  const u = snap?.usage
  const facts = [
    model ?? 'Claude',
    u ? compactNumber(u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens) + ' tokens' : null,
    u?.costUsd != null ? (u.costUsd < 0.01 ? '<$0.01' : '$' + (u.costUsd < 10 ? u.costUsd.toFixed(2) : Math.round(u.costUsd).toLocaleString('en-US'))) : null,
  ].filter(Boolean).join(' · ')
  const status = session?.status === 'awaiting-approval' ? 'waiting' : running ? 'running' : session?.status === 'error' ? 'error' : 'idle'
  const words = { running: 'Working', waiting: 'Needs you', error: 'Error', idle: session ? 'Ready' : 'New' }[status]
  return (
    <header className="ap-head">
      <span className="ap-state" data-state={status}>{status === 'running' ? <Spinner /> : <span className="ap-state-dot" />}{words}</span>
      <p className="ap-sub" title={facts}>{facts}</p>
      {running && <button type="button" className="sb-icon ap-stop" aria-label="Stop the turn" title="Stop" onClick={onStop}>{Icons.stop}</button>}
    </header>
  )
}

const Spinner = () => <span className="ap-spin" aria-hidden="true" />

/** running: a spinner and the live time; then Done and its time, Failed, or Stopped. */
function RunStatus({ run, now }: { run: ChatRun; now: number }) {
  const ms = runDuration(run, now)
  const time = ms === null ? '' : formatDuration(ms)
  if (run.status === 'queued') return <span className="ap-run" data-status="queued">Queued</span>
  if (run.status === 'running') return <span className="ap-run" data-status="running"><Spinner />{time}</span>
  if (run.status === 'failed') return <span className="ap-run" data-status="failed" title={run.error ?? undefined}>Failed{time && ' · ' + time}</span>
  if (run.status === 'interrupted') return <span className="ap-run" data-status="interrupted">Stopped{time && ' · ' + time}</span>
  return <span className="ap-run" data-status="completed">{Icons.check}Done{time && ' · ' + time}</span>
}

/** Every turn on the board, newest first. A row opens its steps and its answer. */
function Activity(p: { turns: Turn[]; now: number; open: boolean; onOpenSection: () => void; isOpen: (id: string) => boolean; onToggle: (id: string) => void; onLog: (runId: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  // a new turn lands at the top: bring it into view
  const newest = p.turns[0]?.run.id
  useEffect(() => { if (newest) ref.current?.scrollTo({ top: 0 }) }, [newest])
  return (
    <div ref={ref} className="ap-overview">
      <section className="ap-sec ap-activity">
        <button type="button" className="ap-sec-head ap-sec-toggle" aria-expanded={p.open} onClick={p.onOpenSection} data-enter="">
          <span className="mono-label">Activity</span>
          {p.turns.length > 0 && <span className="ap-count">{p.turns.length}</span>}
          <span className="ap-chev">{Icons.chevronDown}</span>
        </button>
        {p.open && (p.turns.length === 0
          ? <p className="ap-empty-line" data-enter="">Nothing yet. Ask with <kbd>⌘K</kbd>: each turn shows here with its steps and its answer.</p>
          : <ol className="ap-turns" data-enter="">{p.turns.map((t) => <TurnRow key={t.run.id} t={t} now={p.now} open={p.isOpen(t.run.id)} onToggle={() => p.onToggle(t.run.id)} onLog={p.onLog} />)}</ol>)}
      </section>
    </div>
  )
}

function TurnRow({ t, now, open, onToggle, onLog }: { t: Turn; now: number; open: boolean; onToggle: () => void; onLog: (runId: string) => void }) {
  const line = turnLine(t, now)
  const ms = runDuration(t.run, now)
  const a = t.answer
  return (
    <li className="ap-turn" data-status={t.run.status} data-open={open || undefined}>
      <button type="button" className="ap-turn-head" aria-expanded={open} onClick={onToggle}>
        <span className="ap-turn-q" title={t.run.title}>{t.run.title.trim() || 'Turn'}</span>
        <output className="ap-turn-line" data-tone={line.tone}>
          <span className="ap-turn-line-text">{line.live ? <><span className="as-sr">{line.text}</span><span aria-hidden="true"><WaveText text={line.text} /></span></> : line.text}</span>
          {line.live && ms !== null && <span className="ap-turn-time">{formatDuration(ms)}</span>}
        </output>
        <span className="ap-chev">{Icons.chevronDown}</span>
      </button>
      <div className="ap-turn-body" inert={!open || undefined}>
        <div className="ap-turn-clip">
          {t.steps.length > 0 && <AgentSteps steps={t.steps} onOpen={onLog} />}
          {t.error && <p className="ap-msg ap-text" data-role="system">{Icons.alert}<span>{t.error.text}</span></p>}
          {a && <p className="ap-answer ap-text" data-streaming={a.streaming || undefined}>{a.text}{a.streaming && <span className="ap-caret" />}</p>}
        </div>
      </div>
    </li>
  )
}

function ToolRow({ t }: { t: ChatToolCall }) {
  const icon: ReactNode = t.status === 'running' ? <Spinner /> : t.status === 'completed' ? Icons.check : Icons.alert
  return (
    <div className="ap-tool" data-status={t.status}>
      <span className="ap-tool-icon">{icon}</span>
      <span className="ap-tool-title">{toolTitle(t)}</span>
      {t.summary && <span className="ap-tool-sum" title={t.summary}>{t.summary}</span>}
    </div>
  )
}

/** A subagent's log: its own messages and tool calls, in time order. */
function Log({ state, runId }: { state: ChatState; runId: string }) {
  const items = logOf(state, runId)
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const last = items.at(-1)
  const tail = items.length + ':' + (last?.kind === 'message' ? last.message.text.length : '')
  useLayoutEffect(() => {
    const el = ref.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [tail])
  const run = state.snapshot?.runs.find((r) => r.id === runId)
  return (
    <div ref={ref} className="ap-log" data-enter="" role="log" aria-live="polite"
      onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
      {items.length === 0 && <p className="ap-empty-line">{run && isLive(run) ? 'Starting…' : 'This subagent wrote nothing.'}</p>}
      {items.map((i) => {
        if (i.kind === 'tool') return <ToolRow key={i.tool.id} t={i.tool} />
        if (i.kind !== 'message') return null
        const m = i.message
        if (m.role === 'system') return <p key={m.id} className="ap-msg ap-text" data-role="system">{Icons.alert}<span>{m.text}</span></p>
        return <p key={m.id} className="ap-msg ap-text" data-role="assistant" data-streaming={m.streaming || undefined}>{m.text}{m.streaming && <span className="ap-caret" />}</p>
      })}
    </div>
  )
}

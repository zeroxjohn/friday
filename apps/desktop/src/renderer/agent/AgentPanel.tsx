import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatLink, ChatMessage, ChatRun, ChatToolCall } from '../../bridge/types'
import type { Editor } from '../canvas/editor'
import { Icons } from '../ui/icons'
import { compactNumber, formatDuration, isLive, liveTurn, logOf, runDuration, subagents, toolTitle, type ChatState, type LogItem } from './chat'
import { chipLabel } from './ask'
import { Chips, chipsFor, Composer, type Chip } from './Composer'
import { readSpring, springTo, type SpringState } from './spring'
import { useNow } from './useAgentChat'

export type PanelView = { mode: 'overview' } | { mode: 'chat' } | { mode: 'log'; runId: string }
const viewKey = (v: PanelView) => (v.mode === 'log' ? 'log:' + v.runId : v.mode)

/** The panel's width and its gap to the window edge: App keeps the popover and the minimap clear of it. */
export const PANEL_W = 400
export const PANEL_GAP = 8
export const panelInset = () => Math.min(PANEL_W, window.innerWidth - 32) + PANEL_GAP * 2

const SUBAGENTS_SHOWN = 5

interface Props {
  editor: Editor
  state: ChatState
  error: string | null
  boardTitle: string
  open: boolean
  /** The last open or close came from a click (a spring), not from the keyboard (instant), as the boards sidebar does. */
  animate: boolean
  view: PanelView
  onView: (v: PanelView) => void
  selection: string[]
  onSend: (text: string, ids: string[]) => Promise<boolean>
  onStop: () => void
}

/**
 * The agent panel: floats over the canvas on the right. Overview (the session, the code slots to come, the
 * subagents, the latest exchange) morphs into the chat or into one subagent's log: the row or the title that was
 * clicked travels to the top bar on a spring while the rest fades in. The canvas outside its box stays usable.
 */
export function AgentPanel(p: Props) {
  const { editor, state, view } = p
  const panelRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  // ---------- open and close: a spring on the click, instant from the keyboard ----------
  const slide = useRef<SpringState>({ x: p.open ? 0 : 1, v: 0, raf: 0 })
  const applySlide = (x: number) => {
    const el = panelRef.current
    if (!el) return
    const w = el.offsetWidth + PANEL_GAP * 2
    el.style.transform = x <= 0 ? '' : 'translateX(' + (x * w).toFixed(2) + 'px)'
    el.closest<HTMLElement>('.app')?.style.setProperty('--ap-inset', Math.max(0, (1 - x) * w).toFixed(2) + 'px')
    if (x >= 1) el.dataset.hidden = ''
    else delete el.dataset.hidden
  }
  const first = useRef(true)
  useLayoutEffect(() => {
    const target = p.open ? 0 : 1
    springTo(slide.current, target, applySlide, { pair: readSpring('--fd-spring-soft', [260, 24]), animate: !first.current && p.animate, eps: 0.002 })
    first.current = false
  }, [p.open])
  useLayoutEffect(() => () => cancelAnimationFrame(slide.current.raf), [])

  // ---------- the morph between views ----------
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
  const subs = subagents(state)
  const turn = liveTurn(state)
  const now = useNow(!!turn || subs.some(isLive))
  const running = !!turn || snap?.session?.status === 'running' || snap?.session?.status === 'starting'
  const logRun = view.mode === 'log' ? snap?.runs.find((r) => r.id === view.runId) ?? null : null

  const send = async (text: string, ids: string[]) => {
    const ok = await p.onSend(text, ids)
    if (ok && view.mode !== 'chat') go({ mode: 'chat' })
    return ok
  }
  const [dropped, setDropped] = useState<{ key: string; ids: Set<string> }>({ key: '', ids: new Set() })
  const selKey = p.selection.join(',')
  const context = p.selection.filter((id) => dropped.key !== selKey || !dropped.ids.has(id))

  return (
    <aside ref={panelRef} className="agent-panel" aria-label="Agent panel" data-view={view.mode} inert={!p.open || undefined}>
      <SessionHeader state={state} title={p.boardTitle} running={running} onStop={p.onStop} />
      <div ref={bodyRef} className="ap-body">
        {view.mode === 'overview' && <Overview state={state} subs={subs} now={now} go={go} />}
        {view.mode === 'chat' && (
          <>
            <div className="ap-bar">
              <button type="button" className="sb-icon ap-back" aria-label="Back to overview" onClick={() => go({ mode: 'overview' })}>{Icons.chevronLeft}</button>
              <span className="ap-bar-title" data-morph="chat-title"><span className="sq" />Chat</span>
              {subs.length > 0 && <span className="ap-bar-meta" data-enter="">{subs.length === 1 ? '1 subagent' : subs.length + ' subagents'}</span>}
            </div>
            <Log editor={editor} state={state} runId={null} now={now} go={go} />
          </>
        )}
        {view.mode === 'log' && (
          <>
            <div className="ap-bar">
              <button type="button" className="sb-icon ap-back" aria-label="Back to overview" onClick={() => go({ mode: 'overview' })}>{Icons.chevronLeft}</button>
              <span className="ap-agent-id" data-morph={'agent:' + view.runId}>
                <span className="ap-agent-icon">{Icons.agent}</span>
                <span className="ap-agent-title" title={logRun?.title}>{logRun?.title || 'Subagent'}</span>
              </span>
              {logRun && <RunStatus run={logRun} now={now} />}
            </div>
            <Log editor={editor} state={state} runId={view.runId} now={now} go={go} />
          </>
        )}
      </div>
      {p.error && <p className="ap-error" role="alert">{p.error}</p>}
      <Composer className="ap-panel-composer" chips={chipsFor(editor, context)} maxChips={3}
        onRemove={(id) => setDropped((d) => ({ key: selKey, ids: new Set([...(d.key === selKey ? d.ids : []), id]) }))}
        onSend={(text) => send(text, context)} />
    </aside>
  )
}

function SessionHeader({ state, title, running, onStop }: { state: ChatState; title: string; running: boolean; onStop: () => void }) {
  const snap = state.snapshot
  const session = snap?.session ?? null
  const model = session?.model ?? [...(snap?.runs ?? [])].reverse().find((r) => r.model)?.model ?? null
  const u = snap?.usage
  const facts = [
    'Claude' + (model ? ' · ' + model : ''),
    u ? compactNumber(u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens) + ' tokens' : null,
    u?.costUsd != null ? (u.costUsd < 0.01 ? '<$0.01' : '$' + (u.costUsd < 10 ? u.costUsd.toFixed(2) : Math.round(u.costUsd).toLocaleString('en-US'))) : null,
  ].filter(Boolean).join(' · ')
  const status = session?.status === 'awaiting-approval' ? 'waiting' : running ? 'running' : session?.status === 'error' ? 'error' : 'idle'
  const words = { running: 'Working', waiting: 'Needs you', error: 'Error', idle: session ? 'Ready' : 'New' }[status]
  return (
    <header className="ap-head">
      <div className="ap-head-text">
        <h2 className="ap-title" title={title}>{title}</h2>
        <p className="ap-sub" title={facts}>{facts}</p>
      </div>
      <span className="ap-state" data-state={status}>{status === 'running' && <Spinner />}{words}</span>
      {running && <button type="button" className="sb-icon ap-stop" aria-label="Stop the turn" title="Stop" onClick={onStop}>{Icons.stop}</button>}
    </header>
  )
}

const Spinner = () => <span className="ap-spin" aria-hidden="true" />

/** running: a spinner and the live time; then Done and its time, Failed, or Stopped. */
export function RunStatus({ run, now }: { run: ChatRun; now: number }) {
  const ms = runDuration(run, now)
  const time = ms === null ? '' : formatDuration(ms)
  if (run.status === 'queued') return <span className="ap-run" data-status="queued">Queued</span>
  if (run.status === 'running') return <span className="ap-run" data-status="running"><Spinner />{time}</span>
  if (run.status === 'failed') return <span className="ap-run" data-status="failed" title={run.error ?? undefined}>Failed{time && ' · ' + time}</span>
  if (run.status === 'interrupted') return <span className="ap-run" data-status="interrupted">Stopped{time && ' · ' + time}</span>
  return <span className="ap-run" data-status="completed">{Icons.check}Done{time && ' · ' + time}</span>
}

function AgentRow({ run, now, onOpen }: { run: ChatRun; now: number; onOpen: () => void }) {
  return (
    <button type="button" className="ap-agent" data-status={run.status} onClick={onOpen} aria-label={'Open the log of ' + (run.title || 'Subagent')}>
      <span className="ap-agent-id" data-morph={'agent:' + run.id}>
        <span className="ap-agent-icon">{Icons.agent}</span>
        <span className="ap-agent-title" title={run.title}>{run.title || 'Subagent'}</span>
      </span>
      <RunStatus run={run} now={now} />
    </button>
  )
}

function Overview({ state, subs, now, go }: { state: ChatState; subs: ChatRun[]; now: number; go: (v: PanelView) => void }) {
  const [agentsOpen, setAgentsOpen] = useState(true)
  const [all, setAll] = useState(false)
  // running first, then newest first
  const ordered = [...subs].sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt))
  const shown = all ? ordered : ordered.slice(0, SUBAGENTS_SHOWN)
  const messages = (state.snapshot?.messages ?? []).filter((m) => m.role !== 'system' && (!m.runId || state.snapshot?.runs.find((r) => r.id === m.runId)?.kind !== 'subagent'))
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')
  const lastReply = logOf(state, null).reverse().find((i): i is Extract<LogItem, { kind: 'message' }> => i.kind === 'message' && i.message.role === 'assistant')?.message
  return (
    <div className="ap-overview">
      <section className="ap-sec" data-enter="" aria-label="Code, coming with code">
        <h3 className="ap-sec-head"><span className="mono-label">Code</span><span className="ap-soon">Coming with code</span></h3>
        {([['branch', 'Branch'], ['diff', 'Diff and pull request'], ['code', 'Open in editor']] as const).map(([icon, label]) => (
          <div key={icon} className="ap-row" aria-disabled="true" title="Coming with code">
            <span className="ap-row-icon">{Icons[icon]}</span><span className="ap-row-text">{label}</span>
          </div>
        ))}
      </section>
      <section className="ap-sec ap-agents">
        <button type="button" className="ap-sec-head ap-sec-toggle" aria-expanded={agentsOpen} onClick={() => setAgentsOpen((o) => !o)} data-enter="">
          <span className="mono-label">Subagents</span>
          {subs.length > 0 && <span className="ap-count">{subs.length}</span>}
          <span className="ap-chev">{Icons.chevronDown}</span>
        </button>
        {agentsOpen && (subs.length === 0
          ? <p className="ap-empty-line" data-enter="">None yet. When friday splits up the work, each subagent shows here with its status.</p>
          : (
            <div className="ap-agent-list">
              {shown.map((r) => <AgentRow key={r.id} run={r} now={now} onOpen={() => go({ mode: 'log', runId: r.id })} />)}
              {ordered.length > SUBAGENTS_SHOWN && (
                <button type="button" className="ap-more" onClick={() => setAll((a) => !a)} data-enter="">
                  {all ? 'Show less' : 'Show ' + (ordered.length - SUBAGENTS_SHOWN) + ' more'}
                </button>
              )}
            </div>
          ))}
      </section>
      <section className="ap-sec ap-chat-sec">
        {messages.length === 0 && !lastReply ? (
          <div className="ap-empty" data-enter="">
            <h3>Ask about this board</h3>
            <p>Select shapes and press <kbd>⌘K</kbd>, or type below. Ask a question, or ask friday to add, change or draw something.</p>
          </div>
        ) : (
          <button type="button" className="ap-chat-card" onClick={() => go({ mode: 'chat' })} aria-label="Open the chat">
            <span className="ap-sec-head"><span className="ap-bar-title" data-morph="chat-title"><span className="sq" />Chat</span><span className="ap-count">{messages.length}</span></span>
            {lastUser && <span className="ap-card-user" data-enter="">{lastUser.text}</span>}
            {lastReply && <span className="ap-card-reply" data-enter="">{lastReply.text}{lastReply.streaming && <span className="ap-caret" />}</span>}
          </button>
        )}
      </section>
    </div>
  )
}

/** A user message's chips: the shapes as they are now, or as the link remembered them when they are gone. */
function messageChips(editor: Editor, links: ChatLink[], m: ChatMessage): Chip[] {
  const live = chipsFor(editor, m.selection)
  const have = new Set(live.map((c) => c.id))
  const gone = m.selection.filter((id) => !have.has(id)).map((id): Chip | null => {
    const a = links.find((l) => l.fromId === m.id && l.toId === id)?.anchor
    return a ? { id, type: a.type, label: chipLabel({ type: a.type }, a.text) } : null
  }).filter((c): c is Chip => !!c)
  return [...live, ...gone]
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

function Log({ editor, state, runId, now, go }: { editor: Editor; state: ChatState; runId: string | null; now: number; go: (v: PanelView) => void }) {
  const items = logOf(state, runId)
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const last = items.at(-1)
  const tail = items.length + ':' + (last?.kind === 'message' ? last.message.text.length : '')
  useLayoutEffect(() => {
    const el = ref.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [tail])
  const links = state.snapshot?.links ?? []
  const run = runId ? state.snapshot?.runs.find((r) => r.id === runId) : null
  return (
    <div ref={ref} className="ap-log" data-enter="" role="log" aria-live="polite"
      onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
      {items.length === 0 && <p className="ap-empty-line">{run && isLive(run) ? 'Starting…' : runId ? 'This subagent wrote nothing.' : 'No messages yet.'}</p>}
      {items.map((i) => {
        if (i.kind === 'tool') return <ToolRow key={i.tool.id} t={i.tool} />
        if (i.kind === 'subagent') return <AgentRow key={i.run.id} run={i.run} now={now} onOpen={() => go({ mode: 'log', runId: i.run.id })} />
        const m = i.message
        if (m.role === 'user') {
          const chips = messageChips(editor, links, m)
          return (
            <div key={m.id} className="ap-msg" data-role="user">
              {chips.length > 0 && <Chips chips={chips} max={3} />}
              <p className="ap-text">{m.text}</p>
            </div>
          )
        }
        if (m.role === 'system') return <p key={m.id} className="ap-msg ap-text" data-role="system">{Icons.alert}<span>{m.text}</span></p>
        return <p key={m.id} className="ap-msg ap-text" data-role="assistant" data-streaming={m.streaming || undefined}>{m.text}{m.streaming && <span className="ap-caret" />}</p>
      })}
    </div>
  )
}

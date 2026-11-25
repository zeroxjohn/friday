import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '../canvas/editor'
import { unionBounds } from '../canvas/geometry'
import { Icons } from '../ui/icons'
import { placePopover, type Rect } from './ask'
import { lastExchange, liveTurn, type ChatState } from './chat'
import { chipsFor, Composer } from './Composer'

/** The selection's box on screen (canvas CSS px), or null with nothing selected. */
export function selectionRect(editor: Editor, ids?: string[]): Rect | null {
  const els = ids ? ids.map((id) => editor.scene.get(id)).filter((e) => !!e) : editor.selected()
  const b = unionBounds(els as Parameters<typeof unionBounds>[0])
  if (!b) return null
  const [x0, y0] = editor.worldToScreen(b.minX, b.minY)
  const [x1, y1] = editor.worldToScreen(b.maxX, b.maxY)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** Follows the canvas: calls fn after every frame the editor draws (pan, zoom, edits, resize). */
function useOnFrame(editor: Editor, fn: () => void, on = true) {
  const f = useRef(fn)
  f.current = fn
  useEffect(() => (on ? editor.onFrame(() => f.current()) : undefined), [editor, on])
}

const BTN = 28

/** The small ask button at the top right of the selection box. Hidden while nothing is selected or text is edited. */
export function AskButton({ editor, shown, rightInset, onAsk }: { editor: Editor; shown: boolean; rightInset: number; onAsk: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  const place = () => {
    const b = ref.current
    if (!b) return
    const r = shown ? selectionRect(editor) : null
    const { h } = editor.viewSize(), w = editor.viewSize().w - rightInset
    const x = r ? Math.min(w - BTN - 8, r.x + r.w + 6) : 0, y = r ? Math.max(60, r.y - BTN - 6) : 0
    const visible = !!r && r.x + r.w > 0 && r.y + r.h > 0 && r.x < w - BTN && r.y < h
    b.style.transform = 'translate(' + x + 'px,' + y + 'px)'
    if (visible) b.dataset.visible = ''
    else delete b.dataset.visible
  }
  useOnFrame(editor, place)
  useLayoutEffect(place)
  return (
    <button ref={ref} type="button" className="ask-btn" aria-label="Ask friday about the selection" title="Ask friday  ⌘K" tabIndex={shown ? 0 : -1}
      onPointerDown={(e) => e.stopPropagation()} onClick={onAsk}>{Icons.sparkle}</button>
  )
}

/**
 * ⌘K: the ask popover. It opens next to the selection (below, or above when below has no room, clamped into the
 * canvas left of the agent panel) and follows it as the board moves. The selection becomes chips; removing a chip
 * drops that shape from the context, not from the selection. The coordinator answers here, under the input: the
 * latest exchange, streaming, with its tool calls as one quiet line. It stays open until Esc, × or a press outside;
 * follow-ups go from the same input, and ⌘K on the same board shows the last reply again.
 */
export function AskPopover({ editor, ids, state, error, rightInset, onClose, onSend, onSubagents }: {
  editor: Editor
  ids: string[]
  state: ChatState
  error: string | null
  rightInset: number
  onClose: () => void
  onSend: (text: string, ids: string[]) => Promise<boolean>
  onSubagents: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const side = useRef<'below' | 'above'>('below')
  const [context, setContext] = useState(ids)
  const place = () => {
    const el = ref.current
    if (!el) return
    const { w, h } = editor.viewSize()
    const p = placePopover(context.length ? selectionRect(editor, context) : null, { w: el.offsetWidth, h: el.offsetHeight },
      { x: 0, y: 52, w: Math.max(0, w - rightInset), h: h - 52 }, 12, 12, side.current)
    if (p.side !== 'center') side.current = p.side
    el.style.left = p.x + 'px'
    el.style.top = p.y + 'px'
    el.dataset.side = p.side
  }
  useOnFrame(editor, place)
  useLayoutEffect(place)
  useEffect(() => {
    const ro = new ResizeObserver(place)
    if (ref.current) ro.observe(ref.current)
    return () => ro.disconnect()
  })
  // a press outside closes it; a press on the canvas also goes on to the canvas
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.ask-btn, .ap-toggles, .agent-panel')) onClose() }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [onClose])
  const ex = lastExchange(state)
  const live = !!liveTurn(state)
  return (
    <div ref={ref} className="ask-pop" role="dialog" aria-label="Ask friday">
      <button type="button" className="ask-close" aria-label="Close" title="Close  Esc" onClick={onClose}>{Icons.close}</button>
      <Composer chips={chipsFor(editor, context)} maxChips={4} autoFocus onEscape={onClose}
        onRemove={(id) => setContext((c) => c.filter((x) => x !== id))}
        onSend={(text) => onSend(text, context)} />
      {error && <p className="ask-error" role="alert">{error}</p>}
      {ex && <Reply ex={ex} live={live} onSubagents={onSubagents} />}
    </div>
  )
}

/** The latest exchange under the input: what was asked, one quiet activity line, and the reply as it streams. */
function Reply({ ex, live, onSubagents }: { ex: NonNullable<ReturnType<typeof lastExchange>>; live: boolean; onSubagents: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const tail = ex.replies.map((m) => m.text.length).join(',')
  useLayoutEffect(() => { const el = ref.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [tail])
  const agents = ex.subagents === 0 ? null : ex.subagents === 1 ? '1 subagent' : ex.subagents + ' subagents'
  const waiting = live && !ex.replies.some((m) => m.role === 'assistant' && m.text)
  return (
    <div ref={ref} className="ask-reply" role="log" aria-live="polite"
      onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
      <p className="ask-q" title={ex.user.text}>{ex.user.text}</p>
      {(ex.activity.length > 0 || agents || live) && (
        <p className="ask-activity" data-failed={ex.failed || undefined}>
          {live && <span className="ap-spin" aria-hidden="true" />}
          <span className="ask-activity-text">{ex.activity.join(' · ') || (live ? 'Thinking' : '')}</span>
          {agents && <button type="button" className="ask-agents" onClick={onSubagents} title="Show them in the agent panel  ⌘J">{agents}</button>}
        </p>
      )}
      {ex.replies.map((m) => (m.role === 'system'
        ? <p key={m.id} className="ask-text" data-role="system">{m.text}</p>
        : <p key={m.id} className="ask-text" data-streaming={m.streaming || undefined}>{m.text}{m.streaming && <span className="ap-caret" />}</p>))}
      {waiting && ex.replies.length === 0 && <span className="ap-caret ask-wait" />}
    </div>
  )
}

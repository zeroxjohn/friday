import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '../canvas/editor'
import { unionBounds } from '../canvas/geometry'
import { Icons } from '../ui/icons'
import { selectedShapes, type ShapeLike } from '../../shared/shapes'
import { askContext, placePopover, type Rect } from './ask'
import type { ChatState } from './chat'
import { readSpring, springTo, type Pair, type SpringState } from './spring'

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
    b.style.translate = x + 'px ' + y + 'px'
    if (visible) b.dataset.visible = ''
    else delete b.dataset.visible
  }
  useOnFrame(editor, place)
  useLayoutEffect(place)
  return (
    <button ref={ref} type="button" className="ask-btn" aria-label="Ask friday about the selection" title="Ask friday  ⌘E" tabIndex={shown ? 0 : -1}
      onPointerDown={(e) => e.stopPropagation()} onClick={onAsk}>{Icons.sparkle}</button>
  )
}

const FIELD_MAX = 88
const LINE = 22

/** A spring with the designbookmark component's own damping (not forced critical). */
const spring = (s: SpringState, to: number, apply: (x: number) => void, pair: Pair, eps = 0.002) => springTo(s, to, apply, { pair, critical: false, eps })
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

type Phase = { kind: 'idle' } | { kind: 'working' } | { kind: 'done' } | { kind: 'failed'; text: string }

/**
 * ⌘E: the ask box, rebuilt from designbookmark's Prompt Box and Ghost Suggestion (motion-src/prompt-box and
 * ghost-suggestion), with their springs. It opens next to the selection (below, or above when below has no room,
 * clamped into the canvas left of the agent panel) and follows it as the board moves.
 * The top line says what the context is (the selected shape's words, "N shapes", or "Whole board"; the canvas keeps
 * the selection drawn) and, after a send, a short status. The empty field offers a suggestion drawn from the
 * selection; Tab accepts it. Enter sends, Shift+Enter is a new line, Esc or a press outside closes it. The answer goes
 * to the agent panel: while the turn runs, Send turns into Stop.
 */
export function AskPopover({ editor, ids, state, error, rightInset, onClose, onSend, onStop }: {
  editor: Editor
  ids: string[]
  state: ChatState
  error: string | null
  rightInset: number
  onClose: () => void
  onSend: (text: string, ids: string[]) => Promise<boolean>
  onStop: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const side = useRef<'below' | 'above'>('below')
  const place = () => {
    const el = ref.current
    if (!el) return
    const { w, h } = editor.viewSize()
    const p = placePopover(ids.length ? selectionRect(editor, ids) : null, { w: el.offsetWidth, h: el.offsetHeight },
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

  const [ctx] = useState(() => askContext(selectedShapes(ids, editor.scene.elements as readonly ShapeLike[])
    .map((s) => ({ type: s.type, text: s.words[0], label: s.words[0] ?? null }))))
  const [text, setText] = useState('')
  const [accepting, setAccepting] = useState(false)
  const [sentAt, setSentAt] = useState<number | null>(null)

  // ---------- the status: working while a turn runs, then done or failed for a moment ----------
  const turns = (state.snapshot?.runs ?? []).filter((r) => r.kind === 'turn').sort((a, b) => a.createdAt - b.createdAt)
  const live = turns.some((r) => r.status === 'running' || r.status === 'queued')
  const mine = sentAt === null ? null : turns.filter((r) => r.createdAt >= sentAt - 2000).at(-1) ?? null
  const phase: Phase = error ? { kind: 'failed', text: error }
    : live || (sentAt !== null && !mine) ? { kind: 'working' }
    : mine?.status === 'completed' ? { kind: 'done' }
    : mine ? { kind: 'failed', text: mine.status === 'interrupted' ? 'Stopped' : mine.error || 'Failed' }
    : { kind: 'idle' }
  const busy = phase.kind === 'working'
  useEffect(() => {
    if (phase.kind !== 'done' && !(phase.kind === 'failed' && !error)) return
    const t = window.setTimeout(() => setSentAt(null), 2400)
    return () => clearTimeout(t)
  }, [phase.kind, error])

  // ---------- springs: the field's height (H), the status (SH), Send into Stop (M) ----------
  const H = useRef<SpringState>({ x: LINE, v: 0, raf: 0 })
  const SH = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  const M = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  const status = useRef<HTMLSpanElement>(null)
  const arrow = useRef<HTMLElement>(null)
  const stop = useRef<HTMLElement>(null)
  useLayoutEffect(() => { field.current?.focus() }, [])
  useLayoutEffect(() => {
    const t = field.current
    if (!t) return
    t.style.height = 'auto'
    const to = Math.min(Math.max(t.scrollHeight, LINE), FIELD_MAX)
    t.style.height = H.current.x + 'px'
    spring(H.current, to, (x) => { t.style.height = x.toFixed(2) + 'px' }, readSpring('--fd-spring-field', [420, 34]), 0.2)
  }, [text])
  useLayoutEffect(() => {
    spring(SH.current, phase.kind === 'idle' ? 0 : 1, (x) => {
      const el = status.current
      if (!el) return
      el.style.opacity = clamp(x, 0, 1).toFixed(3)
      el.style.transform = 'translateY(' + ((1 - clamp(x, 0, 1.2)) * 6).toFixed(2) + 'px)'
    }, readSpring('--fd-spring-status', [380, 30]))
  }, [phase.kind === 'idle'])
  useLayoutEffect(() => {
    spring(M.current, busy ? 1 : 0, (x) => {
      const m = clamp(x, 0, 1.2)
      if (arrow.current) arrow.current.style.transform = 'scale(' + Math.max(0, 1 - m).toFixed(4) + ') rotate(' + (m * 90).toFixed(2) + 'deg)'
      if (stop.current) stop.current.style.transform = 'scale(' + Math.max(0, m).toFixed(4) + ')'
    }, readSpring('--fd-spring-send', [520, 30]))
  }, [busy])
  useEffect(() => () => [H, SH, M].forEach((s) => cancelAnimationFrame(s.current.raf)), [])

  const sending = useRef(false)
  const send = async () => {
    const value = text.trim()
    if (!value || busy || sending.current) return
    sending.current = true
    const at = Date.now()
    setText('')
    try {
      if (await onSend(value, ids)) setSentAt(at)
      else setText(value)
    } finally {
      sending.current = false
    }
  }
  const ghost = (text === '' && !busy) || accepting
  const accept = () => { setText(ctx.suggestion); setAccepting(true) }

  const statusText = phase.kind === 'working' ? 'Working' : phase.kind === 'done' ? 'Done' : phase.kind === 'failed' ? phase.text : ''
  return (
    <div ref={ref} className="ask-box" role="dialog" aria-label="Ask friday" data-busy={busy || undefined}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() } }}>
      <div className="ask-head">
        <span className="ask-ctx" title={ctx.label}><span className="sq" aria-hidden="true" /><span className="ask-ctx-text">{ctx.label}</span></span>
        <span ref={status} className="ask-status" data-kind={phase.kind} role="status" title={statusText}>
          <span className="ask-mark" aria-hidden="true" /><span className="ask-status-text">{statusText}</span>
        </span>
      </div>
      <div className="ask-row">
        <div className="ask-field" data-accepting={accepting || undefined} dir="auto">
          <textarea ref={field} className="ask-input" rows={1} value={text} aria-label="Ask friday"
            placeholder={ghost || busy ? '' : 'Ask about the board, or describe a change'}
            aria-description={ghost && !accepting ? 'Suggestion: ' + ctx.suggestion + '. Press Tab to accept it.' : undefined}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && !e.shiftKey && text === '' && !busy) { e.preventDefault(); accept() }
              else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
            }} />
          {ghost && <Ghost key={ctx.suggestion} text={ctx.suggestion} accepting={accepting} onAccept={() => { field.current?.focus(); accept() }} onDone={() => setAccepting(false)} />}
        </div>
        <button type="button" className="ask-send" data-ready={busy || !!text.trim() || undefined} aria-label={busy ? 'Stop' : 'Send'} title={busy ? 'Stop' : 'Send  ↵'}
          onClick={() => (busy ? onStop() : void send())}>
          <i ref={arrow} className="ask-arrow">{Icons.arrowUp}</i>
          <i ref={stop} className="ask-stop" style={{ transform: 'scale(0)' }} />
        </button>
      </div>
    </div>
  )
}

/**
 * The suggestion in a dim colour over the empty field, with a Tab key after it: the letters fade in one by one and the
 * key pops in. On accept, the key goes down and away and each letter turns bright with a small hop, left to right.
 * Letters sit in one unbreakable span per word, so a line only wraps between words.
 */
function Ghost({ text, accepting, onAccept, onDone }: { text: string; accepting: boolean; onAccept: () => void; onDone: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const anim = useRef<{ springs: SpringState[]; timers: number[] }>({ springs: [], timers: [] })
  const later = (ms: number, f: () => void) => { anim.current.timers.push(window.setTimeout(f, ms)) }
  const run = (to: number, apply: (x: number) => void, pair: Pair, from = { x: 0, v: 0 }) => {
    const s: SpringState = { ...from, raf: 0 }
    anim.current.springs.push(s)
    spring(s, to, apply, pair)
    return s
  }
  useLayoutEffect(() => {
    const el = root.current!
    const letters = [...el.querySelectorAll<HTMLElement>('.ask-g')]
    const tab = el.querySelector<HTMLElement>('.ask-tab')!
    const fade = readSpring('--fd-spring-ghost-letter', [300, 30]), key = readSpring('--fd-spring-ghost-key', [520, 24])
    letters.forEach((l, i) => later(i * 8, () => run(1, (x) => { l.style.opacity = clamp(x, 0, 1).toFixed(3) }, fade)))
    run(1, (x) => { const t = clamp(x, -0.2, 1.2); tab.style.opacity = clamp(t, 0, 1).toFixed(3); tab.style.transform = 'scale(' + (0.6 + 0.4 * clamp(t, 0, 1.2)).toFixed(4) + ')' }, key)
    const a = anim.current
    return () => { a.timers.forEach(clearTimeout); a.springs.forEach((s) => cancelAnimationFrame(s.raf)); a.timers = []; a.springs = [] }
  }, [])
  useLayoutEffect(() => {
    if (!accepting) return
    const el = root.current!
    const letters = [...el.querySelectorAll<HTMLElement>('.ask-g')]
    const tab = el.querySelector<HTMLElement>('.ask-tab')!
    const key = readSpring('--fd-spring-ghost-key', [520, 24]), hop = readSpring('--fd-spring-pop', [520, 16])
    run(0, (x) => { const t = clamp(x, -0.2, 1.2); tab.style.opacity = clamp(t, 0, 1).toFixed(3); tab.style.transform = 'scale(' + (0.6 + 0.4 * clamp(t, 0, 1.2)).toFixed(4) + ')' }, key, { x: 1, v: -9 })
    letters.forEach((l, i) => later(i * 16, () => {
      l.classList.add('ok')
      l.style.opacity = '1'
      run(0, (y) => { l.style.transform = 'translateY(' + y.toFixed(2) + 'px)' }, hop, { x: 0, v: -70 })
    }))
    later(letters.length * 16 + 450, onDone)
  }, [accepting])
  // a run of right-to-left or joining script moves as one piece: split into letters it would lose its shaping and order
  const words = text.split(/([\u0590-\u08FF\uFB1D-\uFEFF][\u0590-\u08FF\uFB1D-\uFEFF ]*[\u0590-\u08FF\uFB1D-\uFEFF]|[\u0590-\u08FF\uFB1D-\uFEFF]| )/).filter((p) => p)
  const pieces = (w: string) => (/[\u0590-\u08FF\uFB1D-\uFEFF]/.test(w) ? [w] : [...new Intl.Segmenter().segment(w)].map((g) => g.segment))
  return (
    <div ref={root} className="ask-ghost" aria-hidden="true" onPointerDown={(e) => { if (!(e.target as HTMLElement).closest('.ask-tab') || accepting) return; e.preventDefault(); onAccept() }}>
      {words.map((w, i) => (w === ' ' ? ' ' : (
        <span key={i} className="ask-word">{pieces(w).map((ch, j) => <span key={j} className="ask-g" style={{ opacity: 0 }}>{ch}</span>)}</span>
      )))}
      <kbd className="ask-tab" style={{ opacity: 0 }} title="Accept the suggestion  Tab">Tab</kbd>
    </div>
  )
}

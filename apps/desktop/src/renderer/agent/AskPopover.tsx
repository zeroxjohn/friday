import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '../canvas/editor'
import { unionBounds } from '../canvas/geometry'
import { Icons } from '../ui/icons'
import { selectedShapes, type ShapeLike } from '../../shared/shapes'
import { CARD_W } from './answers'
import { askContext, placePopover, type Rect } from './ask'
import { notebookRect, type NotebookAsk } from './notebookAsk'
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

/** Follows the canvas and the floating sidebar: calls fn on every frame the editor draws or the sidebar moves. */
export function useOnFrame(editor: Editor, fn: () => void, on = true) {
  const f = useRef(fn)
  f.current = fn
  useEffect(() => {
    if (!on) return
    const run = () => f.current()
    const off = editor.onFrame(run)
    addEventListener('sb', run)
    return () => { off(); removeEventListener('sb', run) }
  }, [editor, on])
}

/** Left clearance for the open floating boards sidebar, matching `.stage`'s `--sb-clear` (0 when collapsed or narrow). */
export const sidebarClear = (el: Element | null) => {
  if (clear === null && el) clear = parseFloat(getComputedStyle(el).getPropertyValue('--sb-clear')) || 0
  return clear ?? 0
}
// read once and kept, not on every frame: it changes only when the sidebar moves or the window crosses sidebar.css's
// narrow width. These listeners are added at load, so they run before any component's own 'sb' or resize listener.
let clear: number | null = null
if (typeof window !== 'undefined') {
  const stale = () => { clear = null }
  addEventListener('sb', stale)
  addEventListener('resize', stale)
  matchMedia('(max-width: 860px)').onchange = stale
}

/** Where each answer card is drawn, in canvas CSS px, by card id: AnswerCards.tsx writes it as it places them. */
export const cardRects = new Map<string, Rect>()

const BTN = 28

/** The small ask button at the top right of the selection box. Hidden while nothing is selected or text is edited. */
export function AskButton({ editor, shown, onAsk }: { editor: Editor; shown: boolean; onAsk: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  const place = () => {
    const b = ref.current
    if (!b) return
    const r = shown ? selectionRect(editor) : null
    const { w, h } = editor.viewSize()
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

/**
 * ⌘E: the ask box, rebuilt from designbookmark's Prompt Box and Ghost Suggestion (motion-src/prompt-box and
 * ghost-suggestion), with their springs. It opens next to the selection (below, or above when below has no room,
 * clamped into the canvas) and follows it as the board moves.
 * The top line says what the context is (the selected shape's words, "N shapes", or "Whole board"; the canvas keeps
 * the selection drawn). The empty field offers a suggestion drawn from the selection; Tab accepts it. Enter sends,
 * Shift+Enter is a new line, Esc or a press outside closes it. A send that went through closes the box on a spring (the
 * turn's progress and its Stop are in the agent card); a send that failed keeps the text and shows the error.
 * A reply (⌘E on a focused answer card, or its reply field) sits under that card at its width (at least CARD_W), headed "Replying to:
 * <label>". Any other ask slides aside so it does not cover an open card.
 */
export function AskPopover({ editor, ids, reply, notebook, error, onClose, onSend }: {
  editor: Editor
  ids: string[]
  reply?: { cardId: string; label: string } | null
  /** Asked from inside a notebook card: about the picked cells, lines or output, with quick actions. */
  notebook?: NotebookAsk
  error: string | null
  onClose: () => void
  onSend: (text: string, ids: string[]) => Promise<boolean>
}) {
  const ref = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const side = useRef<'below' | 'above'>('below')
  // the box's own size, measured again only after its ResizeObserver reports, so placing it on a frame reads no layout
  const size = useRef<[number, number] | null>(null)
  const place = () => {
    const el = ref.current
    if (!el) return
    const { w, h } = editor.viewSize()
    const [bw, bh] = (size.current ??= [el.offsetWidth, el.offsetHeight])
    const c = reply ? cardRects.get(reply.cardId) : null
    if (c) {
      // a card scaled or zoomed small still gets a field wide enough to type in
      el.style.width = Math.max(c.w, CARD_W) + 'px'
      el.style.left = c.x + 'px'
      el.style.top = Math.min(c.y + c.h + 8, h - 12 - bh) + 'px'
      el.dataset.side = 'below'
      return
    }
    const sel = notebook ? notebookRect(notebook.scope) : ids.length ? selectionRect(editor, ids) : null
    const left = sidebarClear(el)
    const p = placePopover(sel, { w: bw, h: bh }, { x: left, y: 52, w: Math.max(0, w - left), h: h - 52 }, 12, 12, side.current)
    if (p.side !== 'center') side.current = p.side
    el.style.left = p.x + 'px'
    el.style.top = p.y + 'px'
    el.dataset.side = p.side
    // slide left of an open card it would cover (a CSS transition on translate, so a pan does not lag behind); a wide
    // card with no room on its left (one below the shapes) sends the box above the shapes instead
    const box = { x: p.x, y: p.y, w: bw, h: bh }
    const hit = [...cardRects.values()].find((c) => c.x < box.x + box.w && box.x < c.x + c.w && c.y < box.y + box.h && box.y < c.y + c.h)
    const to = hit && hit.x - 16 - box.w >= left + 12 ? hit.x - 16 - box.w - box.x : 0
    const up = hit && !to && sel && sel.y - 12 - box.h >= 52 && hit.y >= sel.y ? sel.y - 12 - box.h - box.y : 0
    el.style.translate = to ? to.toFixed(1) + 'px 0' : up ? '0 ' + up.toFixed(1) + 'px' : ''
  }
  useOnFrame(editor, place)
  useLayoutEffect(place)
  const placeRef = useRef(place)
  placeRef.current = place
  // a layout effect, so the first measured size places the box before it is painted
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => {
      size.current = null
      placeRef.current()
    })
    ro.observe(ref.current!)
    // a reply follows its card as the card grows or its reply field steps aside
    const card = reply && document.querySelector('.acard[data-card="' + reply.cardId + '"]')
    if (card) ro.observe(card)
    return () => ro.disconnect()
  }, [reply?.cardId])
  // a press outside closes it; a press on the canvas also goes on to the canvas
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.ask-btn, .ap-toggles, .agent-card, .ac-hover')) onClose() }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [onClose])

  // a web element by its title, and a YouTube one as a video
  const [ctx] = useState(() => notebook ? { label: notebook.label, suggestion: notebook.actions[0].text } : askContext(selectedShapes(ids, editor.scene.elements as readonly ShapeLike[]).map((s) => {
    const el = editor.scene.get(s.id)
    if (el?.type === 'web') return { type: el.kind === 'youtube' ? 'video' : 'web', label: el.title ?? null }
    return { type: s.type, text: s.words[0], label: s.words[0] ?? null }
  })))
  const [text, setText] = useState('')
  const [accepting, setAccepting] = useState(false)
  const [failed, setFailed] = useState(false)

  // ---------- springs: the field's height (H), and the way out after a send (OUT) ----------
  const H = useRef<SpringState>({ x: LINE, v: 0, raf: 0 })
  const OUT = useRef<SpringState>({ x: 1, v: 0, raf: 0 })
  useLayoutEffect(() => { field.current?.focus() }, [])
  useLayoutEffect(() => {
    const t = field.current
    if (!t) return
    t.style.height = 'auto'
    const to = Math.min(Math.max(t.scrollHeight, LINE), FIELD_MAX)
    t.style.height = H.current.x + 'px'
    spring(H.current, to, (x) => { t.style.height = x.toFixed(2) + 'px' }, readSpring('--fd-spring-field', [420, 34]), 0.2)
  }, [text])
  useEffect(() => () => [H, OUT].forEach((s) => cancelAnimationFrame(s.current.raf)), [])
  /** Out from where it opened: it scales down toward its side and fades, critically damped, then closes. */
  const leave = () => {
    const el = ref.current
    if (el) { el.style.animation = 'none'; el.style.pointerEvents = 'none' }
    springTo(OUT.current, 0, (x) => {
      if (!el) return
      const t = clamp(x, 0, 1)
      el.style.opacity = t.toFixed(3)
      el.style.transform = 'scale(' + (0.96 + 0.04 * t).toFixed(4) + ')'
    }, { pair: readSpring('--fd-spring-fade', [420, 32]), eps: 0.01, onRest: onClose })
  }

  const sending = useRef(false)
  const send = async (asked = text) => {
    const value = asked.trim()
    if (!value || sending.current) return
    sending.current = true
    setFailed(false)
    try {
      if (await onSend(value, ids)) leave()
      else setFailed(true)
    } finally {
      sending.current = false
    }
  }
  const ghost = !reply && (text === '' || accepting)
  const accept = () => { setText(ctx.suggestion); setAccepting(true) }

  return (
    <div ref={ref} className="ask-box" role="dialog" aria-label="Ask friday"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() } }}>
      <div className="ask-head">
        {reply
          ? <span className="ask-ctx" title={'Replying to: ' + reply.label}>{Icons.reply}<span className="ask-ctx-text">Replying to: <b>{reply.label}</b></span></span>
          : <span className="ask-ctx" title={ctx.label}><span className="sq" aria-hidden="true" /><span className="ask-ctx-text">{ctx.label}</span></span>}
        {failed && error && <span className="ask-error" role="alert" title={error}>{error}</span>}
      </div>
      <div className="ask-row">
        <div className="ask-field" data-accepting={accepting || undefined} dir="auto">
          <textarea ref={field} className="ask-input" rows={1} value={text} aria-label={reply ? 'Reply to ' + reply.label : 'Ask friday'}
            placeholder={ghost ? '' : reply ? 'Reply, or ask for a change' : 'Ask about the board, or describe a change'}
            aria-description={ghost && !accepting ? 'Suggestion: ' + ctx.suggestion + '. Press Tab to accept it.' : undefined}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && !e.shiftKey && text === '' && !reply) { e.preventDefault(); accept() }
              else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
            }} />
          {ghost && <Ghost key={ctx.suggestion} text={ctx.suggestion} accepting={accepting} onAccept={() => { field.current?.focus(); accept() }} onDone={() => setAccepting(false)} />}
        </div>
        <button type="button" className="ask-send" data-ready={!!text.trim() || undefined} aria-label="Send" title="Send  ↵" onClick={() => void send()}>
          {Icons.arrowUp}
        </button>
      </div>
      {notebook && !reply && (
        <div className="ask-actions" role="group" aria-label="Quick actions">
          {notebook.actions.map((a) => (
            <button key={a.id} type="button" className="ask-action" data-action={a.id} title={a.text} onClick={() => void send(a.text)}>{a.label}</button>
          ))}
        </div>
      )}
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

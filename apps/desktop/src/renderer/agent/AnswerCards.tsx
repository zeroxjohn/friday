import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import type { AnswerCard } from '../../bridge/types'
import type { Editor } from '../canvas/editor'
import { wheelInScroller } from '../canvas/innerScroll'
import { HANDLE_HIT, HANDLE_SIZE, SELECTION_PAD, SIDE_GRAB, handleColors } from '../canvas/render'
import { MorphTooltip } from '../components/MorphTooltip'
import { Icons } from '../ui/icons'
import type { ShapeLike } from '../../shared/shapes'
import { cardTurns, cardWidth, labelOnBoard, leaderBetween, placeCard, resizeBox, shownAnswer, type CardHandle, type CardTurn, type Placement, type Rect, type TakenRect } from './answers'
import { Markdown } from './Markdown'
import { cardRects, selectionRect, sidebarClear, useOnFrame } from './AskPopover'
import { isLive, type ChatState } from './chat'
import { readSpring, springTo, type SpringState } from './spring'
import { useNow } from './useAgentChat'

/** The point a card w × h px grows from: where its leader meets it (a placed card grows from its top-left). */
const origin = (side: Placement['side'], w: number, h: number, k: number) =>
  side === 'right' ? [0, 54 * k] : side === 'left' ? [w, 54 * k] : side === 'below' ? [w / 2, 0] : side === 'above' ? [w / 2, h] : [0, 0]

/** Interactive controls that a press on a card never turns into a drag. */
const CARD_CONTROL = 'button, a, input, textarea'
/** On a focused card, text also stays out of drag so the person can select and copy it. */
const NOT_A_HANDLE = CARD_CONTROL + ', .an-q, .an-hl, .an-a'

/** A card's resize handles, as a rectangle's: four sides, then four corners on top of them. */
const HANDLES: CardHandle[] = ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw']

/** The board's handle measurements in screen px (render.ts); the card's CSS divides them by its own screen scale (--an-z). */
const HANDLE_VARS = { '--an-pad': SELECTION_PAD + 'px', '--an-handle': HANDLE_SIZE + 'px', '--an-hit': HANDLE_HIT.mouse + 'px', '--an-grab': SIDE_GRAB + 'px' } as CSSProperties

/**
 * The answer cards: one floating card per open card in the chat, over the canvas but not on the board. Each sits beside
 * the shapes it was asked about with a hairline leader and a dot on their edge (a whole-board card sits at the bottom
 * left), moves with the canvas, and scales with the zoom exactly as a shape does (answers.ts placeCard). The person can drag a
 * card by its padding (its top is its header): it then stays at that spot on the board (card.at, saved in
 * friday.db), friday never places it again, and its leader takes the shortest way to the shapes. Positions are written
 * on every frame the canvas draws, never by React, so a pan never waits for a render; a frame reads no layout (each
 * card's size is kept between changes) and changes the leaders in place. The person resizes a card by its
 * handles: a corner scales it, its fonts included, as a text element scales; a side resizes it as a rectangle's bound text,
 * and its text reflows (answers.ts resizeBox). It keeps that size and scale (card.size and card.scale, saved in friday.db),
 * and its body scrolls past its height. × hides a card; its row in the agent card shows it again at its last spot and size.
 * The cards are on the board: the app's chrome (toolbar, sidebar, panels, popovers) is drawn over them, as over a shape.
 */
export function AnswerCards({ editor, state, avoid, focused, replying, reveal, onFocus, onReply, onDismiss, onMove, onResize }: {
  editor: Editor
  state: ChatState
  /** Shapes the agent added or moved on this board: no card covers them, and a patch that brings one moves the card. */
  avoid: readonly string[]
  focused: string | null
  /** The card the ask box is replying to: its reply field steps aside for the box. */
  replying: string | null
  /** A thread row's click: open this card with only runId's Details open (none for null), scrolled to it. n makes each click new. */
  reveal: { cardId: string; runId: string | null; n: number } | null
  onFocus: (cardId: string) => void
  onReply: (cardId: string) => void
  onDismiss: (cardId: string) => void
  /** The person put a card at at (its top-left in board units). */
  onMove: (cardId: string, at: [number, number]) => void
  /** The person resized a card to size at at (its top-left), both in board units, its content at scale. */
  onResize: (cardId: string, at: [number, number], size: [number, number], scale: number) => void
}) {
  const cards = (state.snapshot?.cards ?? []).filter((c) => !c.dismissed)
  // where a card is while the person drags it, and after the drop until friday.db's copy (card.at) catches up
  const held = useRef(new Map<string, [number, number]>())
  for (const c of cards) {
    const h = held.current.get(c.id)
    if (h && c.at && c.at[0] === h[0] && c.at[1] === h[1]) held.current.delete(c.id)
  }
  // the size and scale a card is resized to, until friday.db's copy (card.size, card.scale) catches up
  const heldSize = useRef(new Map<string, [number, number, number]>())
  for (const c of cards) {
    const h = heldSize.current.get(c.id)
    if (h && c.size && c.size[0] === h[0] && c.size[1] === h[1] && c.scale === h[2]) heldSize.current.delete(c.id)
  }
  const sizes = useRef(new Map<string, [number, number, number] | null>())
  sizes.current = new Map(cards.map((c) => [c.id, heldSize.current.get(c.id) ?? (c.size ? [c.size[0], c.size[1], c.scale] : null)]))
  // a card's content scale: the person's corner resize, else the scale it was created at for the zoom (answers.ts
  // cardScale). A whole-board card does not zoom with the board, so it keeps 1.
  const scales = useRef(new Map<string, number>())
  scales.current = new Map(cards.map((c) => [c.id, sizes.current.get(c.id)?.[2] ?? (c.anchor.length ? c.scale : 1)]))
  const kOf = (id: string) => scales.current.get(id) ?? 1
  const saved = useRef(new Map<string, [number, number] | null>())
  saved.current = new Map(cards.map((c) => [c.id, c.at]))
  const atOf = (id: string) => held.current.get(id) ?? saved.current.get(id) ?? null
  const placed = useRef(new Map<string, Placement>())
  const now = useNow((state.snapshot?.runs ?? []).some(isLive))
  const els = useRef(new Map<string, HTMLElement>())
  const shown = useRef(new Map<string, SpringState>())
  const leaders = useRef<SVGSVGElement>(null)
  const order = useRef<string[]>([])
  order.current = cards.map((c) => c.id)
  const anchors = useRef(new Map<string, string[]>())
  for (const c of cards) anchors.current.set(c.id, c.anchor)
  const avoidRef = useRef(avoid)
  avoidRef.current = avoid
  // a card whose place changes while its shapes stay put (an agent's patch took it) glides there from where it stood:
  // an offset in board units that springs to zero, so a pan meanwhile still moves it with the board
  const last = useRef(new Map<string, { x: number; y: number; ax: number; ay: number; zoom: number; drawnX: number; drawnY: number }>())
  const moves = useRef(new Map<string, { dx: number; dy: number; s: SpringState }>())
  // each card's size in its own px (the zoom does not change it), measured again only after its ResizeObserver reports
  const boxes = useRef(new WeakMap<Element, [number, number]>())
  const observer = useRef<ResizeObserver | null>(null)
  const watch = () => (observer.current ??= new ResizeObserver((entries) => {
    for (const e of entries) boxes.current.delete(e.target)
    place()
  }))
  // --an-z sizes the resize handles in screen px, and a write restyles the card's whole content: a zoom writes it at once
  // only on the focused or resizing card, whose handles show; the others (grab zones only) get it when the zoom rests
  const zooms = useRef(new WeakMap<HTMLElement, number>())
  const rest = useRef(0)
  const writeZ = (el: HTMLElement) => el.style.setProperty('--an-z', String(zooms.current.get(el)))
  // one leader line and dot per card, changed in place
  const lines = useRef(new Map<string, Element[]>())
  const drawLeader = (id: string, l: NonNullable<Placement['leader']>, a: number, on: boolean) => {
    const svg = leaders.current!
    let pair = lines.current.get(id)
    if (!pair) lines.current.set(id, pair = ['line', 'circle'].map((tag) => svg.appendChild(document.createElementNS(svg.namespaceURI, tag) as Element)))
    const x1 = l.x1.toFixed(1), y1 = l.y1.toFixed(1)
    const set = (el: Element, attrs: Record<string, string>) => {
      for (const name in attrs) el.setAttribute(name, attrs[name])
      el.toggleAttribute('data-on', on)
    }
    set(pair[0], { x1, y1, x2: (l.x1 + (l.x2 - l.x1) * a).toFixed(1), y2: (l.y1 + (l.y2 - l.y1) * a).toFixed(1) })
    set(pair[1], { cx: x1, cy: y1, r: '3', opacity: a.toFixed(3) })
  }

  const place = () => {
    const view = editor.viewSize(), zoom = editor.viewport.zoom
    const host = layer.current
    // every size is read before the first style write: a read after a write lays the page out again, once per card
    const leftInset = sidebarClear(host)
    for (const el of els.current.values()) if (!boxes.current.has(el)) boxes.current.set(el, [el.offsetWidth, el.offsetHeight])
    if (host && host.dataset.theme !== editor.theme) {
      const c = handleColors(editor.theme)
      host.dataset.theme = editor.theme
      host.style.setProperty('--an-accent', c.accent)
      host.style.setProperty('--an-handle-fill', c.handleFill)
    }
    const taken: TakenRect[] = avoidRef.current.map((id) => selectionRect(editor, [id])).filter((n): n is Rect => !!n)
    // the other shapes on the board, on screen, found once for all the cards: a leader never runs through one. Arrows,
    // lines and bound text are not shapes here
    let shapes: { id: string; r: Rect }[] | null = null
    const obstacles = (anchor: readonly string[], box: Rect) => {
      shapes ??= editor.scene.elements.flatMap((el) => {
        if (el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw' || ('containerId' in el && el.containerId)) return []
        const r = selectionRect(editor, [el.id])
        return r ? [{ id: el.id, r }] : []
      })
      // a frame or a box drawn around the shapes holds them; it is not in the way
      const own = new Set(anchor)
      return shapes.filter(({ id, r }) => !own.has(id) && !(r.x <= box.x && r.y <= box.y && r.x + r.w >= box.x + box.w && r.y + r.h >= box.y + box.h)).map((o) => o.r)
    }
    const led = new Set<string>(), glides: SpringState[] = []
    // the cards the person placed go first: the cards friday places step around them
    const ids = [...order.current].sort((a, b) => Number(!atOf(a)) - Number(!atOf(b)))
    for (const id of ids) {
      const el = els.current.get(id)
      if (!el) continue
      const [w, h] = boxes.current.get(el)!
      const anchor = anchors.current.get(id) ?? []
      const box = anchor.length ? selectionRect(editor, anchor) : null
      const at = atOf(id)
      let p: Placement
      if (at) {
        const [x, y] = editor.worldToScreen(at[0], at[1]), s = zoom
        p = { x, y, s, side: 'placed', leader: box ? leaderBetween(box, { x, y, w: w * s, h: h * s }) : null }
        const m = moves.current.get(id)
        if (m) { cancelAnimationFrame(m.s.raf); moves.current.delete(id) }
      } else p = placeCard(box, h, zoom, view, taken, w, box ? obstacles(anchor, box) : [], kOf(id), leftInset)
      placed.current.set(id, p)
      const was = last.current.get(id)
      if (!at && box && was && was.zoom === zoom && Math.hypot(was.ax - box.x, was.ay - box.y) < 0.5 && Math.hypot(was.x - p.x, was.y - p.y) > 0.5) {
        const m = moves.current.get(id) ?? { dx: 0, dy: 0, s: { x: 0, v: 0, raf: 0 } }
        m.dx = (was.drawnX - p.x) / zoom; m.dy = (was.drawnY - p.y) / zoom; m.s.x = 1; m.s.v = 0
        moves.current.set(id, m)
        glides.push(m.s)
      }
      const m = moves.current.get(id), ox0 = m ? m.dx * zoom * m.s.x : 0, oy0 = m ? m.dy * zoom * m.s.x : 0
      last.current.set(id, { x: p.x, y: p.y, ax: box?.x ?? 0, ay: box?.y ?? 0, zoom, drawnX: p.x + ox0, drawnY: p.y + oy0 })
      p.x += ox0; p.y += oy0
      if (p.leader) { p.leader.x2 += ox0; p.leader.y2 += oy0 }
      const a = Math.max(0, Math.min(1, shown.current.get(id)?.x ?? 1))
      const k = p.s * (0.96 + 0.04 * a)
      const [ox, oy] = origin(p.side, w, h, kOf(id))
      const from = ox + 'px ' + oy + 'px'
      if (el.style.transformOrigin !== from) el.style.transformOrigin = from
      el.style.transform = 'translate(' + (p.x - ox * (1 - p.s)).toFixed(2) + 'px,' + (p.y - oy * (1 - p.s)).toFixed(2) + 'px) scale(' + k.toFixed(4) + ')'
      el.style.opacity = a.toFixed(3)
      const z = zooms.current.get(el)
      zooms.current.set(el, p.s)
      if (z === undefined || el.matches('[data-focus], [data-resizing]')) writeZ(el)
      else if (z !== p.s) {
        clearTimeout(rest.current)
        rest.current = window.setTimeout(() => els.current.forEach(writeZ), 120)
      }
      cardRects.set(id, { x: p.x + ox * (p.s - k), y: p.y + oy * (p.s - k), w: w * k, h: h * k })
      taken.push({ x: p.x - ox0, y: p.y - oy0, w: w * p.s, h: h * p.s, viewport: p.side === 'viewport' })
      if (p.leader && leaders.current) {
        drawLeader(id, p.leader, a, el.matches(':hover, :focus-within, [data-focus], [data-dragging]'))
        led.add(id)
      }
    }
    for (const [id, pair] of lines.current) if (!led.has(id)) { pair.forEach((n) => n.remove()); lines.current.delete(id) }
    // started last: it reads the spring from the styles, and under reduced motion it places again at once
    for (const s of glides) springTo(s, 0, () => place(), { pair: readSpring('--fd-spring-soft', [260, 24]), eps: 0.002 })
  }
  useOnFrame(editor, place)
  // a commit that adds, moves or focuses a card places it before it is painted; a change of size alone comes from the
  // ResizeObserver, and the board's own changes from its frames
  useLayoutEffect(place, [state.snapshot?.cards, avoid, focused])

  const register = (id: string, el: HTMLElement | null) => {
    const was = els.current.get(id)
    if (was === el) return
    if (was) watch().unobserve(was)
    if (!el) { els.current.delete(id); cardRects.delete(id); return }
    watch().observe(el)
    els.current.set(id, el)
    // a new card springs in from where its leader meets it
    const s: SpringState = { x: 0, v: 0, raf: 0 }
    shown.current.set(id, s)
    springTo(s, 1, () => place(), { pair: readSpring('--fd-spring-fade', [420, 32]), eps: 0.002 })
  }
  const dismiss = (id: string) => {
    const s = shown.current.get(id), el = els.current.get(id)
    if (el) el.style.pointerEvents = 'none'
    if (!s) return onDismiss(id)
    springTo(s, 0, () => place(), { pair: readSpring('--fd-spring-fade', [420, 32]), eps: 0.002, onRest: () => onDismiss(id) })
  }
  // the board moves wherever the pointer is: a wheel or pinch over a card pans or zooms it (a card never scrolls; a long
  // answer expands in place), and a middle press or a Space press on a card starts a pan
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = layer.current
    if (!el) return
    // a resized card whose text runs past its height scrolls its body instead, and stops at its ends
    const wheel = (e: WheelEvent) => { if (!wheelInScroller(e, el)) editor.wheel(e) }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [editor])
  // a card's text selects and copies as text: ⌘C with text selected in a card copies that text, not the board's
  // selected shapes (editor.ts onCopy), and a press outside the cards lets go of it (the board's press keeps focus)
  useEffect(() => {
    const inCard = () => {
      const s = document.getSelection(), n = s?.anchorNode
      return !!s && !s.isCollapsed && !!(n instanceof Element ? n : n?.parentElement)?.closest('.acard')
    }
    const copy = (e: ClipboardEvent) => { if (inCard()) e.stopImmediatePropagation() }
    const press = (e: PointerEvent) => { if (!(e.target as Element).closest?.('.acard') && inCard()) document.getSelection()?.removeAllRanges() }
    window.addEventListener('copy', copy, true)
    window.addEventListener('cut', copy, true)
    window.addEventListener('pointerdown', press, true)
    return () => {
      window.removeEventListener('copy', copy, true)
      window.removeEventListener('cut', copy, true)
      window.removeEventListener('pointerdown', press, true)
    }
  }, [])
  useEffect(() => () => {
    shown.current.forEach((s) => cancelAnimationFrame(s.raf))
    moves.current.forEach((m) => cancelAnimationFrame(m.s.raf))
  }, [])

  /**
   * Dragging anywhere on an unfocused card (except its interactive controls) drags it; on a focused card, pressing its
   * text selects and copies instead, while its padding and edges still drag. Past 3 px the card follows the pointer in
   * board units (so a pan or a zoom meanwhile keeps it under the pointer), and the drop saves where it is.
   */
  const drag = (id: string, e: ReactPointerEvent<HTMLElement>) => {
    const host = layer.current?.getBoundingClientRect(), p = placed.current.get(id)
    if (e.button !== 0 || !host || !p) return
    const grip = (e.target as HTMLElement).dataset?.handle as CardHandle | undefined
    if (grip) return resize(id, grip, e, host, p)
    if ((e.target as Element).closest(focused === id ? NOT_A_HANDLE : CARD_CONTROL)) return
    e.preventDefault()
    const el = e.currentTarget, pointer = (ev: { clientX: number; clientY: number }) => editor.screenToWorld(ev.clientX - host.left, ev.clientY - host.top)
    const [gx, gy] = pointer(e.nativeEvent), [cx, cy] = editor.screenToWorld(p.x, p.y), x0 = e.clientX, y0 = e.clientY
    let moved = false
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return
      moved = true
      el.dataset.dragging = ''
      const [x, y] = pointer(ev)
      held.current.set(id, [cx + x - gx, cy + y - gy])
      place()
    }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      delete el.dataset.dragging
      const at = held.current.get(id)
      if (moved && at) onMove(id, at)
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  /**
   * A press on a card's handle resizes it (answers.ts resizeBox): the opposite side stays put; a corner scales the card and
   * its text, a side (or a corner with Shift) reflows the text. The drop saves its size, its scale and its top-left.
   */
  const resize = (id: string, handle: CardHandle, e: ReactPointerEvent<HTMLElement>, host: DOMRect, p: Placement) => {
    e.preventDefault()
    const el = e.currentTarget, pointer = (ev: { clientX: number; clientY: number }) => editor.screenToWorld(ev.clientX - host.left, ev.clientY - host.top)
    const [x, y] = atOf(id) ?? editor.screenToWorld(p.x, p.y), start = { x, y, w: el.offsetWidth, h: el.offsetHeight }, k = kOf(id)
    const [gx, gy] = pointer(e.nativeEvent)
    let last: (Rect & { k: number }) | null = null
    el.setPointerCapture(e.pointerId)
    el.dataset.resizing = handle
    const move = (ev: PointerEvent) => {
      const [px, py] = pointer(ev)
      last = resizeBox(start, k, handle, px - gx, py - gy, ev.shiftKey)
      held.current.set(id, [last.x, last.y])
      // the saved height is the card's height with its Details closed: the open Details add to it at the card's scale (CardView)
      const base = Math.max(1, last.h - (parseFloat(el.style.getPropertyValue('--an-extra')) || 0) * last.k)
      heldSize.current.set(id, [last.w, base, last.k])
      sizes.current.set(id, [last.w, base, last.k])
      el.dataset.sized = ''
      el.style.width = last.w + 'px'
      el.style.setProperty('--an-base', base + 'px')
      el.style.setProperty('--an-k', String(last.k))
      place()
    }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      delete el.dataset.resizing
      const s = sizes.current.get(id)
      if (last && s) onResize(id, [last.x, last.y], [s[0], s[1]], s[2])
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  const all = editor.scene.elements as readonly ShapeLike[]
  return (
    <div ref={layer} className="answer-layer" style={HANDLE_VARS} onPointerDownCapture={(e) => { if (editor.panFrom(e.nativeEvent)) e.stopPropagation() }}>
      <svg ref={leaders} className="an-leaders" aria-hidden="true" />
      {cards.map((c) => (
        <CardView key={c.id} card={c} size={sizes.current.get(c.id) ?? null} scale={kOf(c.id)} placed={!!atOf(c.id)} focused={focused === c.id} replying={replying === c.id} reveal={reveal?.cardId === c.id ? reveal : null} register={register} onFocus={onFocus} onReply={onReply}
          onDismiss={dismiss} onDrag={drag} label={labelOnBoard(c, all)} turns={cardTurns(state, c.id, now)} />
      ))}
    </div>
  )
}

function CardView({ card, size, scale, label, turns, placed, focused, replying, reveal, register, onFocus, onReply, onDismiss, onDrag }: {
  card: AnswerCard
  /** Its size in board units (its height with Details closed) and its content's scale once the person resized it; else its answer sets its width and its height. */
  size: [number, number, number] | null
  /** Its content's scale (answers.ts cardScale): an unresized card's width and text grow by it. */
  scale: number
  label: string
  turns: CardTurn[]
  /** The person dragged or resized it: it stays at its spot on the board. */
  placed: boolean
  focused: boolean
  replying: boolean
  reveal: { runId: string | null; n: number } | null
  register: (id: string, el: HTMLElement | null) => void
  onFocus: (id: string) => void
  onReply: (id: string) => void
  onDismiss: (id: string) => void
  onDrag: (id: string, e: ReactPointerEvent<HTMLElement>) => void
}) {
  // stable, so React calls it only when the card mounts and unmounts (register reads refs only)
  const node = useRef<HTMLElement | null>(null)
  const ref = useCallback((el: HTMLElement | null) => { node.current = el; register(card.id, el) }, [card.id])
  // the turns whose "Details" are open: the card widens for the text it shows. A follow-up collapses the turns before it.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  // the card morphs with its content: its height follows the details as they spring (Details), and its width springs
  // on the same spring to the width the shown text asks for. A resized card keeps the person's width and its height
  // with Details closed; the open Details add their height to it, frame by frame (--an-extra, in the body's units: the
  // card's CSS scales it by the body's zoom, --an-k)
  const extra = useRef(new Map<string, number>())
  const grow = useCallback((runId: string, h: number) => {
    extra.current.set(runId, h)
    let sum = 0
    extra.current.forEach((x) => { sum += x })
    node.current?.style.setProperty('--an-extra', sum.toFixed(2) + 'px')
  }, [])
  const width = size ? null : cardWidth(turns.map((t) => shownAnswer(t, open.has(t.runId))), turns.map((t) => t.question)) * scale
  const W = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  useLayoutEffect(() => {
    const el = node.current
    if (width === null || !el) { cancelAnimationFrame(W.current.raf); W.current.x = 0; return }
    springTo(W.current, width, (x) => { el.style.width = x.toFixed(2) + 'px' }, { pair: readSpring('--fd-spring-soft', [260, 24]), eps: 0.2, animate: W.current.x > 0 })
  }, [width])
  useEffect(() => () => cancelAnimationFrame(W.current.raf), [])
  useEffect(() => setOpen(new Set()), [turns.length])
  useEffect(() => {
    if (!reveal) return
    setOpen(new Set(reveal.runId ? [reveal.runId] : []))
    const body = node.current?.querySelector<HTMLElement>('.an-body'), item = reveal.runId && node.current?.querySelector<HTMLElement>('.an-item[data-run="' + reveal.runId + '"]')
    if (!body) return
    // a resized card scrolls: keep the turn at the top while its Details spring open and the room to scroll grows
    let raf = 0, n = 0
    const pin = () => {
      const k = body.getBoundingClientRect().height / body.offsetHeight || 1
      body.scrollTop = item ? body.scrollTop + (item.getBoundingClientRect().top - body.getBoundingClientRect().top) / k : 0
      if (++n < 45) raf = requestAnimationFrame(pin)
    }
    pin()
    return () => cancelAnimationFrame(raf)
  }, [reveal?.n])
  // the newest turn offers Reply once its answer is in
  const working = turns.some((t) => t.status === 'working')
  const body = useRef<HTMLDivElement>(null)
  const follow = useFollowNewTurn(body, turns.length, working)
  const toggle = (runId: string) => setOpen((f) => { const n = new Set(f); if (n.has(runId)) n.delete(runId); else n.add(runId); return n })
  return (
    <section ref={ref} className="acard" aria-label={'Answer about ' + label} data-card={card.id} style={size ? { width: size[0], '--an-base': size[1] + 'px', '--an-k': size[2] } as CSSProperties : scale !== 1 ? { '--an-k': scale } as CSSProperties : undefined}
      data-sized={size ? '' : undefined} data-focus={focused || undefined} data-replying={replying || undefined} data-placed={placed || undefined} data-viewport={card.anchor.length ? undefined : ''}
      onPointerDown={(e) => { onFocus(card.id); onDrag(card.id, e) }}>
      {/* the card's tools float at its top right, beside the prompt, on hover or focus: the leader already names the shapes */}
      <header className="an-head">
        <MorphTooltip className="an-tools" side="top" aria-label="Card"
          tools={[{ id: 'close', label: 'Hide', icon: Icons.close }]}
          onValueChange={() => onDismiss(card.id)} />
      </header>
      {/* capture: a press on a prompt's "more" stops there, and must still hand the scroll to the person */}
      <div ref={body} className="an-body" onWheel={follow.release} onPointerDownCapture={follow.release} onKeyDown={follow.release}>
        {turns.map((t, i) => (
          <Turn key={t.runId} turn={t} open={open.has(t.runId)} onToggle={() => toggle(t.runId)} grow={grow}
            reply={i === turns.length - 1 && !working ? () => onReply(card.id) : null} />
        ))}
      </div>
      {/* the resize handles: a rectangle's selection outline, its corner handles, and its sides as grab zones */}
      <i className="an-frame" aria-hidden="true" />
      {HANDLES.map((h) => <i key={h} className="an-grip" data-handle={h} aria-hidden="true" />)}
    </section>
  )
}

/**
 * One turn in two zones: the question in a soft pill at the top, and under it the answer: the headline in large type,
 * the rest of the answer once "Details" opens it, and a footer with Details and Reply. While it works, the activity
 * line shows under the headline as it streams in. The last turn's footer holds Reply (as ⌘E on a focused card), shown
 * on hover or focus in space the footer already has.
 */
export function Turn({ turn, open, onToggle, grow, reply }: { turn: CardTurn; open: boolean; onToggle: () => void; grow: (runId: string, h: number) => void; reply: (() => void) | null }) {
  const ok = turn.status === 'done' || turn.status === 'working'
  // a reply that opens with code has no headline: its details show at once
  const shown = open || !turn.headline
  const more = !!turn.headline && !!turn.details && turn.status !== 'working'
  return (
    <article className="an-item" data-run={turn.runId} data-status={turn.status}>
      <Prompt text={turn.question} />
      <div className="an-res">
        {turn.headline && <div className="an-hl"><Markdown text={turn.headline} /></div>}
        {turn.status !== 'done' && (
          <p className="an-meta">
            <span data-on={turn.busy || undefined} aria-hidden={!turn.busy}><i className="an-spin" />{turn.busy ? turn.activity : ''}</span>
            <span data-on={!turn.busy || undefined} aria-hidden={turn.busy} className={ok ? 'an-ok' : 'an-off'}>
              {ok ? Icons.check : turn.status === 'failed' ? Icons.alert : Icons.stop}{turn.busy ? '' : turn.activity}
            </span>
          </p>
        )}
        {turn.details && <Details text={turn.details} open={shown} grow={(h) => grow(turn.runId, h)} />}
        {(more || reply) && (
          <div className="an-row">
            {more && <button type="button" className="an-more" data-open={open || undefined} aria-expanded={open} onClick={onToggle}>{Icons.chevronDown}{open ? 'Hide details' : 'Details'}</button>}
            {reply && (
              <button type="button" className="an-reply" onClick={reply} title="Reply  ⌘E">{Icons.reply}Reply<kbd className="an-kbd">⌘E</kbd></button>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

/**
 * The question, cut at two lines. When it runs past them, "more" shows the whole of it and "less" cuts it again. The
 * button sits right after the last words that show. The press stays on the button: it never drags the card.
 * The height moves between the two on a CSS transition, so a second press turns it around from where it is. The text
 * stays unclamped until the move ends; the clamp, its ellipsis and the button's place come back then.
 */
function Prompt({ text }: { text: string }) {
  const q = useRef<HTMLParagraphElement>(null)
  const [full, setFull] = useState(false)
  const [moving, setMoving] = useState(false)
  const [cut, setCut] = useState(false)
  const [tuck, setTuck] = useState(0)
  /** The height on screen when the button was pressed, in the question's own px. */
  const from = useRef('')
  // measured again whenever the card's width or scale changes the lines (the device-pixel box follows the zoom)
  useLayoutEffect(() => {
    const el = q.current
    if (!el || moving) return
    el.style.height = ''
    const ro = new ResizeObserver(() => {
      if (!full) setCut(el.scrollHeight > el.clientHeight + 1)
      // a cut line ends in an ellipsis, which no text rect counts: 10 px of --fd-text-xs
      setTuck(Math.max(0, spaceAfterText(el) - (full ? 0 : 10)))
    })
    ro.observe(el, { box: 'device-pixel-content-box' })
    return () => ro.disconnect()
  }, [text, full, moving])
  useLayoutEffect(() => {
    const el = q.current
    if (!el || !from.current) return
    el.style.height = ''
    el.toggleAttribute('data-full', full)
    const to = getComputedStyle(el).height
    el.setAttribute('data-full', '')
    el.style.height = from.current
    void el.offsetHeight
    el.style.height = to
    // reduced motion, or nowhere to go: no transition starts, so none will end
    if (!el.getAnimations().length) setMoving(false)
  }, [full])
  const toggle = () => {
    from.current = getComputedStyle(q.current!).height
    // the button waits in its own lane while the lines pass it
    setTuck(0)
    setMoving(true)
    setFull(!full)
  }
  return (
    <div className="an-prompt">
      <p ref={q} className="an-q" data-full={full || moving || undefined} title={text}
        onTransitionEnd={(e) => { if (e.propertyName === 'height') setMoving(false) }}>{text}</p>
      {cut && (
        <button type="button" className="an-expand" style={{ left: -tuck }} aria-expanded={full} onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); toggle() }}>{full ? 'less' : 'more'}</button>
      )}
    </div>
  )
}

/** The empty width after the text on the last line that shows, in the element's own px. Its lines are 18 px. */
function spaceAfterText(el: HTMLElement) {
  const box = el.getBoundingClientRect(), k = box.width / el.offsetWidth, text = document.createRange()
  text.selectNodeContents(el)
  const ends = Array.from(text.getClientRects(), (r) => {
    const y = r.top + r.height / 2
    return y > box.bottom - 18 * k && y < box.bottom ? r.right : box.left
  })
  return (box.right - Math.max(box.left, ...ends)) / k
}

/**
 * A turn's details: the rest of the answer as markdown (code highlighted). Closed, it takes no room; it
 * opens and closes in place on a spring (--fd-spring-soft), and its height follows the text as it reflows. It reports
 * that height on every frame (grow), so a resized card grows and shrinks with it.
 */
function Details({ text, open, grow }: { text: string; open: boolean; grow: (h: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const H = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  const fit = useRef(() => {})
  fit.current = () => {
    const b = box.current, i = inner.current
    if (!b || !i) return
    springTo(H.current, open ? i.offsetHeight : 0, (x) => { b.style.height = x.toFixed(2) + 'px'; grow(x) }, { pair: readSpring('--fd-spring-soft', [260, 24]), eps: 0.2 })
  }
  useLayoutEffect(() => fit.current(), [text, open])
  // the card widens as the details open, and a code block's colours arrive later: both change the height
  useEffect(() => {
    const ro = new ResizeObserver(() => fit.current())
    if (inner.current) ro.observe(inner.current)
    return () => { ro.disconnect(); cancelAnimationFrame(H.current.raf); grow(0) }
  }, [])
  return (
    <div ref={box} className="an-a" data-open={open || undefined} inert={!open}>
      <div ref={inner} className="an-a-in">
        <div className="an-md"><Markdown text={text} /></div>
      </div>
    </div>
  )
}

/**
 * A card whose body scrolls (a resized card) follows a reply as it arrives: when a new turn joins the chain, the body
 * scrolls down on --fd-spring-soft until that turn's end (its footer) shows, or its question reaches the top when
 * the turn is taller than the body. It keeps following while the answer streams in and stops once the turn is answered.
 * A wheel, a press or a key in the body hands the scroll to the person: it no longer moves while they read an earlier
 * turn. Reduced motion jumps (spring.ts).
 */
function useFollowNewTurn(body: RefObject<HTMLDivElement | null>, count: number, working: boolean) {
  const S = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  const on = useRef(false)
  const live = useRef(working)
  live.current = working
  const seen = useRef(count)
  const go = useRef(() => {})
  go.current = () => {
    const b = body.current, item = b?.lastElementChild
    if (!b || !item || !on.current) return
    const done = () => { if (!live.current) on.current = false }
    // the body's own px per screen px: the card's zoom transform and its content scale both apply
    const r = b.getBoundingClientRect(), i = item.getBoundingClientRect(), f = r.height ? b.clientHeight / r.height : 1
    const pad = parseFloat(getComputedStyle(b).paddingBottom) || 0
    const max = b.scrollHeight - b.clientHeight
    const target = Math.min(max, b.scrollTop + Math.min((i.top - r.top) * f, (i.bottom - r.bottom) * f + pad))
    if (target <= b.scrollTop + 0.5) return done()
    if (!S.current.raf) { S.current.x = b.scrollTop; S.current.v = 0 }
    springTo(S.current, target, (x) => { b.scrollTop = x }, { pair: readSpring('--fd-spring-soft', [260, 24]), eps: 0.5, onRest: done })
  }
  useLayoutEffect(() => {
    if (count > seen.current) { on.current = true; requestAnimationFrame(() => go.current()) }
    seen.current = count
  }, [count])
  // the new turn grows as its answer streams and its Details row arrives: follow it
  useEffect(() => {
    const b = body.current
    if (!b) return
    const ro = new ResizeObserver(() => { if (on.current) go.current() })
    for (const c of Array.from(b.children)) ro.observe(c)
    return () => ro.disconnect()
  }, [count])
  useEffect(() => { if (!working && on.current) go.current() }, [working])
  useEffect(() => () => cancelAnimationFrame(S.current.raf), [])
  const release = useCallback(() => {
    if (!on.current) return
    on.current = false
    cancelAnimationFrame(S.current.raf)
    S.current.raf = 0
  }, [])
  return { release }
}

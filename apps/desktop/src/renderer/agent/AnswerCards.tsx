import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import type { AnswerCard } from '../../bridge/types'
import type { Editor } from '../canvas/editor'
import { HANDLE_HIT, HANDLE_SIZE, SELECTION_PAD, SIDE_GRAB, handleColors } from '../canvas/render'
import { MorphTooltip } from '../components/MorphTooltip'
import { Icons } from '../ui/icons'
import type { ShapeLike } from '../../shared/shapes'
import { CLAMP_LINES, LINE, cardTurns, cardWidth, labelOnBoard, leaderBetween, placeCard, resizeBox, shownAnswer, splitFullAnswer, type CardHandle, type CardTurn, type Placement, type Rect } from './answers'
import { Markdown } from './Markdown'
import { selectionRect, useOnFrame } from './AskPopover'
import { isLive, type ChatState } from './chat'
import { readSpring, springTo, type SpringState } from './spring'
import { useNow } from './useAgentChat'

/** The point a card w × h px grows from: where its leader meets it (a placed card grows from its top-left). */
const origin = (side: Placement['side'], w: number, h: number) =>
  side === 'right' ? [0, 54] : side === 'left' ? [w, 54] : side === 'below' ? [w / 2, 0] : side === 'above' ? [w / 2, h] : [0, 0]

/** What a press on a card leaves alone instead of dragging it: its text, its buttons and its reply field. */
const NOT_A_HANDLE = 'button, a, input, textarea, .an-q, .an-a, .an-reply'

/** A card's resize handles, as a rectangle's: four sides, then four corners on top of them. */
const HANDLES: CardHandle[] = ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw']

/** The board's handle measurements in screen px (render.ts); the card's CSS divides them by the zoom (--an-z). */
const HANDLE_VARS = { '--an-pad': SELECTION_PAD + 'px', '--an-handle': HANDLE_SIZE + 'px', '--an-hit': HANDLE_HIT.mouse + 'px', '--an-grab': SIDE_GRAB + 'px' } as CSSProperties

/**
 * The answer cards: one floating card per open card in the chat, over the canvas but not on the board. Each sits beside
 * the shapes it was asked about with a hairline leader and a dot on their edge (a whole-board card sits at the bottom
 * left), moves with the canvas, and scales with the zoom exactly as a shape does (answers.ts placeCard). The person can drag a
 * card by its header or edges, or pin it where it stands: it then stays at that spot on the board (card.at, saved in
 * friday.db), friday never places it again, and its leader takes the shortest way to the shapes. Positions are written
 * on every frame the canvas draws, never by React, so a pan never waits for a render. The person resizes a card by its
 * handles as they resize a rectangle: it keeps that size (card.size, saved in friday.db), its text reflows and its body
 * scrolls.
 */
export function AnswerCards({ editor, state, avoid, focused, replying, onFocus, onReply, onDismiss, onMove, onResize }: {
  editor: Editor
  state: ChatState
  /** Shapes the agent added or moved on this board: no card covers them, and a patch that brings one moves the card. */
  avoid: readonly string[]
  focused: string | null
  /** The card the ask box is replying to: its reply field steps aside for the box. */
  replying: string | null
  onFocus: (cardId: string) => void
  onReply: (cardId: string) => void
  onDismiss: (cardId: string) => void
  /** The person put a card at at (its top-left in board units), or unpinned it (null). */
  onMove: (cardId: string, at: [number, number] | null) => void
  /** The person resized a card to size at at (its top-left), both in board units. */
  onResize: (cardId: string, at: [number, number], size: [number, number]) => void
}) {
  const cards = (state.snapshot?.cards ?? []).filter((c) => !c.dismissed)
  // where a card is while the person drags it, and after the drop until friday.db's copy (card.at) catches up
  const held = useRef(new Map<string, [number, number]>())
  for (const c of cards) {
    const h = held.current.get(c.id)
    if (h && c.at && c.at[0] === h[0] && c.at[1] === h[1]) held.current.delete(c.id)
  }
  // the size a card is resized to, until friday.db's copy (card.size) catches up
  const heldSize = useRef(new Map<string, [number, number]>())
  for (const c of cards) {
    const h = heldSize.current.get(c.id)
    if (h && c.size && c.size[0] === h[0] && c.size[1] === h[1]) heldSize.current.delete(c.id)
  }
  const sizes = useRef(new Map<string, [number, number] | null>())
  sizes.current = new Map(cards.map((c) => [c.id, heldSize.current.get(c.id) ?? c.size]))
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

  /** The other shapes on the board, on screen: a leader never runs through one. Arrows, lines and bound text are not shapes here. */
  const obstacles = (anchor: readonly string[], box: Rect) => {
    const own = new Set(anchor)
    const out: Rect[] = []
    for (const el of editor.scene.elements) {
      if (own.has(el.id) || el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw' || ('containerId' in el && el.containerId)) continue
      const r = selectionRect(editor, [el.id])
      // a frame or a box drawn around the shapes holds them; it is not in the way
      if (!r || (r.x <= box.x && r.y <= box.y && r.x + r.w >= box.x + box.w && r.y + r.h >= box.y + box.h)) continue
      out.push(r)
    }
    return out
  }

  const place = () => {
    const view = editor.viewSize(), zoom = editor.viewport.zoom
    const host = layer.current
    if (host && host.dataset.theme !== editor.theme) {
      const c = handleColors(editor.theme)
      host.dataset.theme = editor.theme
      host.style.setProperty('--an-accent', c.accent)
      host.style.setProperty('--an-handle-fill', c.handleFill)
    }
    const taken: Rect[] = avoidRef.current.map((id) => selectionRect(editor, [id])).filter((n): n is Rect => !!n)
    let svg = ''
    // the cards the person placed go first: the cards friday places step around them
    const ids = [...order.current].sort((a, b) => Number(!atOf(a)) - Number(!atOf(b)))
    for (const id of ids) {
      const el = els.current.get(id)
      if (!el) continue
      const anchor = anchors.current.get(id) ?? []
      const box = anchor.length ? selectionRect(editor, anchor) : null
      const at = atOf(id), w = el.offsetWidth
      // a card friday places beside its shapes is placed at its resting height: the reply field that opens on hover or a
      // press hangs below it and never moves it out from under the pointer (a whole-board card grows up from the bottom
      // left; a card the person placed stays at its spot and its leader meets the whole card)
      // (a resized card keeps its size: the reply field opens inside it)
      const reply = box && !at && !sizes.current.get(id) ? (el.querySelector('.an-reply') as HTMLElement | null)?.offsetHeight ?? 0 : 0
      const h = el.offsetHeight - reply
      let p: Placement
      if (at) {
        const [x, y] = editor.worldToScreen(at[0], at[1]), s = zoom
        p = { x, y, s, side: 'placed', leader: box ? leaderBetween(box, { x, y, w: w * s, h: h * s }) : null }
        const m = moves.current.get(id)
        if (m) { cancelAnimationFrame(m.s.raf); moves.current.delete(id) }
      } else p = placeCard(box, h, zoom, view, taken, w, box ? obstacles(anchor, box) : [])
      placed.current.set(id, p)
      const was = last.current.get(id)
      if (!at && box && was && was.zoom === zoom && Math.hypot(was.ax - box.x, was.ay - box.y) < 0.5 && Math.hypot(was.x - p.x, was.y - p.y) > 0.5) {
        const m = moves.current.get(id) ?? { dx: 0, dy: 0, s: { x: 0, v: 0, raf: 0 } }
        m.dx = (was.drawnX - p.x) / zoom; m.dy = (was.drawnY - p.y) / zoom; m.s.x = 1; m.s.v = 0
        moves.current.set(id, m)
        springTo(m.s, 0, () => place(), { pair: readSpring('--fd-spring-soft', [260, 24]), eps: 0.002 })
      }
      const m = moves.current.get(id), ox0 = m ? m.dx * zoom * m.s.x : 0, oy0 = m ? m.dy * zoom * m.s.x : 0
      last.current.set(id, { x: p.x, y: p.y, ax: box?.x ?? 0, ay: box?.y ?? 0, zoom, drawnX: p.x + ox0, drawnY: p.y + oy0 })
      p.x += ox0; p.y += oy0
      if (p.leader) { p.leader.x2 += ox0; p.leader.y2 += oy0 }
      const a = Math.max(0, Math.min(1, shown.current.get(id)?.x ?? 1))
      const k = p.s * (0.96 + 0.04 * a)
      const [ox, oy] = origin(p.side, w, h)
      el.style.transformOrigin = ox + 'px ' + oy + 'px'
      el.style.transform = 'translate(' + (p.x - ox * (1 - p.s)).toFixed(2) + 'px,' + (p.y - oy * (1 - p.s)).toFixed(2) + 'px) scale(' + k.toFixed(4) + ')'
      el.style.opacity = a.toFixed(3)
      el.style.setProperty('--an-z', String(zoom))
      taken.push({ x: p.x - ox0, y: p.y - oy0, w: w * p.s, h: h * p.s })
      if (!p.leader) continue
      const l = p.leader, on = el.matches(':hover, :focus-within, [data-focus], [data-dragging]') ? ' data-on=""' : ''
      const x2 = l.x1 + (l.x2 - l.x1) * a, y2 = l.y1 + (l.y2 - l.y1) * a
      svg += '<line x1="' + l.x1.toFixed(1) + '" y1="' + l.y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '"' + on + '/>' +
        '<circle cx="' + l.x1.toFixed(1) + '" cy="' + l.y1.toFixed(1) + '" r="3" opacity="' + a.toFixed(3) + '"' + on + '/>'
    }
    if (leaders.current) leaders.current.innerHTML = svg
  }
  useOnFrame(editor, place)
  useLayoutEffect(place)
  useEffect(() => {
    const ro = new ResizeObserver(() => place())
    els.current.forEach((el) => ro.observe(el))
    return () => ro.disconnect()
  })

  const register = (id: string, el: HTMLElement | null) => {
    if (!el) { els.current.delete(id); return }
    if (els.current.get(id) === el) return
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
    // a resized card whose text runs past its height scrolls its body instead, until the body reaches its end
    const wheel = (e: WheelEvent) => {
      const body = (e.target as Element).closest?.('.acard[data-sized] .an-body') as HTMLElement | null
      if (body && !e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX) &&
        (e.deltaY < 0 ? body.scrollTop > 0 : body.scrollTop + body.clientHeight < body.scrollHeight - 1)) return
      editor.wheel(e)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [editor])
  useEffect(() => () => {
    shown.current.forEach((s) => cancelAnimationFrame(s.raf))
    moves.current.forEach((m) => cancelAnimationFrame(m.s.raf))
  }, [])

  /**
   * A press on a card's header or edges drags it: past 3 px the card follows the pointer in board units (so a pan or a
   * zoom meanwhile keeps it under the pointer), and the drop saves where it is. A press on its text, buttons or reply
   * field does what it always did.
   */
  const drag = (id: string, e: ReactPointerEvent<HTMLElement>) => {
    const host = layer.current?.getBoundingClientRect(), p = placed.current.get(id)
    if (e.button !== 0 || !host || !p) return
    const grip = (e.target as HTMLElement).dataset?.handle as CardHandle | undefined
    if (grip) return resize(id, grip, e, host, p)
    if ((e.target as Element).closest(NOT_A_HANDLE)) return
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
   * A press on a card's handle resizes it as a rectangle is resized (answers.ts resizeBox): the opposite side stays put,
   * Shift keeps the aspect ratio, and the text reflows to the new width. The drop saves its size and its top-left.
   */
  const resize = (id: string, handle: CardHandle, e: ReactPointerEvent<HTMLElement>, host: DOMRect, p: Placement) => {
    e.preventDefault()
    const el = e.currentTarget, pointer = (ev: { clientX: number; clientY: number }) => editor.screenToWorld(ev.clientX - host.left, ev.clientY - host.top)
    const [x, y] = atOf(id) ?? editor.screenToWorld(p.x, p.y), start = { x, y, w: el.offsetWidth, h: el.offsetHeight }
    const [gx, gy] = pointer(e.nativeEvent)
    let last: Rect | null = null
    el.setPointerCapture(e.pointerId)
    el.dataset.resizing = handle
    const move = (ev: PointerEvent) => {
      const [px, py] = pointer(ev)
      last = resizeBox(start, handle, px - gx, py - gy, ev.shiftKey)
      held.current.set(id, [last.x, last.y])
      heldSize.current.set(id, [last.w, last.h])
      sizes.current.set(id, [last.w, last.h])
      el.dataset.sized = ''
      el.style.width = last.w + 'px'
      el.style.height = last.h + 'px'
      place()
    }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      delete el.dataset.resizing
      if (last) onResize(id, [last.x, last.y], [last.w, last.h])
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  /** Pin: the card stays where it stands now, as a drop there would; a pinned card's Unpin gives it back to friday. */
  const pin = (id: string) => {
    if (atOf(id)) { held.current.delete(id); saved.current.set(id, null); onMove(id, null); return place() }
    const p = placed.current.get(id)
    if (!p) return
    const at = editor.screenToWorld(p.x, p.y)
    held.current.set(id, at)
    onMove(id, at)
    place()
  }

  const all = editor.scene.elements as readonly ShapeLike[]
  return (
    <div ref={layer} className="answer-layer" style={HANDLE_VARS} onPointerDownCapture={(e) => { if (editor.panFrom(e.nativeEvent)) e.stopPropagation() }}>
      <svg ref={leaders} className="an-leaders" aria-hidden="true" />
      {cards.map((c) => (
        <CardView key={c.id} card={c} size={sizes.current.get(c.id) ?? null} pinned={!!atOf(c.id)} focused={focused === c.id} replying={replying === c.id} register={register} onFocus={onFocus} onReply={onReply}
          onDismiss={dismiss} onPin={pin} onDrag={drag} label={labelOnBoard(c, all)} turns={cardTurns(state, c.id, now)} />
      ))}
    </div>
  )
}

function CardView({ card, size, label, turns, pinned, focused, replying, register, onFocus, onReply, onDismiss, onPin, onDrag }: {
  card: AnswerCard
  /** Its size in board units once the person resized it; else its answer sets its width and its height. */
  size: [number, number] | null
  label: string
  turns: CardTurn[]
  pinned: boolean
  focused: boolean
  replying: boolean
  register: (id: string, el: HTMLElement | null) => void
  onFocus: (id: string) => void
  onReply: (id: string) => void
  onDismiss: (id: string) => void
  onPin: (id: string) => void
  onDrag: (id: string, e: ReactPointerEvent<HTMLElement>) => void
}) {
  // stable, so React calls it only when the card mounts and unmounts (register reads refs only)
  const ref = useCallback((el: HTMLElement | null) => register(card.id, el), [card.id])
  // the turns whose "Full answer" is open: the card widens for the text it shows
  const [full, setFull] = useState<ReadonlySet<string>>(() => new Set())
  // a card pins once its answer is in: while a turn works, its pin button says so and does nothing
  const working = turns.some((t) => t.status === 'working')
  const toggleFull = (runId: string) => setFull((f) => { const n = new Set(f); if (n.has(runId)) n.delete(runId); else n.add(runId); return n })
  return (
    <section ref={ref} className="acard" aria-label={'Answer about ' + label} data-card={card.id} style={size ? { width: size[0], height: size[1] } : { width: cardWidth(turns.map((t) => shownAnswer(t.answer, full.has(t.runId)))) }}
      data-sized={size ? '' : undefined} data-focus={focused || undefined} data-replying={replying || undefined} data-pinned={pinned || undefined} data-viewport={card.anchor.length ? undefined : ''}
      onPointerDown={(e) => { onFocus(card.id); onDrag(card.id, e) }}>
      <header className="an-head">
        <span className="an-sq" aria-hidden="true" />
        <span className="an-label" title={label}>{label}</span>
        <MorphTooltip className="an-tools" side="top" aria-label="Card"
          tools={[{ id: 'pin', label: pinned ? 'Unpin' : working ? 'Pin here: once the answer finishes' : 'Pin here', icon: Icons.pin, disabled: !pinned && working }, { id: 'close', label: 'Hide', icon: Icons.close }]}
          onValueChange={(id) => (id === 'pin' ? onPin(card.id) : onDismiss(card.id))} />
      </header>
      <div className="an-body">
        {turns.map((t) => <Turn key={t.runId} turn={t} full={full.has(t.runId)} onFull={() => toggleFull(t.runId)} />)}
      </div>
      {/* on hover or focus: the reply field, which opens the ask box under the card (as ⌘E does on a focused card) */}
      {/* the resize handles: a rectangle's selection outline, its corner handles, and its sides as grab zones */}
      <i className="an-frame" aria-hidden="true" />
      {HANDLES.map((h) => <i key={h} className="an-grip" data-handle={h} aria-hidden="true" />)}
      <div className="an-reply">
        <div className="an-reply-clip">
          <button type="button" className="an-reply-in" onClick={() => onReply(card.id)} title="Reply  ⌘E">
            <span className="an-reply-text">Reply…</span><kbd className="an-kbd">⌘E</kbd>
          </button>
        </div>
      </div>
    </section>
  )
}

/** One question and its answer: the activity line crossfades from working to done; the answer streams in. */
function Turn({ turn, full, onFull }: { turn: CardTurn; full: boolean; onFull: () => void }) {
  const ok = turn.status === 'done' || turn.status === 'working'
  return (
    <article className="an-item" data-status={turn.status}>
      <p className="an-q">{turn.question}</p>
      <p className="an-meta">
        <span data-on={turn.busy || undefined} aria-hidden={!turn.busy}><i className="an-spin" />{turn.busy ? turn.activity : ''}</span>
        <span data-on={!turn.busy || undefined} aria-hidden={turn.busy} className={ok ? 'an-ok' : 'an-off'}>
          {ok ? Icons.check : turn.status === 'failed' ? Icons.alert : Icons.stop}{turn.busy ? '' : turn.activity}
        </span>
      </p>
      {turn.answer && <Answer text={turn.answer} full={full} onFull={onFull} />}
    </article>
  )
}

/**
 * The answer, as markdown: each new block fades in as it streams. Past 6 lines it stops with a fade and "Show more",
 * which expands it in place. A long reply's rest (cardReply.ts) sits behind a "Full answer" disclosure instead, which
 * opens it in place under the short answer. Its height follows the text (and the card's width) on a spring (--fd-spring-field), and
 * the expansion on --fd-spring-soft.
 */
function Answer({ text: all, full, onFull }: { text: string; full: boolean; onFull: () => void }) {
  const { head, rest } = splitFullAnswer(all)
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const H = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  const [expanded, setExpanded] = useState(false)
  const [clamped, setClamped] = useState(false)
  const grew = useRef(false)
  const fit = useRef(() => {})
  fit.current = () => {
    const b = box.current, i = inner.current
    if (!b || !i) return
    const h = i.offsetHeight, max = CLAMP_LINES * LINE, open = expanded || !!rest
    const target = open ? h : Math.min(h, max)
    setClamped(!open && h > max + 2)
    if (!grew.current) { grew.current = true; H.current.x = Math.min(target, LINE) }
    springTo(H.current, target, (x) => { b.style.height = x.toFixed(2) + 'px' },
      { pair: readSpring(open ? '--fd-spring-soft' : '--fd-spring-field', open ? [260, 24] : [420, 34]), eps: 0.2 })
  }
  useLayoutEffect(() => fit.current(), [all, expanded, full])
  // the card widens as the answer grows, and a code block's colours arrive later: both change the height
  useEffect(() => {
    const ro = new ResizeObserver(() => fit.current())
    if (inner.current) ro.observe(inner.current)
    return () => { ro.disconnect(); cancelAnimationFrame(H.current.raf) }
  }, [])
  return (
    <>
      <div ref={box} className="an-a" data-clamped={clamped || undefined}>
        <div ref={inner} className="an-a-in">
          <div className="an-md"><Markdown text={head} /></div>
          {rest && full && <div className="an-md an-full"><Markdown text={rest} /></div>}
        </div>
      </div>
      {rest && (
        <button type="button" className="an-more" data-open={full || undefined} aria-expanded={full} onClick={onFull}>{Icons.chevronDown}Full answer</button>
      )}
      {clamped && <button type="button" className="an-more" onClick={() => setExpanded(true)}>{Icons.chevronDown}Show more</button>}
    </>
  )
}

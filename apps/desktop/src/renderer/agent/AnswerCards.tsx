import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AnswerCard } from '../../bridge/types'
import type { Editor } from '../canvas/editor'
import { unionBounds } from '../canvas/geometry'
import { MorphTooltip } from '../components/MorphTooltip'
import { Icons } from '../ui/icons'
import type { ShapeLike } from '../../shared/shapes'
import { CLAMP_LINES, LINE, cardScale, cardTurns, cardWidth, labelOnBoard, placeCard, shownAnswer, splitFullAnswer, type CardTurn, type Placement, type Rect } from './answers'
import { Markdown } from './Markdown'
import { gist, noteElements } from './note'
import { selectionRect, useOnFrame } from './AskPopover'
import { isLive, type ChatState } from './chat'
import { readSpring, springTo, type SpringState } from './spring'
import { useNow } from './useAgentChat'

/** The point a card w px wide grows from: where its leader meets it. */
const origin = (side: Placement['side'], w: number) => (side === 'right' ? [0, 54] : side === 'left' ? [w, 54] : side === 'below' ? [w / 2, 0] : [0, 0])

/**
 * The answer cards: one floating card per open card in the chat, over the canvas but not on the board. Each sits beside
 * the shapes it was asked about with a hairline leader and a dot on their edge (a whole-board card sits at the bottom
 * left), moves with the canvas, and scales with the zoom within 80–120% (answers.ts placeCard). Positions are written
 * on every frame the canvas draws, never by React, so a pan never waits for a render.
 */
export function AnswerCards({ editor, state, avoid, focused, replying, onFocus, onReply, onDismiss, onPin }: {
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
  /** A card was pinned as the note noteId, which is already on the board. */
  onPin: (cardId: string, noteId: string) => void
}) {
  // a pinned card shows as a chip on its note; the chip opens its thread beside the note (while the note is on the board)
  const [threads, setThreads] = useState<ReadonlySet<string>>(() => new Set())
  const open = (state.snapshot?.cards ?? []).filter((c) => !c.dismissed)
  const pinned = open.filter((c) => c.noteId && editor.scene.get(c.noteId))
  const cards = open.filter((c) => !c.noteId || (threads.has(c.id) && editor.scene.get(c.noteId)))
  const chips = useRef(new Map<string, HTMLElement>())
  const notes = useRef(new Map<string, string>())
  notes.current = new Map(pinned.map((c) => [c.id, c.noteId!]))
  const placed = useRef(new Map<string, Placement>())
  const now = useNow((state.snapshot?.runs ?? []).some(isLive))
  const els = useRef(new Map<string, HTMLElement>())
  const shown = useRef(new Map<string, SpringState>())
  const leaders = useRef<SVGSVGElement>(null)
  const order = useRef<string[]>([])
  order.current = cards.map((c) => c.id)
  const anchors = useRef(new Map<string, string[]>())
  for (const c of cards) anchors.current.set(c.id, c.noteId ? [c.noteId] : c.anchor)
  const avoidRef = useRef(avoid)
  avoidRef.current = avoid
  // a card whose place changes while its shapes stay put (an agent's patch took it) glides there from where it stood:
  // an offset in board units that springs to zero, so a pan meanwhile still moves it with the board
  const last = useRef(new Map<string, { x: number; y: number; ax: number; ay: number; zoom: number; drawnX: number; drawnY: number }>())
  const moves = useRef(new Map<string, { dx: number; dy: number; s: SpringState }>())

  const place = () => {
    const view = editor.viewSize(), zoom = editor.viewport.zoom
    // a card never covers a pinned note: the note stands where its card stood
    const taken: Rect[] = [...notes.current.values(), ...avoidRef.current].map((id) => selectionRect(editor, [id])).filter((n): n is Rect => !!n)
    let svg = ''
    for (const id of order.current) {
      const el = els.current.get(id)
      if (!el) continue
      const ids = anchors.current.get(id) ?? []
      const box = ids.length ? selectionRect(editor, ids) : null
      // a card beside its shapes is placed at its resting height: the reply field that opens on hover or a press hangs
      // below it and never moves it out from under the pointer (a whole-board card grows up from the bottom left)
      const reply = box ? (el.querySelector('.an-reply') as HTMLElement | null)?.offsetHeight ?? 0 : 0
      const h = el.offsetHeight - reply, w = el.offsetWidth
      const p = placeCard(box, h, zoom, view, taken, w)
      placed.current.set(id, p)
      const was = last.current.get(id)
      if (box && was && was.zoom === zoom && Math.hypot(was.ax - box.x, was.ay - box.y) < 0.5 && Math.hypot(was.x - p.x, was.y - p.y) > 0.5) {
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
      const [ox, oy] = origin(p.side, w)
      el.style.transformOrigin = ox + 'px ' + oy + 'px'
      el.style.transform = 'translate(' + (p.x - ox * (1 - p.s)).toFixed(2) + 'px,' + (p.y - oy * (1 - p.s)).toFixed(2) + 'px) scale(' + k.toFixed(4) + ')'
      el.style.opacity = a.toFixed(3)
      taken.push({ x: p.x - ox0, y: p.y - oy0, w: w * p.s, h: h * p.s })
      if (!p.leader) continue
      const l = p.leader, on = el.matches(':hover, :focus-within, [data-focus]') ? ' data-on=""' : ''
      const x2 = l.x1 + (l.x2 - l.x1) * a, y2 = l.y1 + (l.y2 - l.y1) * a
      svg += '<line x1="' + l.x1.toFixed(1) + '" y1="' + l.y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '"' + on + '/>' +
        '<circle cx="' + l.x1.toFixed(1) + '" cy="' + l.y1.toFixed(1) + '" r="3" opacity="' + a.toFixed(3) + '"' + on + '/>'
    }
    if (leaders.current) leaders.current.innerHTML = svg
    // a note's chip sits on its top-right corner, overhanging it
    for (const [id, chip] of chips.current) {
      const note = editor.scene.get(notes.current.get(id) ?? '')
      if (!note) continue
      const [x, y] = editor.worldToScreen(note.x + note.width - 22, note.y - 12)
      chip.style.transform = 'translate(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px) scale(' + cardScale(zoom).toFixed(4) + ')'
    }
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
  const dismiss = (id: string, then = () => onDismiss(id)) => {
    const s = shown.current.get(id), el = els.current.get(id)
    if (el) el.style.pointerEvents = 'none'
    if (!s) return then()
    springTo(s, 0, () => place(), { pair: readSpring('--fd-spring-fade', [420, 32]), eps: 0.002, onRest: then })
  }
  // the board moves wherever the pointer is: a wheel or pinch over a card pans or zooms it (a card never scrolls; a long
  // answer expands in place), and a middle press or a Space press on a card starts a pan
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = layer.current
    if (!el) return
    const wheel = (e: WheelEvent) => editor.wheel(e)
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [editor])
  useEffect(() => () => {
    shown.current.forEach((s) => cancelAnimationFrame(s.raf))
    moves.current.forEach((m) => cancelAnimationFrame(m.s.raf))
  }, [])

  /** Pin: the note goes on the board where the card stands (one undo step), then the card springs out into its chip. */
  const pin = (id: string) => {
    const card = cards.find((c) => c.id === id), p = placed.current.get(id)
    if (!card || !p) return
    const [x, y] = editor.screenToWorld(p.x, p.y)
    const shapes = card.anchor.map((a) => editor.scene.get(a)).filter((e) => !!e)
    const box = unionBounds(shapes)
    const first = cardTurns(state, id, Date.now())[0]
    const els = noteElements({ x, y, text: gist(splitFullAnswer(first?.answer ?? '').head || first?.question || ''), anchor: box ? { box, bindTo: shapes.length === 1 ? shapes[0].id : null } : null })
    editor.scene.add(...els)
    editor.commit()
    editor.invalidate()
    dismiss(id, () => onPin(id, els[0].id))
  }
  const closeThread = (id: string) => setThreads((t) => { const n = new Set(t); n.delete(id); return n })

  const all = editor.scene.elements as readonly ShapeLike[]
  return (
    <div ref={layer} className="answer-layer" onPointerDownCapture={(e) => { if (editor.panFrom(e.nativeEvent)) e.stopPropagation() }}>
      <svg ref={leaders} className="an-leaders" aria-hidden="true" />
      {cards.map((c) => (
        <CardView key={c.id} card={c} focused={focused === c.id} replying={replying === c.id} register={register} onFocus={onFocus} onReply={onReply}
          onDismiss={c.noteId ? closeThread : dismiss} onPin={pin} label={(c.noteId ? 'Note on ' : '') + labelOnBoard(c, all)} turns={cardTurns(state, c.id, now)} />
      ))}
      {pinned.map((c) => (
        <button key={c.id} type="button" className="an-chip" data-chip={c.id} aria-expanded={threads.has(c.id)} title="Open the thread"
          ref={(el) => { if (el) chips.current.set(c.id, el); else chips.current.delete(c.id) }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => { setThreads((t) => { const n = new Set(t); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n }); onFocus(c.id) }}>
          {Icons.message}{cardTurns(state, c.id, now).length}
        </button>
      ))}
    </div>
  )
}

function CardView({ card, label, turns, focused, replying, register, onFocus, onReply, onDismiss, onPin }: {
  card: AnswerCard
  label: string
  turns: CardTurn[]
  focused: boolean
  replying: boolean
  register: (id: string, el: HTMLElement | null) => void
  onFocus: (id: string) => void
  onReply: (id: string) => void
  onDismiss: (id: string) => void
  onPin: (id: string) => void
}) {
  // stable, so React calls it only when the card mounts and unmounts (register reads refs only)
  const ref = useCallback((el: HTMLElement | null) => register(card.id, el), [card.id])
  // the turns whose "Full answer" is open: the card widens for the text it shows
  const [full, setFull] = useState<ReadonlySet<string>>(() => new Set())
  const toggleFull = (runId: string) => setFull((f) => { const n = new Set(f); if (n.has(runId)) n.delete(runId); else n.add(runId); return n })
  return (
    <section ref={ref} className="acard" aria-label={'Answer about ' + label} data-card={card.id} style={{ width: cardWidth(turns.map((t) => shownAnswer(t.answer, full.has(t.runId)))) }}
      data-focus={focused || undefined} data-replying={replying || undefined} data-viewport={card.anchor.length ? undefined : ''} onPointerDown={() => onFocus(card.id)}>
      <header className="an-head">
        <span className="an-sq" aria-hidden="true" />
        <span className="an-label" title={label}>{label}</span>
        <MorphTooltip className="an-tools" side="top" aria-label="Card"
          tools={card.noteId
            ? [{ id: 'close', label: 'Close the thread', icon: Icons.close }]
            : [{ id: 'pin', label: 'Pin as a note', icon: Icons.pin, disabled: turns.some((t) => t.status === 'working') }, { id: 'close', label: 'Hide', icon: Icons.close }]}
          onValueChange={(id) => (id === 'pin' ? onPin(card.id) : onDismiss(card.id))} />
      </header>
      <div className="an-body">
        {turns.map((t) => <Turn key={t.runId} turn={t} full={full.has(t.runId)} onFull={() => toggleFull(t.runId)} />)}
      </div>
      {/* on hover or focus: the reply field, which opens the ask box under the card (as ⌘E does on a focused card) */}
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

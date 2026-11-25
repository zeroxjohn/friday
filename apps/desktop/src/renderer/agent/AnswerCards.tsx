import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AnswerCard } from '../../bridge/types'
import type { Editor } from '../canvas/editor'
import { MorphTooltip } from '../components/MorphTooltip'
import { Icons } from '../ui/icons'
import type { ShapeLike } from '../../shared/shapes'
import { CARD_W, CLAMP_LINES, LINE, cardTurns, labelOnBoard, placeCard, type CardTurn, type Rect } from './answers'
import { selectionRect, useOnFrame } from './AskPopover'
import { isLive, type ChatState } from './chat'
import { readSpring, springTo, type SpringState } from './spring'
import { useNow } from './useAgentChat'

/** The point a card grows from: where its leader meets it. */
const ORIGIN = { right: [0, 54], below: [CARD_W / 2, 0], viewport: [0, 0] } as const

/**
 * The answer cards: one floating card per open card in the chat, over the canvas but not on the board. Each sits beside
 * the shapes it was asked about with a hairline leader and a dot on their edge (a whole-board card sits at the bottom
 * left), moves with the canvas, and scales with the zoom within 80–120% (answers.ts placeCard). Positions are written
 * on every frame the canvas draws, never by React, so a pan never waits for a render.
 */
export function AnswerCards({ editor, state, focused, replying, onFocus, onReply, onDismiss }: {
  editor: Editor
  state: ChatState
  focused: string | null
  /** The card the ask box is replying to: its reply field steps aside for the box. */
  replying: string | null
  onFocus: (cardId: string) => void
  onReply: (cardId: string) => void
  onDismiss: (cardId: string) => void
}) {
  const cards = state.snapshot?.cards ?? []
  const now = useNow((state.snapshot?.runs ?? []).some(isLive))
  const els = useRef(new Map<string, HTMLElement>())
  const shown = useRef(new Map<string, SpringState>())
  const leaders = useRef<SVGSVGElement>(null)
  const order = useRef<string[]>([])
  order.current = cards.map((c) => c.id)
  const anchors = useRef(new Map<string, string[]>())
  for (const c of cards) anchors.current.set(c.id, c.anchor)

  const place = () => {
    const view = editor.viewSize(), zoom = editor.viewport.zoom
    const taken: Rect[] = []
    let svg = ''
    for (const id of order.current) {
      const el = els.current.get(id)
      if (!el) continue
      const ids = anchors.current.get(id) ?? []
      const box = ids.length ? selectionRect(editor, ids) : null
      const h = el.offsetHeight
      const p = placeCard(box, h, zoom, view, taken)
      const a = Math.max(0, Math.min(1, shown.current.get(id)?.x ?? 1))
      const k = p.s * (0.96 + 0.04 * a)
      const [ox, oy] = ORIGIN[p.side]
      el.style.transformOrigin = ox + 'px ' + oy + 'px'
      el.style.transform = 'translate(' + (p.x - ox * (1 - p.s)).toFixed(2) + 'px,' + (p.y - oy * (1 - p.s)).toFixed(2) + 'px) scale(' + k.toFixed(4) + ')'
      el.style.opacity = a.toFixed(3)
      taken.push({ x: p.x, y: p.y, w: CARD_W * p.s, h: h * p.s })
      if (!p.leader) continue
      const l = p.leader, on = el.matches(':hover, :focus-within, [data-focus]') ? ' data-on=""' : ''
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
  useEffect(() => () => shown.current.forEach((s) => cancelAnimationFrame(s.raf)), [])

  const all = editor.scene.elements as readonly ShapeLike[]
  return (
    <div className="answer-layer">
      <svg ref={leaders} className="an-leaders" aria-hidden="true" />
      {cards.map((c) => (
        <CardView key={c.id} card={c} focused={focused === c.id} replying={replying === c.id} register={register} onFocus={onFocus} onReply={onReply}
          onDismiss={dismiss} label={labelOnBoard(c, all)} turns={cardTurns(state, c.id, now)} />
      ))}
    </div>
  )
}

const CardView = memo(function CardView({ card, label, turns, focused, replying, register, onFocus, onReply, onDismiss }: {
  card: AnswerCard
  label: string
  turns: CardTurn[]
  focused: boolean
  replying: boolean
  register: (id: string, el: HTMLElement | null) => void
  onFocus: (id: string) => void
  onReply: (id: string) => void
  onDismiss: (id: string) => void
}) {
  // stable, so React calls it only when the card mounts and unmounts (register reads refs only)
  const ref = useCallback((el: HTMLElement | null) => register(card.id, el), [card.id])
  return (
    <section ref={ref} className="acard" aria-label={'Answer about ' + label} data-card={card.id}
      data-focus={focused || undefined} data-replying={replying || undefined} data-viewport={card.anchor.length ? undefined : ''} onPointerDown={() => onFocus(card.id)}>
      <header className="an-head">
        <span className="an-sq" aria-hidden="true" />
        <span className="an-label" title={label}>{label}</span>
        <MorphTooltip className="an-tools" side="top" aria-label="Card"
          tools={[{ id: 'close', label: 'Dismiss', icon: Icons.close }]} onValueChange={() => onDismiss(card.id)} />
      </header>
      <div className="an-body">
        {turns.map((t) => <Turn key={t.runId} turn={t} />)}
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
}, (a, b) => a.card === b.card && a.label === b.label && a.focused === b.focused && a.replying === b.replying && JSON.stringify(a.turns) === JSON.stringify(b.turns))

/** One question and its answer: the activity line crossfades from working to done; the answer streams in. */
function Turn({ turn }: { turn: CardTurn }) {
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
      {turn.answer && <Answer text={turn.answer} />}
    </article>
  )
}

/**
 * The answer: each new piece fades in as it streams. Past 6 lines it stops with a fade and "Show more", which expands
 * it in place. Its height follows the text on a spring (--fd-spring-field), and the expansion on --fd-spring-soft.
 */
function Answer({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const H = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  const [expanded, setExpanded] = useState(false)
  const [clamped, setClamped] = useState(false)
  // where each streamed piece starts: a piece is keyed by its start, so only the new one animates
  const cuts = useRef<number[]>([0])
  if (text.length < cuts.current[cuts.current.length - 1]) cuts.current = [0]
  const starts = cuts.current[cuts.current.length - 1] < text.length ? [...cuts.current, text.length] : cuts.current
  useLayoutEffect(() => { if (text.length > cuts.current[cuts.current.length - 1]) cuts.current = [...cuts.current, text.length] }, [text])
  const grew = useRef(false)
  useLayoutEffect(() => {
    const b = box.current, i = inner.current
    if (!b || !i) return
    const full = i.offsetHeight, max = CLAMP_LINES * LINE
    const target = expanded ? full : Math.min(full, max)
    setClamped(!expanded && full > max + 2)
    if (!grew.current) { grew.current = true; H.current.x = Math.min(target, LINE) }
    springTo(H.current, target, (x) => { b.style.height = x.toFixed(2) + 'px' },
      { pair: readSpring(expanded ? '--fd-spring-soft' : '--fd-spring-field', expanded ? [260, 24] : [420, 34]), eps: 0.2 })
  }, [text, expanded])
  useEffect(() => () => cancelAnimationFrame(H.current.raf), [])
  const pieces = starts.slice(0, -1).map((s, k) => [s, text.slice(s, starts[k + 1])] as const)
  return (
    <>
      <div ref={box} className="an-a" data-clamped={clamped || undefined}>
        <div ref={inner} className="an-a-in">{pieces.map(([s, t]) => <span key={s}>{t}</span>)}</div>
      </div>
      {clamped && <button type="button" className="an-more" onClick={() => setExpanded(true)}>{Icons.chevronDown}Show more</button>}
    </>
  )
}

// The answer cards' pure parts: each card's turns in words, its label, and where it sits on screen with its leader
// line. Unit-tested in test/answer-cards.test.ts without React or Electron. The measurements are the FRID-46 mock's.
import type { AnswerCard, ChatRun } from '../../bridge/types'
import { selectedShapes, type ShapeLike } from '../../shared/shapes'
import { askContext } from './ask'
import { allMessages, formatDuration, isLive, runDuration, SUBAGENT_TOOLS, toolTitle, type ChatState } from './chat'

/** The card's width in CSS px at scale 1. */
export const CARD_W = 300
/** World units between the shapes and the card: the leader's length at 100%. */
export const CARD_GAP = 48
/** How far above the anchor's middle the card's top sits, in world units: the leader meets the card's first lines. */
export const CARD_LIFT = 54
/** Answer line height and the lines shown before "Show more". */
export const LINE = 20
export const CLAMP_LINES = 6
/** Cards scale with the zoom, within these bounds, so they stay readable. */
export const MIN_SCALE = 0.8
export const MAX_SCALE = 1.2

export type TurnStatus = 'working' | 'done' | 'failed' | 'stopped'

export interface CardTurn {
  runId: string
  question: string
  answer: string
  status: TurnStatus
  /** The activity line: "Reading the board" while a tool runs, then "Read the board · 1s" (that tool's time). */
  activity: string
  /** A spinner on the activity line: the turn works and has no finished step to show yet. */
  busy: boolean
}

const statusOf = (r: ChatRun): TurnStatus =>
  isLive(r) ? 'working' : r.status === 'completed' ? 'done' : r.status === 'failed' ? 'failed' : 'stopped'

/** The turns that show in a card, oldest first: each one's question, its answer so far, and its activity line. */
export function cardTurns(s: ChatState, cardId: string, now: number): CardTurn[] {
  const snap = s.snapshot
  if (!snap) return []
  const messages = allMessages(s).sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq)
  return snap.runs
    .filter((r) => r.kind === 'turn' && r.cardId === cardId)
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((r) => {
      const own = messages.filter((m) => m.runId === r.id)
      const question = own.find((m) => m.role === 'user')?.text.trim() || r.title
      const answer = own.filter((m) => m.role === 'assistant' && m.text.trim()).map((m) => m.text.trim()).join('\n\n')
      const status = statusOf(r)
      const tools = snap.toolCalls.filter((t) => t.runId === r.id && !SUBAGENT_TOOLS.has(t.name))
      const last = tools[tools.length - 1]
      const ms = runDuration(r, now)
      const time = ms === null ? '' : ' · ' + formatDuration(ms)
      const busy = status === 'working' && (!last || last.status === 'running')
      const step = last && last.status !== 'running' ? toolTitle(last) + ' · ' + formatDuration(Math.max(0, (last.endedAt ?? now) - last.startedAt)) : null
      const activity = busy ? (last ? toolTitle(last) : 'Thinking')
        : status === 'failed' ? (r.error ? 'Failed: ' + r.error : 'Failed')
        : status === 'stopped' ? 'Stopped' + time
        : step ?? 'Answered' + time
      return { runId: r.id, question, answer, status, activity, busy }
    })
}

/** The words for what a card was asked about: a shape's words, "N shapes", or "Whole board". */
export function cardLabel(card: AnswerCard, shapes: { type: string; text?: string; label?: string | null }[]): string {
  if (!card.anchor.length) return 'Whole board'
  if (!shapes.length) return 'Removed shapes'
  return askContext(shapes).label
}

/** cardLabel for a card on a board: its anchor's shapes as the ask box names them. */
export const labelOnBoard = (card: AnswerCard, all: readonly ShapeLike[]) =>
  cardLabel(card, selectedShapes(card.anchor, all).map((s) => ({ type: s.type, text: s.words[0], label: s.words[0] ?? null })))

/**
 * The edit caption's words for what a turn changed on the board: the shapes it added by their words ("Added
 * Dead-letter queue", "Added A and B", "Added A and 2 more"), else by count; the same for shapes it changed; else what
 * it removed. Shapes without words are counted only when no shape has words.
 */
export function editCaption(e: { added: { type: string; words: string[] }[]; changed: { type: string; words: string[] }[]; removed: number }): string {
  const say = (verb: string, shapes: { type: string; words: string[] }[]) => {
    const named = shapes.map((s) => s.words.join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean)
    if (!named.length) return verb + ' ' + shapes.length + (shapes.length === 1 ? ' shape' : ' shapes')
    if (named.length === 1) return verb + ' ' + named[0]
    if (named.length === 2) return verb + ' ' + named[0] + ' and ' + named[1]
    return verb + ' ' + named[0] + ' and ' + (named.length - 1) + ' more'
  }
  if (e.added.length) return say('Added', e.added)
  if (e.changed.length) return say('Changed', e.changed)
  return 'Removed ' + e.removed + (e.removed === 1 ? ' shape' : ' shapes')
}

/** The gap between a card that flew into view and the agent card on its right. */
export const FLY_GAP = 36

/**
 * Where the view's centre goes (world units) so a card at rect (screen) lands left of the agent card (its left edge at
 * screen x panelLeft, or the canvas's right edge when it is closed), at the same zoom; a card off the canvas vertically
 * comes to the middle. center: the view's centre now, in world units.
 */
export function flyTarget(rect: Rect, panelLeft: number, view: { w: number; h: number }, zoom: number, center: [number, number]): [number, number] {
  const dx = panelLeft - FLY_GAP - (rect.x + rect.w)
  const fits = rect.y >= 52 && rect.y + rect.h <= view.h - 12
  const dy = fits ? 0 : view.h / 2 - (rect.y + rect.h / 2)
  return [center[0] - dx / zoom, center[1] - dy / zoom]
}

export const cardScale = (zoom: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, zoom))

export interface Rect { x: number; y: number; w: number; h: number }
export interface Placement {
  /** The card's top-left on screen, and its scale. */
  x: number
  y: number
  s: number
  side: 'right' | 'left' | 'below' | 'viewport'
  /** The leader: from the dot on the shapes' edge to the card's edge. Null for a whole-board card. */
  leader: { x1: number; y1: number; x2: number; y2: number } | null
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/**
 * Where a card goes on screen. anchor: the box of the shapes it was asked about, on screen (null: the whole board).
 * h: the card's height at scale 1. taken: the cards placed before it, on screen.
 * A shape's card sits CARD_GAP world units to the right of the shapes, its top CARD_LIFT above their middle; when that
 * covers a card placed before it, it sits below the shapes, centred; when it runs off the canvas's right edge and fits on
 * the left, it sits left of the shapes. A whole-board card sits at the bottom left of the canvas, above the zoom
 * controls, stacked over the whole-board cards before it.
 */
/** The gap between a card pushed down and what it would have covered. */
export const BELOW_GAP = 24

export function placeCard(anchor: Rect | null, h: number, zoom: number, view: { w: number; h: number }, taken: Rect[]): Placement {
  if (!anchor) {
    const above = taken.filter((t) => t.x === 12).reduce((y, t) => Math.min(y, t.y - 8), view.h - 64)
    return { x: 12, y: above - h, s: 1, side: 'viewport', leader: null }
  }
  const s = cardScale(zoom), w = CARD_W * s, hs = h * s
  const midY = anchor.y + anchor.h / 2
  const right = { x: anchor.x + anchor.w + CARD_GAP * zoom, y: midY - CARD_LIFT * zoom, w, h: hs }
  const y2 = Math.min(Math.max(midY, right.y + 24 * s), right.y + hs - 24 * s)
  const left = { ...right, x: anchor.x - CARD_GAP * zoom - w }
  if (right.x + w > view.w - 12 && left.x >= 12 && !taken.some((t) => overlaps(t, left))) {
    return { x: left.x, y: left.y, s, side: 'left', leader: { x1: anchor.x - 4, y1: midY, x2: left.x + w, y2 } }
  }
  const beside = (r: Rect, side: 'left' | 'right'): Placement => ({
    x: r.x, y: r.y, s, side,
    leader: side === 'right'
      ? { x1: anchor.x + anchor.w + 4, y1: midY, x2: r.x, y2: Math.min(Math.max(midY, r.y + 24 * s), r.y + hs - 24 * s) }
      : { x1: anchor.x - 4, y1: midY, x2: r.x + w, y2: Math.min(Math.max(midY, r.y + 24 * s), r.y + hs - 24 * s) },
  })
  if (!taken.some((t) => overlaps(t, right))) return beside(right, 'right')
  const midX = anchor.x + anchor.w / 2
  const at = { x: midX - w / 2, y: anchor.y + anchor.h + CARD_GAP * zoom, w, h: hs }
  const below = (r: Rect): Placement =>
    ({ x: r.x, y: r.y, s, side: 'below', leader: { x1: midX, y1: anchor.y + anchor.h + 4, x2: Math.min(Math.max(midX, r.x + 24), r.x + w - 24), y2: r.y } })
  if (!taken.some((t) => overlaps(t, at))) return below(at)
  // both are taken (by an agent's new shapes, a note, another card): the side column, stepped down past what it would
  // cover, while it stays on the canvas; else below, stepped down
  const down = (r: Rect) => {
    const d = { ...r }
    for (let i = 0; i < taken.length; i++) {
      const hit = taken.filter((t) => overlaps(t, d))
      if (!hit.length) break
      d.y = Math.max(...hit.map((t) => t.y + t.h)) + BELOW_GAP * zoom
    }
    return d
  }
  const side = right.x + w > view.w - 12 && left.x >= 12 ? 'left' : 'right'
  const lower = down(side === 'left' ? left : right)
  return lower.y + hs <= view.h - 12 ? beside(lower, side) : below(down(at))
}

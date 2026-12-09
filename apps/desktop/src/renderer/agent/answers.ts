// The answer cards' pure parts: each card's turns in words, its label, and where it sits on screen with its leader
// line. Unit-tested in test/answer-cards.test.ts without React or Electron. The measurements are the FRID-46 mock's.
import type { AnswerCard, ChatRun } from '../../bridge/types'
import { selectedShapes, type ShapeLike } from '../../shared/shapes'
import { splitHeadline } from '../../main/coordinator/cardReply'
import type { HandleName } from '../canvas/render'
import { askContext } from './ask'
import { allMessages, formatDuration, isLive, runDuration, SUBAGENT_TOOLS, toolTitle, type ChatState } from './chat'

/** The card's width in CSS px at scale 1: a short answer's, the narrowest. A longer answer widens it (cardWidth). */
export const CARD_W = 280
/**
 * The widest a card grows before more text only adds lines: 368 px of text, about 58 characters of 13 px body text and
 * 47 of the 16 px headline, inside the 45–75 a comfortable line holds.
 */
export const CARD_MAX_W = 400
/** Card widths step by this much, so a streaming answer widens in a few steps, not on every word. */
export const CARD_W_STEP = 20
/** The smallest a person can resize a card to at scale 1, in board units: the question, the headline and its row. */
export const CARD_MIN_W = 240
export const CARD_MIN_H = 140
/**
 * The scale a corner drag gives a card's content, its fonts included, as a text element's font scales: from 0.75 (the
 * 16 px headline at 12 px, --fd-text-xs) to 2 (at 32 px, --fd-text-3xl). Past either end the box still resizes, and the
 * text keeps that size and reflows. The board's zoom multiplies it, as it does a shape's font.
 */
export const CARD_MIN_SCALE = 0.75
export const CARD_MAX_SCALE = 6
/** World units between the shapes and the card: the leader's length at 100%. */
export const CARD_GAP = 48
/** How far above the anchor's middle the card's top sits, in world units: the leader meets the card's first lines. */
export const CARD_LIFT = 54

export type TurnStatus = 'working' | 'done' | 'failed' | 'stopped'

export interface CardTurn {
  runId: string
  question: string
  answer: string
  /** The answer's one-line takeaway (cardReply.ts splitHeadline), in large type; empty while none has arrived. */
  headline: string
  /** Everything else, under "Details": the rest of the answer, its code included. */
  details: string
  /** The finished steps, under "Details": "Read the board · 1s". */
  steps: string[]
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
      const texts = own.filter((m) => m.role === 'assistant' && m.text.trim()).map((m) => m.text.trim())
      const answer = texts.join('\n\n')
      // the headline is the last message's: the reply after the turn's tools, not a "Let me read the board" before them
      const { headline, rest } = splitHeadline(texts[texts.length - 1] ?? '')
      const details = [...texts.slice(0, -1), rest].filter(Boolean).join('\n\n')
      const status = statusOf(r)
      const tools = snap.toolCalls.filter((t) => t.runId === r.id && !SUBAGENT_TOOLS.has(t.name))
      const steps = tools.filter((t) => t.status !== 'running').map((t) => toolTitle(t) + ' · ' + formatDuration(Math.max(0, (t.endedAt ?? now) - t.startedAt)))
      const last = tools[tools.length - 1]
      const ms = runDuration(r, now)
      const time = ms === null ? '' : ' · ' + formatDuration(ms)
      const busy = status === 'working' && (!last || last.status === 'running')
      const step = last && last.status !== 'running' ? toolTitle(last) + ' · ' + formatDuration(Math.max(0, (last.endedAt ?? now) - last.startedAt)) : null
      const activity = busy ? (last ? toolTitle(last) : 'Thinking')
        : status === 'failed' ? (r.error ? 'Failed: ' + r.error : 'Failed')
        : status === 'stopped' ? 'Stopped' + time
        : step ?? 'Answered' + time
      return { runId: r.id, question, answer, headline, details, steps, status, activity, busy }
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

/**
 * The card's width for its turns: a short answer keeps CARD_W, and more text widens it up to CARD_MAX_W, so a long
 * answer reads as a wider block, not a narrow column. The prose width grows with the square root of the text's length
 * (the text keeps about the same shape as it grows: 600 characters fit 300 px, 1,500 about 460 px, 2,200 the most). A
 * code block widens the card to fit its longest line (12 px mono, about 7.3 px a character), within the same bounds.
 * A question is 12 px text (about 6.4 px a character) cut at two lines: the longest one widens the card until it shows
 * on one line, so a long question starts in a wide card (more than 50 characters take CARD_MAX_W).
 */
export function cardWidth(answers: readonly string[], questions: readonly string[] = []): number {
  const text = answers.join('\n\n')
  let longest = 0, fenced = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue }
    if (fenced) longest = Math.max(longest, line.replace(/\t/g, '  ').length)
  }
  const prose = Math.sqrt(text.length) * 12
  // the code's own width, then the code block's padding (2 × 10) and the body's (2 × 12)
  const code = longest ? longest * 7.3 + 44 : 0
  // the question's own width, then the card's padding (2 × 16), its pill's (2 × 11) and the lane of the card's tools (34)
  const question = questions.reduce((m, q) => Math.max(m, q.replace(/\s+/g, ' ').trim().length), 0) * 6.4 + 88
  const w = Math.ceil(Math.max(prose, code, question) / CARD_W_STEP) * CARD_W_STEP
  return Math.min(CARD_MAX_W, Math.max(CARD_W, w))
}

/**
 * The content scale a new card starts at, for the board's zoom when it was asked: the card is about its 100% size on
 * screen at any zoom, as resizeBox's corner scale, from CARD_MIN_SCALE to CARD_MAX_SCALE. Within 15% of 100% it keeps 1,
 * so a card asked at about 100% stays crisp. It is saved with the card (card.scale) and never follows the zoom later:
 * on the board, the card then zooms as a shape does.
 */
export function cardScale(zoom: number): number {
  if (!(zoom > 0)) return 1
  const k = 1 / zoom
  if (Math.abs(k - 1) < 0.15) return 1
  return Math.round(Math.min(CARD_MAX_SCALE, Math.max(CARD_MIN_SCALE, k)) * 100) / 100
}

/** A card's resize handles: a rectangle's, without rotation. */
export type CardHandle = Exclude<HandleName, 'rotate'>

/**
 * A card resized by its handle (b, in board units, with content scale k; the handle moved by dx, dy). The side opposite
 * the handle stays put, and the card never flips.
 * - A corner scales the card as a text element scales: the box keeps its aspect ratio and the content's scale follows it,
 *   up to CARD_MAX_SCALE. Past that the box keeps growing and the text reflows at the largest size. It stops shrinking at
 *   CARD_MIN_SCALE.
 * - A side, or a corner with free (Shift), resizes the box as a rectangle's bound text: the scale stays, the text reflows
 *   to the new width and the body scrolls past the height. The box never gets smaller than CARD_MIN_W × CARD_MIN_H at k.
 */
export function resizeBox(b: Rect, k: number, handle: CardHandle, dx: number, dy: number, free: boolean): Rect & { k: number } {
  let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h
  const w = handle.includes('w'), e = handle.includes('e'), n = handle.startsWith('n'), s = handle.includes('s')
  if (handle.length === 1 || free) {
    const mw = CARD_MIN_W * k, mh = CARD_MIN_H * k
    if (e) x1 = Math.max(x0 + mw, x1 + dx)
    if (w) x0 = Math.min(x1 - mw, x0 + dx)
    if (s) y1 = Math.max(y0 + mh, y1 + dy)
    if (n) y0 = Math.min(y1 - mh, y0 + dy)
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, k }
  }
  const sx = (b.w + (e ? dx : -dx)) / b.w, sy = (b.h + (s ? dy : -dy)) / b.h
  const f = Math.max(sx, sy, CARD_MIN_SCALE / k)
  const nw = b.w * f, nh = b.h * f
  return { x: w ? x1 - nw : x0, y: n ? y1 - nh : y0, w: nw, h: nh, k: Math.min(CARD_MAX_SCALE, k * f) }
}

/** The text a card shows for a turn, for its width (cardWidth): the headline, and the details while they are open. */
export const shownAnswer = (t: Pick<CardTurn, 'headline' | 'details'>, open: boolean) => (open || !t.headline ? [t.headline, t.details] : [t.headline]).filter(Boolean).join('\n\n')

/**
 * An answer still streaming, made safe to render as markdown: a fence, a `**` or a backtick the model opened and has
 * not closed yet is closed at the end, so the card never shows raw `**` or backticks while the rest arrives. Only the
 * last paragraph is closed (an unpaired `**` further up stays as the model wrote it).
 */
export function closeOpenMarks(text: string): string {
  const lines = text.split('\n')
  let fenced: string | null = null
  for (const line of lines) {
    const m = /^\s*(```|~~~)/.exec(line)
    if (m) fenced = fenced === null ? m[1] : fenced === m[1] ? null : fenced
  }
  if (fenced) return text + (text.endsWith('\n') ? '' : '\n') + fenced
  const tail = text.slice(text.lastIndexOf('\n\n') + 1)
  const ticks = (tail.match(/`+/g) ?? []).filter((t) => t.length === 1).length
  let out = text
  if (ticks % 2) out += '`'
  const bare = tail.replace(/`[^`]*`?/g, '')
  // an opened `**` with nothing after it yet is dropped rather than closed, as is a lone `*` at the end
  if ((bare.match(/\*\*/g) ?? []).length % 2) out = /\*\*\s*$/.test(out) ? out.replace(/\*\*\s*$/, '') : out.replace(/\s+$/, '') + '**'
  else if (/(^|\s)\*\s*$/.test(out)) out = out.replace(/\*\s*$/, '')
  return out
}

export interface Rect { x: number; y: number; w: number; h: number }
export interface TakenRect extends Rect {
  /** True only for whole-board (`side: 'viewport'`) cards; board shapes and anchored/placed cards never stack under one. */
  viewport?: boolean
}
export interface Placement {
  /** The card's top-left on screen, and its scale: the board's zoom, as a shape's (a whole-board card keeps 1). */
  x: number
  y: number
  s: number
  side: 'right' | 'left' | 'below' | 'above' | 'viewport' | 'placed'
  /** The leader: from the dot on the shapes' edge to the card's edge. Null for a whole-board card. */
  leader: { x1: number; y1: number; x2: number; y2: number } | null
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

type Leader = NonNullable<Placement['leader']>

/**
 * The shortest leader from the shapes' box a to a card c, both on screen: between the nearest points of their edges,
 * its dot 4 px out from a. Where the two overlap on an axis, it runs straight across the middle of that overlap.
 * Null when the card covers the shapes.
 */
export function leaderBetween(a: Rect, c: Rect): Placement['leader'] {
  const axis = (a0: number, a1: number, c0: number, c1: number): [number, number, number] =>
    c0 > a1 ? [a1, c0, 1] : c1 < a0 ? [a0, c1, -1] : [(Math.max(a0, c0) + Math.min(a1, c1)) / 2, (Math.max(a0, c0) + Math.min(a1, c1)) / 2, 0]
  const [x1, x2, sx] = axis(a.x, a.x + a.w, c.x, c.x + c.w), [y1, y2, sy] = axis(a.y, a.y + a.h, c.y, c.y + c.h)
  if (!sx && !sy) return null
  const n = Math.hypot(x2 - x1, y2 - y1) || 1
  return { x1: x1 + (4 * (x2 - x1)) / n, y1: y1 + (4 * (y2 - y1)) / n, x2, y2 }
}

/** Whether a leader runs through the rect r (Liang–Barsky clipping of the segment to r). */
export function crosses(l: Leader, r: Rect): boolean {
  const dx = l.x2 - l.x1, dy = l.y2 - l.y1
  let t0 = 0, t1 = 1
  for (const [p, q] of [[-dx, l.x1 - r.x], [dx, r.x + r.w - l.x1], [-dy, l.y1 - r.y], [dy, r.y + r.h - l.y1]]) {
    if (p === 0) { if (q < 0) return false; continue }
    const t = q / p
    if (p < 0) t0 = Math.max(t0, t)
    else t1 = Math.min(t1, t)
    if (t0 > t1) return false
  }
  return true
}

/**
 * Where a card goes on screen. anchor: the box of the shapes it was asked about, on screen (null: the whole board).
 * h and cardW: the card's height and width at scale 1. taken: the cards placed before it, on screen. k: its content's
 * scale (cardScale): its first lines sit k times lower, so its top lifts k times higher.
 * A shape's card sits CARD_GAP world units to the right of the shapes, its top CARD_LIFT above their middle; when that
 * covers a card placed before it, it sits below the shapes, centred; when it runs off the canvas's right edge and fits on
 * the left, it sits left of the shapes. A whole-board card sits at the bottom left of the canvas, above the zoom
 * controls, stacked over the whole-board cards before it.
 * obstacles: the other shapes on the board, on screen. A place whose leader would run through one is skipped; when
 * every place beside or below the shapes is, the card sits above them, even off the canvas (the board pans to it).
 */
/** The gap between a card pushed down and what it would have covered. */
export const BELOW_GAP = 24

export function placeCard(anchor: Rect | null, h: number, zoom: number, view: { w: number; h: number }, taken: readonly TakenRect[], cardW = CARD_W, obstacles: readonly Rect[] = [], k = 1, leftInset = 0): Placement {
  const leftEdge = leftInset + 12
  if (!anchor) {
    const above = taken.filter((t) => t.viewport).reduce((y, t) => Math.min(y, t.y - 8), view.h - 64)
    return { x: leftEdge, y: above - h, s: 1, side: 'viewport', leader: null }
  }
  const s = zoom, w = cardW * s, hs = h * s
  const midY = anchor.y + anchor.h / 2
  const right = { x: anchor.x + anchor.w + CARD_GAP * zoom, y: midY - CARD_LIFT * k * zoom, w, h: hs }
  const y2 = Math.min(Math.max(midY, right.y + 24 * s), right.y + hs - 24 * s)
  const left = { ...right, x: anchor.x - CARD_GAP * zoom - w }
  const clear = (p: Placement) => !p.leader || !obstacles.some((o) => crosses(p.leader!, o))
  const leftOf: Placement = { x: left.x, y: left.y, s, side: 'left', leader: { x1: anchor.x - 4, y1: midY, x2: left.x + w, y2 } }
  if (right.x + w > view.w - 12 && left.x >= leftEdge && !taken.some((t) => overlaps(t, left)) && clear(leftOf)) return leftOf
  const beside = (r: Rect, side: 'left' | 'right'): Placement => ({
    x: r.x, y: r.y, s, side,
    leader: side === 'right'
      ? { x1: anchor.x + anchor.w + 4, y1: midY, x2: r.x, y2: Math.min(Math.max(midY, r.y + 24 * s), r.y + hs - 24 * s) }
      : { x1: anchor.x - 4, y1: midY, x2: r.x + w, y2: Math.min(Math.max(midY, r.y + 24 * s), r.y + hs - 24 * s) },
  })
  // a wide card that runs off the canvas on the right (and has no room on the left) goes below, kept on the canvas
  const off = right.x + w > view.w - 12
  if (!off && !taken.some((t) => overlaps(t, right)) && clear(beside(right, 'right'))) return beside(right, 'right')
  const midX = anchor.x + anchor.w / 2
  const at = { x: off ? Math.max(leftEdge, Math.min(midX - w / 2, view.w - 12 - w)) : midX - w / 2, y: anchor.y + anchor.h + CARD_GAP * zoom, w, h: hs }
  const below = (r: Rect): Placement =>
    ({ x: r.x, y: r.y, s, side: 'below', leader: { x1: midX, y1: anchor.y + anchor.h + 4, x2: Math.min(Math.max(midX, r.x + 24), r.x + w - 24), y2: r.y } })
  if (!taken.some((t) => overlaps(t, at)) && clear(below(at))) return below(at)
  if (off && !taken.some((t) => overlaps(t, right)) && clear(beside(right, 'right'))) return beside(right, 'right')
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
  const side = right.x + w > view.w - 12 && left.x >= leftEdge ? 'left' : 'right'
  const lower = down(side === 'left' ? left : right)
  const fallback = lower.y + hs <= view.h - 12 ? beside(lower, side) : below(down(at))
  if (clear(fallback)) return fallback
  // its leader would cross the board: above the shapes instead, centred, with a short leader up to it
  const up = { ...at, y: anchor.y - CARD_GAP * zoom - hs }
  const above: Placement = { x: up.x, y: up.y, s, side: 'above', leader: { x1: midX, y1: anchor.y - 4, x2: Math.min(Math.max(midX, up.x + 24), up.x + w - 24), y2: up.y + hs } }
  return !taken.some((t) => overlaps(t, up)) && clear(above) ? above : fallback
}

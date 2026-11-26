// The layout check an agent's patch gets back (friday-diagramming §2: "enforce this with an automated check, not by
// eye"). It is the seed builder's check (renderer/boards/seeds/layoutCheck.ts) run on the board after the patch, and it
// reports only problems that involve what the patch touched, so a person's own crowded corner is not the agent's to fix.
// The main process has no fonts: text is sized with the same estimate elements.ts stores, and a box's label is wrapped
// and centred in its box the way the page lays it out (canvas/boundText.ts).
import { checkLayout, LAYOUT, type Violation } from '../../renderer/boards/seeds/layoutCheck'
import type { Element } from '../../renderer/canvas/types'
import { textSize } from './elements'
import { PICTURE_GROUP } from '../diagram/pictures'

type El = Record<string, unknown>

/** The smallest free text an agent may write: notes, titles and arrow labels are read at fit zoom. */
export const MIN_FONT = 18
/** At most this many problems go back to the model; the rest are counted. */
const MAX_PROBLEMS = 12
/** Elements this far from what the patch touched cannot be part of its problems (the widest rule is 40). */
const REACH = 120
/** canvas/boundText.ts BOUND_TEXT_PADDING */
const PAD = 5

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const bindingId = (b: unknown) => (b && typeof b === 'object' ? String((b as El).elementId ?? '') : '')

export interface LayoutReport { problems: Violation[]; more: number }

/** A label wrapped to its box's inner width and centred in it: canvas/boundText.ts layoutBoundText, with estimated widths. */
function placeLabel(t: El, c: El): El {
  const fontSize = n(t.fontSize) || 20
  const lineHeight = n(t.lineHeight) || 1.25
  const w = n(c.width), h = n(c.height)
  const k = c.type === 'ellipse' ? Math.SQRT2 / 2 : c.type === 'diamond' ? 0.5 : 1
  const innerW = Math.max(1, w * k - PAD * 2)
  const perLine = Math.max(1, Math.floor(innerW / (fontSize * 0.58)))
  const lines = String(t.text ?? '').split('\n').flatMap((para) => {
    const out: string[] = []
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? line + ' ' + word : word
      if (next.length <= perLine || !line) line = next
      else { out.push(line); line = word }
    }
    return [...out, line]
  })
  const height = Math.ceil(lines.length * fontSize * lineHeight)
  const x = n(c.x) + (w - innerW) / 2, y = n(c.y) + h / 2 - height / 2
  return { ...t, text: lines.join('\n'), x, y, width: innerW, height, textAlign: 'center', lineHeight }
}

/**
 * The layout problems that involve the touched elements. board: every element on the board after the patch.
 * touched: the ids the patch put. A box's label and the arrows bound to a touched box count as touched.
 */
export function lintLayout(all: readonly El[], touched: ReadonlySet<string>): LayoutReport {
  // a concept picture (diagram/pictures.ts) is one thing to the check: its frame stands for it, and its parts (cells,
  // chips, a node network) sit close together on purpose
  const pictureOf = (e: El) => (Array.isArray(e.groupIds) ? (e.groupIds as unknown[]).map(String).find((g) => g.startsWith(PICTURE_GROUP)) : undefined)
  const frameOf = new Map<string, string>()
  for (const e of all) { const g = pictureOf(e); if (g) frameOf.set(String(e.id), g.slice(PICTURE_GROUP.length)) }
  const board = all.filter((e) => !frameOf.has(String(e.id)) || frameOf.get(String(e.id)) === String(e.id))
  const byId = new Map(board.map((e) => [String(e.id), e]))
  const mine = new Set([...touched].map((id) => frameOf.get(id) ?? id))
  for (const e of board) {
    if (e.type === 'text' && mine.has(String(e.containerId))) mine.add(String(e.id))
    if (e.type === 'arrow' && (mine.has(bindingId(e.startBinding)) || mine.has(bindingId(e.endBinding)))) mine.add(String(e.id))
  }
  if (!mine.size) return { problems: [], more: 0 }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const id of mine) {
    const e = byId.get(id)
    if (!e) continue
    x0 = Math.min(x0, n(e.x)); y0 = Math.min(y0, n(e.y))
    x1 = Math.max(x1, n(e.x) + n(e.width)); y1 = Math.max(y1, n(e.y) + n(e.height))
  }
  const near = (e: El) => n(e.x) <= x1 + REACH && n(e.x) + n(e.width) >= x0 - REACH && n(e.y) <= y1 + REACH && n(e.y) + n(e.height) >= y0 - REACH
  const els = board
    .filter((e) => e.type !== 'line' && (mine.has(String(e.id)) || near(e)))
    // a stored element may predate a field the check reads (an old board, a seed): give it friday's defaults
    .map((e): El => ({ groupIds: [], fontSize: 20, lineHeight: 1.25, text: '', ...e, ...(e.type === 'arrow' && !Array.isArray(e.points) ? { points: [[0, 0]] } : {}) }))
    .map((e) => (e.type === 'text' && byId.has(String(e.containerId)) ? placeLabel(e, byId.get(String(e.containerId))!) : e))
  const measure = (text: string, fontSize: number) => textSize(text, fontSize)
  const found = checkLayout(els as unknown as Element[], measure, { ...LAYOUT, minFont: MIN_FONT })
    .filter((v) => v.rule !== 'monospace' && v.ids.some((id) => mine.has(id)))
  return { problems: found.slice(0, MAX_PROBLEMS), more: Math.max(0, found.length - MAX_PROBLEMS) }
}

/** What each rule asks the model to do, in one line. */
export const FIXES: Record<Violation['rule'], string> = {
  gap: 'move them apart to at least min units',
  inset: 'make the box bigger so its text has min units to each edge',
  overflow: 'the text is bigger than its box: make the box bigger or the text shorter',
  line: 'more room between the two lines of text',
  label: 'move the arrow label clear of its arrow',
  clear: 'the arrow runs over or near a shape it does not join: move the shape or route the arrow around it',
  covered: 'an arrow runs over this label: move the shapes so the arrow passes clear, or bind it to the box',
  heads: 'two arrowheads land on one spot: give each arrow its own fixedPoint on the box, or move the boxes',
  overlap: 'they overlap: move one',
  monospace: 'monospace is for code only',
  unbound: 'bind both ends (startBinding, endBinding) to the shapes it joins',
  escape: 'the arrow leaves the section that holds both its boxes: route it inside the section, or move the boxes',
  small: 'the text is too small to read at fit zoom: make fontSize at least min',
  cross: 'two arrows cross: move a box so they pass apart, or route one around with elbow points (rounded: false)',
  detour: 'the arrow travels min times farther than it needs to: move its boxes closer, or give it a straight or single-elbow route',
}

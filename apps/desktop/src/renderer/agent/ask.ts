// The ask box's pure parts: where it goes, what it says the selection is, and the suggestion it offers.
import type { Element } from '../canvas/types'

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Where a w×h popover goes for an anchor (the selection's box on screen) inside an area (the canvas minus the agent
 * panel): below the anchor, centred on it; above when below has no room, or when prefer is above and it fits there;
 * then clamped into the area by margin.
 * Without an anchor it sits centred, a third of the way down. side says which way it opened, for the scale origin.
 */
export function placePopover(anchor: Rect | null, size: { w: number; h: number }, area: Rect, gap = 12, margin = 12, prefer: 'below' | 'above' = 'below'): { x: number; y: number; side: 'below' | 'above' | 'center' } {
  const clampX = (x: number) => Math.max(area.x + margin, Math.min(area.x + area.w - margin - size.w, x))
  const clampY = (y: number) => Math.max(area.y + margin, Math.min(area.y + area.h - margin - size.h, y))
  if (!anchor) return { x: clampX(area.x + (area.w - size.w) / 2), y: clampY(area.y + area.h / 3 - size.h / 2), side: 'center' }
  const x = clampX(anchor.x + anchor.w / 2 - size.w / 2)
  const below = anchor.y + anchor.h + gap
  const above = anchor.y - gap - size.h
  const fitsBelow = below + size.h <= area.y + area.h - margin, fitsAbove = above >= area.y + margin
  // a side once taken is kept while it fits, so a reply growing under the input does not make the popover jump
  if (prefer === 'above' && fitsAbove) return { x, y: above, side: 'above' }
  if (fitsBelow) return { x, y: below, side: 'below' }
  if (fitsAbove) return { x, y: above, side: 'above' }
  return { x, y: clampY(below), side: 'below' }
}

const TYPE_NAMES: Record<string, string> = {
  rectangle: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond', arrow: 'Arrow', line: 'Line', freedraw: 'Drawing', text: 'Text', video: 'Video', web: 'Web page',
}

/** A shape's words: its own text (its label, or a text element's text) on one line, else its type. */
export function shapeLabel(el: { type: Element['type'] | string; text?: string }, label?: string | null): string {
  const text = (label ?? (el.type === 'text' ? el.text : '') ?? '').replace(/\s+/g, ' ').trim()
  return text || TYPE_NAMES[el.type] || 'Shape'
}

/** Past this many characters a label is too long to put in a suggestion; the suggestion names the shape by its type. */
const SUGGEST_MAX = 32

/**
 * What the ask box says about its context, and the ghost suggestion it offers (Tab accepts it), for the selected
 * shapes: the whole board with none; one shape by its words; several as "N shapes".
 */
export function askContext(shapes: { type: Element['type'] | string; text?: string; label?: string | null }[]): { label: string; suggestion: string } {
  if (shapes.length === 0) return { label: 'Whole board', suggestion: 'Summarize this board' }
  if (shapes.length > 1) return { label: shapes.length + ' shapes', suggestion: 'Explain how these ' + shapes.length + ' shapes connect' }
  const s = shapes[0]
  const label = shapeLabel(s, s.label)
  if (s.type === 'video') return { label, suggestion: 'Explain what is happening at this point' }
  const own = (s.label ?? (s.type === 'text' ? s.text : '') ?? '').replace(/\s+/g, ' ').trim()
  if (!own || own.length > SUGGEST_MAX) return { label, suggestion: 'Explain this ' + (TYPE_NAMES[s.type] ?? 'shape').toLowerCase() }
  return { label, suggestion: s.type === 'text' ? 'Expand on "' + own + '"' : 'Explain what ' + own + ' does' }
}

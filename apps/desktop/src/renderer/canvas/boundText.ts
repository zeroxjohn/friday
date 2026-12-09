// Text bound inside a shape, after Excalidraw's packages/element/src/textElement.ts (MIT). The text keeps what was
// typed; the shape decides where it wraps and where it sits. Every rule here is a pure function of the two elements,
// so a move, a resize, an undo or an agent's edit all lay the text out the same way.
import { rotate, toLocal } from './geometry'
import { measureText, wrapLines } from './shapes'
import type { Element, TextElement } from './types'

/** Room between a shape's inner box and its text (Excalidraw BOUND_TEXT_PADDING). */
export const BOUND_TEXT_PADDING = 5
/** A double-click this close to a shape's centre, in canvas units, writes into the shape (TEXT_TO_CENTER_SNAP_THRESHOLD). */
export const CENTER_SNAP = 30

/** Width of the biggest box inside the shape, less the padding: a rectangle's own, an ellipse's inscribed, a diamond's half. */
export function boundTextMaxWidth(c: Element) {
  if (c.type === 'ellipse') return Math.round((c.width / 2) * Math.SQRT2) - BOUND_TEXT_PADDING * 2
  if (c.type === 'diamond') return Math.round(c.width / 2) - BOUND_TEXT_PADDING * 2
  return c.width - BOUND_TEXT_PADDING * 2
}

export function boundTextMaxHeight(c: Element) {
  if (c.type === 'ellipse') return Math.round((c.height / 2) * Math.SQRT2) - BOUND_TEXT_PADDING * 2
  if (c.type === 'diamond') return Math.round(c.height / 2) - BOUND_TEXT_PADDING * 2
  return c.height - BOUND_TEXT_PADDING * 2
}

/** Top-left of that inner box, unrotated (getContainerCoords). */
function innerOrigin(c: Element): [number, number] {
  let ox = BOUND_TEXT_PADDING, oy = BOUND_TEXT_PADDING
  if (c.type === 'ellipse') {
    ox += (c.width / 2) * (1 - Math.SQRT2 / 2)
    oy += (c.height / 2) * (1 - Math.SQRT2 / 2)
  }
  if (c.type === 'diamond') {
    ox += c.width / 4
    oy += c.height / 4
  }
  return [c.x + ox, c.y + oy]
}

/** The shape size whose inner box fits a text of this size (computeContainerDimensionForBoundText). */
export function containerSizeFor(size: number, type: Element['type']) {
  const d = Math.ceil(size) + BOUND_TEXT_PADDING * 2
  if (type === 'ellipse') return Math.round((d / Math.SQRT2) * 2)
  if (type === 'diamond') return 2 * d
  return d
}

/** The smallest shape that still holds one line of this text: one wide letter and one line (getApproxMinLine*). */
export function minContainerSize(t: Pick<TextElement, 'fontSize' | 'fontFamily' | 'lineHeight'>) {
  return {
    width: measureText('W', t.fontSize, t.fontFamily, t.lineHeight).width + BOUND_TEXT_PADDING * 2,
    height: Math.ceil(t.fontSize * t.lineHeight) + BOUND_TEXT_PADDING * 2,
  }
}

/** The lines a bound text draws: what was typed, wrapped to its width. */
export const boundLines = (t: TextElement) => wrapLines(t.text, t.fontSize, t.fontFamily, Math.max(t.width, 1))

// The widest line of a wrap, by the array wrapLines returns: it returns one array per size, font, width and text, so this
// has wrapLines' key and an entry goes when its wrap goes. A font that arrives late changes the widths.
let widths = new WeakMap<string[], number>()
globalThis.document?.fonts?.addEventListener('loadingdone', () => { widths = new WeakMap() })

function widestLine(lines: string[], t: TextElement) {
  let w = widths.get(lines)
  if (w === undefined) {
    w = Math.max(0, ...lines.map((l) => measureText(l.trimEnd(), t.fontSize, t.fontFamily, t.lineHeight).width))
    widths.set(lines, w)
  }
  return w
}

/** Whether the point is on the written part of a bound text: its lines as wide as they are, not the whole inner box. */
export function labelHit(t: TextElement, x: number, y: number) {
  const [lx, ly] = toLocal(t, x, y)
  // above or below the box: no need to know how wide the lines are
  if (ly < 0 || ly > t.height) return false
  const w = widestLine(boundLines(t), t)
  const dx = t.textAlign === 'left' ? 0 : t.textAlign === 'right' ? t.width - w : (t.width - w) / 2
  return w > 0 && lx >= dx && lx <= dx + w
}

/** The bound text after its shape moved from `from` to `to`, or null when more than x and y changed and it needs a layout. */
export function movedBoundText(from: Element, to: Element, text: TextElement): TextElement | null {
  if (from.width !== to.width || from.height !== to.height || from.angle !== to.angle) return null
  const dx = to.x - from.x, dy = to.y - from.y
  return dx || dy ? { ...text, x: text.x + dx, y: text.y + dy, version: text.version + 1 } : text
}

/**
 * The text laid out in its shape, and the shape grown to fit it (redrawTextBoundingBox). The text wraps to the inner
 * width; the shape grows taller when the text is taller than its inner box, and wider only when a single letter does
 * not fit. minHeight lets a shape that grew while its text was written shrink back as the text gets shorter, but never
 * below the height it had before (Excalidraw's original container cache). Unchanged elements come back as the same
 * objects, so laying out a text that already fits changes nothing.
 */
export function layoutBoundText(container: Element, text: TextElement, minHeight?: number): { container: Element; text: TextElement } {
  let c = container
  const wrap = () => wrapLines(text.text, text.fontSize, text.fontFamily, Math.max(boundTextMaxWidth(c), 1))
  let lines = wrap()
  const widest = widestLine(lines, text)
  if (widest > Math.ceil(boundTextMaxWidth(c))) {
    c = { ...c, width: containerSizeFor(widest, c.type) }
    lines = wrap()
  }
  const height = Math.ceil(lines.length * text.fontSize * text.lineHeight)
  const maxH = boundTextMaxHeight(c)
  if (height > maxH) c = { ...c, height: containerSizeFor(height, c.type) }
  else if (minHeight !== undefined && c.height > minHeight && height < maxH) c = { ...c, height: Math.max(minHeight, containerSizeFor(height, c.type)) }
  const width = Math.max(boundTextMaxWidth(c), 1)
  const [ix, iy] = innerOrigin(c)
  const innerH = boundTextMaxHeight(c)
  const v = text.verticalAlign ?? 'middle'
  let y = v === 'top' ? iy : v === 'bottom' ? iy + innerH - height : iy + innerH / 2 - height / 2
  let x = ix
  if (c.angle) {
    // the inner box turns about the shape's centre, and the text with it
    const [cx, cy] = rotate(x + width / 2, y + height / 2, c.x + c.width / 2, c.y + c.height / 2, c.angle)
    x = cx - width / 2
    y = cy - height / 2
  }
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6
  const t = same(text.x, x) && same(text.y, y) && same(text.width, width) && same(text.height, height) && text.angle === c.angle
    ? text
    : { ...text, x, y, width, height, angle: c.angle, version: text.version + 1 }
  if (c !== container) c = { ...c, version: container.version + 1 }
  return { container: c, text: t }
}

/** A bound text as a free one that looks the same where it stood: its wrapping becomes line breaks. */
export function freeText(t: TextElement): TextElement {
  const text = boundLines(t).join('\n')
  const m = measureText(text, t.fontSize, t.fontFamily, t.lineHeight)
  const [ox, oy] = [t.x + t.width / 2, t.y + t.height / 2]
  const dx = t.textAlign === 'left' ? 0 : t.textAlign === 'right' ? t.width - m.width : (t.width - m.width) / 2
  const [cx, cy] = rotate(t.x + dx + m.width / 2, oy, ox, oy, t.angle)
  const out: TextElement = { ...t, text, x: cx - m.width / 2, y: cy - m.height / 2, width: m.width, height: m.height, version: t.version + 1 }
  delete out.containerId
  delete out.verticalAlign
  return out
}

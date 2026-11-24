import type { Element, LinearElement, Point, TextElement } from '../../canvas/types'
import type { Measure } from './diagram'

/**
 * Layout rules for seed boards, in canvas units. Text is measured again with the measure given (the real fonts in
 * the app, see test/boards-e2e.mjs), so a stored width that is too small cannot hide a tight fit.
 *
 * - gap: between any two shapes, a text and a shape it is not in, two texts in different places, and a free text
 *   (a title, an arrow label) and any arrow other than its own.
 * - inset: between a text and the edges of the shape it is in.
 * - line: between two texts in the same shape.
 * - label: between an arrow label and its own arrow (the nearest one).
 * - clear: between an arrow and any shape it is not bound to (a frame that holds one end only is crossed on purpose).
 * Also: no monospace text, and every arrow bound at both ends to a shape on the board.
 */
export const LAYOUT = { gap: 40, inset: 24, line: 6, label: 12, clear: 24 }

export interface Violation { rule: 'gap' | 'inset' | 'line' | 'label' | 'clear' | 'overlap' | 'monospace' | 'unbound'; what: string; distance?: number; min?: number }

interface Box { x0: number; y0: number; x1: number; y1: number }

const SHAPES = new Set(['rectangle', 'ellipse', 'diamond'])
const box = (e: { x: number; y: number; width: number; height: number }): Box => ({ x0: e.x, y0: e.y, x1: e.x + e.width, y1: e.y + e.height })
const contains = (a: Box, b: Box) => b.x0 >= a.x0 && b.y0 >= a.y0 && b.x1 <= a.x1 && b.y1 <= a.y1
const area = (b: Box) => (b.x1 - b.x0) * (b.y1 - b.y0)
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
const outside = (a: Box, b: Box) => Math.hypot(Math.max(0, b.x0 - a.x1, a.x0 - b.x1), Math.max(0, b.y0 - a.y1, a.y0 - b.y1))
const inside = (outer: Box, inner: Box) => Math.min(inner.x0 - outer.x0, inner.y0 - outer.y0, outer.x1 - inner.x1, outer.y1 - inner.y1)

function pointToSegment(p: Point, a: Point, b: Point) {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const t = dx || dy ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point) {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
  return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)
}

/** The distance from a segment to a box: 0 when it touches or crosses it. */
function segmentToBox(a: Point, b: Point, r: Box) {
  const inBox = (p: Point) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1
  if (inBox(a) || inBox(b)) return 0
  const c: Point[] = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]]
  if (c.some((p, i) => segmentsCross(a, b, p, c[(i + 1) % 4]))) return 0
  return Math.min(...c.map((p) => pointToSegment(p, a, b)), outside(r, { x0: a[0], y0: a[1], x1: a[0], y1: a[1] }), outside(r, { x0: b[0], y0: b[1], x1: b[0], y1: b[1] }))
}

const arrowToBox = (pts: Point[], r: Box) => Math.min(...pts.slice(1).map((p, i) => segmentToBox(pts[i], p, r)))

export function checkLayout(elements: readonly Element[], measure: Measure, rules = LAYOUT): Violation[] {
  const out: Violation[] = []
  const shapes = elements.filter((e) => SHAPES.has(e.type))
  const texts = elements.filter((e): e is TextElement => e.type === 'text')
  const arrows = elements.filter((e): e is LinearElement => e.type === 'arrow' || e.type === 'line')
  const byId = new Map(elements.map((e) => [e.id, e]))
  const rect = new Map<Element, Box>(shapes.map((s) => [s, box(s)]))

  // text, measured again: the stored x is the left edge, or the centre/right edge for other alignments
  for (const t of texts) {
    if (t.fontFamily === 'code') out.push({ rule: 'monospace', what: t.text })
    const m = measure(t.text, t.fontSize, t.fontFamily)
    const x = t.textAlign === 'center' ? t.x + t.width / 2 - m.width / 2 : t.textAlign === 'right' ? t.x + t.width - m.width : t.x
    rect.set(t, { x0: x, y0: t.y, x1: x + m.width, y1: t.y + m.height })
  }
  const r = (e: Element) => rect.get(e)!
  const holders = (e: Element) => shapes.filter((s) => s !== e && contains(r(s), r(e)))
  const home = (e: Element) => holders(e).sort((a, b) => area(r(a)) - area(r(b)))[0] ?? null
  const isFrame = (s: Element) => shapes.some((o) => o !== s && contains(r(s), r(o)))
  const name = (e: Element): string => {
    if (e.type === 'text') return JSON.stringify((e as TextElement).text)
    const label = texts.find((t) => e.groupIds.length && t.groupIds[0] === e.groupIds[0])
    if (label) return e.type + ' ' + JSON.stringify(label.text)
    const title = texts.find((t) => home(t) === e)
    return e.type + ' ' + (title ? JSON.stringify(title.text) : e.id)
  }
  const need = (rule: Violation['rule'], what: string, distance: number, min: number) => {
    if (distance < min - 0.5) out.push({ rule, what, distance: Math.round(distance * 10) / 10, min })
  }

  // shapes against shapes
  for (const [i, a] of shapes.entries()) {
    for (const b of shapes.slice(i + 1)) {
      const what = name(a) + ' / ' + name(b)
      if (contains(r(a), r(b))) need('gap', what, inside(r(a), r(b)), rules.gap)
      else if (contains(r(b), r(a))) need('gap', what, inside(r(b), r(a)), rules.gap)
      else if (overlaps(r(a), r(b))) out.push({ rule: 'overlap', what })
      else need('gap', what, outside(r(a), r(b)), rules.gap)
    }
  }

  // texts against shapes and texts
  for (const [i, t] of texts.entries()) {
    const own = home(t)
    const held = new Set(holders(t))
    if (own) need('inset', name(t) + ' in ' + name(own), inside(r(own), r(t)), rules.inset)
    for (const s of shapes) {
      if (held.has(s)) continue
      if (overlaps(r(s), r(t))) out.push({ rule: 'overlap', what: name(t) + ' / ' + name(s) })
      else need('gap', name(t) + ' / ' + name(s), outside(r(s), r(t)), rules.gap)
    }
    for (const u of texts.slice(i + 1)) {
      const same = own === home(u)
      if (overlaps(r(t), r(u))) out.push({ rule: 'overlap', what: name(t) + ' / ' + name(u) })
      else need(same && own ? 'line' : 'gap', name(t) + ' / ' + name(u), outside(r(t), r(u)), same && own ? rules.line : rules.gap)
    }
  }

  // arrows: bound at both ends, clear of every other shape, and clear of every text but their own label
  for (const a of arrows) {
    const ends = [a.startBinding?.elementId, a.endBinding?.elementId].map((id) => (id ? byId.get(id) : undefined))
    if (ends.some((e) => !e || !SHAPES.has(e.type))) {
      out.push({ rule: 'unbound', what: 'arrow ' + a.id })
      continue
    }
    const [s, e] = ends as Element[]
    const what = 'arrow ' + name(s) + ' -> ' + name(e)
    const pts: Point[] = a.points.map(([x, y]) => [a.x + x, a.y + y])
    for (const sh of shapes) {
      if (sh === s || sh === e) continue
      const holdsS = contains(r(sh), r(s)), holdsE = contains(r(sh), r(e))
      if (holdsS || holdsE) continue
      need('clear', what + ' / ' + name(sh), arrowToBox(pts, r(sh)), rules.clear)
    }
  }
  for (const t of texts) {
    const own = home(t)
    if (own && !isFrame(own)) continue
    const near = arrows.map((a) => ({ a, d: arrowToBox(a.points.map(([x, y]) => [a.x + x, a.y + y] as Point), r(t)) })).sort((p, q) => p.d - q.d)
    near.forEach(({ a, d }, i) => {
      const mine = i === 0 && d < rules.gap
      need(mine ? 'label' : 'gap', name(t) + ' / arrow ' + a.id, d, mine ? rules.label : rules.gap)
    })
  }
  return out
}

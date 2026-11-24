import { center, elementBounds, normalizePoints, rotate, signedDistance, toLocal } from './geometry'
import type { Binding, Element, LinearElement, Point } from './types'
import { isBindable } from './types'

// Arrow binding, after Excalidraw's packages/element/src/binding.ts (MIT): an arrow end binds to the shape under or
// near it, stores a focus point as a fraction of the shape's box, and is recomputed from that focus whenever either the
// shape or the other end changes.

const BASE_BINDING_GAP = 5
const MIN_BINDABLE_SIZE = 1

/** Space between a bound 'orbit' end and the shape's stroke centre (Excalidraw getBindingGap). */
const bindingGap = (el: Element) => BASE_BINDING_GAP + el.strokeWidth / 2

/** How far outside a shape an end still binds, in world units (Excalidraw maxBindingDistance_simple). */
const maxBindingDistance = (zoom: number) => Math.min(30, Math.max(15, 15 / (Math.min(zoom, 1) * 1.5)))

const isOpaque = (el: Element) => el.type !== 'text' && el.backgroundColor !== 'transparent'
const area = (el: Element) => Math.max(1e-5, el.width * el.height)

/**
 * The shape an arrow end at (x, y) binds to, or null (Excalidraw getHoveredElementForBinding): the closest outline
 * within reach wins, except that a smaller shape mostly inside it wins when the point is inside both. An opaque shape
 * containing the point hides everything behind it.
 */
export function bindingTarget(elements: readonly Element[], x: number, y: number, zoom: number): Element | null {
  const reach = maxBindingDistance(zoom)
  const found: { el: Element; d: number }[] = []
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i]
    // a shape's label is part of the shape: arrows bind to the shape
    if (!isBindable(el) || (el.type === 'text' && el.containerId)) continue
    const b = elementBounds(el)
    if (x < b.minX - reach || x > b.maxX + reach || y < b.minY - reach || y > b.maxY + reach) continue
    const d = signedDistance(el, x, y)
    if (d >= reach) continue
    if (!el.locked) found.push({ el, d })
    if (d <= 0 && isOpaque(el)) break
  }
  if (found.length < 2) return found[0]?.el ?? null
  found.sort((a, b) => Math.abs(a.d) - Math.abs(b.d))
  const best = found[0]
  if (best.d > 0) return best.el
  const bb = elementBounds(best.el)
  const nested = found.find(({ el, d }) => {
    if (el === best.el || d > 0) return false
    const b = elementBounds(el)
    const overlap = Math.max(0, Math.min(b.maxX, bb.maxX) - Math.max(b.minX, bb.minX)) * Math.max(0, Math.min(b.maxY, bb.maxY) - Math.max(b.minY, bb.minY))
    return overlap / area(el) > 0.25 && area(el) / area(best.el) < 0.75
  })
  return (nested ?? best).el
}

/** A world point as a fraction of the shape's unrotated box (Excalidraw calculateFixedPointForNonElbowArrowBinding). */
export function fixedPointOf(shape: Element, p: Point): Point {
  if (shape.width < MIN_BINDABLE_SIZE || shape.height < MIN_BINDABLE_SIZE) return [0.5, 0.5]
  const [lx, ly] = toLocal(shape, p[0], p[1])
  const floor = bindingGap(shape)
  return [lx / Math.max(shape.width, floor), ly / Math.max(shape.height, floor)]
}

export function focusOf(b: Binding, shape: Element): Point {
  const [cx, cy] = center(shape)
  return rotate(shape.x + b.fixedPoint[0] * shape.width, shape.y + b.fixedPoint[1] * shape.height, cx, cy, shape.angle)
}

/** The midpoint of the side next to p, when p is outside the shape and close to it (Excalidraw getSnapOutlineMidPoint). */
export function sideMidpointSnap(shape: Element, p: Point, zoom: number): Point | null {
  if (signedDistance(shape, p[0], p[1]) <= 0) return null
  const reach = maxBindingDistance(zoom) + shape.strokeWidth / 2
  const [cx, cy] = center(shape)
  const { x, y, width: w, height: h } = shape
  for (const [mx, my] of [[x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2], [x + w / 2, y]] as Point[]) {
    const m = rotate(mx, my, cx, cy, shape.angle)
    if (Math.hypot(m[0] - p[0], m[1] - p[1]) <= reach) return m
  }
  return null
}

/**
 * Where the line from `from` through p meets the shape's diagonals (centre lines for ellipses and diamonds), when that
 * is inside the shape (Excalidraw projectFixedPointOntoDiagonal). An end bound there slides along the outline as the
 * arrow turns, instead of staying pinned.
 */
export function projectOntoDiagonals(shape: Element, from: Point, p: Point): Point | null {
  const [cx, cy] = center(shape)
  const { x, y, width: w, height: h } = shape
  const local: [Point, Point][] = shape.type === 'ellipse' || shape.type === 'diamond'
    ? [[[x + w / 2, y], [x + w / 2, y + h]], [[x, y + h / 2], [x + w, y + h / 2]]]
    : [[[x, y], [x + w, y + h]], [[x + w, y], [x, y + h]]]
  const dx = p[0] - from[0], dy = p[1] - from[1]
  const len = Math.hypot(dx, dy)
  if (len < 3) return null
  const far: Point = [from[0] + (dx / len) * (2 * len + Math.hypot(w, h)), from[1] + (dy / len) * (2 * len + Math.hypot(w, h))]
  let best: Point | null = null, bestD = Infinity
  for (const [a, b] of local) {
    const q = segmentIntersection(from, far, rotate(a[0], a[1], cx, cy, shape.angle), rotate(b[0], b[1], cx, cy, shape.angle))
    if (!q) continue
    const d = Math.hypot(q[0] - from[0], q[1] - from[1])
    if (d < bestD) { best = q; bestD = d }
  }
  return best && signedDistance(shape, best[0], best[1]) <= 0 ? best : null
}

function segmentIntersection(a: Point, b: Point, c: Point, d: Point): Point | null {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]]
  const den = r[0] * s[1] - r[1] * s[0]
  if (Math.abs(den) < 1e-9) return null
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + t * r[0], a[1] + t * r[1]] : null
}

/**
 * The first point, walking from `from` toward `to`, that is within the gap of the shape's outline. Null when the
 * walk never gets that close. Sampled inside the shape's box, then refined by bisection.
 */
function gapCrossing(shape: Element, from: Point, to: Point, gap: number): Point | null {
  const f = (t: number) => signedDistance(shape, from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t) - gap
  if (f(0) <= 0) return null
  const [ax, ay] = toLocal(shape, from[0], from[1]), [bx, by] = toLocal(shape, to[0], to[1])
  let t0 = 0, t1 = 1
  for (const [a, d, lo, hi] of [[ax, bx - ax, -gap, shape.width + gap], [ay, by - ay, -gap, shape.height + gap]]) {
    if (Math.abs(d) < 1e-9) { if (a < lo || a > hi) return null; continue }
    let u = (lo - a) / d, v = (hi - a) / d
    if (u > v) [u, v] = [v, u]
    t0 = Math.max(t0, u); t1 = Math.min(t1, v)
  }
  if (t0 > t1) return null
  const len = Math.hypot(to[0] - from[0], to[1] - from[1])
  const step = Math.max(1e-4, Math.min(1, 2 / Math.max(len, 1e-9)))
  let prev = t0
  if (f(prev) <= 0) return prev === 0 ? null : refine(f, Math.max(0, prev - step), prev, from, to)
  for (let t = t0 + step; t <= t1 + step; t += step) {
    const tc = Math.min(t, 1)
    if (f(tc) <= 0) return refine(f, prev, tc, from, to)
    prev = tc
    if (tc === 1) break
  }
  return null
}

function refine(f: (t: number) => number, lo: number, hi: number, from: Point, to: Point): Point {
  for (let i = 0; i < 16; i++) {
    const m = (lo + hi) / 2
    if (f(m) > 0) lo = m
    else hi = m
  }
  return [from[0] + (to[0] - from[0]) * hi, from[1] + (to[1] - from[1]) * hi]
}

export function globalPoints(el: LinearElement): Point[] {
  const [cx, cy] = center(el)
  return el.points.map(([px, py]) => rotate(el.x + px, el.y + py, cx, cy, el.angle))
}

/** Where a bound end sits (Excalidraw updateBoundPoint): the focus for 'inside', else the gap crossing toward the other end. */
function boundEnd(arrow: LinearElement, which: 'start' | 'end', get: (id: string) => Element | undefined, pts: Point[]): Point | null {
  const b = which === 'start' ? arrow.startBinding : arrow.endBinding
  const shape = b && get(b.elementId)
  if (!b || !shape) return null
  const focus = focusOf(b, shape)
  if (b.mode === 'inside') return focus
  const ob = which === 'start' ? arrow.endBinding : arrow.startBinding
  const oshape = ob && get(ob.elementId)
  const other = pts.length === 2 && ob && oshape ? focusOf(ob, oshape) : pts[which === 'start' ? 1 : pts.length - 2]
  return gapCrossing(shape, other, focus, bindingGap(shape)) ?? focus
}

/** The arrow with its bound ends moved to where their bindings put them. */
export function placeBoundEnds(arrow: LinearElement, get: (id: string) => Element | undefined): LinearElement {
  if (!arrow.startBinding && !arrow.endBinding) return arrow
  const pts = globalPoints(arrow)
  const s = boundEnd(arrow, 'start', get, pts), e = boundEnd(arrow, 'end', get, pts)
  if (!s && !e) return arrow
  const next = pts.slice()
  if (s) next[0] = s
  if (e) next[next.length - 1] = e
  if (next.every((p, i) => p[0] === pts[i][0] && p[1] === pts[i][1])) return arrow
  return normalizePoints({ ...arrow, points: next.map((p) => toLocal(arrow, p[0], p[1])), version: arrow.version + 1 })
}

/** Is this element bound to any of the ids? */
export const boundTo = (el: Element, ids: ReadonlySet<string>) =>
  el.type === 'arrow' && ((!!el.startBinding && ids.has(el.startBinding.elementId)) || (!!el.endBinding && ids.has(el.endBinding.elementId)))

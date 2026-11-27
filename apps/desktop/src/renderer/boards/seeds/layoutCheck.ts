import type { Element, LinearElement, Point, TextElement } from '../../canvas/types'
import type { Measure } from './diagram'
import { ARROWS, crossing, detourOf, drawnPath } from './arrowCheck'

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
 * - cover: between an arrow and a text inside a shape (a box's label): an arrow never runs over a label.
 * - heads: between two arrowheads' tips, so heads that meet at one point do not pile up.
 * - escape: an arrow whose two ends sit in one frame (a section tile) stays inside that frame.
 * - cross: two arrows never cross, except where arrows that share a box meet next to it (arrowCheck.ts), and where
 *   two straight arrows cross at 45° or more: a graph that cannot be drawn flat (four boxes all joined) needs that X,
 *   and a wide X reads clearly. A bent route that crosses, or a shallow crossing, could have gone round.
 * - detour: an arrow travels at most 1.6 times the elbow distance between its ends (|dx| + |dy|), or 160 units more.
 *   Both judge an arrow as the page draws it: a rounded arrow with bends is the curve through them.
 * Also: no monospace text, text never larger than its box (overflow), and every arrow bound at both ends to a shape.
 * With minFont: no free text (a note, a title, an arrow label) smaller than that (small).
 * Graphs, matrices, file cards and images are shapes here: they take room like a box does.
 */
export const LAYOUT = { gap: 40, inset: 24, line: 6, label: 12, clear: 24, cover: 8, heads: 20 }
export type LayoutRules = typeof LAYOUT & { minFont?: number }

export type Rule = 'gap' | 'inset' | 'overflow' | 'line' | 'label' | 'clear' | 'covered' | 'heads' | 'overlap' | 'monospace' | 'unbound' | 'escape' | 'small' | 'cross' | 'detour'

/** ids: the elements the problem is between, so whoever fixes it knows what to move. */
export interface Violation { rule: Rule; what: string; ids: string[]; distance?: number; min?: number }

interface Box { x0: number; y0: number; x1: number; y1: number }

const SHAPES = new Set(['rectangle', 'ellipse', 'diamond', 'graph', 'matrix', 'file', 'image'])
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
const bounds = (pts: Point[]): Box => {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}
const finite = (b: Box) => Number.isFinite(b.x0) && Number.isFinite(b.y0) && Number.isFinite(b.x1) && Number.isFinite(b.y1)

/** One result per element: the pair loops ask for the same holders, homes and names again and again. */
function memo<T>(f: (e: Element) => T) {
  const seen = new Map<Element, T>()
  return (e: Element): T => {
    if (!seen.has(e)) seen.set(e, f(e))
    return seen.get(e) as T
  }
}

export function checkLayout(elements: readonly Element[], measure: Measure, rules: LayoutRules = LAYOUT): Violation[] {
  const out: Violation[] = []
  const shapes = elements.filter((e) => SHAPES.has(e.type))
  const texts = elements.filter((e): e is TextElement => e.type === 'text')
  const arrows = elements.filter((e): e is LinearElement => e.type === 'arrow' || e.type === 'line')
  const byId = new Map(elements.map((e) => [e.id, e]))
  const rect = new Map<Element, Box>(shapes.map((s) => [s, box(s)]))

  // text, measured again: the stored x is the left edge, or the centre/right edge for other alignments
  for (const t of texts) {
    if (t.fontFamily === 'code') out.push({ rule: 'monospace', what: t.text, ids: [t.id] })
    if (rules.minFont && !t.containerId && t.fontSize < rules.minFont) out.push({ rule: 'small', what: JSON.stringify(t.text), ids: [t.id], distance: t.fontSize, min: rules.minFont })
    const m = measure(t.text, t.fontSize, t.fontFamily)
    const x = t.textAlign === 'center' ? t.x + t.width / 2 - m.width / 2 : t.textAlign === 'right' ? t.x + t.width - m.width : t.x
    rect.set(t, { x0: x, y0: t.y, x1: x + m.width, y1: t.y + m.height })
  }
  const r = (e: Element) => rect.get(e)!
  const holders = memo((e) => shapes.filter((s) => s !== e && contains(r(s), r(e))))
  const home = memo((e) => [...holders(e)].sort((a, b) => area(r(a)) - area(r(b)))[0] ?? null)
  const isFrame = memo((s) => shapes.some((o) => o !== s && contains(r(s), r(o))))
  const name = memo((e): string => {
    if (e.type === 'text') return JSON.stringify((e as TextElement).text)
    const label = texts.find((t) => e.groupIds.length && t.groupIds[0] === e.groupIds[0])
    if (label) return e.type + ' ' + JSON.stringify(label.text)
    const title = texts.find((t) => home(t) === e)
    return e.type + ' ' + (title ? JSON.stringify(title.text) : e.id)
  })
  // what is built only for a problem that is reported: most pairs pass
  const need = (rule: Rule, what: () => string, ids: string[], distance: number, min: number) => {
    if (distance < min - 0.5) out.push({ rule, what: what(), ids, distance: Math.round(distance * 10) / 10, min })
  }
  const ends_ = memo((a) => (a as LinearElement).points.map(([x, y]): Point => [a.x + x, a.y + y]))
  // Pairs farther apart than a rule's min (plus 1 for rounding) cannot break it: a box, a text and an arrow's points
  // are each inside their bounds, so the true distance between two of them is at least the distance between the bounds.
  // Only on a board where every bound is a finite number; NaN or Infinity anywhere checks every pair as before.
  const reach = new Map(arrows.map((a) => [a, bounds(ends_(a))]))
  const drawn = arrows.map((a) => {
    const pts = drawnPath(a)
    return { a, pts, reach: bounds(pts), ends: [a.startBinding?.elementId, a.endBinding?.elementId] }
  })
  const prune = [...rect.values(), ...reach.values(), ...drawn.map((x) => x.reach)].every(finite)
  const far = (a: Box, b: Box, min: number) => prune && outside(a, b) >= Math.max(min, 0) + 1

  // shapes against shapes
  for (const [i, a] of shapes.entries()) {
    for (const b of shapes.slice(i + 1)) {
      if (far(r(a), r(b), rules.gap)) continue
      const what = () => name(a) + ' / ' + name(b)
      const ids = [a.id, b.id]
      if (contains(r(a), r(b))) need('gap', what, ids, inside(r(a), r(b)), rules.gap)
      else if (contains(r(b), r(a))) need('gap', what, ids, inside(r(b), r(a)), rules.gap)
      else if (overlaps(r(a), r(b))) out.push({ rule: 'overlap', what: what(), ids })
      else need('gap', what, ids, outside(r(a), r(b)), rules.gap)
    }
  }

  // texts against shapes and texts
  for (const [i, t] of texts.entries()) {
    const own = home(t)
    const held = new Set(holders(t))
    if (own) {
      const d = inside(r(own), r(t))
      need(d < 0 ? 'overflow' : 'inset', () => name(t) + ' in ' + name(own), [t.id, own.id], d, rules.inset)
    } else if (t.containerId && byId.has(t.containerId)) {
      out.push({ rule: 'overflow', what: name(t) + ' in ' + name(byId.get(t.containerId)!), ids: [t.id, t.containerId] })
    }
    for (const s of shapes) {
      if (held.has(s) || s.id === t.containerId || far(r(s), r(t), rules.gap)) continue
      if (overlaps(r(s), r(t))) out.push({ rule: 'overlap', what: name(t) + ' / ' + name(s), ids: [t.id, s.id] })
      else need('gap', () => name(t) + ' / ' + name(s), [t.id, s.id], outside(r(s), r(t)), rules.gap)
    }
    for (const u of texts.slice(i + 1)) {
      const same = own === home(u)
      const min = same && own ? rules.line : rules.gap
      if (far(r(t), r(u), min)) continue
      if (overlaps(r(t), r(u))) out.push({ rule: 'overlap', what: name(t) + ' / ' + name(u), ids: [t.id, u.id] })
      else need(same && own ? 'line' : 'gap', () => name(t) + ' / ' + name(u), [t.id, u.id], outside(r(t), r(u)), min)
    }
  }

  // arrows: bound at both ends, clear of every other shape, and clear of every text but their own label
  for (const a of arrows) {
    const ends = [a.startBinding?.elementId, a.endBinding?.elementId].map((id) => (id ? byId.get(id) : undefined))
    if (ends.some((e) => !e || !SHAPES.has(e.type))) {
      out.push({ rule: 'unbound', what: 'arrow ' + a.id, ids: [a.id] })
      continue
    }
    const [s, e] = ends as Element[]
    const what = 'arrow ' + name(s) + ' -> ' + name(e)
    const pts = ends_(a)
    for (const sh of shapes) {
      if (sh === s || sh === e) continue
      const holdsS = contains(r(sh), r(s)), holdsE = contains(r(sh), r(e))
      if (holdsS || holdsE || far(reach.get(a)!, r(sh), rules.clear)) continue
      need('clear', () => what + ' / ' + name(sh), [a.id, sh.id], arrowToBox(pts, r(sh)), rules.clear)
    }
    const frame = home(s)
    if (frame && frame === home(e)) {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
      need('escape', () => what + ' / ' + name(frame), [a.id, frame.id], inside(r(frame), { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }), 0)
    }
  }
  for (const t of texts) {
    const own = home(t)
    if (own && !isFrame(own)) {
      // a box's label: no arrow may run over it, its own box's arrows included
      for (const a of arrows) {
        if (!far(reach.get(a)!, r(t), rules.cover)) need('covered', () => name(t) + ' / arrow ' + a.id, [t.id, a.id], arrowToBox(ends_(a), r(t)), rules.cover)
      }
      continue
    }
    // only an arrow within gap can be the label's own (the nearest, closer than gap) or too close to it; the arrows
    // dropped are farther than any of those, so the nearest one and the order of the ones reported stay the same
    const near = arrows.filter((a) => !far(reach.get(a)!, r(t), rules.gap)).map((a) => ({ a, d: arrowToBox(ends_(a), r(t)) })).sort((p, q) => p.d - q.d)
    near.forEach(({ a, d }, i) => {
      const mine = i === 0 && d < rules.gap
      need(mine ? 'label' : 'gap', () => name(t) + ' / arrow ' + a.id, [t.id, a.id], d, mine ? rules.label : rules.gap)
    })
  }

  // arrows against arrows: no crossings, and no arrow that wanders far from the shortest elbow between its ends
  for (const [i, x] of drawn.entries()) {
    const d = detourOf(x.pts)
    if (d.ratio > ARROWS.detour && d.extra > ARROWS.detourExtra) out.push({ rule: 'detour', what: 'arrow ' + x.a.id, ids: [x.a.id], distance: Math.round(d.ratio * 100) / 100, min: ARROWS.detour })
    for (const y of drawn.slice(i + 1)) {
      // two routes cross only where their bounds meet
      if (far(x.reach, y.reach, 0)) continue
      const shared = x.ends.some((id) => id && y.ends.includes(id))
      const tips = [x.pts[0], x.pts[x.pts.length - 1], y.pts[0], y.pts[y.pts.length - 1]]
      const straight = x.pts.length === 2 && y.pts.length === 2
      const hit = x.pts.slice(1).some((p, k) => y.pts.slice(1).some((q, j) => {
        const c = crossing([x.pts[k], p], [y.pts[j], q])
        if (!c || (shared && tips.some((t) => Math.hypot(t[0] - c[0], t[1] - c[1]) < 12))) return false
        const u = [p[0] - x.pts[k][0], p[1] - x.pts[k][1]], v = [q[0] - y.pts[j][0], q[1] - y.pts[j][1]]
        const sin = Math.abs(u[0] * v[1] - u[1] * v[0]) / (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]) || 1)
        return !(straight && sin >= Math.SQRT1_2)
      }))
      if (hit) out.push({ rule: 'cross', what: 'arrows ' + x.a.id + ' and ' + y.a.id, ids: [x.a.id, y.a.id] })
    }
  }

  // arrowheads: the tip of each end that has a head, and no two tips on top of each other
  const tips = arrows.filter((a) => a.type === 'arrow').flatMap((a) => {
    const pts = ends_(a)
    return [...(a.startArrowhead ? [{ a, p: pts[0] }] : []), ...(a.endArrowhead ? [{ a, p: pts[pts.length - 1] }] : [])]
  })
  for (const [i, x] of tips.entries()) {
    for (const y of tips.slice(i + 1)) {
      if (x.a === y.a) continue
      need('heads', () => 'arrowheads of ' + x.a.id + ' and ' + y.a.id, [x.a.id, y.a.id], Math.hypot(x.p[0] - y.p[0], x.p[1] - y.p[1]), rules.heads)
    }
  }
  return out
}

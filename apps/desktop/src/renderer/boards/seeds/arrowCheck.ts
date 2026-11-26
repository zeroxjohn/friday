// Arrow quality on a whole board, in numbers: what makes a dense diagram look sloppy (John, 2026-11-26: "in graphs
// that have lots of relations and boxes the arrows are not super accurate / presentable"). The layout check
// (layoutCheck.ts) turns two of these into rules, cross and detour; the layout engine's tests hold the rest to a bar.
//
// - crossings: two arrows that cross away from their ends (arrows that meet at a shared box do not count).
// - detour: an arrow's length over the shortest elbow path between its two ends (|dx| + |dy|). 1 is a straight
//   line or a single elbow; 2 means it travels twice as far as it needs to.
// - labels on lines: a free text (an arrow label, a note, a title) or a box's label that an arrow runs over.
// - curved: an arrow with bends drawn as a curve through them (rounded): its curve swings past its own bends.
// - off port: an arrow end that is not on its shape's outline (more than the binding gap away, or inside it), or
//   whose last leg comes in at a slant to an elbow route.
// - bundles: two arrows that run on top of each other for a stretch, so they read as one line.
import type { Element, LinearElement, Point, TextElement } from '../../canvas/types'

export const ARROWS = { detour: 1.6, detourExtra: 160, end: 4, port: 14, bundle: 6, bundleRun: 24 }

export interface ArrowStats {
  arrows: number
  crossings: number
  /** Arrows that travel more than ARROWS.detour times the elbow distance between their ends, and 160 units more. */
  detours: number
  maxDetour: number
  meanDetour: number
  labelsOnLines: number
  curved: number
  offPort: number
  bundles: number
  /** Where each problem is, for a screenshot: the point and what it is. */
  at: { kind: 'cross' | 'detour' | 'label' | 'curved' | 'port' | 'bundle'; p: Point; ids: string[] }[]
}

type Seg = [Point, Point]
const SHAPES = new Set(['rectangle', 'ellipse', 'diamond', 'graph', 'matrix', 'file', 'image'])

export const arrowPoints = (a: LinearElement): Point[] => a.points.map(([x, y]) => [a.x + x, a.y + y])
const segs = (pts: Point[]): Seg[] => pts.slice(1).map((p, i) => [pts[i], p])
/**
 * The path the page draws: the points, or for a rounded arrow with bends the curve roughjs draws through them (a
 * Catmull-Rom spline, canvas/shapes.ts linear), sampled. Curves swing past their bends, so they are judged as drawn.
 */
export function drawnPath(a: LinearElement): Point[] {
  const p = arrowPoints(a)
  if (!a.rounded || p.length < 3) return p
  const out: Point[] = [p[0]]
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[Math.max(0, i - 1)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(p.length - 1, i + 2)]
    const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    for (let k = 1; k <= 12; k++) {
      const t = k / 12, u = 1 - t
      out.push([u * u * u * p1[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p2[0], u * u * u * p1[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p2[1]])
    }
  }
  return out
}

export const routeLength = (pts: Point[]) => segs(pts).reduce((k, [a, b]) => k + Math.hypot(b[0] - a[0], b[1] - a[1]), 0)

/** A proper crossing point of two segments, or null (touching ends and parallel runs are not crossings). */
export function crossing([a, b]: Seg, [c, d]: Seg): Point | null {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]]
  const den = r[0] * s[1] - r[1] * s[0]
  if (Math.abs(den) < 1e-9) return null
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den
  if (t < 0 || t > 1 || u < 0 || u > 1) return null
  const p: Point = [a[0] + t * r[0], a[1] + t * r[1]]
  // a T, where one route turns off another (two arrows that share a trunk), is a junction, not a crossing
  return [a, b, c, d].some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1.5) ? null : p
}

/** The shortest elbow path between the ends, over the route's length. */
export function detourOf(pts: Point[]) {
  const [s, e] = [pts[0], pts[pts.length - 1]]
  const direct = Math.abs(e[0] - s[0]) + Math.abs(e[1] - s[1])
  const len = routeLength(pts)
  return { ratio: direct > 1 ? len / direct : 1, extra: len - direct }
}

function segToRect([a, b]: Seg, r: { x0: number; y0: number; x1: number; y1: number }, pad: number) {
  // sample: segments are short next to text, and this is a statistic, not a rule
  const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4))
  for (let i = 0; i <= n; i++) {
    const x = a[0] + ((b[0] - a[0]) * i) / n, y = a[1] + ((b[1] - a[1]) * i) / n
    if (x >= r.x0 - pad && x <= r.x1 + pad && y >= r.y0 - pad && y <= r.y1 + pad) return [x, y] as Point
  }
  return null
}

/** Distance from a point to a shape's box outline: negative inside. */
function toOutline(s: Element, p: Point) {
  if (s.type === 'ellipse') {
    const rx = s.width / 2, ry = s.height / 2, cx = s.x + rx, cy = s.y + ry
    const k = Math.hypot((p[0] - cx) / rx, (p[1] - cy) / ry)
    return (k - 1) * Math.min(rx, ry)
  }
  if (s.type === 'diamond') {
    const rx = s.width / 2, ry = s.height / 2, cx = s.x + rx, cy = s.y + ry
    const k = Math.abs(p[0] - cx) / rx + Math.abs(p[1] - cy) / ry
    return ((k - 1) * rx * ry) / Math.hypot(rx, ry)
  }
  const dx = Math.max(s.x - p[0], p[0] - s.x - s.width), dy = Math.max(s.y - p[1], p[1] - s.y - s.height)
  return dx > 0 || dy > 0 ? Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) : Math.max(dx, dy)
}

export function arrowStats(elements: readonly Element[]): ArrowStats {
  const arrows = elements.filter((e): e is LinearElement => e.type === 'arrow' && e.points.length > 1)
  const byId = new Map(elements.map((e) => [e.id, e]))
  const at: ArrowStats['at'] = []
  const routes = arrows.map((a) => ({ a, pts: drawnPath(a), corners: arrowPoints(a), ends: [a.startBinding?.elementId, a.endBinding?.elementId] }))

  let crossings = 0, bundles = 0
  for (const [i, x] of routes.entries()) {
    for (const y of routes.slice(i + 1)) {
      const shared = x.ends.some((id) => id && y.ends.includes(id))
      for (const s of segs(x.pts)) {
        for (const t of segs(y.pts)) {
          const p = crossing(s, t)
          // arrows that leave or reach one box may touch next to it: only a crossing away from both ends counts
          const nearEnd = (q: Point) => [x.pts[0], x.pts[x.pts.length - 1], y.pts[0], y.pts[y.pts.length - 1]].some((e) => Math.hypot(e[0] - q[0], e[1] - q[1]) < 12)
          if (p && !(shared && nearEnd(p))) { crossings++; at.push({ kind: 'cross', p, ids: [x.a.id, y.a.id] }) }
          // a bundle: two axis-aligned runs on one line (within 6), overlapping for 24 or more
          const h = (g: Seg) => Math.abs(g[0][1] - g[1][1]) < 0.5, v = (g: Seg) => Math.abs(g[0][0] - g[1][0]) < 0.5
          const run = (k: 0 | 1) => {
            const o = 1 - k
            if (Math.abs(s[0][o] - t[0][o]) > ARROWS.bundle) return 0
            const lo = Math.max(Math.min(s[0][k], s[1][k]), Math.min(t[0][k], t[1][k])), hi = Math.min(Math.max(s[0][k], s[1][k]), Math.max(t[0][k], t[1][k]))
            return hi - lo
          }
          const len = h(s) && h(t) ? run(0) : v(s) && v(t) ? run(1) : 0
          if (len >= ARROWS.bundleRun && !shared) { bundles++; at.push({ kind: 'bundle', p: [(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2], ids: [x.a.id, y.a.id] }) }
        }
      }
    }
  }

  let detours = 0, maxDetour = 1, sum = 0, curved = 0, offPort = 0
  for (const { a, pts, corners } of routes) {
    const d = detourOf(pts)
    sum += d.ratio
    maxDetour = Math.max(maxDetour, d.ratio)
    if (d.ratio > ARROWS.detour && d.extra > ARROWS.detourExtra) {
      detours++
      at.push({ kind: 'detour', p: pts[Math.floor(pts.length / 2)], ids: [a.id] })
    }
    if (a.rounded && corners.length > 2) { curved++; at.push({ kind: 'curved', p: corners[1], ids: [a.id] }) }
    const elbow = corners.length > 2 && segs(corners).slice(1, -1).every(([p, q]) => Math.abs(p[0] - q[0]) < 0.5 || Math.abs(p[1] - q[1]) < 0.5)
    for (const [b, end, prev] of [[a.startBinding, corners[0], corners[1]], [a.endBinding, corners[corners.length - 1], corners[corners.length - 2]]] as const) {
      const s = b && byId.get(b.elementId)
      if (!s || !SHAPES.has(s.type)) continue
      const d = toOutline(s, end)
      const slant = elbow && Math.abs(end[0] - prev[0]) > 0.5 && Math.abs(end[1] - prev[1]) > 0.5
      if (d < -ARROWS.end || d > ARROWS.port || slant) { offPort++; at.push({ kind: 'port', p: end, ids: [a.id, s.id] }) }
    }
  }

  let labelsOnLines = 0
  for (const t of elements.filter((e): e is TextElement => e.type === 'text' && !!e.text)) {
    const own = t.containerId ? byId.get(t.containerId) : undefined
    // a box's label: the text block centred in its box, the way the page draws it
    const lines = t.text.split('\n').length
    const h = own ? lines * t.fontSize * (t.lineHeight || 1.25) : t.height
    const r = own ? { x0: own.x + own.width * 0.2, y0: own.y + own.height / 2 - h / 2, x1: own.x + own.width * 0.8, y1: own.y + own.height / 2 + h / 2 } : { x0: t.x, y0: t.y, x1: t.x + t.width, y1: t.y + t.height }
    for (const { a, pts } of routes) {
      const hit = segs(pts).map((g) => segToRect(g, r, 2)).find(Boolean)
      if (hit) { labelsOnLines++; at.push({ kind: 'label', p: hit, ids: [t.id, a.id] }); break }
    }
  }

  return { arrows: arrows.length, crossings, detours, maxDetour: round(maxDetour), meanDetour: round(arrows.length ? sum / arrows.length : 1), labelsOnLines, curved, offPort, bundles, at }
}

const round = (v: number) => Math.round(v * 100) / 100

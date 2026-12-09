import type { Bounds, Element, Point } from './types'
import { hasPoints } from './types'

export const rotate = (x: number, y: number, cx: number, cy: number, a: number): Point => {
  const c = Math.cos(a), s = Math.sin(a)
  const dx = x - cx, dy = y - cy
  return [cx + dx * c - dy * s, cy + dx * s + dy * c]
}

export const center = (el: Element): Point => [el.x + el.width / 2, el.y + el.height / 2]

function pointsBox(points: Point[]): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  if (!points.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  return { minX, minY, maxX, maxY }
}

/** Axis-aligned world bounds, including rotation. */
export function elementBounds(el: Element): Bounds {
  const [cx, cy] = center(el)
  const corners: Point[] = hasPoints(el) && el.points.length
    ? el.points.map(([px, py]) => rotate(el.x + px, el.y + py, cx, cy, el.angle))
    : [
        rotate(el.x, el.y, cx, cy, el.angle),
        rotate(el.x + el.width, el.y, cx, cy, el.angle),
        rotate(el.x + el.width, el.y + el.height, cx, cy, el.angle),
        rotate(el.x, el.y + el.height, cx, cy, el.angle),
      ]
  return pointsBox(corners)
}

const boundsCache = new WeakMap<Element, Bounds>()

/** elementBounds, worked out once per element object: elements are immutable, a change swaps in a new object. */
export function cachedBounds(el: Element): Bounds {
  let b = boundsCache.get(el)
  if (!b) boundsCache.set(el, (b = elementBounds(el)))
  return b
}

export function unionBounds(list: Element[]): Bounds | null {
  if (!list.length) return null
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const el of list) {
    const e = elementBounds(el)
    b.minX = Math.min(b.minX, e.minX)
    b.minY = Math.min(b.minY, e.minY)
    b.maxX = Math.max(b.maxX, e.maxX)
    b.maxY = Math.max(b.maxY, e.maxY)
  }
  return b
}

export const boundsContain = (outer: Bounds, inner: Bounds) =>
  inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY

export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay
  const len = dx * dx + dy * dy
  let t = len ? ((px - ax) * dx + (py - ay) * dy) / len : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function distToPolyline(px: number, py: number, pts: Point[]) {
  if (pts.length === 1) return Math.hypot(px - pts[0][0], py - pts[0][1])
  let d = Infinity
  for (let i = 1; i < pts.length; i++) {
    d = Math.min(d, distToSegment(px, py, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]))
  }
  return d
}

/** Point in element-local, unrotated space with origin at el.x, el.y. */
export function toLocal(el: Element, x: number, y: number): Point {
  const [cx, cy] = center(el)
  const [rx, ry] = rotate(x, y, cx, cy, -el.angle)
  return [rx - el.x, ry - el.y]
}

const isFilled = (el: Element) => el.backgroundColor !== 'transparent'

export const rectRadius = (w: number, h: number) => Math.min(Math.min(Math.abs(w), Math.abs(h)) * 0.25, 32)
export const diamondRadius = (w: number, h: number) => Math.min(Math.abs(w), Math.abs(h)) * 0.12

const outlines = new WeakMap<Element, Point[]>()

/** Closed outline of a rectangle or diamond in local space, as drawn: rounded corners are the same quadratic curves. */
export function outline(el: Element): Point[] {
  const cached = outlines.get(el)
  if (cached) return cached
  const w = el.width, h = el.height
  const corners: Point[] = el.type === 'diamond' ? [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]] : [[0, 0], [w, 0], [w, h], [0, h]]
  let pts: Point[] = corners
  if (el.rounded) {
    const r = el.type === 'diamond' ? diamondRadius(w, h) : rectRadius(w, h)
    const along = (a: Point, b: Point): Point => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      return [a[0] + ((b[0] - a[0]) * r) / len, a[1] + ((b[1] - a[1]) * r) / len]
    }
    pts = []
    corners.forEach((c, i) => {
      const a = along(c, corners[(i + 3) % 4]), b = along(c, corners[(i + 1) % 4])
      pts.push(a)
      for (let s = 1; s <= 8; s++) {
        const t = s / 8, u = 1 - t
        pts.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]])
      }
    })
  }
  const closed = [...pts, pts[0]]
  outlines.set(el, closed)
  return closed
}

/** Whether a world point is inside the element's own rotated box, grown by tol. */
export function hitBox(el: Element, x: number, y: number, tol: number): boolean {
  const [lx, ly] = toLocal(el, x, y)
  return lx >= -tol && lx <= el.width + tol && ly >= -tol && ly <= el.height + tol
}

/** Hit test in world space. tol is in world units (already divided by zoom), measured from the edge of the stroke. */
export function hitTest(el: Element, x: number, y: number, tol: number): boolean {
  const t = tol + el.strokeWidth / 2
  const pad = t + (el.type === 'freedraw' ? el.strokeWidth : 0)
  const b = cachedBounds(el)
  if (x < b.minX - pad || x > b.maxX + pad || y < b.minY - pad || y > b.maxY + pad) return false
  const [lx, ly] = toLocal(el, x, y)
  const w = el.width, h = el.height
  switch (el.type) {
    case 'text':
    case 'image':
    case 'file':
    case 'graph':
    case 'matrix':
    case 'notebook':
    case 'notebook-output':
    case 'web':
      return lx >= -tol && lx <= w + tol && ly >= -tol && ly <= h + tol
    case 'freedraw':
    case 'line':
    case 'arrow': {
      if (el.type === 'line' && isFilled(el) && el.points.length > 2 && pointInPolygon(lx, ly, el.points)) return true
      return distToPolyline(lx, ly, el.points) <= t + (el.type === 'freedraw' ? el.strokeWidth : 0)
    }
    case 'rectangle':
    case 'diamond': {
      const poly = outline(el)
      if (isFilled(el) && pointInPolygon(lx, ly, poly)) return true
      return distToPolyline(lx, ly, poly) <= t
    }
    case 'ellipse': {
      const rx = w / 2, ry = h / 2
      if (rx < 1 || ry < 1) return distToSegment(lx, ly, 0, 0, w, h) <= t
      const nx = (lx - rx) / rx, ny = (ly - ry) / ry
      const r = Math.hypot(nx, ny)
      if (r <= 1 && isFilled(el)) return true
      // approximate distance to the ellipse outline
      const ang = Math.atan2(ny, nx)
      const ex = rx + rx * Math.cos(ang), ey = ry + ry * Math.sin(ang)
      return Math.hypot(lx - ex, ly - ey) <= t
    }
  }
}

/** Distance from a world point to the element's outline as drawn (stroke centre), negative inside. Shapes and text only. */
export function signedDistance(el: Element, x: number, y: number): number {
  const [lx, ly] = toLocal(el, x, y)
  const w = el.width, h = el.height
  if (el.type === 'ellipse') {
    const rx = w / 2, ry = h / 2
    if (rx < 1 || ry < 1) return distToSegment(lx, ly, 0, 0, w, h)
    const nx = (lx - rx) / rx, ny = (ly - ry) / ry
    const ang = Math.atan2(ny, nx)
    const d = Math.hypot(lx - (rx + rx * Math.cos(ang)), ly - (ry + ry * Math.sin(ang)))
    return Math.hypot(nx, ny) <= 1 ? -d : d
  }
  const poly: Point[] = el.type === 'text' ? [[0, 0], [w, 0], [w, h], [0, h], [0, 0]] : outline(el)
  const d = distToPolyline(lx, ly, poly)
  return pointInPolygon(lx, ly, poly) ? -d : d
}

function pointInPolygon(x: number, y: number, poly: Point[]) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Re-anchor a points-based element so its x/y/width/height match the points box. */
export function normalizePoints<T extends Element & { points: Point[] }>(el: T): T {
  const b = pointsBox(el.points)
  if (b.minX === 0 && b.minY === 0 && el.width === b.maxX && el.height === b.maxY) return el
  const [ocx, ocy] = center(el)
  const points = el.points.map(([x, y]) => [x - b.minX, y - b.minY] as Point)
  const width = b.maxX - b.minX, height = b.maxY - b.minY
  // keep the rotated drawing in place: the old local box origin moves by (minX, minY)
  const nlcx = b.minX + width / 2, nlcy = b.minY + height / 2
  const [ncx, ncy] = rotate(el.x + nlcx, el.y + nlcy, ocx, ocy, el.angle)
  return { ...el, points, width, height, x: ncx - width / 2, y: ncy - height / 2 }
}

export const snapAngle = (dx: number, dy: number): Point => {
  const len = Math.hypot(dx, dy)
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12)
  return [Math.cos(a) * len, Math.sin(a) * len]
}

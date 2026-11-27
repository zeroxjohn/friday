// The board as an agent reads it: a compact scene plus geometry facts. This is FRID-7's method (c): the code computes
// what is hard to see from a picture (distance, how much ink is inside a shape, enclosure, arrow ends) and the model
// reads the facts with the labels. FRID-7 scored 98/100 on synthetic marks with it; its misses were frame-vs-child, so
// every element here names the container it sits in (parent).
// A model cannot measure a drawing from JSON by eye, so nothing here is left to it that a loop can count.
type El = Record<string, unknown>

export interface SceneElement {
  id: string
  type: string
  label: string | null
  x: number
  y: number
  w: number
  h: number
  parent: string | null
  from?: string
  to?: string
  locked?: true
  mark?: MarkFacts
  /** An image element: its file, to pass to board_image, and the name it was imported with. */
  image?: { fileId: string | null; name: string; mimeType: string }
  /** A file card (a Word, PowerPoint, Excel or PDF file): pass fileId to board_file to read its text. */
  file?: { fileId: string; name: string; kind: string; sizeBytes: number; pages?: number }
  /** A graph: what it plots and its sliders with the values the person set. Pass its id to board_graph to change it. */
  graph?: { plots: string[]; sliders: Record<string, number> }
  /** A web element: a live page or a YouTube video. Read the page with WebFetch on url. videoTime: where the video was, in seconds. */
  web?: { kind: string; url: string; title: string | null; videoTime?: number }
  /** A matrix: its size and labels. */
  matrix?: { rows: number; cols: number; rowLabels?: string[]; colLabels?: string[] }
}

export interface SceneShape {
  id: string
  type: string
  label: string | null
  x: number
  y: number
  w: number
  h: number
  parent: string | null
}

export interface SceneArrow { id: string; from: string | null; to: string | null }

export interface ShapeFact {
  id: string
  distance: number
  inkInside?: number
  sizeRatio?: number
  enclosed?: number
  headDistance?: number
  tailDistance?: number
  parent?: string | null
}

export interface MarkFacts {
  gesture: string
  turning?: number
  gapRatio?: number
  angle?: number
  bbox: { x: number; y: number; w: number; h: number }
  shapes: ShapeFact[]
}

export interface CompactScene {
  rev: number
  count: number
  elements: SceneElement[]
  arrows: SceneArrow[]
  marks: { id: string; facts: MarkFacts }[]
  /** Ids of elements left out because the scene was long; board_read reports the count. */
  omitted: number
}

const N = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const round = (n: number, d = 0) => Math.round(n * 10 ** d) / 10 ** d
const label = (el: El) => (typeof el.text === 'string' && el.text.trim() ? el.text.replace(/\s+/g, ' ').trim().slice(0, 80) : null)

const box = (el: El) => ({ x: N(el.x), y: N(el.y), w: N(el.width), h: N(el.height) })

/** Absolute points of a linear or freedraw element (its points are relative to x, y). */
export function absolutePoints(el: El): [number, number][] {
  const pts = Array.isArray(el.points) ? (el.points as unknown[]) : []
  const ox = N(el.x), oy = N(el.y)
  return pts.map((p) => (Array.isArray(p) ? ([N(p[0]) + ox, N(p[1]) + oy] as [number, number]) : ([ox, oy] as [number, number])))
}

// ---------- geometry (ported from FRID-7's exp2/lib/geometry.js) ----------

export function bboxOf(points: [number, number][]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of points) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export function pathLength(stroke: [number, number][]) {
  let L = 0
  for (let i = 1; i < stroke.length; i++) L += Math.hypot(stroke[i][0] - stroke[i - 1][0], stroke[i][1] - stroke[i - 1][1])
  return L
}

function resample(stroke: [number, number][], step: number) {
  const out: [number, number][] = [stroke[0]]
  let acc = 0
  for (let i = 1; i < stroke.length; i++) {
    const d = Math.hypot(stroke[i][0] - stroke[i - 1][0], stroke[i][1] - stroke[i - 1][1])
    acc += d
    if (acc >= step) { out.push(stroke[i]); acc = 0 }
  }
  if (out[out.length - 1] !== stroke[stroke.length - 1]) out.push(stroke[stroke.length - 1])
  return out
}

function turns(stroke: [number, number][]) {
  const pts = resample(stroke, 10)
  const res: { at: [number, number]; turn: number; i: number; n: number }[] = []
  for (let i = 1; i < pts.length - 1; i++) {
    const a1 = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0])
    const a2 = Math.atan2(pts[i + 1][1] - pts[i][1], pts[i + 1][0] - pts[i][0])
    let d = a2 - a1
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    res.push({ at: pts[i], turn: d, i, n: pts.length })
  }
  return res
}

export function pointInPoly(x: number, y: number, poly: [number, number][]) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i], pj = poly[j]
    const yi = pi[1], yj = pj[1]
    if ((yi > y) !== (yj > y) && x < ((pj[0] - pi[0]) * (y - yi)) / (yj - yi) + pi[0]) inside = !inside
  }
  return inside
}

function straightness(stroke: [number, number][]) {
  const L = pathLength(stroke)
  if (!L) return 1
  const a = stroke[0], b = stroke[stroke.length - 1]
  return Math.hypot(b[0] - a[0], b[1] - a[1]) / L
}

const inRect = (x: number, y: number, r: { x: number; y: number; w: number; h: number }, pad = 0) =>
  x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad

export function distPointRect(x: number, y: number, r: { x: number; y: number; w: number; h: number }) {
  const dx = Math.max(r.x - x, 0, x - (r.x + r.w))
  const dy = Math.max(r.y - y, 0, y - (r.y + r.h))
  return Math.hypot(dx, dy)
}

export interface InkFacts { gesture: string; turning?: number; gapRatio?: number; angle?: number; corner?: [number, number] }

/** The gesture a freehand mark makes, from its ink alone: loop, open-loop, line, check, squiggle. */
export function classifyInk(stroke: [number, number][]): InkFacts {
  if (stroke.length < 2) return { gesture: 'dot' as const }
  const total = turns(stroke).reduce((s, x) => s + x.turn, 0) * 180 / Math.PI
  const b = bboxOf(stroke)
  const diag = Math.hypot(b.w, b.h) || 1
  const gap = Math.hypot(stroke[0][0] - stroke[stroke.length - 1][0], stroke[0][1] - stroke[stroke.length - 1][1])
  if (Math.abs(total) > 250 && gap < 0.35 * diag) return { gesture: 'loop' as const, turning: Math.round(total), gapRatio: round(gap / diag, 2) }
  if (Math.abs(total) > 200) return { gesture: 'open-loop' as const, turning: Math.round(total), gapRatio: round(gap / diag, 2) }
  if (straightness(stroke) > 0.9) return { gesture: 'line' as const, angle: Math.round(Math.atan2(stroke[stroke.length - 1][1] - stroke[0][1], stroke[stroke.length - 1][0] - stroke[0][0]) * 180 / Math.PI) }
  const sharp = turns(stroke).filter((x) => Math.abs(x.turn) > 0.8)
  if (sharp.length >= 1 && sharp.length <= 3) return { gesture: 'check' as const, corner: sharp.reduce((m, x) => (Math.abs(x.turn) > Math.abs(m.turn) ? x : m)).at }
  return { gesture: 'squiggle' as const, turning: Math.round(total) }
}

/** Facts for one freehand mark against the shapes near it. A shape farther than 120 px is left out. */
export function analyzeMark(stroke: [number, number][], shapes: SceneShape[]): MarkFacts {
  const cls = classifyInk(stroke)
  const mb = bboxOf(stroke)
  const loop = cls.gesture === 'loop' || cls.gesture === 'open-loop' ? stroke : null
  const facts: ShapeFact[] = []
  for (const s of shapes) {
    if (s.type === 'arrow' || s.type === 'line') continue
    // the mark's box is no farther from the shape than its nearest point, so a shape 121 px from the box (120 and rounding) is out
    if (Math.hypot(Math.max(s.x - (mb.x + mb.w), 0, mb.x - (s.x + s.w)), Math.max(s.y - (mb.y + mb.h), 0, mb.y - (s.y + s.h))) > 121) continue
    let nearest = Infinity, ink = 0
    for (const p of stroke) {
      const d = distPointRect(p[0], p[1], s)
      if (d < nearest) nearest = d
      if (inRect(p[0], p[1], s)) ink++
    }
    const f: ShapeFact = { id: s.id, distance: Math.round(nearest) }
    f.inkInside = round(ink / stroke.length, 2)
    f.sizeRatio = round((mb.w * mb.h) / Math.max(1, s.w * s.h), 2)
    if (loop) {
      let inside = 0
      // ink cannot enclose a shape that lies outside its box (1 px of slack for rounding), so the 100 samples are skipped
      if (s.x + s.w >= mb.x - 1 && s.x <= mb.x + mb.w + 1 && s.y + s.h >= mb.y - 1 && s.y <= mb.y + mb.h + 1) {
        for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) if (pointInPoly(s.x + (i + 0.5) * s.w / 10, s.y + (j + 0.5) * s.h / 10, loop)) inside++
      }
      f.enclosed = round(inside / 100, 2)
    }
    if (s.parent) f.parent = s.parent
    if (f.distance <= 120 || (f.enclosed ?? 0) > 0) facts.push(f)
  }
  facts.sort((a, b) => a.distance - b.distance || (b.enclosed ?? 0) - (a.enclosed ?? 0))
  const out: MarkFacts = { gesture: cls.gesture, bbox: { x: Math.round(mb.x), y: Math.round(mb.y), w: Math.round(mb.w), h: Math.round(mb.h) }, shapes: facts.slice(0, 12) }
  for (const k of ['turning', 'gapRatio', 'angle'] as const) if (cls[k] !== undefined) out[k] = cls[k]
  return out
}

// ---------- the scene ----------

/** The container each element sits in: the smallest other rectangle that holds it. Null for the outermost. */
function containersOf(elements: El[]): Map<El, string | null> {
  const holders = elements
    .filter((o) => o.type === 'rectangle' || o.type === 'ellipse' || o.type === 'diamond')
    .map((o) => ({ o, area: N(o.width) * N(o.height), ...box(o) }))
  const out = new Map<El, string | null>()
  for (const el of elements) {
    const b = box(el)
    let best: (typeof holders)[number] | null = null
    for (const h of holders) {
      if (h.o === el || h.o.id === el.id) continue
      if (h.area <= b.w * b.h) continue
      if (!(b.x >= h.x && b.y >= h.y && b.x + b.w <= h.x + h.w && b.y + b.h <= h.y + h.h)) continue
      if (!best || best.area > h.area) best = h
    }
    out.set(el, best ? String(best.o.id) : null)
  }
  return out
}

const bindingId = (b: unknown) => (b && typeof b === 'object' && typeof (b as { elementId?: unknown }).elementId === 'string' ? (b as { elementId: string }).elementId : null)

/**
 * The scene an agent reads. focus: element ids to centre the facts on (usually what the person selected). Marks are
 * always analysed; with a long board the rest of the elements are summarised by count so the answer stays small.
 */
export function compactScene(rev: number, elements: El[], focus: string[] = []): CompactScene {
  const limit = focus.length ? 400 : 250
  const containers = containersOf(elements)
  const shapes: SceneShape[] = elements
    .filter((e) => e.type !== 'arrow' && e.type !== 'line' && e.type !== 'freedraw')
    .map((e) => ({ id: String(e.id), type: String(e.type), label: label(e), ...box(e), parent: containers.get(e)! }))

  // focus first, then by position so the list reads like the drawing
  const ordered = [...elements].sort((a, b) => {
    const fa = focus.includes(String(a.id)) ? 0 : 1
    const fb = focus.includes(String(b.id)) ? 0 : 1
    if (fa !== fb) return fa - fb
    const ba = box(a), bb = box(b)
    return ba.y - bb.y || ba.x - bb.x
  })
  const shown = ordered.slice(0, limit)
  const marks: { id: string; facts: MarkFacts }[] = []
  const out: SceneElement[] = shown.map((el) => {
    const e: SceneElement = { id: String(el.id), type: String(el.type), label: label(el), ...box(el), parent: containers.get(el)! }
    const rounded = { x: Math.round(e.x), y: Math.round(e.y), w: Math.round(e.w), h: Math.round(e.h) }
    Object.assign(e, rounded)
    if (el.locked === true) e.locked = true
    if (el.type === 'graph' || el.type === 'matrix') {
      const spec = (el.spec ?? {}) as Record<string, unknown>
      if (typeof spec.title === 'string') e.label = spec.title
      if (el.type === 'graph') {
        const plots = (Array.isArray(spec.plots) ? spec.plots : []) as Record<string, unknown>[]
        const saved = ((el.state as Record<string, unknown> | undefined)?.params ?? {}) as Record<string, number>
        const sliders = Object.fromEntries(((Array.isArray(spec.params) ? spec.params : []) as Record<string, unknown>[]).map((p) => [String(p.name), saved[String(p.name)] ?? Number(p.value)]))
        e.graph = { plots: plots.map((p) => (p.kind === 'function' ? 'y = ' + String(p.y) : p.kind === 'parametric' ? '(' + String(p.x) + ', ' + String(p.y) + ')' : 'series of ' + (Array.isArray(p.y) ? p.y.length : 0))), sliders }
      } else {
        const values = (Array.isArray(spec.values) ? spec.values : []) as unknown[][]
        e.matrix = { rows: values.length, cols: values[0]?.length ?? 0, ...(Array.isArray(spec.rows) ? { rowLabels: spec.rows.map(String) } : {}), ...(Array.isArray(spec.cols) ? { colLabels: spec.cols.map(String) } : {}) }
      }
    }
    if (el.type === 'file') {
      e.label = String(el.name ?? '').slice(0, 120) || null
      e.file = { fileId: String(el.fileId ?? ''), name: String(el.name ?? '').slice(0, 120), kind: String(el.kind ?? ''), sizeBytes: Number(el.sizeBytes) || 0, ...(Number(el.pages) > 0 ? { pages: Number(el.pages) } : {}) }
    }
    if (el.type === 'web') {
      e.label = typeof el.title === 'string' ? el.title.slice(0, 120) : null
      e.web = { kind: String(el.kind ?? 'page'), url: String(el.url ?? ''), title: typeof el.title === 'string' ? el.title.slice(0, 300) : null, ...(Number(el.videoTime) > 0 ? { videoTime: Number(el.videoTime) } : {}) }
    }
    if (el.type === 'image') e.image = { fileId: typeof el.fileId === 'string' ? el.fileId : null, name: String(el.name ?? '').slice(0, 120), mimeType: String(el.mimeType ?? '') }
    if (el.type === 'freedraw') {
      const facts = analyzeMark(absolutePoints(el), shapes)
      e.mark = facts
      marks.push({ id: e.id, facts })
    }
    return e
  })
  const arrows: SceneArrow[] = []
  for (const el of shown) {
    if (el.type !== 'arrow' && el.type !== 'line') continue
    arrows.push({ id: String(el.id), from: bindingId(el.startBinding), to: bindingId(el.endBinding) })
  }
  return { rev, count: elements.length, elements: out, arrows, marks, omitted: Math.max(0, elements.length - shown.length) }
}

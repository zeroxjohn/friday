import { elementBounds, outline as shapeOutline, rotate } from './geometry'
import { boundLines } from './boundText'
import { drawable, drawImageElement } from './images'
import { assignLayers, type LayerSet } from './layers'
import { drawFileCard } from './fileCard'
import { drawNotebookCard, drawNotebookOutput } from '../notebook/output/staticCard'
import { drawEmbedPlaceholder, embedRuntime } from '../embeds/load'
import { drawWebCard } from '../embeds/webCard'
import { fontString, shapeOf } from './shapes'
import type { Bounds, Element, Point, TextElement, Viewport } from './types'
import { isBoundText } from './types'

const boundsCache = new WeakMap<Element, Bounds>()
export function cachedBounds(el: Element) {
  let b = boundsCache.get(el)
  if (!b) {
    b = elementBounds(el)
    boundsCache.set(el, b)
  }
  return b
}

function visibleWorld(vp: Viewport, w: number, h: number): Bounds {
  return { minX: -vp.scrollX, minY: -vp.scrollY, maxX: -vp.scrollX + w / vp.zoom, maxY: -vp.scrollY + h / vp.zoom }
}

export interface StaticOptions {
  hidden?: Set<string>
  faded?: Set<string>
  /** The canvas is shown inverted (dark mode). With layers, an image that is ready goes on a layer with no filter and keeps its own colours (layers.ts); without, it is drawn inverted first, which only comes near them. */
  dark?: boolean
  /** The canvases to draw on (layer 0 is the one passed in). Used in dark mode, to put images where the filter does not reach. */
  layers?: LayerSet
  /** Elements another layer draws (texts with maths, which the live layer draws with KaTeX). */
  skip?: (el: Element) => boolean
}

export function renderStatic(ctx: CanvasRenderingContext2D, elements: Element[], vp: Viewport, cssW: number, cssH: number, dpr: number, o: StaticOptions = {}) {
  const view = visibleWorld(vp, cssW, cssH)
  const pad = 20 / vp.zoom
  const s = dpr * vp.zoom
  // a bound text draws right after its shape, whatever its place in the list, so it is never under its own shape
  const labels = new Map<string, TextElement>()
  const ids = new Set(elements.map((e) => e.id))
  for (const el of elements) if (isBoundText(el) && ids.has(el.containerId!)) labels.set(el.containerId!, el)
  const seen: Element[] = []
  for (const el of elements) {
    if (isBoundText(el) && labels.get(el.containerId!) === el) continue
    const b = cachedBounds(el)
    if (b.maxX < view.minX - pad || b.minX > view.maxX + pad || b.maxY < view.minY - pad || b.minY > view.maxY + pad) continue
    seen.push(el)
  }
  // dark mode: a ready image is drawn with no filter on a layer of its own, and what overlaps it goes above or below on layers that keep the order
  const raw = o.layers && o.dark ? seen.map((el) => !o.hidden?.has(el.id) && !o.skip?.(el) && el.type === 'image' && !!drawable(el, false)) : null
  const layer = raw?.includes(true) ? assignLayers(seen.map(cachedBounds), raw, 8 / vp.zoom) : null
  const used = layer ? Math.max(...layer) + 1 : 1
  const ctxs = [ctx]
  for (let n = 0; n < used; n++) {
    const c = n ? o.layers!.ctx(n) : ctx
    ctxs[n] = c
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.clearRect(0, 0, c.canvas.width, c.canvas.height)
    c.lineCap = 'round'
    c.lineJoin = 'round'
  }
  o.layers?.end(used)
  const draw = (c: CanvasRenderingContext2D, el: Element, filtered: boolean) => {
    if (o.hidden?.has(el.id) || o.skip?.(el)) return
    // local -> screen: scale(s) * translate(scroll) * rotate about centre * translate(el.x, el.y)
    const cx = el.x + el.width / 2, cy = el.y + el.height / 2
    const co = Math.cos(el.angle), sn = Math.sin(el.angle)
    const tx = (cx + vp.scrollX) * s, ty = (cy + vp.scrollY) * s
    c.setTransform(s * co, s * sn, -s * sn, s * co, tx, ty)
    c.translate(-el.width / 2, -el.height / 2)
    c.globalAlpha = (el.opacity / 100) * (o.faded?.has(el.id) ? 0.3 : 1)
    drawElement(c, el, filtered && !!o.dark)
  }
  seen.forEach((el, i) => {
    const n = layer ? layer[i] : 0
    const c = ctxs[n]
    const filtered = !(layer && raw![i])
    draw(c, el, filtered)
    const label = labels.get(el.id)
    if (label) draw(c, label, filtered)
  })
  for (const c of ctxs) c.globalAlpha = 1
  return seen.length
}

const DASH: Record<string, (w: number) => number[]> = {
  solid: () => [],
  dashed: (w) => [8, 8 + w],
  dotted: (w) => [1.5, 6 + w],
}

function drawElement(ctx: CanvasRenderingContext2D, el: Element, dark: boolean) {
  if (el.type === 'image') return drawImageElement(ctx, el, dark)
  if (el.type === 'file') return drawFileCard(ctx, el, dark)
  if (el.type === 'notebook') return drawNotebookCard(ctx, el, dark)
  if (el.type === 'notebook-output') return drawNotebookOutput(ctx, el, dark)
  if (el.type === 'web') return drawWebCard(ctx, el)
  if (el.type === 'graph') {
    const rt = embedRuntime()
    return rt ? rt.drawGraphPreview(ctx, el) : drawEmbedPlaceholder(ctx, el.width, el.height)
  }
  if (el.type === 'matrix') {
    const rt = embedRuntime()
    return rt ? rt.drawMatrixPreview(ctx, el) : drawEmbedPlaceholder(ctx, el.width, el.height)
  }
  if (el.type === 'text') {
    ctx.font = fontString(el)
    ctx.fillStyle = el.strokeColor
    ctx.textBaseline = 'middle'
    ctx.textAlign = el.textAlign
    const lh = el.fontSize * el.lineHeight
    const x = el.textAlign === 'center' ? el.width / 2 : el.textAlign === 'right' ? el.width : 0
    const lines = el.containerId ? boundLines(el) : el.text.split('\n')
    for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], x, i * lh + lh / 2)
    return
  }
  const shape = shapeOf(el)
  for (const part of shape.parts) {
    switch (part.kind) {
      case 'fill':
        ctx.fillStyle = el.backgroundColor
        ctx.fill(part.path)
        break
      case 'sketch':
        ctx.setLineDash([])
        ctx.strokeStyle = el.backgroundColor
        ctx.lineWidth = el.strokeWidth / 2
        ctx.stroke(part.path)
        break
      case 'solid':
        ctx.fillStyle = el.strokeColor
        ctx.fill(part.path)
        break
      case 'stroke':
        ctx.setLineDash(DASH[el.strokeStyle](el.strokeWidth))
        ctx.strokeStyle = el.strokeColor
        ctx.lineWidth = el.strokeWidth
        ctx.stroke(part.path)
        break
    }
  }
  ctx.setLineDash([])
}

/** A box in world space with a rotation about its centre. Selection handles live on it. */
export interface Box {
  x: number
  y: number
  w: number
  h: number
  angle: number
}

export type HandleName = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'rotate'

/** Drawn size of a corner handle, in screen px (Excalidraw transformHandleSizes.mouse). */
export const HANDLE_SIZE = 8
/** Gap between a selected element and its selection outline, in screen px (Excalidraw DEFAULT_TRANSFORM_HANDLE_SPACING * 2). */
export const SELECTION_PAD = 4
/** Side of the square a press must land in to take a corner or rotation handle, by pointer (Excalidraw transformHandleSizes). */
export const HANDLE_HIT: Record<string, number> = { mouse: HANDLE_SIZE, pen: 16, touch: 28 }
/** How near the selection outline a press takes a side, in screen px (Excalidraw SIDE_RESIZING_THRESHOLD). */
export const SIDE_GRAB = 4
/** The selection outline's and handles' stroke (accent) and the handles' fill, by theme. */
export const handleColors = (theme: 'light' | 'dark') =>
  theme === 'dark' ? { accent: '#6aa8ff', handleFill: '#121212' } : { accent: '#006aff', handleFill: '#ffffff' }
const ROTATE_OFFSET = 22

/**
 * The handles drawn on a selection box: four corners and the rotation handle, in world space. The sides have no drawn
 * handle; the whole side is the grab zone (Excalidraw DEFAULT_OMIT_SIDES and resizeTest on desktop).
 */
export function handlePositions(box: Box, zoom: number): [HandleName, number, number][] {
  const pad = SELECTION_PAD / zoom
  const x0 = box.x - pad, y0 = box.y - pad, x1 = box.x + box.w + pad, y1 = box.y + box.h + pad
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2
  const list: [HandleName, number, number][] = [
    ['nw', x0, y0], ['ne', x1, y0], ['se', x1, y1], ['sw', x0, y1], ['rotate', cx, y0 - ROTATE_OFFSET / zoom],
  ]
  return list.map(([n, x, y]) => {
    const [rx, ry] = rotate(x, y, cx, cy, box.angle)
    return [n, rx, ry]
  })
}

export interface Overlay {
  selected: Element[]
  box: Box | null
  showHandles: boolean
  marquee: Bounds | null
  accent: string
  handleFill: string
  linePoints: { el: Element; active: number | null; mid: Point | null } | null
  /** A shape an arrow end would bind to, outlined like Excalidraw's binding highlight. */
  highlight: Element | null
  highlightColor: string
  /**
   * Elements an agent just changed, pulsing once (Editor.pulse): their outline in color, and a rounded halo around
   * each shape that grows from 5 to 10 px. alpha and grow run 0 → 1 → 0 and 0 → 1 over the pulse.
   */
  pulse?: { els: Element[]; color: string; alpha: number; grow: number } | null
}

export function renderOverlay(ctx: CanvasRenderingContext2D, vp: Viewport, dpr: number, o: Overlay) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  const s = dpr * vp.zoom
  const toScreen = (x: number, y: number): [number, number] => [(x + vp.scrollX) * s, (y + vp.scrollY) * s]
  ctx.lineWidth = dpr
  ctx.strokeStyle = o.accent

  const outline = (b: Box, dashed: boolean) => {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2
    const pad = SELECTION_PAD / vp.zoom
    const corners = [
      [b.x - pad, b.y - pad], [b.x + b.w + pad, b.y - pad], [b.x + b.w + pad, b.y + b.h + pad], [b.x - pad, b.y + b.h + pad],
    ].map(([x, y]) => toScreen(...rotate(x, y, cx, cy, b.angle)))
    ctx.setLineDash(dashed ? [4 * dpr, 4 * dpr] : [])
    ctx.beginPath()
    corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.closePath()
    ctx.stroke()
  }

  if (o.selected.length > 1) {
    for (const el of o.selected) outline({ x: el.x, y: el.y, w: el.width, h: el.height, angle: el.angle }, true)
  }
  if (o.box) {
    outline(o.box, false)
    if (o.showHandles) {
      ctx.setLineDash([])
      for (const [name, x, y] of handlePositions(o.box, vp.zoom)) {
        const [sx, sy] = toScreen(x, y)
        const r = (HANDLE_SIZE / 2) * dpr
        ctx.beginPath()
        if (name === 'rotate') ctx.arc(sx, sy, r, 0, Math.PI * 2)
        else ctx.roundRect(sx - r, sy - r, r * 2, r * 2, 2 * dpr)
        ctx.fillStyle = o.handleFill
        ctx.fill()
        ctx.stroke()
      }
    }
  }
  if (o.linePoints) {
    const el = o.linePoints.el as Element & { points: [number, number][] }
    const cx = el.x + el.width / 2, cy = el.y + el.height / 2
    el.points.forEach(([px, py], i) => {
      const [sx, sy] = toScreen(...rotate(el.x + px, el.y + py, cx, cy, el.angle))
      ctx.beginPath()
      ctx.arc(sx, sy, 5 * dpr, 0, Math.PI * 2)
      ctx.fillStyle = i === o.linePoints!.active ? o.accent : o.handleFill
      ctx.fill()
      ctx.stroke()
    })
  }
  if (o.linePoints?.mid) {
    const [sx, sy] = toScreen(...o.linePoints.mid)
    ctx.beginPath()
    ctx.arc(sx, sy, 5 * dpr, 0, Math.PI * 2)
    ctx.fillStyle = o.accent + 'b3'
    ctx.fill()
  }
  const h = o.highlight
  if (h) {
    const cx = h.x + h.width / 2, cy = h.y + h.height / 2
    ctx.save()
    ctx.setLineDash([])
    ctx.strokeStyle = o.highlightColor
    ctx.lineWidth = Math.min(4, Math.max(1.75, h.strokeWidth)) * dpr
    ctx.beginPath()
    if (h.type === 'ellipse') {
      const [ex, ey] = toScreen(cx, cy)
      ctx.ellipse(ex, ey, (h.width / 2) * s, (h.height / 2) * s, h.angle, 0, Math.PI * 2)
    } else {
      const pts: Point[] = h.type === 'text' ? [[0, 0], [h.width, 0], [h.width, h.height], [0, h.height], [0, 0]] : shapeOutline(h)
      pts.forEach(([px, py], i) => {
        const [sx, sy] = toScreen(...rotate(h.x + px, h.y + py, cx, cy, h.angle))
        if (i) ctx.lineTo(sx, sy)
        else ctx.moveTo(sx, sy)
      })
      ctx.closePath()
    }
    ctx.stroke()
    ctx.restore()
  }
  const p = o.pulse
  if (p && p.alpha > 0) {
    ctx.save()
    ctx.setLineDash([])
    ctx.strokeStyle = p.color
    for (const el of p.els) {
      const cx = el.x + el.width / 2, cy = el.y + el.height / 2
      ctx.globalAlpha = p.alpha * 0.95
      ctx.lineWidth = Math.max(2, el.strokeWidth) * dpr
      ctx.beginPath()
      if (el.type === 'ellipse') {
        const [ex, ey] = toScreen(cx, cy)
        ctx.ellipse(ex, ey, (el.width / 2) * s, (el.height / 2) * s, el.angle, 0, Math.PI * 2)
      } else {
        const linear = 'points' in el
        const pts: Point[] = linear ? (el as Element & { points: Point[] }).points : el.type === 'text' ? [[0, 0], [el.width, 0], [el.width, el.height], [0, el.height], [0, 0]] : shapeOutline(el)
        pts.forEach(([px, py], i) => {
          const [sx, sy] = toScreen(...rotate(el.x + px, el.y + py, cx, cy, el.angle))
          if (i) ctx.lineTo(sx, sy)
          else ctx.moveTo(sx, sy)
        })
        if (!linear) ctx.closePath()
      }
      ctx.stroke()
      if ('points' in el || el.type === 'text') continue
      const g = (5 + 5 * p.grow) * dpr
      const [x0, y0] = toScreen(el.x, el.y), [x1, y1] = toScreen(el.x + el.width, el.y + el.height)
      ctx.globalAlpha = p.alpha * 0.9
      ctx.lineWidth = 2 * dpr
      ctx.beginPath()
      ctx.roundRect(x0 - g, y0 - g, x1 - x0 + 2 * g, y1 - y0 + 2 * g, 22 * dpr)
      ctx.stroke()
    }
    ctx.restore()
  }
  if (o.marquee) {
    const [x0, y0] = toScreen(o.marquee.minX, o.marquee.minY)
    const [x1, y1] = toScreen(o.marquee.maxX, o.marquee.maxY)
    ctx.setLineDash([])
    ctx.fillStyle = o.accent + '14'
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0)
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0)
  }
}

import rough from 'roughjs'
import type { Options } from 'roughjs/bin/core'
import { getStroke } from 'perfect-freehand'
import { diamondRadius, rectRadius } from './geometry'
import type { Element, FreedrawElement, LinearElement, Point, TextElement } from './types'

/**
 * Geometry cache. Each element becomes a few Path2D objects in its own local
 * space (origin at el.x, el.y, unrotated). Colour, opacity, position and
 * rotation are applied at draw time, so moving or recolouring an element never
 * regenerates its rough strokes.
 */
interface Part {
  kind: 'stroke' | 'fill' | 'sketch' | 'solid'
  path: Path2D
}

export interface Shape {
  key: string
  parts: Part[]
}

const gen = rough.generator()

const cache = new Map<string, Shape>()

function keyOf(el: Element): string {
  const common = `${el.type}|${el.width}|${el.height}|${el.seed}|${el.roughness}|${el.strokeWidth}|${el.strokeStyle}|${el.fillStyle}|${el.rounded}|${el.backgroundColor === 'transparent'}`
  if (el.type === 'arrow' || el.type === 'line') return common + '|' + pointsKey(el.points) + '|' + el.startArrowhead + '|' + el.endArrowhead
  if (el.type === 'freedraw') return common + '|' + pointsKey(el.points)
  return common
}

const pointsIds = new WeakMap<Point[], number>()
let pointsCounter = 0
function pointsKey(p: Point[]) {
  let id = pointsIds.get(p)
  if (id === undefined) {
    id = pointsCounter++
    pointsIds.set(p, id)
  }
  return id
}

export function shapeOf(el: Element): Shape {
  const key = keyOf(el)
  const hit = cache.get(el.id)
  if (hit && hit.key === key) return hit
  const shape = { key, parts: build(el) }
  cache.set(el.id, shape)
  return shape
}

export function dropShape(id: string) {
  cache.delete(id)
}

function opts(el: Element): Options {
  const filled = el.backgroundColor !== 'transparent'
  return {
    seed: el.seed,
    roughness: el.roughness,
    strokeWidth: el.strokeWidth,
    bowing: 1,
    stroke: '#000',
    fill: filled ? '#000' : undefined,
    fillStyle: el.fillStyle,
    fillWeight: el.strokeWidth / 2,
    hachureGap: el.strokeWidth * 4,
    disableMultiStroke: el.strokeStyle !== 'solid',
    strokeLineDash: undefined,
    preserveVertices: el.roughness < 1,
  }
}

function toParts(d: ReturnType<typeof gen.rectangle>): Part[] {
  const parts: Part[] = []
  for (const set of d.sets) {
    const path = new Path2D(gen.opsToPath(set, d.options.fixedDecimalPlaceDigits))
    if (set.type === 'path') parts.push({ kind: 'stroke', path })
    else if (set.type === 'fillPath') parts.push({ kind: 'fill', path })
    else parts.push({ kind: 'sketch', path })
  }
  // strokes on top of fills
  return parts.sort((a, b) => (a.kind === 'stroke' ? 1 : 0) - (b.kind === 'stroke' ? 1 : 0))
}

function roundedRect(w: number, h: number) {
  const R = rectRadius(w, h)
  return `M ${R} 0 L ${w - R} 0 Q ${w} 0, ${w} ${R} L ${w} ${h - R} Q ${w} ${h}, ${w - R} ${h} L ${R} ${h} Q 0 ${h}, 0 ${h - R} L 0 ${R} Q 0 0, ${R} 0`
}

function roundedDiamond(w: number, h: number) {
  const r = diamondRadius(w, h)
  const top = [w / 2, 0], right = [w, h / 2], bottom = [w / 2, h], left = [0, h / 2]
  const along = (a: number[], b: number[], d: number) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len]
  }
  const pts = [top, right, bottom, left]
  let d = ''
  pts.forEach((p, i) => {
    const prev = pts[(i + 3) % 4], next = pts[(i + 1) % 4]
    const a = along(p, prev, r), b = along(p, next, r)
    d += `${i ? 'L' : 'M'} ${a[0]} ${a[1]} Q ${p[0]} ${p[1]}, ${b[0]} ${b[1]} `
  })
  return d + 'Z'
}

function build(el: Element): Part[] {
  const o = opts(el)
  const w = el.width, h = el.height
  switch (el.type) {
    case 'rectangle':
      return toParts(el.rounded ? gen.path(roundedRect(w, h), o) : gen.rectangle(0, 0, w, h, o))
    case 'diamond':
      return toParts(el.rounded ? gen.path(roundedDiamond(w, h), o) : gen.polygon([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], o))
    case 'ellipse':
      return toParts(gen.ellipse(w / 2, h / 2, w, h, o))
    case 'line':
    case 'arrow':
      return linear(el, o)
    case 'freedraw':
      return freedraw(el)
    case 'text':
    case 'image':
    case 'file':
    case 'graph':
    case 'matrix':
    case 'notebook':
    case 'notebook-output':
    case 'web':
      return []
  }
}

function linear(el: LinearElement, o: Options): Part[] {
  const pts = el.points
  if (pts.length < 2) return []
  const filled = el.type === 'line' && el.backgroundColor !== 'transparent' && pts.length > 2
  const closed = filled && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1
  const body = el.rounded && pts.length > 2
    ? gen.curve(pts as [number, number][], { ...o, fill: closed ? o.fill : undefined })
    : closed
      ? gen.polygon(pts as [number, number][], o)
      : gen.linearPath(pts as [number, number][], { ...o, fill: undefined })
  const parts = toParts(body)
  if (el.type === 'arrow') {
    const head = (at: 'start' | 'end', kind: LinearElement['endArrowhead']) => {
      if (!kind) return
      const tip = at === 'end' ? pts[pts.length - 1] : pts[0]
      const from = at === 'end' ? pts[pts.length - 2] : pts[1]
      parts.push(...arrowhead(tip, from, kind, el, o))
    }
    head('start', el.startArrowhead)
    head('end', el.endArrowhead)
  }
  return parts
}

function arrowhead(tip: Point, from: Point, kind: NonNullable<LinearElement['endArrowhead']>, el: LinearElement, o: Options): Part[] {
  const dx = tip[0] - from[0], dy = tip[1] - from[1]
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len, uy = dy / len
  const size = Math.min(len * 0.6, 15 + el.strokeWidth * 3)
  const back: Point = [tip[0] - ux * size, tip[1] - uy * size]
  const spread = kind === 'bar' ? Math.PI / 2 : Math.PI / 7
  const side = (s: number): Point => {
    const c = Math.cos(s), sn = Math.sin(s)
    const bx = -ux * size, by = -uy * size
    return [tip[0] + bx * c - by * sn, tip[1] + bx * sn + by * c]
  }
  const ho = { ...o, fill: undefined, strokeLineDash: undefined, disableMultiStroke: false }
  if (kind === 'arrow') return toParts(gen.linearPath([side(spread), tip, side(-spread)], ho))
  if (kind === 'triangle') {
    const p = new Path2D()
    const a = side(spread), b = side(-spread)
    p.moveTo(tip[0], tip[1]); p.lineTo(a[0], a[1]); p.lineTo(b[0], b[1]); p.closePath()
    return [{ kind: 'solid', path: p }]
  }
  if (kind === 'bar') {
    const half = size / 2
    return toParts(gen.linearPath([[tip[0] - uy * half, tip[1] + ux * half], [tip[0] + uy * half, tip[1] - ux * half]], ho))
  }
  const p = new Path2D()
  const r = Math.max(3, el.strokeWidth * 2)
  p.arc(tip[0] - ux * r, tip[1] - uy * r, r, 0, Math.PI * 2)
  void back
  return [{ kind: 'solid', path: p }]
}

function freedraw(el: FreedrawElement): Part[] {
  const hasPressure = el.pressures.length === el.points.length && el.pressures.some((p) => p !== 0.5)
  const input = el.points.map(([x, y], i) => [x, y, hasPressure ? el.pressures[i] : 0.5])
  const outline = getStroke(input, {
    size: el.strokeWidth * 4.25,
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.5,
    simulatePressure: !hasPressure,
    easing: (t) => Math.sin((t * Math.PI) / 2),
    last: true,
  })
  const path = new Path2D()
  if (!outline.length) return []
  // quadratic smoothing through outline midpoints
  path.moveTo(outline[0][0], outline[0][1])
  for (let i = 1; i < outline.length; i++) {
    const [x0, y0] = outline[i - 1], [x1, y1] = outline[i]
    path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2)
  }
  path.closePath()
  return [{ kind: 'solid', path }]
}

const FONT_STACKS: Record<TextElement['fontFamily'], string> = {
  hand: 'Virgil, "Segoe Print", "Bradley Hand", cursive',
  normal: '"Inter Variable", Inter, -apple-system, system-ui, sans-serif',
  code: '"Geist Mono", "SF Mono", ui-monospace, Menlo, monospace',
}

export const fontString = (el: Pick<TextElement, 'fontSize' | 'fontFamily'>) => `${el.fontSize}px ${FONT_STACKS[el.fontFamily]}`

let measureCtx: CanvasRenderingContext2D | null = null
export function measureText(text: string, fontSize: number, fontFamily: TextElement['fontFamily'], lineHeight = 1.25) {
  measureCtx ??= document.createElement('canvas').getContext('2d')!
  measureCtx.font = fontString({ fontSize, fontFamily })
  const lines = text.split('\n')
  let width = 0
  for (const l of lines) width = Math.max(width, measureCtx.measureText(l).width)
  return { width: Math.ceil(width), height: Math.ceil(lines.length * fontSize * lineHeight) }
}

const wrapCache = new Map<string, string[]>()
/**
 * text broken into lines no wider than maxWidth, the way a pre-wrap textarea breaks it: at spaces, and inside a word
 * only when the word alone is too wide (Excalidraw textWrapping.ts wrapText). Spaces at the end of a line hang.
 */
export function wrapLines(text: string, fontSize: number, fontFamily: TextElement['fontFamily'], maxWidth: number): string[] {
  const key = fontSize + '|' + fontFamily + '|' + maxWidth + '|' + text
  const hit = wrapCache.get(key)
  if (hit) return hit
  measureCtx ??= document.createElement('canvas').getContext('2d')!
  measureCtx.font = fontString({ fontSize, fontFamily })
  const fits = (s: string) => measureCtx!.measureText(s.trimEnd()).width <= maxWidth
  const out: string[] = []
  for (const para of text.split('\n')) {
    if (fits(para)) { out.push(para); continue }
    let line = ''
    for (const token of para.match(/\S+\s*|\s+/g) ?? []) {
      if (fits(line + token)) { line += token; continue }
      if (line) out.push(line.trimEnd())
      let word = token
      while (!fits(word)) {
        const chars = [...word.trimEnd()]
        if (chars.length < 2) break
        let n = 1
        while (n < chars.length - 1 && fits(chars.slice(0, n + 1).join(''))) n++
        out.push(chars.slice(0, n).join(''))
        word = word.slice(chars.slice(0, n).join('').length)
      }
      line = word
    }
    out.push(line.trimEnd())
  }
  if (wrapCache.size > 2000) wrapCache.clear()
  wrapCache.set(key, out)
  return out
}

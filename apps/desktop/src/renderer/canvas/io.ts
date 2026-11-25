import { fixedPointOf, globalPoints, projectOntoDiagonals, sideMidpointSnap } from './binding'
import { normalizePoints, signedDistance } from './geometry'
import { newId, newSeed } from './scene'
import type { Arrowhead, Binding, Element, EmbeddedFile, FillStyle, FontFamily, FridayFile, LinearElement, Point, StrokeStyle, TextAlign, TextElement, VerticalAlign, Viewport } from './types'
import { isBindable, isTextContainer } from './types'

export interface Loaded {
  elements: Element[]
  viewport?: Viewport
  format: 'friday' | 'excalidraw'
  skipped: Record<string, number>
  /** The image files the file carries, by the file id its elements use (Excalidraw's files map). */
  files?: Record<string, EmbeddedFile>
}

export function serialize(elements: Element[], viewport: Viewport, files?: Record<string, EmbeddedFile>): string {
  const file: FridayFile = { type: 'friday', version: 1, source: 'friday-desktop', elements, viewport, ...(files && Object.keys(files).length ? { files } : {}) }
  return JSON.stringify(file)
}

/** The files map of a board file, keeping only entries with a data: URL. */
function filesOf(v: unknown): Record<string, EmbeddedFile> | undefined {
  if (!v || typeof v !== 'object') return undefined
  const out: Record<string, EmbeddedFile> = {}
  for (const [id, f] of Object.entries(v as Record<string, Partial<EmbeddedFile>>)) {
    if (f && typeof f.dataURL === 'string' && f.dataURL.startsWith('data:')) out[id] = { id, mimeType: String(f.mimeType ?? ''), dataURL: f.dataURL }
  }
  return Object.keys(out).length ? out : undefined
}

export function parseFile(text: string): Loaded {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('This file is not valid JSON.')
  }
  const d = data as { type?: string; elements?: unknown[]; viewport?: Viewport; files?: unknown }
  if (d?.type === 'friday' && Array.isArray(d.elements)) {
    return { elements: d.elements.map((e) => sanitize(e as Element)), viewport: d.viewport, format: 'friday', skipped: {}, files: filesOf(d.files) }
  }
  if ((d?.type === 'excalidraw' || d?.type === 'excalidraw/clipboard') && Array.isArray(d.elements)) {
    const skipped: Record<string, number> = {}
    const elements = fromExcalidraw(d.elements, skipped)
    return { elements, format: 'excalidraw', skipped, files: filesOf(d.files) }
  }
  throw new Error('This file is not a friday or Excalidraw drawing.')
}

/** Fill defaults for fields an older or hand-written file may lack. */
function sanitize(e: Element): Element {
  return Object.assign({ angle: 0, opacity: 100, groupIds: [], locked: false, roughness: 1, rounded: false, seed: newSeed(), version: 1 }, e)
}

// ---------- Excalidraw import ----------
// Mapping from Excalidraw's element JSON (MIT, excalidraw/excalidraw packages/element/src/types.ts)
// to friday's own model. friday never stores Excalidraw types.

type X = Record<string, unknown> & {
  id?: string; type?: string; x?: number; y?: number; width?: number; height?: number; angle?: number
  isDeleted?: boolean; points?: number[][]; pressures?: number[]; groupIds?: string[]; roundness?: unknown
}

const FONT: Record<number, FontFamily> = { 1: 'hand', 2: 'normal', 3: 'code', 5: 'hand', 6: 'normal', 7: 'hand', 8: 'hand', 9: 'normal', 10: 'code' }

const HEAD = (h: unknown): Arrowhead => {
  if (!h) return null
  const s = String(h)
  if (s === 'arrow' || s.startsWith('crowfoot')) return 'arrow'
  if (s === 'bar') return 'bar'
  if (s.startsWith('dot') || s.startsWith('circle')) return 'dot'
  return 'triangle'
}

const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : d)
const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d)

export function fromExcalidraw(input: unknown[], skipped: Record<string, number> = {}): Element[] {
  const out: Element[] = []
  const arrows: { el: LinearElement; raw: X }[] = []
  const labels: { el: TextElement; raw: X }[] = []
  for (const raw of input as X[]) {
    if (!raw || typeof raw !== 'object' || raw.isDeleted) continue
    const type = String(raw.type)
    const base = {
      id: str(raw.id, newId()),
      x: num(raw.x, 0), y: num(raw.y, 0), width: num(raw.width, 0), height: num(raw.height, 0), angle: num(raw.angle, 0),
      seed: num(raw.seed, newSeed()), version: 1,
      strokeColor: str(raw.strokeColor, '#1e1e1e'),
      backgroundColor: str(raw.backgroundColor, 'transparent'),
      fillStyle: (['hachure', 'cross-hatch', 'solid'].includes(String(raw.fillStyle)) ? raw.fillStyle : 'hachure') as FillStyle,
      strokeWidth: num(raw.strokeWidth, 2),
      strokeStyle: (['solid', 'dashed', 'dotted'].includes(String(raw.strokeStyle)) ? raw.strokeStyle : 'solid') as StrokeStyle,
      roughness: num(raw.roughness, 1),
      opacity: num(raw.opacity, 100),
      rounded: !!raw.roundness,
      groupIds: Array.isArray(raw.groupIds) ? raw.groupIds.map(String) : [],
      locked: !!raw.locked,
    }
    switch (type) {
      case 'rectangle':
      case 'ellipse':
      case 'diamond':
        out.push({ ...base, type })
        break
      case 'frame':
      case 'magicframe':
        out.push({ ...base, type: 'rectangle', backgroundColor: 'transparent', roughness: 0, strokeWidth: 1, strokeColor: '#bbbbbb', rounded: false })
        if (raw.name) out.push(textEl(base, String(raw.name), 14, 'normal', 'left', base.x, base.y - 20, '#999999'))
        skipped[type + ' (as rectangle)'] = (skipped[type + ' (as rectangle)'] ?? 0) + 1
        break
      case 'line':
      case 'arrow': {
        const points = toPoints(raw.points)
        if (points.length < 2) break
        const el = normalizePoints({
          ...base, type, points, rounded: !!raw.roundness,
          startArrowhead: type === 'arrow' ? HEAD(raw.startArrowhead) : null,
          endArrowhead: type === 'arrow' ? HEAD(raw.endArrowhead) : null,
        } as LinearElement)
        if (type === 'arrow') arrows.push({ el, raw })
        out.push(el)
        break
      }
      case 'freedraw': {
        const points = toPoints(raw.points)
        if (!points.length) break
        const simulate = raw.simulatePressure !== false
        const pressures = !simulate && Array.isArray(raw.pressures) ? raw.pressures.map((p) => num(p, 0.5)) : points.map(() => 0.5)
        out.push(normalizePoints({ ...base, type: 'freedraw', points, pressures }))
        break
      }
      case 'text': {
        const fontSize = num(raw.fontSize, 20)
        const lineHeight = num(raw.lineHeight, 1.25)
        const el: TextElement = {
          ...base, type: 'text', backgroundColor: 'transparent',
          text: str(raw.text, str(raw.originalText, '')),
          fontSize, fontFamily: FONT[num(raw.fontFamily, 1)] ?? 'hand',
          textAlign: (['left', 'center', 'right'].includes(String(raw.textAlign)) ? raw.textAlign : 'left') as TextAlign,
          lineHeight,
        }
        if (typeof raw.containerId === 'string') labels.push({ el, raw })
        out.push(el)
        break
      }
      case 'image': {
        // the picture comes from the file's files map (restoreFiles); scale [-1, 1] is a mirrored image in both apps
        const sc = Array.isArray(raw.scale) ? raw.scale : [1, 1]
        out.push({
          ...base, type: 'image', strokeColor: 'transparent', backgroundColor: 'transparent',
          fileId: typeof raw.fileId === 'string' && raw.fileId ? raw.fileId : null, status: 'saved',
          scale: [num(sc[0], 1) < 0 ? -1 : 1, num(sc[1], 1) < 0 ? -1 : 1], name: '', mimeType: '', sizeBytes: 0,
        })
        break
      }
      default:
        skipped[type] = (skipped[type] ?? 0) + 1
    }
  }
  const byId = new Map(out.map((e) => [e.id, e]))
  // a shape's label stays bound, unwrapped (originalText) so friday wraps it; an arrow's label is a free text where it was drawn
  for (const { el, raw } of labels) {
    const container = byId.get(String(raw.containerId))
    if (!container || !isTextContainer(container)) continue
    el.containerId = container.id
    el.text = str(raw.originalText, el.text)
    el.verticalAlign = (['top', 'middle', 'bottom'].includes(String(raw.verticalAlign)) ? raw.verticalAlign : 'middle') as VerticalAlign
  }
  for (const { el, raw } of arrows) {
    el.startBinding = toBinding(raw.startBinding, el, 'start', byId)
    el.endBinding = toBinding(raw.endBinding, el, 'end', byId)
  }
  return out
}

/**
 * An Excalidraw arrow binding in friday's model (after Excalidraw's data/restore.ts repairBinding): schema v2
 * (mode + fixedPoint) as is; legacy v1 (focus + gap) re-anchored at the arrow's current end, 'inside' when that end
 * is inside the shape, else 'orbit' aimed at the side midpoint or the diagonals.
 */
function toBinding(raw: unknown, arrow: LinearElement, which: 'start' | 'end', byId: Map<string, Element>): Binding | null {
  const b = raw as { elementId?: unknown; mode?: unknown; fixedPoint?: unknown } | null
  const shape = b && typeof b.elementId === 'string' ? byId.get(b.elementId) : undefined
  if (!b || !shape || !isBindable(shape)) return null
  if (b.mode === 'inside' || b.mode === 'orbit') {
    const fp = Array.isArray(b.fixedPoint) ? [num(b.fixedPoint[0], 0.5), num(b.fixedPoint[1], 0.5)] as Point : [0.5, 0.5] as Point
    return { elementId: shape.id, mode: b.mode, fixedPoint: fp }
  }
  const pts = globalPoints(arrow)
  const p = which === 'start' ? pts[0] : pts[pts.length - 1]
  if (signedDistance(shape, p[0], p[1]) <= 0) return { elementId: shape.id, mode: 'inside', fixedPoint: fixedPointOf(shape, p) }
  const from = which === 'start' ? pts[1] : pts[pts.length - 2]
  const focus = sideMidpointSnap(shape, p, 1) ?? projectOntoDiagonals(shape, from, p) ?? p
  return { elementId: shape.id, mode: 'orbit', fixedPoint: fixedPointOf(shape, focus) }
}

function toPoints(p: unknown): Point[] {
  if (!Array.isArray(p)) return []
  return p.filter((q) => Array.isArray(q) && q.length >= 2).map((q) => [num(q[0], 0), num(q[1], 0)] as Point)
}

function textEl(base: Omit<Element, 'type'>, text: string, fontSize: number, fontFamily: FontFamily, textAlign: TextAlign, x: number, y: number, color: string): Element {
  return { ...base, id: newId(), type: 'text', text, fontSize, fontFamily, textAlign, lineHeight: 1.25, x, y, angle: 0, width: text.length * fontSize * 0.55, height: fontSize * 1.25, strokeColor: color, backgroundColor: 'transparent' } as Element
}

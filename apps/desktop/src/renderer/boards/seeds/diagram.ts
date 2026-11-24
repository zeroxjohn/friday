import { placeBoundEnds } from '../../canvas/binding'
import { normalizePoints } from '../../canvas/geometry'
import { newId } from '../../canvas/scene'
import type { Element, FillStyle, FontFamily, LinearElement, Point, ShapeType, StrokeStyle, TextElement } from '../../canvas/types'

/** Text size in world units, from the same measure the editor uses. Injected so the builder runs under test too. */
export type Measure = (text: string, fontSize: number, fontFamily: FontFamily) => { width: number; height: number }

export interface Look {
  stroke?: string
  fill?: string
  fillStyle?: FillStyle
  ink?: string
  /** The second line of a box. */
  subInk?: string
  strokeStyle?: StrokeStyle
  strokeWidth?: number
  roughness?: number
  font?: FontFamily
  size?: number
  shape?: ShapeType
}

export interface Arrow {
  label?: string
  /** Where the label sits: above a mostly horizontal arrow by default, right of a vertical one. */
  side?: 'above' | 'below' | 'left' | 'right'
  /** Focus points as fractions of each shape's box. Default: the centres, so the arrow runs centre to centre. */
  from?: Point
  to?: Point
  look?: Look
}

const LINE = 1.25
/** Space between a box's edge and its text, and between its title and its second line. */
export const BOX_PAD = { x: 36, y: 26, line: 8 }
/** Space between an arrow and its label. */
export const LABEL_GAP = 16

/**
 * A small layout language for seed boards. Every call adds real friday elements (shapes, text, arrows bound at
 * both ends), so a seed board edits like anything drawn by hand. Boxes are referred to by name; ids are fresh on each
 * build, so two copies of a seed never share ids. Layout rules are checked by layoutCheck.ts.
 */
export class Diagram {
  readonly elements: Element[] = []
  private named = new Map<string, Element>()
  private seed = 1

  constructor(private measure: Measure, private defaults: Required<Look>) {}

  private look(l?: Look): Required<Look> {
    return { ...this.defaults, ...l }
  }

  private base(type: Element['type'], x: number, y: number, w: number, h: number, l: Required<Look>, groupIds: string[] = []) {
    return {
      id: newId(), type, x, y, width: w, height: h, angle: 0, seed: this.seed++, version: 1,
      strokeColor: l.stroke, backgroundColor: l.fill, fillStyle: l.fillStyle, strokeWidth: l.strokeWidth,
      strokeStyle: l.strokeStyle, roughness: l.roughness, opacity: 100, rounded: true, groupIds, locked: false,
    }
  }

  get(name: string): Element {
    const el = this.named.get(name)
    if (!el) throw new Error('no box named ' + name)
    return el
  }

  /** Text with its top-left at (x, y), or centred on x with align 'center'. */
  text(x: number, y: number, text: string, l?: Look & { align?: 'left' | 'center' }, groupIds: string[] = []): TextElement {
    const k = this.look({ fill: 'transparent', ...l })
    const m = this.measure(text, k.size, k.font)
    const center = l?.align === 'center'
    const el: TextElement = {
      ...this.base('text', center ? x - m.width / 2 : x, y, m.width, m.height, { ...k, stroke: k.ink, strokeStyle: 'solid' }, groupIds),
      type: 'text', text, fontSize: k.size, fontFamily: k.font, textAlign: center ? 'center' : 'left', lineHeight: LINE,
    }
    this.elements.push(el)
    return el
  }

  private subSize(k: Required<Look>) {
    return Math.round(k.size * 0.78)
  }

  /** The size a box needs for its text, with BOX_PAD around it. */
  fit(title: string, sub?: string, l?: Look): { w: number; h: number } {
    const k = this.look(l)
    const t = this.measure(title, k.size, k.font)
    const s = sub ? this.measure(sub, this.subSize(k), k.font) : { width: 0, height: -BOX_PAD.line }
    return { w: Math.ceil(Math.max(t.width, s.width) + 2 * BOX_PAD.x), h: Math.ceil(t.height + BOX_PAD.line + s.height + 2 * BOX_PAD.y) }
  }

  /** A shape with a title and an optional smaller second line, centred, grouped with it. */
  box(name: string, x: number, y: number, w: number, h: number, title: string, sub?: string, l?: Look): Element {
    const k = this.look(l)
    const group = [newId()]
    const rect = { ...this.base(k.shape, x, y, w, h, k, group), type: k.shape }
    this.elements.push(rect)
    this.named.set(name, rect)
    const subSize = this.subSize(k)
    const titleH = this.measure(title, k.size, k.font).height
    const subH = sub ? this.measure(sub, subSize, k.font).height + BOX_PAD.line : 0
    const top = y + (h - titleH - subH) / 2
    this.text(x + w / 2, top, title, { ...l, align: 'center' }, group)
    if (sub) this.text(x + w / 2, top + titleH + BOX_PAD.line, sub, { ...l, size: subSize, ink: k.subInk, align: 'center' }, group)
    return rect
  }

  /** A frame: a shape with its title inside, top left, that other boxes sit in. */
  frame(name: string, x: number, y: number, w: number, h: number, title: string, l?: Look): Element {
    const k = this.look({ fill: 'transparent', ...l })
    const rect = { ...this.base('rectangle', x, y, w, h, k), type: 'rectangle' as const }
    this.elements.push(rect)
    this.named.set(name, rect)
    this.text(x + BOX_PAD.x, y + BOX_PAD.y, title, { ...l, size: Math.round(this.defaults.size * 1.07) })
    return rect
  }

  /** An arrow from one named box to another, bound at both ends, with an optional label beside its middle. */
  arrow(from: string, to: string, a: Arrow = {}): LinearElement {
    const k = this.look({ fill: 'transparent', ...a.look })
    const s = this.get(from), e = this.get(to)
    const fp = a.from ?? [0.5, 0.5], tp = a.to ?? [0.5, 0.5]
    const p0: Point = [s.x + s.width * fp[0], s.y + s.height * fp[1]]
    const p1: Point = [e.x + e.width * tp[0], e.y + e.height * tp[1]]
    const raw: LinearElement = {
      ...this.base('arrow', p0[0], p0[1], 0, 0, k), type: 'arrow',
      points: [[0, 0], [p1[0] - p0[0], p1[1] - p0[1]]], startArrowhead: null, endArrowhead: 'arrow',
      startBinding: { elementId: s.id, fixedPoint: fp, mode: 'orbit' }, endBinding: { elementId: e.id, fixedPoint: tp, mode: 'orbit' },
    }
    const arrow = { ...placeBoundEnds(normalizePoints(raw), (id) => this.elements.find((x) => x.id === id)), version: 1 }
    this.elements.push(arrow)
    if (a.label) {
      const [q0, q1] = [arrow.points[0], arrow.points[arrow.points.length - 1]]
      const mx = arrow.x + (q0[0] + q1[0]) / 2, my = arrow.y + (q0[1] + q1[1]) / 2
      const size = this.subSize(k)
      const m = this.measure(a.label, size, k.font)
      const vertical = Math.abs(q1[1] - q0[1]) > Math.abs(q1[0] - q0[0])
      const side = a.side ?? (vertical ? 'right' : 'above')
      const x = side === 'right' ? mx + LABEL_GAP : side === 'left' ? mx - LABEL_GAP - m.width : mx - m.width / 2
      const y = side === 'above' ? my - LABEL_GAP - m.height : side === 'below' ? my + LABEL_GAP : my - m.height / 2
      this.text(x, y, a.label, { ...a.look, size })
    }
    return arrow
  }
}

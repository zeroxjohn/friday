export type Point = [number, number]

export type ShapeType = 'rectangle' | 'ellipse' | 'diamond'
export type LinearType = 'arrow' | 'line'
export type ElementType = ShapeType | LinearType | 'freedraw' | 'text'

export type FillStyle = 'hachure' | 'cross-hatch' | 'solid'
export type StrokeStyle = 'solid' | 'dashed' | 'dotted'
export type FontFamily = 'hand' | 'normal' | 'code'
export type TextAlign = 'left' | 'center' | 'right'
export type Arrowhead = 'arrow' | 'triangle' | 'bar' | 'dot' | null

export interface Style {
  strokeColor: string
  backgroundColor: string
  fillStyle: FillStyle
  strokeWidth: number
  strokeStyle: StrokeStyle
  roughness: number
  opacity: number
  rounded: boolean
  fontSize: number
  fontFamily: FontFamily
  textAlign: TextAlign
  startArrowhead: Arrowhead
  endArrowhead: Arrowhead
}

interface Base {
  id: string
  type: ElementType
  x: number
  y: number
  width: number
  height: number
  angle: number
  seed: number
  version: number
  strokeColor: string
  backgroundColor: string
  fillStyle: FillStyle
  strokeWidth: number
  strokeStyle: StrokeStyle
  roughness: number
  opacity: number
  rounded: boolean
  groupIds: string[]
  locked: boolean
}

export interface ShapeElement extends Base {
  type: ShapeType
}

export interface LinearElement extends Base {
  type: LinearType
  points: Point[]
  startArrowhead: Arrowhead
  endArrowhead: Arrowhead
}

export interface FreedrawElement extends Base {
  type: 'freedraw'
  points: Point[]
  pressures: number[]
}

export interface TextElement extends Base {
  type: 'text'
  text: string
  fontSize: number
  fontFamily: FontFamily
  textAlign: TextAlign
  lineHeight: number
}

export type Element = ShapeElement | LinearElement | FreedrawElement | TextElement

export interface Viewport {
  scrollX: number
  scrollY: number
  zoom: number
}

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface FridayFile {
  type: 'friday'
  version: 1
  source: string
  elements: Element[]
  viewport?: Viewport
}

export const isLinear = (el: Element): el is LinearElement => el.type === 'arrow' || el.type === 'line'
export const hasPoints = (el: Element): el is LinearElement | FreedrawElement =>
  el.type === 'arrow' || el.type === 'line' || el.type === 'freedraw'

// Dark mode inverts the board with a CSS filter on the canvas (app.css), the way Excalidraw does, so one stored colour
// reads on both grounds. That filter cannot give a photo its own colours back: a pure red or blue goes out of the range
// the filter can show, and mid-tones come out lighter than the file. So in dark mode an image that is ready is drawn on a
// canvas of its own with no filter, and the rest of the drawing stays on the filtered canvas. The board keeps its
// stacking order by stacking canvases: layer 0 is the board canvas (filtered), 1 is unfiltered (images), 2 filtered
// again, and so on, as many as the order of overlapping elements needs. This file is loaded on first use (a dark board with
// an image in view), so a board without one never pays for it.
import type { Editor } from './editor'
import type { StaticOptions } from './render'
import type { Bounds, Element, Viewport } from './types'

/** What this file takes from render.ts, given to it as it loads: importing render.ts here would put modules the board already holds into chunks of their own. */
let draw: typeof import('./render').renderStatic
let ready: (el: Element) => boolean
let bounds: (el: Element) => Bounds
export const init = (d: typeof draw, r: typeof ready, b: typeof bounds) => { draw = d; ready = r; bounds = b }

/** The most layers a board uses (0 to 5: three filtered, three unfiltered). Past it an element joins the top layer of its kind. */
const MAX_LAYER = 5

const hit = (a: Bounds, b: Bounds, pad: number) =>
  a.minX - pad <= b.maxX && a.maxX + pad >= b.minX && a.minY - pad <= b.maxY && a.maxY + pad >= b.minY

/**
 * The layer of each element, given in drawing order. A raw element (drawn with no filter) takes an odd layer and any other
 * an even one. An element goes above every earlier element it overlaps (bounds, grown by pad), so overlapping elements
 * keep their order; elements that touch nothing stay on the lowest layer of their kind. Only a raw element or one lifted
 * above layer 0 can lift a later one, so those are all a new element is checked against.
 */
export function assignLayers(boxes: Bounds[], raw: boolean[], pad = 0): Uint8Array {
  const layer = new Uint8Array(boxes.length), lift: number[] = []
  boxes.forEach((b, i) => {
    let l = +raw[i]
    for (const j of lift) if (hit(b, boxes[j], pad)) l = Math.max(l, layer[j] + +(raw[j] !== raw[i]))
    while (l > MAX_LAYER) l -= 2
    layer[i] = l
    if (l) lift.push(i)
  })
  return layer
}

/** The canvases a board draws on, one per layer; the board canvas is layer 0. */
export interface LayerSet {
  /** renderStatic for dark mode: each layer is a pass of renderStatic that takes the elements on that layer. Returns the count of elements in view. */
  render(ctx: CanvasRenderingContext2D, elements: Element[], vp: Viewport, cssW: number, cssH: number, dpr: number, o: StaticOptions): number
  /** Hides every layer from this one up (the board went light, or needs fewer). */
  end(used: number): void
}

/**
 * Layers on top of a board's canvas, made when first asked for and hidden when not used. Each takes the board canvas's size
 * and classes (app.css: canvas-layer takes no pointer events, canvas-raw no filter) and sits right after the layer below it.
 */
export class CanvasLayers implements LayerSet {
  canvases: HTMLCanvasElement[]
  private contexts: CanvasRenderingContext2D[]
  constructor(base: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
    this.canvases = [base]
    this.contexts = [ctx]
  }

  private ctx(n: number) {
    const base = this.canvases[0]
    for (let i = this.canvases.length; i <= n; i++) {
      const c = document.createElement('canvas')
      c.className = base.className + ' canvas-layer' + (i % 2 ? ' canvas-raw' : '')
      this.canvases[i - 1].after(c)
      this.canvases.push(c)
      this.contexts.push(c.getContext('2d')!)
    }
    const c = this.canvases[n]
    if (c.width !== base.width || c.height !== base.height) { c.width = base.width; c.height = base.height }
    c.style.cssText = base.style.cssText
    return this.contexts[n]
  }

  render(ctx: CanvasRenderingContext2D, els: Element[], vp: Viewport, w: number, h: number, dpr: number, o: StaticOptions) {
    // an image that is ready has no filter; the rest is drawn as the board draws it
    const raw = els.map(ready)
    const layer = raw.includes(true) ? assignLayers(els.map(bounds), raw, 8 / vp.zoom) : new Uint8Array(els.length)
    const at = new Map(els.map((el, i) => [el.id, layer[i]]))
    // a text bound to a shape is drawn with its shape, on its layer
    const on = (el: Element) => at.get(('containerId' in el && el.containerId) || el.id) ?? at.get(el.id)
    const used = layer.reduce((m, l) => Math.max(m, l), 0) + 1
    const drawn = Array.from({ length: used }, (_, n) => draw(n ? this.ctx(n) : ctx, els, vp, w, h, dpr, { ...o, onLayers: undefined, dark: !(n % 2), skip: (el) => on(el) !== n || !!o.skip?.(el) }))
    this.end(used)
    return drawn[0]
  }

  end(used: number) {
    for (let i = used; i < this.canvases.length; i++) this.canvases[i].style.display = 'none'
  }
}

const FILTER = 'invert(93%) hue-rotate(180deg)'

/**
 * A board with images, for the sidebar (boards/sync.ts): two squares side by side. The left is the picture as a light
 * board shows it. The right is the dark one: the board's filter on everything but the images, which keep their colours.
 * The sidebar inverts a thumbnail with the same filter in dark mode, which would turn every image wrong; it shows the right
 * square, with no filter, instead. vp fits the part of the board the thumbnail shows into px by px.
 */
export function thumbPair(editor: Pick<Editor, 'screenToWorld' | 'viewport'>, els: Element[], sx: number, sy: number, side: number, k: number, px: number) {
  // the part of the board the thumbnail shows, fitted into px by px
  const [wx, wy] = editor.screenToWorld(sx / k, sy / k)
  const vp = { zoom: (px * editor.viewport.zoom * k) / side, scrollX: -wx, scrollY: -wy }
  const square = () => {
    const c = document.createElement('canvas')
    c.width = c.height = px
    return c
  }
  const out = document.createElement('canvas')
  out.width = px * 2
  out.height = px
  const g = out.getContext('2d')!
  const light = square(), dark = square()
  draw(light.getContext('2d')!, els, vp, px, px, 1)
  const set = new CanvasLayers(dark, dark.getContext('2d')!)
  set.render(dark.getContext('2d')!, els, vp, px, px, 1, { dark: true })
  g.fillStyle = '#fff'
  g.fillRect(0, 0, px * 2, px)
  g.drawImage(light, 0, 0)
  // the dark square: the white ground and every filtered layer through the board's filter, the image layers as they are
  g.filter = FILTER
  g.fillRect(px, 0, px, px)
  set.canvases.forEach((c, i) => {
    if (c.style.display === 'none') return
    g.filter = i % 2 ? 'none' : FILTER
    g.drawImage(c, px, 0)
  })
  return out
}

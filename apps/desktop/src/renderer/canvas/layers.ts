// Dark mode inverts the board with a CSS filter on the canvas (app.css), the way Excalidraw does, so one stored colour
// reads on both grounds. That filter cannot give a photo its own colours back: a pure red or blue goes out of the range
// the filter can show, and mid-tones come out lighter than the file. So in dark mode an image that is ready is drawn on a
// canvas of its own with no filter, and the rest of the drawing stays on the filtered canvas. The board keeps its
// stacking order by stacking canvases: layer 0 is the board canvas (filtered), 1 is unfiltered (images), 2 filtered
// again, and so on, as many as the order of overlapping elements needs.
import type { Bounds } from './types'

/** The most layers a board uses (0 to 5: three filtered, three unfiltered). Past it an element joins the top layer of its kind. */
const MAX_LAYER = 5

const hit = (a: Bounds, b: Bounds, pad: number) =>
  a.minX - pad <= b.maxX && a.maxX + pad >= b.minX && a.minY - pad <= b.maxY && a.maxY + pad >= b.minY

/**
 * The layer of each element, given in drawing order. A raw element (drawn with no filter) takes an odd layer and any other
 * an even one. An element goes above every earlier element it overlaps (bounds, grown by pad), so overlapping elements
 * keep their order; elements that touch nothing stay on the lowest layer of their kind.
 */
export function assignLayers(boxes: Bounds[], raw: boolean[], pad = 0): Uint8Array {
  const layer = new Uint8Array(boxes.length)
  const plain: number[] = [], images: number[] = []
  // elements pushed above the lowest layer of their kind: the only ones that can lift a later element of the same kind
  const liftedPlain: number[] = [], liftedImages: number[] = []
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]
    let l = raw[i] ? 1 : 0
    const under = raw[i] ? plain : images, same = raw[i] ? liftedImages : liftedPlain
    for (const j of under) if (hit(b, boxes[j], pad)) l = Math.max(l, layer[j] + 1)
    for (const j of same) if (hit(b, boxes[j], pad)) l = Math.max(l, layer[j])
    while (l > MAX_LAYER) l -= 2
    layer[i] = l
    ;(raw[i] ? images : plain).push(i)
    if (l > (raw[i] ? 1 : 0)) same.push(i)
  }
  return layer
}

/** The canvases a board draws on, one per layer. renderStatic asks for each layer it uses and says how many it used. */
export interface LayerSet {
  ctx(n: number): CanvasRenderingContext2D
  end(used: number): void
}

/**
 * Layers on top of a board's canvas, made when first asked for and hidden when not used. Each copies the board canvas's
 * size and classes, and sits right after the layer below it; an unfiltered layer drops the canvas-static class, which is
 * what app.css puts the dark filter on. They take no pointer events: the canvas below them does.
 */
export class CanvasLayers implements LayerSet {
  private canvases: HTMLCanvasElement[]
  private contexts: CanvasRenderingContext2D[]
  constructor(base: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
    this.canvases = [base]
    this.contexts = [ctx]
  }

  ctx(n: number) {
    const base = this.canvases[0]
    for (let i = this.canvases.length; i <= n; i++) {
      const c = document.createElement('canvas')
      c.className = (i % 2 ? base.className.replace('canvas-static', '').trim() + ' canvas-raw' : base.className) + ' canvas-layer'
      c.setAttribute('aria-hidden', 'true')
      c.style.pointerEvents = 'none'
      this.canvases[i - 1].after(c)
      this.canvases.push(c)
      this.contexts.push(c.getContext('2d')!)
    }
    const c = this.canvases[n]
    if (n) {
      if (c.width !== base.width || c.height !== base.height) { c.width = base.width; c.height = base.height }
      if (c.style.width !== base.style.width) { c.style.width = base.style.width; c.style.height = base.style.height }
      c.style.display = ''
    }
    return this.contexts[n]
  }

  end(used: number) {
    for (let i = Math.max(1, used); i < this.canvases.length; i++) this.canvases[i].style.display = 'none'
  }

  /** The canvases in view, the board canvas first and bottom to top, each with whether it is unfiltered. */
  visible() {
    return this.canvases.filter((c) => c.style.display !== 'none').map((canvas) => ({ canvas, raw: canvas.classList.contains('canvas-raw') }))
  }

  remove() {
    for (const c of this.canvases.slice(1)) c.remove()
    this.canvases.length = this.contexts.length = 1
  }
}

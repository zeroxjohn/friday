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
  render(elements: Element[], vp: Viewport, cssW: number, cssH: number, dpr: number, o: StaticOptions): number
  /** Hides every layer from this one up (the board went light). */
  end(used: number): void
}

/**
 * Layers on top of a board's canvas, made when first asked for and hidden when not used. Each takes the board canvas's size
 * and classes (app.css: canvas-layer takes no pointer events, canvas-raw no filter) and sits right after the layer below it.
 */
export class CanvasLayers implements LayerSet {
  /** The layers in use, bottom to top; layers above them are hidden. */
  used: HTMLCanvasElement[]
  private all: HTMLCanvasElement[]
  constructor(base: HTMLCanvasElement) {
    this.all = this.used = [base]
  }

  render(els: Element[], vp: Viewport, w: number, h: number, dpr: number, o: StaticOptions) {
    // an image that is ready has no filter; the rest is drawn as the board draws it
    const raw = els.map(ready)
    const layer = raw.includes(true) ? assignLayers(els.map(bounds), raw, 8 / vp.zoom) : new Uint8Array(els.length)
    const at = new Map(els.map((el, i) => [el.id, layer[i]]))
    // a text bound to a shape is drawn with its shape, on its layer
    const on = (el: Element) => at.get(('containerId' in el && el.containerId) || el.id) ?? at.get(el.id)
    const base = this.all[0]
    this.used = Array.from({ length: layer.reduce((m, l) => Math.max(m, l), 0) + 1 }, (_, n) => {
      let c = this.all[n]
      if (!c) {
        c = this.all[n] = document.createElement('canvas')
        c.className = base.className + ' canvas-layer' + (n % 2 ? ' canvas-raw' : '')
        this.all[n - 1].after(c)
      }
      c.width !== base.width && Object.assign(c, { width: base.width, height: base.height })
      c.style.cssText = base.style.cssText
      return c
    })
    this.end(this.used.length)
    return this.used.map((c, n) => draw(c.getContext('2d')!, els, vp, w, h, dpr, { ...o, onLayers: undefined, dark: !(n % 2), skip: (el) => on(el) !== n || !!o.skip?.(el) }))[0]
  }

  end(n: number) {
    this.all.forEach((c, i) => i >= n && (c.style.display = 'none'))
  }
}

const sets = new WeakMap<HTMLCanvasElement, CanvasLayers>()
/** The layers of a board canvas, made the first time. */
export const layersOf = (c: HTMLCanvasElement) => sets.get(c) ?? sets.set(c, new CanvasLayers(c)).get(c)!

/**
 * A board with images, for the sidebar (boards/sync.ts): two squares side by side. The left is the picture as a light
 * board shows it. The right is the dark one: the board's filter on everything but the images, which keep their colours.
 * The sidebar inverts a thumbnail with the same filter in dark mode, which would turn every image wrong; it shows the right
 * square, with no filter, instead. The part of the board the thumbnail shows (sx, sy, side: screen px, k: device px per px) is fitted into px by px.
 */
export function thumbPair(editor: Pick<Editor, 'screenToWorld' | 'viewport'>, els: Element[], sx: number, sy: number, side: number, k: number, px: number) {
  const [wx, wy] = editor.screenToWorld(sx / k, sy / k)
  const vp = { zoom: (px * editor.viewport.zoom * k) / side, scrollX: -wx, scrollY: -wy }
  const [out, light, dark] = [2, 1, 1].map((n) => Object.assign(document.createElement('canvas'), { width: px * n, height: px }))
  const g = out.getContext('2d')!
  draw(light.getContext('2d')!, els, vp, px, px, 1)
  const set = new CanvasLayers(dark)
  set.render(els, vp, px, px, 1, { dark: true })
  g.fillStyle = '#fff'
  g.fillRect(0, 0, px * 2, px)
  g.drawImage(light, 0, 0)
  // the dark square: the white ground and every filtered layer through the board's filter, the image layers as they are
  const f = 'invert(93%) hue-rotate(180deg)'
  g.filter = f
  g.fillRect(px, 0, px, px)
  set.used.forEach((c, i) => {
    g.filter = i % 2 ? 'none' : f
    g.drawImage(c, px, 0)
  })
  return out
}

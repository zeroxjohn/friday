// The live elements' code is a chunk of its own (runtime.ts: about 1.3 MB with math.js, KaTeX and Mafs). The first board
// with a graph loads it; until then the canvas draws a graph as a plain card, and redraws once the chunk is in.
import type { Element, TextElement } from '../canvas/types'
import { hasMath } from '../math/split'

type Runtime = typeof import('./runtime')

let runtime: Runtime | null = null
let loading: Promise<Runtime> | null = null
const listeners = new Set<() => void>()

/** Load the runtime (once) and resolve with it. */
export function loadEmbeds(): Promise<Runtime> {
  loading ??= import('./runtime').then((m) => {
    runtime = m
    listeners.forEach((f) => f())
    return m
  })
  return loading
}

/** The runtime if it is loaded, else null, and start loading it. */
export function embedRuntime(): Runtime | null {
  if (!runtime) void loadEmbeds()
  return runtime
}

export const embedsLoaded = () => !!runtime

/** Called once, when the runtime has loaded. */
export function onEmbedsLoaded(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** A graph's card before the runtime is in: the card alone. Local units, like every element drawing. */
export function drawEmbedPlaceholder(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(20, w / 4, h / 4))
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)'
  ctx.lineWidth = 1
  ctx.stroke()
}

const mathCache = new WeakMap<Element, boolean>()
/**
 * A text with maths in it ($…$ or $$…$$), not code: the live layer draws it with KaTeX, and the canvas leaves it out
 * once that layer can draw it. Cached per element object, as elements never change in place.
 */
export function isMathText(el: Element): el is TextElement {
  if (el.type !== 'text' || el.fontFamily === 'code' || !el.text.includes('$')) return false
  let v = mathCache.get(el)
  if (v === undefined) mathCache.set(el, (v = hasMath(el.text)))
  return v
}

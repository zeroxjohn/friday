// The elements whose live view is mounted (BoardEmbeds). On the board's own canvas that view covers their picture, so
// the picture is drawn once into a small copy, and later frames draw the copy. The copy still shows in the sidebar
// thumbnail, which is cut from that canvas (boards/sync.ts). Any other canvas (board_snapshot, a thumbnail's own pass)
// gets the full picture.
import type { Element } from '../canvas/types'

/** The longest side of a copy, in px: it is only ever seen in the sidebar thumbnail (72 px). */
const COPY_PX = 192
const covered = new Set<string>()
const copies = new Map<string, { deps: unknown[]; canvas: HTMLCanvasElement }>()

export const cover = (id: string) => { covered.add(id) }
export function uncover(id: string) {
  covered.delete(id)
  // a render takes the view away and gives it back in one task: only a view that stays gone drops its copy
  queueMicrotask(() => { if (!covered.has(id)) copies.delete(id) })
}

/** An element's picture: draw() in full, or its copy under a live view. deps are what the picture is made from, besides its size. */
export function drawCovered(ctx: CanvasRenderingContext2D, el: Element, radius: number, draw: (g: CanvasRenderingContext2D) => void, ...deps: unknown[]) {
  // a view that is not opaque lets the canvas show through, so that one is drawn in full
  if (!covered.has(el.id) || el.opacity < 100 || !ctx.canvas.classList.contains('canvas-static')) return draw(ctx)
  const w = el.width, h = el.height
  deps.push(w, h)
  let copy = copies.get(el.id)
  if (!copy || deps.some((d, i) => d !== copy!.deps[i])) {
    const canvas = document.createElement('canvas')
    const k = Math.min(1, COPY_PX / Math.max(w, h))
    canvas.width = Math.max(1, Math.round(w * k))
    canvas.height = Math.max(1, Math.round(h * k))
    const g = canvas.getContext('2d')!
    g.scale(canvas.width / w, canvas.height / h)
    draw(g)
    copies.set(el.id, (copy = { deps, canvas }))
  }
  // the card's edge at screen resolution (the view's corners leave it in sight), then the copy inside it
  ctx.save()
  ctx.setLineDash([])
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(radius, w / 4, h / 4))
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)'
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.clip()
  ctx.drawImage(copy.canvas, 0, 0, w, h)
  ctx.restore()
}

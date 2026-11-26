// board_snapshot's picture (main/coordinator/boardTools.ts): the page draws a region of a board with the canvas's own
// renderer and fonts, so the model sees what the person sees. Main calls window.__fridaySnapshot through
// webContents.executeJavaScript; it needs no bridge channel and works whichever board is open. Light colours on white:
// the model gets one look, and the dark theme is only an inversion of the same drawing.
import { placeBoundEnds } from '../canvas/binding'
import { layoutBoundText } from '../canvas/boundText'
import { renderStatic } from '../canvas/render'
import { loadEmbeds } from '../embeds/load'
import { measureText } from '../canvas/shapes'
import type { Element, LinearElement, TextElement } from '../canvas/types'
import { isBoundText, isLinear } from '../canvas/types'

export interface SnapshotRequest { elements: Element[]; x: number; y: number; width: number; height: number; scale: number }

/** The region as a base64 PNG, laid out the way the canvas lays out a board an agent changed. */
export async function drawSnapshot(r: SnapshotRequest): Promise<string> {
  await document.fonts.ready
  // a graph is drawn as its curves, not as a blank card: the model looks at what it drew
  if (r.elements.some((e) => e.type === 'graph' || e.type === 'matrix')) await loadEmbeds()
  const byId = new Map(r.elements.map((e) => [e.id, e]))
  // a box's label wraps and centres in its box; free text gets the size the real fonts give it (boards/sync.ts measured)
  for (const e of r.elements) {
    if (isBoundText(e) && byId.has(e.containerId!)) {
      const { container, text } = layoutBoundText(byId.get(e.containerId!)!, e)
      byId.set(container.id, container)
      byId.set(text.id, text)
    } else if (e.type === 'text') {
      const t = e as TextElement
      byId.set(t.id, { ...t, ...measureText(t.text, t.fontSize, t.fontFamily, t.lineHeight) })
    }
  }
  for (const e of byId.values()) if (isLinear(e)) byId.set(e.id, placeBoundEnds(e as LinearElement, (id) => byId.get(id)))
  const els = r.elements.map((e) => byId.get(e.id)!)
  const w = Math.max(1, Math.round(r.width * r.scale)), h = Math.max(1, Math.round(r.height * r.scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  renderStatic(ctx, els, { scrollX: -r.x, scrollY: -r.y, zoom: r.scale }, w, h, 1)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalCompositeOperation = 'destination-over'
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  const url = canvas.toDataURL('image/png')
  return url.slice(url.indexOf(',') + 1)
}

declare global {
  interface Window { __fridaySnapshot?: (r: SnapshotRequest) => Promise<string> }
}

window.__fridaySnapshot = drawSnapshot

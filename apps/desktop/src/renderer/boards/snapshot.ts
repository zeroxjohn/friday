// board_snapshot's picture (main/coordinator/boardTools.ts): the page draws a region of a board with the canvas's own
// renderer and fonts, so the model sees what the person sees. Main calls window.__fridaySnapshot through
// webContents.executeJavaScript; it needs no bridge channel and works whichever board is open. Light colours on white:
// the model gets one look, and the dark theme is only an inversion of the same drawing.
import { laidOut } from '../canvas/layout'
import { renderStatic } from '../canvas/render'
import { loadEmbeds } from '../embeds/load'
import type { Element } from '../canvas/types'

export interface SnapshotRequest { elements: Element[]; x: number; y: number; width: number; height: number; scale: number }

/** The region as a base64 PNG, laid out the way the canvas lays out a board an agent changed. */
export async function drawSnapshot(r: SnapshotRequest): Promise<string> {
  await document.fonts.ready
  // a graph is drawn as its curves, not as a blank card: the model looks at what it drew
  if (r.elements.some((e) => e.type === 'graph' || e.type === 'matrix')) await loadEmbeds()
  const els = laidOut(r.elements)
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

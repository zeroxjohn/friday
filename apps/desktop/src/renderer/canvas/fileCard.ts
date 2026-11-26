// File cards on the canvas (docs/files.md): a document drawn as a card with a type icon, the name and the size. It is
// drawn in the element's own box in world units, so it moves, resizes, rotates and zooms like any shape.
import { DOC_LABEL, formatBytes } from '../../shared/docs'
import { fontString } from './shapes'
import type { FileElement } from './types'

// light-mode token values (tokens.css): the canvas stores light colours and dark mode inverts them
const PANEL = '#F7F7F4'
const SURFACE = '#FFFFFF'
const LINE = 'rgba(0, 0, 0, 0.10)'
const INK = '#000000'
const INK_2 = '#3A3A37'
const MUTED = '#6B6B68'

/** The size a new card gets, in world units. */
export const FILE_CARD = { width: 280, height: 64 }

/** The text cut at the end with an ellipsis so it fits in max units. */
export function fitText(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (max <= 0) return ''
  if (ctx.measureText(text).width <= max) return text
  let lo = 0, hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ctx.measureText(text.slice(0, mid) + '…').width <= max) lo = mid
    else hi = mid - 1
  }
  return lo ? text.slice(0, lo).trimEnd() + '…' : ''
}

/** The line under the name: "Word document · 35 KB". */
export const fileCaption = (el: Pick<FileElement, 'kind' | 'sizeBytes'>) => (DOC_LABEL[el.kind] ?? 'Document') + ' · ' + formatBytes(el.sizeBytes)

/** A white tile with a line glyph for the type: text lines, a slide, a grid, or the letters PDF. */
function icon(ctx: CanvasRenderingContext2D, kind: FileElement['kind'], x: number, y: number, s: number) {
  ctx.fillStyle = SURFACE
  ctx.strokeStyle = LINE
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(x, y, s, s, s / 4)
  ctx.fill()
  ctx.stroke()
  ctx.strokeStyle = INK_2
  ctx.fillStyle = INK_2
  ctx.lineWidth = Math.max(1, s / 20)
  ctx.lineCap = 'round'
  const g = s * 0.5, gx = x + (s - g) / 2, gy = y + (s - g) / 2
  ctx.beginPath()
  if (kind === 'docx') {
    for (let i = 0; i < 4; i++) {
      const ly = gy + g * (0.12 + i * 0.25)
      ctx.moveTo(gx, ly)
      ctx.lineTo(gx + g * (i === 3 ? 0.6 : 1), ly)
    }
    ctx.stroke()
  } else if (kind === 'pptx') {
    ctx.roundRect(gx, gy + g * 0.1, g, g * 0.62, g / 10)
    ctx.moveTo(gx + g / 2, gy + g * 0.72)
    ctx.lineTo(gx + g / 2, gy + g * 0.92)
    ctx.moveTo(gx + g * 0.3, gy + g * 0.92)
    ctx.lineTo(gx + g * 0.7, gy + g * 0.92)
    ctx.stroke()
  } else if (kind === 'xlsx') {
    ctx.roundRect(gx, gy, g, g, g / 10)
    for (const f of [1 / 3, 2 / 3]) {
      ctx.moveTo(gx, gy + g * f)
      ctx.lineTo(gx + g, gy + g * f)
      ctx.moveTo(gx + g * f, gy)
      ctx.lineTo(gx + g * f, gy + g)
    }
    ctx.stroke()
  } else {
    ctx.font = '700 ' + fontString({ fontSize: g * 0.5, fontFamily: 'normal' })
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('PDF', x + s / 2, y + s / 2)
  }
}

/** Draw a file card in its own box (0, 0, width, height); the caller has set the element's transform. */
export function drawFileCard(ctx: CanvasRenderingContext2D, el: FileElement) {
  const w = el.width, h = el.height
  ctx.save()
  ctx.setLineDash([])
  ctx.fillStyle = PANEL
  ctx.strokeStyle = LINE
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(14, w / 4, h / 4))
  ctx.fill()
  ctx.stroke()
  ctx.beginPath()
  ctx.rect(0, 0, w, h)
  ctx.clip()
  const pad = 12
  const s = Math.max(0, Math.min(40, h - 2 * pad, w - 2 * pad))
  if (s >= 12) icon(ctx, el.kind, pad, (h - s) / 2, s)
  const left = s >= 12 ? pad * 2 + s : pad
  const room = w - left - pad
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const two = h >= 44
  ctx.font = '600 ' + fontString({ fontSize: 14, fontFamily: 'normal' })
  ctx.fillStyle = INK
  ctx.fillText(fitText(ctx, el.name || 'Untitled', room), left, two ? h / 2 - 9 : h / 2)
  if (two) {
    ctx.font = '400 ' + fontString({ fontSize: 12, fontFamily: 'normal' })
    ctx.fillStyle = MUTED
    ctx.fillText(fitText(ctx, fileCaption(el), room), left, h / 2 + 10)
  }
  ctx.restore()
}

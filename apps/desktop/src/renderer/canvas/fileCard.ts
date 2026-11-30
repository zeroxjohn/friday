// File cards on the canvas (docs/files.md): a document drawn as a card with a type icon, the name and the size. It is
// drawn in the element's own box in world units, so it moves, resizes, rotates and zooms like any shape.
import { DOC_LABEL, DOC_SHAPE, formatBytes, type DocKind } from '../../shared/docs'
import type { DocPreview } from '../../bridge/types'
import { converting, watchPreview } from './filePreviews'
import { fileThumb } from './images'
import { fontString } from './shapes'
import type { FileElement } from './types'

// light-mode token values (tokens.css): the canvas stores light colours and dark mode inverts them
const PANEL = '#F7F7F4'
const SURFACE = '#FFFFFF'
const LINE = 'rgba(0, 0, 0, 0.10)'
const INK = '#000000'
const INK_2 = '#3A3A37'
const MUTED = '#6B6B68'

/** A card's width, and the height of its row with the icon, the name and the size, in world units. */
export const FILE_CARD = { width: 280, height: 64 }
/** The inset of the page preview in the card. */
const INSET = 8

/**
 * The size a new card gets: the row alone, or with page 1 above it at the card's width, its height kept between a
 * short slide and a tall page (100 to 360 units).
 */
export function fileCardSize(p: DocPreview | null): { w: number; h: number } {
  if (!p?.rendered || !p.width || !p.height) return { w: FILE_CARD.width, h: FILE_CARD.height }
  const thumb = Math.round(Math.min(360, Math.max(100, ((FILE_CARD.width - 2 * INSET) * p.height) / p.width)))
  return { w: FILE_CARD.width, h: INSET + thumb + FILE_CARD.height }
}

/**
 * The size of a card whose pages LibreOffice is still making: page 1 at the shape its kind usually has (a 16:9 slide, a
 * landscape sheet, a portrait page), so the card barely moves when the page comes.
 */
export const convertingCardSize = (kind: DocKind) => {
  const shape = DOC_SHAPE[kind]
  return fileCardSize({ pages: null, rendered: 1, width: shape === 'slides' ? 1600 : shape === 'sheet' ? 1100 : 850, height: shape === 'slides' ? 900 : shape === 'sheet' ? 850 : 1100 })
}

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

/** The line under the pages: what is shown of how many, and why only page 1 when that is all Quick Look gives. */
export function stripCaption(el: Pick<FileElement, 'kind' | 'pages' | 'rendered' | 'via'>): string {
  const shape = DOC_SHAPE[el.kind]
  const unit = shape === 'slides' ? 'slide' : shape === 'sheet' ? 'sheet' : 'page'
  const n = el.rendered ?? 0
  const plural = (k: number) => k + ' ' + unit + (k === 1 ? '' : 's')
  const quickLook = el.kind !== 'pdf' && el.via !== 'converted'
  if (el.pages && el.pages > n) return n === 1 && quickLook ? `1 of ${plural(el.pages)} shown · Quick Look renders the first one` : `${n} of ${plural(el.pages)} shown`
  if (!el.pages && n === 1 && quickLook) return `First ${unit} · Quick Look renders the first one`
  return plural(el.pages ?? n)
}

/** The page a card shows: its page, kept between 1 and the pages it has. */
export const cardPage = (el: Pick<FileElement, 'page' | 'pages' | 'rendered'>) => Math.max(1, Math.min(Math.round(el.page ?? 1), el.pages ?? el.rendered ?? 1))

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
  const shape = DOC_SHAPE[kind] ?? 'pdf'
  if (shape === 'text') {
    for (let i = 0; i < 4; i++) {
      const ly = gy + g * (0.12 + i * 0.25)
      ctx.moveTo(gx, ly)
      ctx.lineTo(gx + g * (i === 3 ? 0.6 : 1), ly)
    }
    ctx.stroke()
  } else if (shape === 'slides') {
    ctx.roundRect(gx, gy + g * 0.1, g, g * 0.62, g / 10)
    ctx.moveTo(gx + g / 2, gy + g * 0.72)
    ctx.lineTo(gx + g / 2, gy + g * 0.92)
    ctx.moveTo(gx + g * 0.3, gy + g * 0.92)
    ctx.lineTo(gx + g * 0.7, gy + g * 0.92)
    ctx.stroke()
  } else if (shape === 'sheet') {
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

/**
 * Draw a file card in its own box (0, 0, width, height); the caller has set the element's transform. A card with a
 * page image and room for it shows page 1 above the row, fitted inside a white page area.
 */
export function drawFileCard(ctx: CanvasRenderingContext2D, el: FileElement, dark: boolean) {
  const w = el.width
  const full = el.height
  ctx.save()
  ctx.setLineDash([])
  ctx.fillStyle = PANEL
  ctx.strokeStyle = LINE
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(0, 0, w, full, Math.min(20, w / 4, full / 4))
  ctx.fill()
  ctx.stroke()
  ctx.beginPath()
  ctx.rect(0, 0, w, full)
  ctx.clip()
  const area = { w: w - 2 * INSET, h: full - FILE_CARD.height - INSET }
  let top = 0
  watchPreview(el)
  const waiting = converting(el.fileId)
  if ((el.rendered || waiting) && area.w >= 24 && area.h >= 24) {
    top = full - FILE_CARD.height
    ctx.fillStyle = SURFACE
    ctx.beginPath()
    ctx.roundRect(INSET, INSET, area.w, area.h, 12)
    ctx.fill()
    const page = cardPage(el)
    const img = el.rendered ? fileThumb(el.fileId, dark, page) : null
    if (img) {
      const iw = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width, ih = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height
      const s = Math.min(area.w / iw, area.h / ih)
      const dw = iw * s, dh = ih * s
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(INSET, INSET, area.w, area.h, 12)
      ctx.clip()
      ctx.drawImage(img, INSET + (area.w - dw) / 2, INSET + (area.h - dh) / 2, dw, dh)
      ctx.restore()
    }
    ctx.strokeStyle = LINE
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.roundRect(INSET, INSET, area.w, area.h, 12)
    ctx.stroke()
    if (waiting && !el.rendered) {
      ctx.font = '400 ' + fontString({ fontSize: 13, fontFamily: 'normal' })
      ctx.fillStyle = MUTED
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(fitText(ctx, 'Converting…', area.w - 16), INSET + area.w / 2, INSET + area.h / 2)
    } else if ((waiting || page > 1) && area.w >= 80 && area.h >= 48) {
      const label = waiting ? 'Converting…' : page + ' / ' + (el.pages ?? el.rendered)
      ctx.font = '500 ' + fontString({ fontSize: 11, fontFamily: 'normal' })
      const pw = ctx.measureText(label).width + 12, ph = 18
      const px = INSET + area.w - pw - 6, py = INSET + area.h - ph - 6
      ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.62)' : 'rgba(0, 0, 0, 0.62)'
      ctx.beginPath()
      ctx.roundRect(px, py, pw, ph, ph / 2)
      ctx.fill()
      ctx.fillStyle = dark ? INK : SURFACE
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, px + pw / 2, py + ph / 2 + 0.5)
    }
  }
  ctx.translate(0, top)
  const h = full - top
  const pad = 12
  const s = Math.max(0, Math.min(40, h - 2 * pad, w - 2 * pad))
  if (s >= 12) icon(ctx, el.kind, pad, (h - s) / 2, s)
  const left = s >= 12 ? pad * 2 + s : pad
  const room = w - left - pad
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const two = h >= 44
  ctx.font = '500 ' + fontString({ fontSize: 14, fontFamily: 'normal' })
  ctx.fillStyle = INK
  ctx.fillText(fitText(ctx, el.name || 'Untitled', room), left, two ? h / 2 - 9 : h / 2)
  if (two) {
    ctx.font = '400 ' + fontString({ fontSize: 12, fontFamily: 'normal' })
    ctx.fillStyle = MUTED
    ctx.fillText(fitText(ctx, fileCaption(el), room), left, h / 2 + 10)
  }
  ctx.restore()
}

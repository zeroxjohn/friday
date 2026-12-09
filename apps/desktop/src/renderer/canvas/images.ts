// Image elements on the canvas: a cache of decoded images by file id, and how an image element is drawn. The bytes come
// from the file store at friday-file://<id>/display (main/files/ipc.ts): the render copy, or an SVG's own file.
import { RENDER_EDGE } from '../../shared/images'
import type { ImageElement } from './types'

type Entry = { state: 'loading' | 'ready' | 'error'; img?: HTMLImageElement; dark?: HTMLCanvasElement }

const cache = new Map<string, Entry>()
const listeners = new Set<() => void>()

/** Called when an image finishes loading (or fails), so the canvas and the minimap draw again. */
export function onImagesChanged(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
let loaded = 0
/** Goes up each time an image loads or fails: the minimap rebuilds its cache when it changes. */
export const imagesVersion = () => loaded
const changed = () => { loaded++; listeners.forEach((f) => f()) }

/** Pages other than 1 kept decoded for file cards, the least recently drawn dropped first, so paging a long PDF stays flat. */
const PAGE_CACHE = 8
/** The pages the draw in progress has asked for (a draw is synchronous): never dropped under it, or 9 cards on later pages would reload each other for ever. */
const drawing = new Set<string>()

/** A file whose pages were made again (filePreviews.ts): its urls carry the new version, so no stale page is reused. */
const versions = new Map<string, string>()

type View = 'display' | 'original' | `p${number}`
let source = (id: string, which: View) => `friday-file://${id}/${which}`
/** Where file bytes come from. The snapshot link viewer (src/viewer) reads them from friday-api, not friday's file store. */
export function setFileSource(fn: (id: string, which: View) => string) { source = fn }

export const fileUrl = (id: string, which: View = 'display') => source(id, which) + (versions.has(id) ? '?v=' + versions.get(id) : '')

/** The decoded image for a file (or one page of a document), loading it the first time it is asked for. */
export function imageEntry(fileId: string, which: 'display' | `p${number}` = 'display'): Entry {
  const key = which === 'display' ? fileId : fileId + '/' + which
  let e = cache.get(key)
  if (which !== 'display') {
    if (!drawing.size) queueMicrotask(() => drawing.clear())
    drawing.add(key)
    if (e) { cache.delete(key); cache.set(key, e) }
  }
  if (e) return e
  e = { state: 'loading' }
  cache.set(key, e)
  if (which !== 'display') {
    const pages = [...cache.keys()].filter((k) => k.includes('/'))
    for (const k of pages.filter((k) => !drawing.has(k)).slice(0, Math.max(0, pages.length - PAGE_CACHE))) cache.delete(k)
  }
  const entry = e
  const img = new Image()
  img.decoding = 'async'
  img.crossOrigin = 'anonymous'
  img.src = fileUrl(fileId, which)
  img.decode().then(() => { entry.state = 'ready'; entry.img = img; changed() }, () => { entry.state = 'error'; changed() })
  return e
}

/** An image the importer already decoded: the canvas draws it at once, with no second load. */
export function seedImage(fileId: string, img: HTMLImageElement) {
  const e = cache.get(fileId)
  if (e?.state === 'ready') return
  cache.set(fileId, { state: 'ready', img })
  changed()
}

/**
 * A file another device sent is in the store now (sync.onFile): forget a load of it that failed, or that may fail
 * because it started before the file landed, and draw again, so the next draw loads it. An image and a document's
 * page 1 (fileThumb) share this cache.
 */
export function retryImage(fileId: string) {
  for (const [key, e] of cache) if ((key === fileId || key.startsWith(fileId + '/')) && e.state !== 'ready') cache.delete(key)
  changed()
}

/** A document's pages were made again (LibreOffice's PDF replaced Quick Look's page 1): load them anew, under version. */
export function forgetPages(fileId: string, version: string) {
  versions.set(fileId, version)
  for (const key of [...cache.keys()]) if (key === fileId || key.startsWith(fileId + '/')) cache.delete(key)
  changed()
}

export const imageReady = (fileId: string | null) => !!fileId && cache.get(fileId)?.state === 'ready'

/**
 * A document's page for its file card (page 1 is its display, docs/files.md), inverted first in dark mode as an image
 * is. Pages other than 1 are cached apart, so turning pages keeps one more decoded image per page seen.
 */
export function fileThumb(fileId: string, dark: boolean, page = 1): CanvasImageSource | null {
  const e = imageEntry(fileId, page > 1 ? `p${page}` : 'display')
  if (e.state !== 'ready') return null
  return dark ? darkCopy(e) : e.img!
}

/**
 * Dark mode inverts the whole canvas with a CSS filter (app.css), the way Excalidraw does. The filter cannot return a
 * photo's colours, however it is pre-inverted (a pure red or blue is out of its range, mid-tones come out lighter), so
 * an image on the board is drawn on a canvas with no filter instead (layers.ts). This copy, drawn inverted first
 * (Excalidraw's IMAGE_INVERT_FILTER), is for what cannot leave the filtered canvas and only has to come near: a
 * document's page on its file card, and the minimap's blocks. It is made once per image, not on every frame.
 */
function darkCopy(e: Entry): HTMLCanvasElement | null {
  if (e.dark) return e.dark
  const img = e.img
  if (!img) return null
  const w0 = img.naturalWidth || 300, h0 = img.naturalHeight || 150
  const s = Math.min(1, RENDER_EDGE / Math.max(w0, h0))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w0 * s))
  c.height = Math.max(1, Math.round(h0 * s))
  const g = c.getContext('2d')!
  g.filter = 'invert(100%) hue-rotate(180deg)'
  g.drawImage(img, 0, 0, c.width, c.height)
  e.dark = c
  return c
}

/** The thing to draw for an image element right now, or null while it loads or when it cannot be shown. */
export function drawable(el: ImageElement, dark: boolean): CanvasImageSource | null {
  if (!el.fileId || el.status === 'error') return null
  const e = imageEntry(el.fileId)
  if (e.state !== 'ready') return null
  return dark ? darkCopy(e) : e.img!
}

// light-mode token values (tokens.css): the canvas stores light colours and dark mode inverts them
const SUNKEN = '#EFEDEB'
const MUTED = '#6B6B68'
const DANGER = '#D3040E'

/** Draw an image element in its own box (0, 0, width, height); the caller has set the element's transform. */
export function drawImageElement(ctx: CanvasRenderingContext2D, el: ImageElement, dark: boolean) {
  const w = el.width, h = el.height
  const src = drawable(el, dark)
  if (src) {
    const [sx, sy] = el.scale ?? [1, 1]
    if (sx !== 1 || sy !== 1) {
      ctx.save()
      ctx.translate(sx < 0 ? w : 0, sy < 0 ? h : 0)
      ctx.scale(sx < 0 ? -1 : 1, sy < 0 ? -1 : 1)
      ctx.drawImage(src, 0, 0, w, h)
      ctx.restore()
    } else ctx.drawImage(src, 0, 0, w, h)
    return
  }
  const failed = el.status === 'error' || (!!el.fileId && cache.get(el.fileId)?.state === 'error') || (!el.fileId && el.status !== 'pending')
  placeholder(ctx, w, h, failed)
}

/** A sunken box with a picture glyph while the image loads; the glyph is crossed out when it cannot be shown. */
function placeholder(ctx: CanvasRenderingContext2D, w: number, h: number, failed: boolean) {
  ctx.fillStyle = SUNKEN
  ctx.fillRect(0, 0, w, h)
  const g = Math.max(8, Math.min(48, Math.min(w, h) * 0.3))
  if (g > Math.min(w, h)) return
  const x = (w - g) / 2, y = (h - g * 0.8) / 2, gh = g * 0.8
  ctx.strokeStyle = failed ? DANGER : MUTED
  ctx.lineWidth = Math.max(1, g / 16)
  ctx.setLineDash([])
  ctx.beginPath()
  ctx.roundRect(x, y, g, gh, g / 8)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(x + g * 0.12, y + gh * 0.82)
  ctx.lineTo(x + g * 0.4, y + gh * 0.45)
  ctx.lineTo(x + g * 0.6, y + gh * 0.68)
  ctx.lineTo(x + g * 0.72, y + gh * 0.55)
  ctx.lineTo(x + g * 0.9, y + gh * 0.82)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(x + g * 0.7, y + gh * 0.3, g * 0.08, 0, Math.PI * 2)
  ctx.stroke()
  if (failed) {
    ctx.beginPath()
    ctx.moveTo(x, y + gh)
    ctx.lineTo(x + g, y)
    ctx.stroke()
  }
}

// Reading an image file into the board (docs/images.md): tell the type from the bytes, refuse what cannot be shown with
// a sentence a person can act on, decode it once, make the render copy, and hand the bytes to the file store.
import type { DocPreview, FileMeta, FridayDesktop } from '../../bridge/types'
import { fileUrl, seedImage } from './images'
import { convertingCardSize, fileCardSize } from './fileCard'
import type { Element, EmbeddedFile, ImageElement } from './types'
import { AGENT_KINDS, fitImage, headerSize, IMAGE_MIME, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, NEEDS_CONVERT, RENDER_EDGE, sanitizeSvg, shortName, sniffImage, svgSize } from '../../shared/images'
import { converts, sniffDoc, type DocKind } from '../../shared/docs'

/** A file to read in: a dropped, pasted or picked File, or bytes the main process read for the native picker. */
export interface ImageSource {
  name: string
  size: number
  read(): Promise<Uint8Array>
}

export const fromFile = (f: File): ImageSource => ({ name: f.name || 'Pasted image', size: f.size, read: async () => new Uint8Array(await f.arrayBuffer()) })

export interface ReadImage {
  meta: FileMeta
  /** The decoded picture, for the canvas to draw at once; null when the canvas should load the render copy instead. */
  img: HTMLImageElement | null
  width: number
  height: number
  name: string
}

/** An import that failed, with the sentence for the toast. */
export class ImageError extends Error {}

const TYPES = 'PNG, JPEG, GIF, WebP, AVIF, SVG, HEIC, BMP, ICO or TIFF'

export async function readImage(src: ImageSource, files: FridayDesktop['files']): Promise<ReadImage> {
  const who = `“${shortName(src.name)}”`
  if (!src.size) throw new ImageError(`${who} is empty.`)
  if (src.size > MAX_IMAGE_BYTES) throw new ImageError(`${who} is larger than 200 MB.`)
  const bytes = await src.read()
  if (!bytes.length) throw new ImageError(`${who} is empty.`)
  const kind = sniffImage(bytes)
  if (!kind) throw new ImageError(`${who} is not an image friday can show. Use ${TYPES}.`)
  const head = headerSize(bytes)
  // a header that names a side over 100,000 px is damaged, not huge
  if (head && Math.max(head.width, head.height) > 100_000) throw new ImageError(`${who} could not be read. The file may be damaged.`)
  if (head && head.width * head.height > MAX_IMAGE_PIXELS) throw new ImageError(`${who} is too large to show (${head.width} × ${head.height} px, over 100 megapixels).`)

  let decodable = bytes, mime = IMAGE_MIME[kind], svgText = ''
  if (kind === 'svg') {
    try { svgText = sanitizeSvg(new TextDecoder().decode(bytes)) } catch (err) { throw new ImageError(`${who}: ${(err as Error).message}`) }
    decodable = new TextEncoder().encode(svgText)
  }
  if (NEEDS_CONVERT.has(kind)) {
    try { decodable = await files.convert(bytes) } catch { throw new ImageError(`${who} could not be converted. The file may be damaged.`) }
    mime = 'image/png'
  }

  const url = URL.createObjectURL(new Blob([decodable as BlobPart], { type: mime }))
  const img = new Image()
  img.src = url
  try {
    await img.decode()
  } catch {
    URL.revokeObjectURL(url)
    throw new ImageError(`${who} could not be read. The file may be damaged.`)
  }
  let width = img.naturalWidth, height = img.naturalHeight
  if (kind === 'svg' && (!width || !height)) ({ width, height } = svgSize(svgText) ?? { width: 300, height: 150 })
  if (!width || !height) { URL.revokeObjectURL(url); throw new ImageError(`${who} has no size friday can show.`) }
  if (width * height > MAX_IMAGE_PIXELS) { URL.revokeObjectURL(url); throw new ImageError(`${who} is too large to show (over 100 megapixels).`) }

  // the render copy: for a large image, and for a type a model cannot take (an SVG is drawn at the full edge, so it reads)
  let render: Uint8Array | undefined
  const due = Math.max(width, height) > RENDER_EDGE || !AGENT_KINDS.has(kind)
  if (due) {
    const s = kind === 'svg' ? RENDER_EDGE / Math.max(width, height) : Math.min(1, RENDER_EDGE / Math.max(width, height))
    const c = new OffscreenCanvas(Math.max(1, Math.round(width * s)), Math.max(1, Math.round(height * s)))
    const g = c.getContext('2d')!
    g.imageSmoothingQuality = 'high'
    g.drawImage(img, 0, 0, c.width, c.height)
    render = new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality: 0.9 })).arrayBuffer())
  }
  let meta: FileMeta
  try {
    meta = await files.put({ bytes, name: src.name, width, height, render })
  } catch (err) {
    URL.revokeObjectURL(url)
    const msg = String((err as Error).message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    throw new ImageError(`${who} ${msg}.`)
  }
  // the canvas keeps the decoded picture when it is the one it would load anyway: no render copy, or an SVG
  const keep = !due || kind === 'svg'
  if (!keep) URL.revokeObjectURL(url)
  return { meta, img: keep ? img : null, width, height, name: src.name }
}

/**
 * How long a new file card waits for its page 1 before it lands without it. Quick Look takes about 0.3 s. With
 * LibreOffice a card lands sooner and says "Converting…" until its pages come (filePreviews.ts).
 */
const PREVIEW_WAIT_MS = 8000
const CONVERT_WAIT_MS = 1200

/** A document read in (docs/files.md): what the store kept, for a file card. */
export interface ReadDoc {
  doc: true
  meta: FileMeta & { kind: DocKind }
  name: string
  /** Its page images, null when none could be made yet. */
  preview: DocPreview | null
  /** LibreOffice is making its PDF: the card lands now and says "Converting…". */
  converting: boolean
}

/**
 * Read any dropped, pasted or picked file: a Word, PowerPoint, Excel, OpenDocument, RTF or PDF file becomes a document, an image goes on to
 * readImage, and anything else is refused with a sentence that says what friday takes.
 */
export async function readAnyFile(src: ImageSource, files: FridayDesktop['files']): Promise<ReadImage | ReadDoc> {
  const who = `“${shortName(src.name)}”`
  if (!src.size) throw new ImageError(`${who} is empty.`)
  if (src.size > MAX_IMAGE_BYTES) throw new ImageError(`${who} is larger than 200 MB.`)
  const bytes = await src.read()
  const doc = sniffDoc(bytes)
  if (!doc) {
    if (bytes.length && !sniffImage(bytes)) throw new ImageError(`${who} is not a file friday can put on the board. Use an image, or a Word, PowerPoint, Excel, OpenDocument, RTF or PDF file.`)
    return readImage({ name: src.name, size: src.size, read: async () => bytes }, files)
  }
  try {
    const meta = (await files.putDoc({ bytes, name: src.name })) as ReadDoc['meta']
    const convert = converts(meta.kind) && (await files.converter().catch(() => false))
    // a preview that takes longer than the wait is skipped for the card: it comes later (filePreviews.ts)
    const wait = convert ? CONVERT_WAIT_MS : PREVIEW_WAIT_MS
    const preview = await Promise.race([files.preview(meta.id).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), wait))])
    return { doc: true, meta, name: src.name, preview: preview?.rendered ? preview : null, converting: convert && !preview }
  } catch (err) {
    const msg = String((err as Error).message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    throw new ImageError(`${who} ${msg}.`)
  }
}

/**
 * What a file read in puts in the element that shows it: a file card for a document (page 1 at the card's width), an
 * image element for an image (fitted to 640 units). Every import uses it: a drop, a paste, Insert and the agent's
 * board_add_files.
 */
export function importedCard(r: ReadImage | ReadDoc) {
  if ('doc' in r) {
    const s = !r.preview && r.converting ? convertingCardSize(r.meta.kind) : fileCardSize(r.preview)
    return {
      type: 'file' as const, width: s.w, height: s.h, fileId: r.meta.id, kind: r.meta.kind, name: r.name, mimeType: r.meta.mimeType, sizeBytes: r.meta.size,
      pages: r.preview?.pages ?? null, rendered: r.preview?.rendered ?? 0, ...(r.preview?.via ? { via: r.preview.via } : {}),
    }
  }
  const f = fitImage(r.width, r.height)
  return { type: 'image' as const, width: f.width, height: f.height, fileId: r.meta.id, status: 'saved' as const, mimeType: r.meta.mimeType, sizeBytes: r.meta.size }
}

/** The image files these elements use, as data: URLs of the stored originals, for a .friday export. */
export async function embedFiles(elements: readonly Element[]): Promise<Record<string, EmbeddedFile>> {
  const ids = [...new Set(elements.flatMap((e) => (e.type === 'image' && e.fileId ? [e.fileId] : [])))]
  const out: Record<string, EmbeddedFile> = {}
  await Promise.all(ids.map(async (id) => {
    try {
      const res = await fetch(fileUrl(id, 'original'))
      if (!res.ok) return
      const blob = await res.blob()
      const dataURL = await new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = fail; r.readAsDataURL(blob) })
      out[id] = { id, mimeType: blob.type, dataURL }
    } catch { /* a missing file is left out; its element shows the placeholder */ }
  }))
  return out
}

/**
 * Put the files a board file carries into the store, and point its image elements at the stored ids. An image whose
 * file is missing or cannot be read stays, marked error, so the board shows where it was.
 */
export async function restoreFiles(elements: Element[], files: Record<string, EmbeddedFile> | undefined, api: FridayDesktop['files']): Promise<{ elements: Element[]; failed: number }> {
  const ids = new Map<string, FileMeta | null>()
  for (const [id, f] of Object.entries(files ?? {})) {
    if (!elements.some((e) => e.type === 'image' && e.fileId === id)) continue
    try {
      const bytes = Uint8Array.from(atob(f.dataURL.slice(f.dataURL.indexOf(',') + 1)), (c) => c.charCodeAt(0))
      const r = await readImage({ name: 'image', size: bytes.length, read: async () => bytes }, api)
      if (r.img) seedImage(r.meta.id, r.img)
      ids.set(id, r.meta)
    } catch {
      ids.set(id, null)
    }
  }
  let failed = 0
  const out = elements.map((e) => {
    if (e.type !== 'image') return e
    const meta = e.fileId ? ids.get(e.fileId) : undefined
    if (meta === undefined && e.fileId && /^[0-9a-f]{64}$/.test(e.fileId)) return e
    if (!meta) { failed++; return { ...e, status: 'error' } as ImageElement }
    return { ...e, fileId: meta.id, status: 'saved', mimeType: meta.mimeType, sizeBytes: meta.size } as ImageElement
  })
  return { elements: out, failed }
}

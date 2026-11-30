// Image files for boards (docs/images.md), on t3code's attachment convention (apps/server/src/attachmentStore.ts):
// plain files in one folder in the app's data folder, named <id><ext>, every path checked to stay inside the folder, and
// the metadata (name, mimeType, sizeBytes) on the record that uses the file, here the board's image element.
//
//   userData/attachments/<sha256>.<ext>         the bytes as imported (an SVG is sanitized first)
//   userData/attachments/<sha256>-render.webp   a copy at most RENDER_EDGE px long, when the original is larger or is a
//                                               type an agent cannot take; the canvas and the agents use it
//
// Where friday differs from t3: the id is the sha256 of the bytes, not <thread>-<uuid>, so a repeat is stored once and
// a copy to another board needs no copy of the file; and the original is kept beside the render copy (t3 keeps only
// the compressed upload). Unused files are not deleted yet; that sweep is a later step.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve, sep } from 'node:path'
import { AGENT_KINDS, IMAGE_EXT, IMAGE_MIME, isFileId, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, NEEDS_CONVERT, sanitizeSvg, sniffImage, type ImageKind } from '../../shared/images'
import { converts, DOC_EXT, DOC_LABEL, DOC_MIME, MAX_DOC_BYTES, sniffDoc, type DocKind } from '../../shared/docs'
import { extractText, TEXT_KINDS } from './extract'
import { convertToPdf, findSoffice, renderPages, renderPdfPages } from './preview'
import type { DocPreview, DocPut, FileMeta, FilePut } from '../../bridge/types'

const EXT: Record<ImageKind | DocKind, string> = { ...IMAGE_EXT, ...DOC_EXT }
const MIME: Record<ImageKind | DocKind, string> = { ...IMAGE_MIME, ...DOC_MIME }
const KINDS = Object.keys(EXT) as (ImageKind | DocKind)[]
/** A write that never finished (t3 PARTIAL_UPLOAD_MAX_AGE_MS): its .part file goes at the next launch. */
const PARTIAL_MAX_AGE_MS = 60 * 60 * 1000

/** The board_image tool: an image's picture for a model, as an MCP image block. It needs no board and changes nothing. */
export async function boardImageTool(files: FileStore, args: Record<string, unknown>) {
  const f = await files.read(String(args.fileId ?? ''), 'agent')
  if (!f) return { text: 'friday: no image with that fileId, or its type has no picture a model can read.', isError: true }
  return { text: `The image (${f.mime}).`, isError: false, images: [{ data: Buffer.from(f.bytes).toString('base64'), mimeType: f.mime }] }
}

/** Page images kept per document, and their long edge in px: enough for a page strip and for a model to read a page. */
export const PREVIEW_PAGES = 24
export const PREVIEW_EDGE = 1024
/** Pages of a PDF past PREVIEW_PAGES rendered together when the reader first asks for one of them. */
const LATER_PAGES = 8
/** The most page images board_file returns in one call. */
const AGENT_PAGES = 3

/** The pixel size in a PNG's header. */
const pngSize = (b: Uint8Array) => (b.length >= 24 ? { width: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, height: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 } : null)

/** What board_file returns at once when no limit is given, in characters, and the most it returns. */
export const FILE_TEXT_PAGE = 20_000
const FILE_TEXT_MAX = 50_000
const isDoc = (kind: string): kind is DocKind => kind in DOC_EXT
/** What can be read of a stored file; p<N> is a document's page image. */
export type FileView = 'original' | 'render' | 'display' | 'agent' | `p${number}`

/**
 * The board_file tool: a document's text for a model, a page of characters at a time, cut at a line end. The header
 * says where the page is and the offset of the next one, so a long file reads in turns.
 */
export async function boardFileTool(files: FileStore, args: Record<string, unknown>) {
  const id = String(args.fileId ?? '')
  const meta = files.get(id)
  if (!meta || !isDoc(meta.kind)) return { text: 'friday: no file with that fileId. board_read lists file elements with file.fileId.', isError: true }
  const label = DOC_LABEL[meta.kind]
  if (Array.isArray(args.pages) && args.pages.length) {
    const want = [...new Set(args.pages.filter((n): n is number => Number.isInteger(n) && n >= 1))].slice(0, AGENT_PAGES)
    const p = await files.docPreview(id)
    const images: { data: string; mimeType: string }[] = []
    const shown: number[] = []
    for (const n of want) {
      const f = await files.read(id, `p${n}`)
      if (!f) continue
      images.push({ data: Buffer.from(f.bytes).toString('base64'), mimeType: f.mime })
      shown.push(n)
    }
    const of = p.pages ? ` of ${p.pages}` : ''
    const missing = want.filter((n) => !shown.includes(n))
    const note = missing.length ? ` No image for page ${missing.join(', ')}: friday has ${p.rendered ? 'pages 1–' + p.rendered : 'no pages'} of this file${p.via === 'quicklook' ? ' (Quick Look shows page 1 only; LibreOffice renders the rest when it is installed)' : ''}.` : ''
    if (!images.length) return { text: `This ${label} has no page images.${note}`, isError: false }
    return { text: `${label}, page ${shown.join(', ')}${of}, as images at most ${PREVIEW_EDGE} px long.${note}`, isError: false, images }
  }
  const text = await files.docText(id)
  if (!text) return { text: `This ${label} has no text friday could read (it may be scanned pages or images only).`, isError: false }
  const int = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : d)
  const offset = Math.min(Math.max(0, int(args.offset, 0)), text.length)
  const limit = Math.min(Math.max(1000, int(args.limit, FILE_TEXT_PAGE)), FILE_TEXT_MAX)
  let end = Math.min(text.length, offset + limit)
  if (end < text.length) {
    const nl = text.lastIndexOf('\n', end)
    if (nl > offset + limit / 2) end = nl + 1
  }
  const more = end < text.length ? ` More: call board_file with offset ${end}.` : ' This is the end.'
  return { text: `${label}, characters ${offset}–${end} of ${text.length}.${more}\n\n` + text.slice(offset, end), isError: false }
}

export class FileStore {
  constructor(readonly root: string) {}

  private texts = new Map<string, Promise<string | null>>()
  private previews = new Map<string, Promise<DocPreview>>()
  private later = new Map<string, Promise<unknown>>()
  private converting = new Map<string, Promise<string | null>>()
  /** Ids whose docPreview has settled: sync sends a document's pages only then, and never waits for a conversion. */
  private settled = new Set<string>()
  /** Set by main: a document's pages are made (or made again), for sync to send them. */
  onPreview: ((id: string, preview: DocPreview) => void) | null = null
  /** What get() found per id. A stored file is named by its hash and never changes; only a write here can change what is found. */
  private found = new Map<string, FileMeta>()

  /** A path inside root, or null (t3 attachmentPaths.ts resolveAttachmentRelativePath). */
  private inside(name: string) {
    const base = resolve(this.root)
    const p = resolve(base, name)
    return p.startsWith(base + sep) ? p : null
  }

  /** The stored file with this id: its type is the extension found on disk (t3 resolveAttachmentPathById). */
  get(id: string): FileMeta | null {
    if (!isFileId(id)) return null
    const known = this.found.get(id)
    if (known) return known
    for (const kind of KINDS) {
      const p = this.inside(id + '.' + EXT[kind])
      if (!p || !existsSync(p)) continue
      const meta = { id, kind, mimeType: MIME[kind], size: statSync(p).size, render: existsSync(this.inside(id + '-render.webp')!) }
      this.found.set(id, meta)
      return meta
    }
    // a miss is not kept: the file may arrive later
    return null
  }

  /**
   * Keep an image. The page has already decoded it (so it is not corrupt) and gives its pixel size, and a render copy
   * when one is due. The type is read from the bytes, never from the name. A repeat returns the file stored before.
   */
  async put(p: FilePut): Promise<FileMeta> {
    let bytes = p.bytes
    if (!bytes.length) throw new Error('is empty')
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('is larger than 200 MB')
    const kind = sniffImage(bytes)
    if (!kind) throw new Error('is not an image friday can show')
    if (!(p.width > 0 && p.height > 0 && p.width * p.height <= MAX_IMAGE_PIXELS)) throw new Error('is too large to show (over 100 megapixels)')
    if (kind === 'svg') bytes = new TextEncoder().encode(sanitizeSvg(new TextDecoder().decode(bytes)))
    if (p.render && sniffImage(p.render) !== 'webp' && sniffImage(p.render) !== 'png') throw new Error('has a render copy that is not WebP or PNG')
    const id = createHash('sha256').update(bytes).digest('hex')
    const known = this.get(id)
    if (known && (known.render || !p.render)) return known
    await mkdir(this.root, { recursive: true })
    const write = async (name: string, data: Uint8Array) => {
      const tmp = this.inside(name + '.' + process.pid + '.part')!
      await writeFile(tmp, data)
      await rename(tmp, this.inside(name)!)
      this.found.delete(id)
    }
    if (!known) await write(id + '.' + IMAGE_EXT[kind], bytes)
    if (p.render) await write(id + '-render.webp', p.render)
    return this.get(id)!
  }

  /**
   * Keep a document (docs/files.md): a Word, PowerPoint or Excel file, or a PDF, told from the bytes. An old binary
   * Office file and anything else is refused with a sentence that says what to do. A repeat returns the file stored before.
   */
  async putDoc(p: DocPut): Promise<FileMeta> {
    const bytes = p.bytes
    if (!bytes.length) throw new Error('is empty')
    if (bytes.length > MAX_DOC_BYTES) throw new Error('is larger than 200 MB')
    const kind = sniffDoc(bytes)
    if (!kind) throw new Error('is not a file friday can put on the board. Use an image, or a Word, PowerPoint, Excel, OpenDocument, RTF or PDF file')
    const id = createHash('sha256').update(bytes).digest('hex')
    const known = this.get(id)
    if (known) return known
    await mkdir(this.root, { recursive: true })
    const name = id + '.' + DOC_EXT[kind]
    const tmp = this.inside(name + '.' + process.pid + '.part')!
    await writeFile(tmp, bytes)
    await rename(tmp, this.inside(name)!)
    this.found.delete(id)
    void this.docText(id)
    void this.docPreview(id)
    return this.get(id)!
  }

  /**
   * A document's page images (preview.ts), made once and kept beside it as <sha256>-p<N>.png, with what is known in
   * <sha256>-pages.json: the page count (null when unknown), how many pages have an image, and where they came from.
   * An Office document is converted to a PDF first when LibreOffice is here (convertedPdf), and its pages are that PDF's;
   * otherwise Quick Look gives page 1. A Quick Look list is made again once a PDF can be had: LibreOffice was installed,
   * or another Mac's PDF arrived by sync.
   */
  docPreview(id: string): Promise<DocPreview> {
    const known = this.previews.get(id)
    if (known) return known
    // a miss is not kept: sync may bring the file later (src/main/sync/files.ts)
    if (!this.get(id)) return Promise.resolve({ pages: null, rendered: 0, width: 0, height: 0 })
    const run = (async (): Promise<DocPreview> => {
      const none: DocPreview = { pages: null, rendered: 0, width: 0, height: 0 }
      const meta = this.get(id)
      if (!meta || !isDoc(meta.kind)) return none
      const cache = this.inside(id + '-pages.json')!
      const converted = this.inside(id + '-converted.pdf')!
      try {
        const cached = JSON.parse(await readFile(cache, 'utf8')) as DocPreview
        if (!converts(meta.kind) || cached.via === 'converted' || !(existsSync(converted) || findSoffice())) return cached
      } catch { /* not made yet */ }
      const pdf = converts(meta.kind) ? await this.convertedPdf(id) : null
      const r = await renderPages(pdf ? 'pdf' : meta.kind, pdf ?? this.inside(id + '.' + EXT[meta.kind])!, this.root, id, { maxPages: PREVIEW_PAGES, edge: PREVIEW_EDGE })
      const first = r.files.length ? pngSize(new Uint8Array(await readFile(r.files[0]).catch(() => Buffer.alloc(0)))) : null
      const via = meta.kind === 'pdf' ? 'pdf' : pdf && r.via === 'pdfkit' ? 'converted' : 'quicklook'
      const out: DocPreview = { pages: r.pages, rendered: first ? r.files.length : 0, width: first?.width ?? 0, height: first?.height ?? 0, via }
      const tmp = cache + '.' + process.pid + '.part'
      await writeFile(tmp, JSON.stringify(out))
      await rename(tmp, cache)
      return out
    })()
    this.previews.set(id, run)
    run.then((p) => { this.settled.add(id); this.onPreview?.(id, p) }, () => this.previews.delete(id))
    return run
  }

  /** True while a document's pages are being made: sync leaves it for a later pass instead of waiting. */
  previewPending(id: string) {
    return this.previews.has(id) && !this.settled.has(id)
  }

  /**
   * The PDF LibreOffice made of an Office document, <sha256>-converted.pdf beside it: the reader's pages and an agent's
   * text come from it, and it syncs, so the other Mac need not convert. It is keyed by the original's sha256, so new
   * bytes are a new file and a new PDF. Made once per id, in the background (preview.ts convertToPdf). Null: a PDF
   * original, no LibreOffice on this Mac, or one it could not convert.
   */
  convertedPdf(id: string): Promise<string | null> {
    const meta = this.get(id)
    if (!meta || !isDoc(meta.kind) || !converts(meta.kind)) return Promise.resolve(null)
    const out = this.inside(id + '-converted.pdf')!
    if (existsSync(out)) return Promise.resolve(out)
    const known = this.converting.get(id)
    if (known) return known
    const soffice = findSoffice()
    if (!soffice) return Promise.resolve(null)
    const run = convertToPdf(soffice, this.inside(id + '.' + EXT[meta.kind])!, out).then((ok) => (ok ? out : null), () => null)
    this.converting.set(id, run)
    void run.finally(() => this.converting.delete(id))
    return run
  }

  /**
   * A document's plain text for agents (extract.ts), read once and cached beside it as <sha256>-text.txt. putDoc starts
   * it when the file is added, so it is usually ready before an agent asks. Null: not a stored document.
   */
  docText(id: string): Promise<string | null> {
    const known = this.texts.get(id)
    if (known) return known
    if (!this.get(id)) return Promise.resolve(null)
    const run = (async () => {
      const meta = this.get(id)
      if (!meta || !isDoc(meta.kind)) return null
      const cache = this.inside(id + '-text.txt')!
      try { return await readFile(cache, 'utf8') } catch { /* not read yet */ }
      let text = ''
      // a kind friday cannot read itself is read from its PDF; with no PDF yet nothing is kept, so a later ask tries again
      const pdf = TEXT_KINDS.has(meta.kind) ? null : await this.convertedPdf(id)
      if (!TEXT_KINDS.has(meta.kind) && !pdf) { this.texts.delete(id); return '' }
      try { text = await extractText(pdf ? 'pdf' : meta.kind, new Uint8Array(await readFile(pdf ?? this.inside(id + '.' + EXT[meta.kind])!))) } catch { text = '' }
      const tmp = cache + '.' + process.pid + '.part'
      await writeFile(tmp, text)
      await rename(tmp, cache)
      return text
    })()
    this.texts.set(id, run)
    run.catch(() => this.texts.delete(id))
    return run
  }

  /**
   * A copy of a stored document under its own name, for the default app to open. The stored file is named by its
   * sha256, so it must never change: an edit in Word lands in the copy, and the board keeps the file it was given.
   */
  async openCopy(id: string, name: string): Promise<string | null> {
    const f = this.path(id, 'original')
    const meta = this.get(id)
    if (!f || !meta) return null
    const ext = '.' + EXT[meta.kind]
    let base = basename(name.replace(/[\\/:\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ')).trim()
    if (extname(base).toLowerCase() !== ext) base = (base || 'Document') + ext
    const dir = join(tmpdir(), 'friday-open', id.slice(0, 16))
    await mkdir(dir, { recursive: true })
    const out = join(dir, base)
    await copyFile(f.path, out)
    return out
  }

  /** HEIC/HEIF and TIFF to PNG with macOS sips: Chromium cannot decode them. The original is stored as it is. */
  async convert(bytes: Uint8Array): Promise<Uint8Array> {
    const kind = sniffImage(bytes)
    if (!kind || !NEEDS_CONVERT.has(kind)) throw new Error('needs no conversion')
    if (process.platform !== 'darwin') throw new Error('can only be converted on macOS')
    const tmp = await mkdtemp(join(tmpdir(), 'friday-convert-'))
    try {
      const src = join(tmp, 'in.' + IMAGE_EXT[kind]), out = join(tmp, 'out.png')
      await writeFile(src, bytes)
      await new Promise<void>((ok, fail) => execFile('/usr/bin/sips', ['-s', 'format', 'png', src, '--out', out], { timeout: 60_000 }, (err) => (err ? fail(new Error('could not be converted')) : ok())))
      return new Uint8Array(await readFile(out))
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }

  /**
   * The path of what is asked for. display: what the canvas draws (the render copy, but an SVG's own vector file).
   * agent: what a model gets (the render copy, else the original when a model takes its type). p<N>: a document's
   * page image; a document's display is its page 1.
   */
  path(id: string, which: FileView): { path: string; mime: string } | null {
    const f = this.get(id)
    if (!f) return null
    if (isDoc(f.kind) && (which === 'display' || /^p[1-9][0-9]*$/.test(which))) {
      const p = this.inside(id + '-' + (which === 'display' ? 'p1' : which) + '.png')!
      return existsSync(p) ? { path: p, mime: 'image/png' } : null
    }
    const original = { path: this.inside(id + '.' + EXT[f.kind])!, mime: f.mimeType }
    const render = f.render ? { path: this.inside(id + '-render.webp')!, mime: 'image/webp' } : null
    switch (which) {
      case 'original': return original
      case 'render': return render
      case 'display': return f.kind === 'svg' || !render ? original : render
      case 'agent': return render ?? (AGENT_KINDS.has(f.kind as ImageKind) ? original : null)
      default: return null
    }
  }

  async read(id: string, which: FileView): Promise<{ bytes: Uint8Array; mime: string } | null> {
    const p = this.path(id, which) ?? (await this.laterPage(id, which))
    if (!p) return null
    try {
      return { bytes: new Uint8Array(await readFile(p.path)), mime: p.mime }
    } catch {
      return null
    }
  }

  /**
   * A PDF page past the ones made at import (the reader shows every page): its batch of LATER_PAGES is rendered once, on
   * first ask, and kept beside the others. These pages are not in <sha256>-pages.json and do not sync; any device that
   * has the PDF makes them the same way.
   */
  private async laterPage(id: string, which: FileView) {
    const n = Number(/^p([1-9][0-9]*)$/.exec(which)?.[1])
    const meta = this.get(id)
    if (!n || !meta || !isDoc(meta.kind)) return null
    const src = meta.kind === 'pdf' ? this.inside(id + '.pdf')! : this.inside(id + '-converted.pdf')!
    if (!existsSync(src)) return null
    const known = await this.docPreview(id)
    if (n <= known.rendered || !known.pages || n > known.pages) return null
    const first = Math.floor((n - 1) / LATER_PAGES) * LATER_PAGES + 1
    const key = id + ':' + first
    let run = this.later.get(key)
    if (!run) {
      run = renderPdfPages(src, this.root, id, first, LATER_PAGES, PREVIEW_EDGE)
      this.later.set(key, run)
      void run.finally(() => this.later.delete(key))
    }
    await run.catch(() => {})
    return this.path(id, which)
  }

  /** At launch: delete .part files older than an hour, writes a crash cut short (t3 sweepStalePendingAttachments). */
  sweepPartial(now = Date.now()): number {
    let n = 0
    let names: string[] = []
    try { names = readdirSync(this.root) } catch { return 0 }
    for (const name of names) {
      if (!name.endsWith('.part')) continue
      const p = this.inside(name)
      try {
        if (p && now - statSync(p).mtimeMs > PARTIAL_MAX_AGE_MS) { unlinkSync(p); n++ }
      } catch { /* gone already */ }
    }
    return n
  }
}

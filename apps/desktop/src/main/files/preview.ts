// Page images of a stored document (docs/files.md), for a card thumbnail, a page strip, and an agent.
//
// Three ways to get pixels, from the one every Mac has to the one that needs an install:
//
//   quicklook    qlmanage -t, the renderer Finder uses. Always on macOS, 0.3 s, but only page 1, for every kind.
//   pdfkit       PDFKit through JXA (osascript -l JavaScript). Every page of a PDF, and the page count.
//   libreoffice  soffice --headless converts docx/pptx/xlsx to a PDF, and the pdfkit path then renders it. Used only when
//                LibreOffice is installed; friday does not ship it.
//
// Without LibreOffice a docx or xlsx gives page 1 and no page count. A pptx gives page 1 too, but its count is known:
// qlmanage -p writes Preview.html with one <div class="slide"> per slide, so counting those costs nothing. The HTML has
// no per-slide image, and turning it into pages needs a browser, so it is not done here.
//
// Everything runs through execFile with a timeout and a temp folder; no shell string, and nothing touches the user's
// LibreOffice profile. Other platforms return an empty result.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { DocKind } from '../../shared/docs'

export type { DocKind }
export interface PreviewResult {
  pages: number | null
  files: string[]
  via: 'quicklook' | 'pdfkit' | 'libreoffice'
}

const TIMEOUT_MS = 30_000
const SOFFICE = '/Applications/LibreOffice.app/Contents/MacOS/soffice'

/**
 * JXA: argv is pdf, outDir, prefix, end, edge, start. Writes <prefix>-p<N>.png for the pages from start (0-based) up to
 * end, scaled to the edge, and prints the page count.
 */
const PDFKIT_JXA = String.raw`
ObjC.import('PDFKit')
ObjC.import('AppKit')
function run(argv) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]))
  if (!doc || doc.isNil()) return '-1'
  const total = Number(doc.pageCount)
  const count = Math.min(total, Number(argv[3]))
  const edge = Number(argv[4])
  for (let i = Number(argv[5] || 0); i < count; i++) {
    const page = doc.pageAtIndex(i)
    const box = page.boundsForBox($.kPDFDisplayBoxCropBox)
    const scale = edge / Math.max(box.size.width, box.size.height)
    const image = page.thumbnailOfSizeForBox($.NSMakeSize(Math.round(box.size.width * scale), Math.round(box.size.height * scale)), $.kPDFDisplayBoxCropBox)
    const rep = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation)
    rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary).writeToFileAtomically(argv[1] + '/' + argv[2] + '-p' + (i + 1) + '.png', true)
  }
  return String(total)
}
`

function run(cmd: string, args: string[], cwd?: string, timeout = TIMEOUT_MS) {
  return new Promise<string | null>((done) => {
    execFile(cmd, args, { timeout, cwd, maxBuffer: 1 << 24 }, (err, stdout) => done(err ? null : stdout))
  })
}

/**
 * qlmanage, one at a time and at most QL_TIMEOUT_MS each. Quick Look's Office thumbnailer can hang on a file (on macOS 27
 * a python-pptx deck with speaker notes never returns), and several at once made it hang on files it renders alone.
 */
const QL_TIMEOUT_MS = 15_000
let qlQueue: Promise<unknown> = Promise.resolve()
function ql(args: string[]) {
  const next = qlQueue.then(() => run('/usr/bin/qlmanage', args, undefined, QL_TIMEOUT_MS))
  qlQueue = next
  return next
}

async function renderPdf(pdf: string, outDir: string, prefix: string, maxPages: number, edge: number, start = 0): Promise<PreviewResult | null> {
  const out = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PDFKIT_JXA, '--', pdf, outDir, prefix, String(start + maxPages), String(edge), String(start)])
  const total = Number(out?.trim())
  if (!(total >= 0)) return null
  const files = Array.from({ length: Math.max(0, Math.min(total, start + maxPages) - start) }, (_, i) => join(outDir, prefix + '-p' + (start + i + 1) + '.png')).filter(existsSync)
  return { pages: total, files, via: 'pdfkit' }
}

async function quickLook(src: string, outDir: string, prefix: string, edge: number, tmp: string) {
  if (!(await ql(['-t', '-s', String(edge), '-o', tmp, src]))) return null
  const made = join(tmp, basename(src) + '.png')
  if (!existsSync(made)) return null
  const target = join(outDir, prefix + '-p1.png')
  await rename(made, target).catch(() => copyFile(made, target))
  return target
}

async function slideCount(src: string, tmp: string) {
  if (!(await ql(['-p', '-o', tmp, src]))) return null
  const html = await readFile(join(tmp, basename(src) + '.qlpreview', 'Preview.html'), 'utf8').catch(() => '')
  return html.match(/<div class="slide"/g)?.length ?? null
}

async function findSoffice() {
  if (existsSync(SOFFICE)) return SOFFICE
  for (const dir of (process.env.PATH ?? '').split(':')) if (dir && existsSync(join(dir, 'soffice'))) return join(dir, 'soffice')
  return null
}

/**
 * Pages of a PDF past the ones made at import, for the reader (FileStore.read): count pages from page first (1-based),
 * written as <prefix>-p<N>.png. An unsupported machine gives no files.
 */
export async function renderPdfPages(src: string, outDir: string, prefix: string, first: number, count: number, edge = 1024): Promise<string[]> {
  if (process.platform !== 'darwin' || !existsSync(src)) return []
  return (await renderPdf(src, outDir, prefix, count, edge, first - 1))?.files ?? []
}

/**
 * Render up to maxPages page images (PNG, long edge at most edge px) of the file at src into outDir, named
 * <prefix>-p<N>.png, page 1 first. An unsupported machine or a file that will not render gives { pages: null, files: [] }.
 */
export async function renderPages(kind: DocKind, src: string, outDir: string, prefix: string, opts: { maxPages?: number; edge?: number } = {}): Promise<PreviewResult> {
  const none: PreviewResult = { pages: null, files: [], via: 'quicklook' }
  if (process.platform !== 'darwin' || !existsSync(src)) return none
  const maxPages = Math.max(1, Math.floor(opts.maxPages ?? 24))
  const edge = Math.max(1, Math.floor(opts.edge ?? 1024))
  const tmp = await mkdtemp(join(tmpdir(), 'friday-preview-'))
  try {
    if (kind === 'pdf') return (await renderPdf(src, outDir, prefix, maxPages, edge)) ?? none
    const soffice = maxPages > 1 ? await findSoffice() : null
    if (soffice) {
      const ok = await run(soffice, ['-env:UserInstallation=' + pathToFileURL(join(tmp, 'profile')).href, '--headless', '--convert-to', 'pdf', '--outdir', tmp, src])
      const pdf = join(tmp, basename(src).replace(/\.[^.]+$/, '') + '.pdf')
      const r = ok && existsSync(pdf) ? await renderPdf(pdf, outDir, prefix, maxPages, edge) : null
      if (r) return { ...r, via: 'libreoffice' }
    }
    const first = await quickLook(src, outDir, prefix, edge, tmp)
    if (!first) return none
    return { pages: kind === 'pptx' ? await slideCount(src, tmp) : null, files: [first], via: 'quicklook' }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

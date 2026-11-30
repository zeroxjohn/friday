// Page images of a stored document (docs/files.md), for a card thumbnail, a page strip, and an agent.
//
// Two ways to get pixels, and one way to get a PDF:
//
//   quicklook    qlmanage -t, the renderer Finder uses. Always on macOS, 0.3 s, but only page 1, for every kind.
//   pdfkit       PDFKit through JXA (osascript -l JavaScript). Every page of a PDF, and the page count.
//   convertToPdf soffice --headless turns an Office document into a PDF (FileStore keeps it as <sha256>-converted.pdf),
//                and pdfkit renders that. Only when LibreOffice is installed; friday does not ship it or install it.
//
// Without LibreOffice a document gives page 1 and no page count. A deck gives page 1 too, but its count is known:
// qlmanage -p writes Preview.html with one <div class="slide"> per slide, so counting those costs nothing.
//
// Everything runs through execFile with a timeout and a temp folder; no shell string, and nothing touches the user's
// LibreOffice profile. Other platforms return an empty result.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { DOC_SHAPE, type DocKind } from '../../shared/docs'

export type { DocKind }
export interface PreviewResult {
  pages: number | null
  files: string[]
  via: 'quicklook' | 'pdfkit'
}

const TIMEOUT_MS = 30_000
/** One conversion at most this long: LibreOffice's cold start is a few seconds, a long deck a minute. */
export const CONVERT_TIMEOUT_MS = 180_000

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

/**
 * Where soffice may be, first found wins: the app in /Applications or ~/Applications (where the Homebrew cask puts it),
 * the Homebrew links, then PATH. An app opened from the Finder has no /opt/homebrew/bin on its PATH, so it is listed.
 * FRIDAY_SOFFICE names the one to use; FRIDAY_SOFFICE=none hides LibreOffice (tests, and the fallback card).
 */
export function sofficeCandidates(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  if (env.FRIDAY_SOFFICE) return env.FRIDAY_SOFFICE === 'none' ? [] : [env.FRIDAY_SOFFICE]
  return [
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    join(home, 'Applications/LibreOffice.app/Contents/MacOS/soffice'),
    '/opt/homebrew/bin/soffice',
    '/usr/local/bin/soffice',
    ...(env.PATH ?? '').split(':').filter(Boolean).map((dir) => join(dir, 'soffice')),
  ]
}

export function findSoffice(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string | null {
  if (process.platform !== 'darwin' && !env.FRIDAY_SOFFICE) return null
  return sofficeCandidates(env).find((p) => exists(p)) ?? null
}

/** LibreOffice runs one conversion at a time: each is a full office suite in memory. */
let sofficeQueue: Promise<unknown> = Promise.resolve()

/**
 * Convert the Office document at src to a PDF at out with soffice, in the background: a fresh profile in a temp folder
 * (-env:UserInstallation, so the user's own LibreOffice and its open windows are never touched), killed after timeout.
 * The PDF lands at out whole or not at all. False: LibreOffice could not convert it.
 */
export function convertToPdf(soffice: string, src: string, out: string, timeout = CONVERT_TIMEOUT_MS): Promise<boolean> {
  const next = sofficeQueue.then(async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'friday-convert-'))
    try {
      const args = ['-env:UserInstallation=' + pathToFileURL(join(tmp, 'profile')).href, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', tmp, src]
      if ((await run(soffice, args, tmp, timeout)) === null) return false
      const pdf = join(tmp, basename(src).replace(/\.[^.]+$/, '') + '.pdf')
      if (!existsSync(pdf) || !(await stat(pdf)).size) return false
      const part = out + '.' + process.pid + '.part'
      await copyFile(pdf, part)
      await rename(part, out)
      return true
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })
  sofficeQueue = next.catch(() => {})
  return next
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
 * <prefix>-p<N>.png, page 1 first: every page of a PDF, page 1 of anything else (Quick Look). An unsupported machine or
 * a file that will not render gives { pages: null, files: [] }.
 */
export async function renderPages(kind: DocKind, src: string, outDir: string, prefix: string, opts: { maxPages?: number; edge?: number } = {}): Promise<PreviewResult> {
  const none: PreviewResult = { pages: null, files: [], via: 'quicklook' }
  if (process.platform !== 'darwin' || !existsSync(src)) return none
  const maxPages = Math.max(1, Math.floor(opts.maxPages ?? 24))
  const edge = Math.max(1, Math.floor(opts.edge ?? 1024))
  const tmp = await mkdtemp(join(tmpdir(), 'friday-preview-'))
  try {
    if (kind === 'pdf') return (await renderPdf(src, outDir, prefix, maxPages, edge)) ?? none
    const first = await quickLook(src, outDir, prefix, edge, tmp)
    if (!first) return none
    return { pages: DOC_SHAPE[kind] === 'slides' ? await slideCount(src, tmp) : null, files: [first], via: 'quicklook' }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

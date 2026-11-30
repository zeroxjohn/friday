// The plain text of a stored document, for an agent (file cards, on the store in store.ts). Nothing is rendered here:
//   docx  mammoth's raw text
//   pptx  per slide in presentation order: "## Slide N: title", its paragraphs (tables too), then "Notes:"
//   xlsx  per sheet in workbook order: "## Sheet: name", then rows as tab-separated cells (at most MAX_ROWS)
//   pdf   macOS only: PDFKit through JXA, "## Page N" and the page text. Elsewhere the text is empty.
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import JSZip from 'jszip'
import mammoth from 'mammoth'
import type { DocKind } from '../../shared/docs'

export type { DocKind }

/** Kinds read here from their own bytes. Any other Office kind is read from the PDF LibreOffice made of it (store.ts). */
export const TEXT_KINDS: ReadonlySet<DocKind> = new Set(['docx', 'pptx', 'xlsx', 'pdf'])

const MAX_ROWS = 2000
const PDF_TIMEOUT_MS = 60_000

const JXA = `ObjC.import('PDFKit')
function run(argv) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]))
  if (!doc.js) return '[]'
  const pages = []
  for (let i = 0; i < doc.pageCount; i++) {
    const s = doc.pageAtIndex(i).string
    pages.push(s && s.js ? s.js : '')
  }
  return JSON.stringify(pages)
}`

const unxml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()]!
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  })

const attr = (tag: string, name: string) => {
  const m = new RegExp('\\s' + name + '="([^"]*)"').exec(tag)
  return m ? unxml(m[1]) : undefined
}

async function part(zip: JSZip, path: string) {
  return (await zip.file(path.replace(/^\//, ''))?.async('string')) ?? ''
}

/** The relationships of a part, by id, with each target as a full path in the zip. */
async function rels(zip: JSZip, partPath: string) {
  const dir = posix.dirname(partPath)
  const xml = await part(zip, posix.join(dir, '_rels', posix.basename(partPath) + '.rels'))
  const out = new Map<string, { target: string; type: string }>()
  for (const tag of xml.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = attr(tag, 'Id')
    const target = attr(tag, 'Target')
    if (!id || !target) continue
    out.set(id, { target: target.startsWith('/') ? target.slice(1) : posix.join(dir, target), type: attr(tag, 'Type') ?? '' })
  }
  return out
}

/** One line per paragraph: the text runs joined, a line break as a newline. Empty paragraphs are dropped. */
function paragraphs(xml: string) {
  const lines: string[] = []
  for (const p of xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g)) {
    let line = ''
    for (const m of p[1].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\s*\/?>/g)) line += m[0].startsWith('<a:br') ? '\n' : unxml(m[1])
    line = line.trim()
    if (line) lines.push(line)
  }
  return lines
}

const SHAPES = /<p:sp[ >][\s\S]*?<\/p:sp>|<p:graphicFrame[ >][\s\S]*?<\/p:graphicFrame>/g
const TITLE = /<p:ph\b[^>]*\stype="(?:title|ctrTitle)"/
const CHROME = /<p:ph\b[^>]*\stype="(?:sldNum|hdr|ftr|dt|sldImg)"/

async function slideParts(zip: JSZip) {
  const pres = await part(zip, 'ppt/presentation.xml')
  const r = await rels(zip, 'ppt/presentation.xml')
  const out: string[] = []
  for (const tag of pres.match(/<p:sldId\b[^>]*>/g) ?? []) {
    const target = r.get(attr(tag, 'r:id') ?? '')?.target
    if (target) out.push(target)
  }
  return out
}

async function pptxText(zip: JSZip) {
  const blocks: string[] = []
  const slides = await slideParts(zip)
  for (const [i, path] of slides.entries()) {
    const xml = await part(zip, path)
    let title = ''
    const body: string[] = []
    for (const shape of xml.match(SHAPES) ?? []) {
      const lines = paragraphs(shape)
      if (TITLE.test(shape)) title ||= lines.join(' ')
      else body.push(...lines)
    }
    const out = ['## Slide ' + (i + 1) + (title ? ': ' + title : ''), ...body]
    const notesPath = [...(await rels(zip, path)).values()].find((x) => x.type.endsWith('/notesSlide'))?.target
    if (notesPath) {
      const notes = (await part(zip, notesPath)).match(SHAPES)?.filter((s) => !CHROME.test(s)).flatMap(paragraphs) ?? []
      if (notes.length) out.push('Notes:', ...notes)
    }
    blocks.push(out.join('\n'))
  }
  return blocks.join('\n\n')
}

const colIndex = (ref: string) => [...ref.replace(/[^A-Za-z].*$/, '').toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1

async function xlsxText(zip: JSZip) {
  const shared = [...(await part(zip, 'xl/sharedStrings.xml')).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((si) =>
    [...si[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unxml(t[1])).join(''),
  )
  const r = await rels(zip, 'xl/workbook.xml')
  const blocks: string[] = []
  for (const tag of (await part(zip, 'xl/workbook.xml')).match(/<sheet\b[^>]*>/g) ?? []) {
    const target = r.get(attr(tag, 'r:id') ?? '')?.target
    const xml = target ? await part(zip, target) : ''
    const lines = [] as string[]
    let extra = 0
    for (const row of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const cells: string[] = []
      for (const c of (row[1] ?? '').matchAll(/<c\b([^>]*?)\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const head = c[1] ?? c[2]
        const inner = c[3] ?? ''
        const type = attr(head, 't')
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
        let text = ''
        if (type === 'inlineStr') text = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unxml(t[1])).join('')
        else if (v === undefined) text = ''
        else if (type === 's') text = shared[Number(v)] ?? ''
        else if (type === 'b') text = v === '1' ? 'TRUE' : 'FALSE'
        else text = unxml(v)
        const at = colIndex(attr(head, 'r') ?? '')
        if (text === '' ) continue
        while (cells.length < (at >= 0 && at < 16384 ? at : cells.length)) cells.push('')
        cells.push(text)
      }
      if (!cells.length) continue
      if (lines.length < MAX_ROWS) lines.push(cells.join('\t'))
      else extra++
    }
    if (extra) lines.push('… ' + extra + ' more rows')
    blocks.push(['## Sheet: ' + (attr(tag, 'name') ?? ''), ...lines].join('\n'))
  }
  return blocks.join('\n\n')
}

/** The text of each page. macOS only (PDFKit); elsewhere, none. */
async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  if (process.platform !== 'darwin') return []
  const dir = await mkdtemp(join(tmpdir(), 'friday-pdf-'))
  try {
    const path = join(dir, 'in.pdf')
    await writeFile(path, bytes)
    const out = await new Promise<string>((resolve, reject) =>
      execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', JXA, path], { timeout: PDF_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
    )
    return JSON.parse(out) as string[]
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** The plain text of a document, for an agent. */
export async function extractText(kind: DocKind, bytes: Uint8Array): Promise<string> {
  if (kind === 'docx') return (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value.replace(/\n{3,}/g, '\n\n').trim()
  if (kind === 'pdf') return (await pdfPages(bytes)).map((t, i) => '## Page ' + (i + 1) + '\n' + t.trim()).join('\n\n')
  const zip = await JSZip.loadAsync(bytes)
  return kind === 'pptx' ? pptxText(zip) : xlsxText(zip)
}

/** Pages of a stored document (pptx: slide count, pdf: page count, docx and xlsx: null, not known without a layout). */
export async function docPages(kind: DocKind, bytes: Uint8Array): Promise<number | null> {
  if (kind === 'pptx') return (await slideParts(await JSZip.loadAsync(bytes))).length
  if (kind === 'pdf') return process.platform === 'darwin' ? (await pdfPages(bytes)).length : null
  return null
}

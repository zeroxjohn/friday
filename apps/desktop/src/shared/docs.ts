// Document files on a board (docs/files.md): which types friday takes, and how a type is told from the bytes. Shared by
// the page and the main process. No DOM, no Node.

export type DocKind = 'docx' | 'doc' | 'odt' | 'rtf' | 'pptx' | 'ppt' | 'odp' | 'xlsx' | 'xls' | 'ods' | 'pdf'

export const DOC_EXT: Record<DocKind, string> = {
  docx: 'docx', doc: 'doc', odt: 'odt', rtf: 'rtf', pptx: 'pptx', ppt: 'ppt', odp: 'odp', xlsx: 'xlsx', xls: 'xls', ods: 'ods', pdf: 'pdf',
}

export const DOC_MIME: Record<DocKind, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  odp: 'application/vnd.oasis.opendocument.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  pdf: 'application/pdf',
}

export const DOC_LABEL: Record<DocKind, string> = {
  docx: 'Word document', doc: 'Word document', odt: 'OpenDocument text', rtf: 'Rich Text document',
  pptx: 'PowerPoint presentation', ppt: 'PowerPoint presentation', odp: 'OpenDocument presentation',
  xlsx: 'Excel workbook', xls: 'Excel workbook', ods: 'OpenDocument spreadsheet', pdf: 'PDF',
}

/** What a kind looks like on a card: its icon, and whether its pages are called pages, slides or sheets. */
export const DOC_SHAPE: Record<DocKind, 'text' | 'slides' | 'sheet' | 'pdf'> = {
  docx: 'text', doc: 'text', odt: 'text', rtf: 'text', pptx: 'slides', ppt: 'slides', odp: 'slides', xlsx: 'sheet', xls: 'sheet', ods: 'sheet', pdf: 'pdf',
}

/** What the file picker offers beside the images. */
export const DOC_EXTENSIONS = /* @__PURE__ */ Object.values(DOC_EXT)
export const MAX_DOC_BYTES = 200 * 1024 * 1024

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n))

/** True when the ASCII text occurs in the bytes. A zip stores its entry names uncompressed, so this finds them. */
function has(b: Uint8Array, text: string) {
  const first = text.charCodeAt(0)
  outer: for (let i = b.indexOf(first); i !== -1 && i + text.length <= b.length; i = b.indexOf(first, i + 1)) {
    for (let j = 1; j < text.length; j++) if (b[i + j] !== text.charCodeAt(j)) continue outer
    return true
  }
  return false
}

/** The text as UTF-16LE, how an OLE2 file names its streams. */
const utf16 = (text: string) => [...text].map((c) => c + '\0').join('')

/**
 * The document type of these bytes, never from the name. An old binary Office file (OLE2) is told by the stream its
 * application writes; an OpenDocument file by its first zip entry, the uncompressed mimetype. Null: not a document
 * friday takes.
 */
export function sniffDoc(b: Uint8Array): DocKind | null {
  if (b.length < 8) return null
  if (ascii(b, 0, 5) === '%PDF-') return 'pdf'
  if (ascii(b, 0, 5) === '{\\rtf') return 'rtf'
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0 && b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1) {
    if (has(b, utf16('WordDocument'))) return 'doc'
    if (has(b, utf16('PowerPoint Document'))) return 'ppt'
    if (has(b, utf16('Workbook')) || has(b, utf16('Book'))) return 'xls'
    return null
  }
  if (ascii(b, 0, 4) !== 'PK\x03\x04') return null
  if (ascii(b, 30, 8) === 'mimetype') {
    const mime = ascii(b, 38, 48)
    if (mime.startsWith('application/vnd.oasis.opendocument.text')) return 'odt'
    if (mime.startsWith('application/vnd.oasis.opendocument.presentation')) return 'odp'
    if (mime.startsWith('application/vnd.oasis.opendocument.spreadsheet')) return 'ods'
  }
  if (has(b, 'word/document.xml')) return 'docx'
  if (has(b, 'ppt/presentation.xml')) return 'pptx'
  if (has(b, 'xl/workbook.xml')) return 'xlsx'
  return null
}

/** Kinds friday shows as a PDF made by LibreOffice (docs/files.md: Conversion). */
export const converts = (kind: DocKind) => kind !== 'pdf'

/** A size for a card: 912 B, 14 KB, 3.4 MB. */
export function formatBytes(n: number): string {
  if (!(n > 0)) return '0 KB'
  if (n < 1000) return n + ' B'
  if (n < 1000 * 1000) return Math.max(1, Math.round(n / 1000)) + ' KB'
  const mb = n / 1000 / 1000
  return (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + ' MB'
}

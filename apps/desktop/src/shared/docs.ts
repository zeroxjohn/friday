// Document files on a board (docs/files.md): which types friday takes, and how a type is told from the bytes. Shared by
// the page and the main process. No DOM, no Node.

export type DocKind = 'docx' | 'pptx' | 'xlsx' | 'pdf'

export const DOC_EXT: Record<DocKind, string> = { docx: 'docx', pptx: 'pptx', xlsx: 'xlsx', pdf: 'pdf' }

export const DOC_MIME: Record<DocKind, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
}

export const DOC_LABEL: Record<DocKind, string> = { docx: 'Word document', pptx: 'PowerPoint presentation', xlsx: 'Excel workbook', pdf: 'PDF' }

/** What the file picker offers beside the images. */
export const DOC_EXTENSIONS = ['docx', 'pptx', 'xlsx', 'pdf']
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

/**
 * The document type of these bytes, never from the name. 'legacy-office': an old binary .doc, .ppt or .xls (OLE2),
 * which friday does not read. Null: not a document friday takes.
 */
export function sniffDoc(b: Uint8Array): DocKind | 'legacy-office' | null {
  if (b.length < 8) return null
  if (ascii(b, 0, 5) === '%PDF-') return 'pdf'
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0 && b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1) return 'legacy-office'
  if (ascii(b, 0, 4) !== 'PK\x03\x04') return null
  if (has(b, 'word/document.xml')) return 'docx'
  if (has(b, 'ppt/presentation.xml')) return 'pptx'
  if (has(b, 'xl/workbook.xml')) return 'xlsx'
  return null
}

/** A size for a card: 912 B, 14 KB, 3.4 MB. */
export function formatBytes(n: number): string {
  if (!(n > 0)) return '0 KB'
  if (n < 1000) return n + ' B'
  if (n < 1000 * 1000) return Math.max(1, Math.round(n / 1000)) + ' KB'
  const mb = n / 1000 / 1000
  return (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + ' MB'
}

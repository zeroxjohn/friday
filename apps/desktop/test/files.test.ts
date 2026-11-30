import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeElement } from '../src/main/coordinator/elements'
import { compactScene } from '../src/main/coordinator/scene'
import { boardFileTool, FileStore } from '../src/main/files/store'
import { cardPage, fileCardSize, stripCaption } from '../src/renderer/canvas/fileCard'
import { convertToPdf, findSoffice, sofficeCandidates } from '../src/main/files/preview'
import { converts, formatBytes, sniffDoc } from '../src/shared/docs'

const fx = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures/office', name)))
const store = () => new FileStore(join(mkdtempSync(join(tmpdir(), 'friday-files-')), 'attachments'))
/** OLE2's magic, then a stream name as the directory stores it (UTF-16LE). */
const ole = (stream: string) => Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, ...[...stream].flatMap((c) => [c.charCodeAt(0), 0])])

// Every test says whether LibreOffice is here: the machine running them never decides (FRIDAY_SOFFICE, preview.ts).
beforeEach(() => { vi.stubEnv('FRIDAY_SOFFICE', 'none') })
afterEach(() => { vi.unstubAllEnvs() })

describe('sniffDoc', () => {
  it('tells each type from its bytes', () => {
    expect(sniffDoc(fx('plan.docx'))).toBe('docx')
    expect(sniffDoc(fx('deck.pptx'))).toBe('pptx')
    expect(sniffDoc(fx('book.xlsx'))).toBe('xlsx')
    expect(sniffDoc(fx('two-pages.pdf'))).toBe('pdf')
  })

  it('tells old Office files by their stream, OpenDocument by its mimetype, and RTF by its header', () => {
    expect(sniffDoc(fx('plan.doc'))).toBe('doc')
    expect(sniffDoc(fx('book.xls'))).toBe('xls')
    expect(sniffDoc(ole('PowerPoint Document'))).toBe('ppt')
    expect(sniffDoc(fx('plan.odt'))).toBe('odt')
    expect(sniffDoc(fx('slides.odp'))).toBe('odp')
    expect(sniffDoc(fx('book.ods'))).toBe('ods')
    expect(sniffDoc(fx('plan.rtf'))).toBe('rtf')
    expect(converts('doc') && converts('pptx') && !converts('pdf')).toBe(true)
  })

  it('refuses a plain zip, an OLE2 file of no Office kind, and garbage', () => {
    expect(sniffDoc(new TextEncoder().encode('PK\x03\x04\x14\x00\x00\x00hello.txt hi'))).toBeNull()
    expect(sniffDoc(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]))).toBeNull()
    expect(sniffDoc(ole('__substg1.0_0037001F'))).toBeNull()
    expect(sniffDoc(new TextEncoder().encode('just some text, not a document'))).toBeNull()
    expect(sniffDoc(new Uint8Array(0))).toBeNull()
  })
})

describe('formatBytes', () => {
  it('writes a size the way Finder does', () => {
    expect(formatBytes(0)).toBe('0 KB')
    expect(formatBytes(912)).toBe('912 B')
    expect(formatBytes(36_822)).toBe('37 KB')
    expect(formatBytes(3_400_000)).toBe('3.4 MB')
    expect(formatBytes(42_000_000)).toBe('42 MB')
  })
})

describe('FileStore.putDoc', () => {
  it('keeps a document once, by its sha256, beside the images', async () => {
    const s = store()
    const a = await s.putDoc({ bytes: fx('slides.pptx'), name: 'Deck.pptx' })
    expect(a.kind).toBe('pptx')
    expect(a.mimeType).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    expect(readdirSync(s.root).filter((n) => !n.includes('-'))).toEqual([a.id + '.pptx'])
    const b = await s.putDoc({ bytes: fx('slides.pptx'), name: 'Copy of Deck.pptx' })
    expect(b.id).toBe(a.id)
    expect(readdirSync(s.root).filter((n) => n.endsWith('.pptx'))).toHaveLength(1)
    expect(s.get(a.id)?.size).toBe(fx('slides.pptx').length)
  })

  it('refuses empty and unknown files with a sentence', async () => {
    const s = store()
    await expect(s.putDoc({ bytes: new Uint8Array(), name: 'a.docx' })).rejects.toThrow('is empty')
    await expect(s.putDoc({ bytes: Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), name: 'old.doc' })).rejects.toThrow('Word, PowerPoint, Excel, OpenDocument, RTF or PDF')
    await expect(s.putDoc({ bytes: new TextEncoder().encode('hello there'), name: 'notes.docx' })).rejects.toThrow('Word, PowerPoint, Excel, OpenDocument, RTF or PDF')
  })

  it('keeps an old Word file and an OpenDocument deck with their own type', async () => {
    const s = store()
    expect(await s.putDoc({ bytes: fx('plan.doc'), name: 'Plan.doc' })).toMatchObject({ kind: 'doc', mimeType: 'application/msword' })
    expect(await s.putDoc({ bytes: fx('slides.odp'), name: 'Slides.odp' })).toMatchObject({ kind: 'odp', mimeType: 'application/vnd.oasis.opendocument.presentation' })
  })

  it('opens a copy under the name it came with, so the stored file never changes', async () => {
    const s = store()
    const m = await s.putDoc({ bytes: fx('plan.docx'), name: 'Plan.docx' })
    const p = await s.openCopy(m.id, 'Q4/Plan: final')
    expect(p).toMatch(/\/Q4 Plan final\.docx$/)
    expect(existsSync(p!)).toBe(true)
    expect(readFileSync(p!)).toEqual(Buffer.from(fx('plan.docx')))
    expect(await s.openCopy('0'.repeat(64), 'x.docx')).toBeNull()
  })
})

describe('board_file', () => {
  it('reads the text when the file is added and caches it beside the file', async () => {
    const s = store()
    const m = await s.putDoc({ bytes: fx('deck.pptx'), name: 'Deck.pptx' })
    const text = await s.docText(m.id)
    expect(text).toContain('## Slide 1: Wrap up')
    expect(readFileSync(join(s.root, m.id + '-text.txt'), 'utf8')).toBe(text)
    const r = await boardFileTool(s, { fileId: m.id })
    expect(r.isError).toBe(false)
    expect(r.text).toMatch(/^PowerPoint presentation, characters 0–\d+ of \d+\. This is the end\.\n\n## Slide 1: Wrap up/)
    expect(r.text).toContain('Notes:\nSay hi first')
  })

  it('pages a long file at line ends, and says where the next page starts', async () => {
    const s = store()
    const m = await s.putDoc({ bytes: fx('plan.docx'), name: 'Plan.docx' })
    const long = Array.from({ length: 3000 }, (_, i) => 'Line ' + i + ' of a long report').join('\n')
    writeFileSync(join(s.root, m.id + '-text.txt'), long)
    const s2 = new FileStore(s.root)
    const first = await boardFileTool(s2, { fileId: m.id, limit: 1000 })
    const next = Number(/offset (\d+)/.exec(first.text)?.[1])
    expect(first.text).toMatch(/^Word document, characters 0–\d+ of \d+\. More: call board_file with offset \d+\./)
    expect(long[next - 1]).toBe('\n')
    const second = await boardFileTool(s2, { fileId: m.id, offset: next, limit: 1000 })
    expect(second.text.split('\n\n')[1].startsWith(long.slice(next, next + 20))).toBe(true)
    const last = await boardFileTool(s2, { fileId: m.id, offset: long.length - 10 })
    expect(last.text).toContain('This is the end.')
  })

  it('refuses an unknown id or an image', async () => {
    expect((await boardFileTool(store(), { fileId: 'a'.repeat(64) })).isError).toBe(true)
    expect((await boardFileTool(store(), { fileId: 'nope' })).isError).toBe(true)
  })
})

const mac = process.platform === 'darwin'

describe('previews', () => {
  it.skipIf(!mac)('renders every page of a PDF once, beside it, and board_file returns 1 to 3 of them', { timeout: 20_000 }, async () => {
    const s = store()
    const m = await s.putDoc({ bytes: fx('two-pages.pdf'), name: 'Two.pdf' })
    const p = await s.docPreview(m.id)
    expect(p).toMatchObject({ pages: 2, rendered: 2 })
    expect(Math.max(p.width, p.height)).toBe(1024)
    await s.docText(m.id)
    expect(readdirSync(s.root).sort()).toEqual([m.id + '-p1.png', m.id + '-p2.png', m.id + '-pages.json', m.id + '-text.txt', m.id + '.pdf'].sort())
    expect(await new FileStore(s.root).docPreview(m.id)).toEqual(p)
    const r = await boardFileTool(s, { fileId: m.id, pages: [2, 1, 2, 9] })
    expect(r.images?.map((i) => i.mimeType)).toEqual(['image/png', 'image/png'])
    expect(r.text).toMatch(/^PDF, page 2, 1 of 2, as images at most 1024 px long\. No image for page 9/)
    expect((await boardFileTool(s, { fileId: m.id, pages: [1, 2, 3, 4, 5] })).text).toContain('page 1, 2 of 2')
  })

  it.skipIf(!mac)('gives a deck its first slide through Quick Look and its slide count', { timeout: 40_000 }, async () => {
    const s = store()
    const m = await s.putDoc({ bytes: fx('slides.pptx'), name: 'Slides.pptx' })
    expect(await s.docPreview(m.id)).toMatchObject({ pages: 3, rendered: 1 })
    const r = await boardFileTool(s, { fileId: m.id, pages: [2] })
    expect(r.images).toBeUndefined()
    expect(r.text).toContain('Quick Look shows page 1 only')
  })

  it('sizes a card to its first page, between a slide and a tall page', () => {
    expect(fileCardSize(null)).toEqual({ w: 280, h: 64 })
    expect(fileCardSize({ pages: 3, rendered: 1, width: 1024, height: 576 })).toEqual({ w: 280, h: 8 + 149 + 64 })
    expect(fileCardSize({ pages: 9, rendered: 9, width: 791, height: 1024 })).toEqual({ w: 280, h: 8 + 342 + 64 })
    expect(fileCardSize({ pages: 1, rendered: 1, width: 100, height: 4000 }).h).toBe(8 + 360 + 64)
  })

  it('says what the strip shows, and why only page 1 without LibreOffice', () => {
    expect(stripCaption({ kind: 'pdf', pages: 2, rendered: 2 })).toBe('2 pages')
    expect(stripCaption({ kind: 'pdf', pages: 40, rendered: 24 })).toBe('24 of 40 pages shown')
    expect(stripCaption({ kind: 'pptx', pages: 3, rendered: 1 })).toBe('1 of 3 slides shown · Quick Look renders the first one')
    expect(stripCaption({ kind: 'docx', pages: null, rendered: 1 })).toBe('First page · Quick Look renders the first one')
    expect(stripCaption({ kind: 'ppt', pages: 12, rendered: 12, via: 'converted' })).toBe('12 slides')
    expect(stripCaption({ kind: 'docx', pages: 40, rendered: 24, via: 'converted' })).toBe('24 of 40 pages shown')
  })

  it('a card shows its page, kept between 1 and its page count', () => {
    expect(cardPage({ pages: 9, rendered: 9 })).toBe(1)
    expect(cardPage({ page: 3, pages: 9, rendered: 9 })).toBe(3)
    expect(cardPage({ page: 57, pages: 120, rendered: 24 })).toBe(57)
    expect(cardPage({ page: 12, pages: 9, rendered: 9 })).toBe(9)
    expect(cardPage({ page: 0, pages: 9, rendered: 9 })).toBe(1)
    expect(cardPage({ page: 4, pages: null, rendered: 1 })).toBe(1)
  })
})

describe('file elements and agents', () => {
  it('board_read lists a file card with its fileId, name, type and size', () => {
    const card = { id: 'f1', type: 'file', x: 0, y: 0, width: 280, height: 64, angle: 0, fileId: 'a'.repeat(64), kind: 'pptx', name: 'Deck.pptx', mimeType: 'x', sizeBytes: 35614 }
    const [e] = compactScene(1, [card]).elements
    expect(e).toMatchObject({ id: 'f1', type: 'file', label: 'Deck.pptx', file: { fileId: 'a'.repeat(64), name: 'Deck.pptx', kind: 'pptx', sizeBytes: 35614 } })
  })

  it('an agent can move a file card, never point it at other bytes', () => {
    const card = { id: 'f1', type: 'file', x: 0, y: 0, width: 280, height: 64, fileId: 'a'.repeat(64), kind: 'docx', name: 'Plan.docx', mimeType: 'x', sizeBytes: 10 }
    const moved = normalizeElement({ id: 'f1', x: 50, fileId: 'b'.repeat(64), name: 'Other' }, card)
    expect(moved).toMatchObject({ type: 'file', x: 50, fileId: 'a'.repeat(64), name: 'Plan.docx', kind: 'docx', sizeBytes: 10 })
  })

  it('an agent edit keeps the page a card shows', () => {
    const card = { id: 'f1', type: 'file', x: 0, y: 0, width: 280, height: 64, fileId: 'a'.repeat(64), kind: 'pdf', name: 'A.pdf', mimeType: 'x', sizeBytes: 10, pages: 9, rendered: 9, page: 4 }
    expect(normalizeElement({ id: 'f1', x: 50 }, card)).toMatchObject({ x: 50, page: 4 })
  })
})

/**
 * A stand-in for soffice: it writes the two-page fixture PDF where LibreOffice would (--outdir, the source's name with
 * .pdf), and counts its runs. mode fail writes nothing; mode hang never ends.
 */
function fakeSoffice(mode: 'ok' | 'fail' | 'hang' = 'ok') {
  const dir = mkdtempSync(join(tmpdir(), 'friday-soffice-'))
  const bin = join(dir, 'soffice')
  const pdf = join(__dirname, 'fixtures/office/two-pages.pdf')
  writeFileSync(bin, [
    '#!/bin/sh',
    'echo "$@" >> "' + join(dir, 'runs') + '"',
    mode === 'hang' ? 'sleep 30' : mode === 'fail' ? 'exit 0' : '',
    'while [ $# -gt 1 ]; do [ "$1" = --outdir ] && out="$2"; shift; done',
    'base=$(basename "$1"); cp "' + pdf + '" "$out/${base%.*}.pdf"',
  ].join('\n'))
  chmodSync(bin, 0o755)
  return { bin, runs: () => (existsSync(join(dir, 'runs')) ? readFileSync(join(dir, 'runs'), 'utf8').trim().split('\n') : []) }
}

describe('finding LibreOffice', () => {
  it('looks in /Applications, ~/Applications, Homebrew, then PATH, and FRIDAY_SOFFICE overrides it', () => {
    expect(sofficeCandidates({ PATH: '/x/bin:/y' }, '/Users/a')).toEqual([
      '/Applications/LibreOffice.app/Contents/MacOS/soffice', '/Users/a/Applications/LibreOffice.app/Contents/MacOS/soffice',
      '/opt/homebrew/bin/soffice', '/usr/local/bin/soffice', '/x/bin/soffice', '/y/soffice',
    ])
    expect(sofficeCandidates({ FRIDAY_SOFFICE: 'none', PATH: '/x' })).toEqual([])
    expect(sofficeCandidates({ FRIDAY_SOFFICE: '/opt/lo/soffice' })).toEqual(['/opt/lo/soffice'])
  })

  it('takes the first that exists, and none when none does', () => {
    const at = (...have: string[]) => (p: string) => have.includes(p)
    expect(findSoffice({ FRIDAY_SOFFICE: '/opt/lo/soffice' }, at('/opt/lo/soffice'))).toBe('/opt/lo/soffice')
    expect(findSoffice({ FRIDAY_SOFFICE: 'none' }, () => true)).toBeNull()
    if (process.platform === 'darwin') {
      expect(findSoffice({ PATH: '/x' }, at('/opt/homebrew/bin/soffice', '/x/soffice'))).toBe('/opt/homebrew/bin/soffice')
      expect(findSoffice({ PATH: '/x' }, at())).toBeNull()
    }
  })
})

describe('conversion', () => {
  it('converts in a temp profile, and lands the PDF whole or not at all', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-convert-test-'))
    const src = join(dir, 'a.docx')
    writeFileSync(src, fx('plan.docx'))
    const ok = fakeSoffice()
    expect(await convertToPdf(ok.bin, src, join(dir, 'out.pdf'))).toBe(true)
    expect(readFileSync(join(dir, 'out.pdf'))).toEqual(readFileSync(join(__dirname, 'fixtures/office/two-pages.pdf')))
    expect(ok.runs()[0]).toMatch(/^-env:UserInstallation=file:\/\/.+\/profile --headless --norestore --convert-to pdf --outdir \S+ .+a\.docx$/)
    expect(await convertToPdf(fakeSoffice('fail').bin, src, join(dir, 'fail.pdf'))).toBe(false)
    expect(existsSync(join(dir, 'fail.pdf'))).toBe(false)
    const t = Date.now()
    expect(await convertToPdf(fakeSoffice('hang').bin, src, join(dir, 'hang.pdf'), 300)).toBe(false)
    expect(Date.now() - t).toBeLessThan(5000)
    expect(readdirSync(dir).filter((n) => n.endsWith('.part'))).toEqual([])
  })

  it.skipIf(!mac)('without LibreOffice: Quick Look page 1, and no PDF', { timeout: 40_000 }, async () => {
    const s = store()
    const m = await s.putDoc({ bytes: fx('plan.docx'), name: 'Plan.docx' })
    expect(await s.convertedPdf(m.id)).toBeNull()
    expect(await s.docPreview(m.id)).toMatchObject({ rendered: 1, via: 'quicklook' })
    expect(existsSync(join(s.root, m.id + '-converted.pdf'))).toBe(false)
  })

  it.skipIf(!mac)('with LibreOffice: converts once, keeps the PDF by the original sha256, and its pages are the PDF pages', { timeout: 40_000 }, async () => {
    const lo = fakeSoffice()
    vi.stubEnv('FRIDAY_SOFFICE', lo.bin)
    const s = store()
    const m = await s.putDoc({ bytes: fx('plan.odt'), name: 'Plan.odt' })
    const p = await s.docPreview(m.id)
    expect(p).toMatchObject({ pages: 2, rendered: 2, via: 'converted' })
    expect(existsSync(join(s.root, m.id + '-converted.pdf'))).toBe(true)
    expect(await s.docText(m.id)).toContain('## Page 2')
    expect(await new FileStore(s.root).docPreview(m.id)).toEqual(p)
    await s.putDoc({ bytes: fx('plan.odt'), name: 'Copy.odt' })
    expect(lo.runs()).toHaveLength(1)
    const other = await s.putDoc({ bytes: fx('plan.rtf'), name: 'Plan.rtf' })
    expect(other.id).not.toBe(m.id)
    expect(await s.docPreview(other.id)).toMatchObject({ via: 'converted' })
    expect(lo.runs()).toHaveLength(2)
  })

  it.skipIf(!mac)('moves from Quick Look to converted once LibreOffice is here, and back to Quick Look when it fails', { timeout: 40_000 }, async () => {
    const s = store()
    const m = await s.putDoc({ bytes: fx('plan.docx'), name: 'Plan.docx' })
    expect(await s.docPreview(m.id)).toMatchObject({ via: 'quicklook' })
    vi.stubEnv('FRIDAY_SOFFICE', fakeSoffice('fail').bin)
    const failed = new FileStore(s.root)
    expect(await failed.docPreview(m.id)).toMatchObject({ rendered: 1, via: 'quicklook' })
    expect(failed.previewPending(m.id)).toBe(false)
    vi.stubEnv('FRIDAY_SOFFICE', fakeSoffice().bin)
    const later = new FileStore(s.root)
    const seen: string[] = []
    later.onPreview = (id, p) => seen.push(id + ':' + p.via)
    const run = later.docPreview(m.id)
    expect(later.previewPending(m.id)).toBe(true)
    expect(await run).toMatchObject({ pages: 2, rendered: 2, via: 'converted' })
    expect(seen).toEqual([m.id + ':converted'])
  })

  it.skipIf(!mac)('a PDF another Mac made is used as it is, with no LibreOffice here', { timeout: 40_000 }, async () => {
    const s = store()
    const m = await s.putDoc({ bytes: fx('plan.doc'), name: 'Plan.doc' })
    expect(await s.docPreview(m.id)).toMatchObject({ via: 'quicklook' })
    writeFileSync(join(s.root, m.id + '-converted.pdf'), fx('two-pages.pdf'))
    expect(await new FileStore(s.root).docPreview(m.id)).toMatchObject({ pages: 2, rendered: 2, via: 'converted' })
  })
})

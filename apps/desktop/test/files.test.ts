import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalizeElement } from '../src/main/coordinator/elements'
import { compactScene } from '../src/main/coordinator/scene'
import { boardFileTool, FileStore } from '../src/main/files/store'
import { cardPage, fileCardSize, stripCaption } from '../src/renderer/canvas/fileCard'
import { formatBytes, sniffDoc } from '../src/shared/docs'

const fx = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures/office', name)))
const store = () => new FileStore(join(mkdtempSync(join(tmpdir(), 'friday-files-')), 'attachments'))

describe('sniffDoc', () => {
  it('tells each type from its bytes', () => {
    expect(sniffDoc(fx('plan.docx'))).toBe('docx')
    expect(sniffDoc(fx('deck.pptx'))).toBe('pptx')
    expect(sniffDoc(fx('book.xlsx'))).toBe('xlsx')
    expect(sniffDoc(fx('two-pages.pdf'))).toBe('pdf')
  })

  it('refuses a plain zip, takes an OLE2 header as legacy, and refuses garbage', () => {
    expect(sniffDoc(new TextEncoder().encode('PK\x03\x04\x14\x00\x00\x00hello.txt hi'))).toBeNull()
    expect(sniffDoc(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]))).toBe('legacy-office')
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

  it('refuses empty, old Office and unknown files with a sentence', async () => {
    const s = store()
    await expect(s.putDoc({ bytes: new Uint8Array(), name: 'a.docx' })).rejects.toThrow('is empty')
    await expect(s.putDoc({ bytes: Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), name: 'old.doc' })).rejects.toThrow('Save it as .docx, .pptx or .xlsx')
    await expect(s.putDoc({ bytes: new TextEncoder().encode('hello there'), name: 'notes.docx' })).rejects.toThrow('Word, PowerPoint, Excel or PDF')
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

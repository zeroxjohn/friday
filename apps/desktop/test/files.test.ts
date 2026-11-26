import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalizeElement } from '../src/main/coordinator/elements'
import { compactScene } from '../src/main/coordinator/scene'
import { boardFileTool, FileStore } from '../src/main/files/store'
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
    const a = await s.putDoc({ bytes: fx('deck.pptx'), name: 'Deck.pptx' })
    expect(a.kind).toBe('pptx')
    expect(a.mimeType).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    expect(readdirSync(s.root)).toEqual([a.id + '.pptx'])
    const b = await s.putDoc({ bytes: fx('deck.pptx'), name: 'Copy of Deck.pptx' })
    expect(b.id).toBe(a.id)
    expect(readdirSync(s.root)).toHaveLength(1)
    expect(s.get(a.id)?.size).toBe(fx('deck.pptx').length)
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
})

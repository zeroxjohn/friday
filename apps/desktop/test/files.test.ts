import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalizeElement } from '../src/main/coordinator/elements'
import { FileStore } from '../src/main/files/store'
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

describe('file elements and agents', () => {
  it('an agent can move a file card, never point it at other bytes', () => {
    const card = { id: 'f1', type: 'file', x: 0, y: 0, width: 280, height: 64, fileId: 'a'.repeat(64), kind: 'docx', name: 'Plan.docx', mimeType: 'x', sizeBytes: 10 }
    const moved = normalizeElement({ id: 'f1', x: 50, fileId: 'b'.repeat(64), name: 'Other' }, card)
    expect(moved).toMatchObject({ type: 'file', x: 50, fileId: 'a'.repeat(64), name: 'Plan.docx', kind: 'docx', sizeBytes: 10 })
  })
})

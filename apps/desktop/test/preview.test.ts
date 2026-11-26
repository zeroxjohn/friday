import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, describe, expect, it } from 'vitest'
import { renderPages } from '../src/main/files/preview'

const mac = process.platform === 'darwin'
const dir = mkdtempSync(join(tmpdir(), 'friday-preview-test-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** A PDF with one page of each given size (points), no content. */
function pdf(sizes: [number, number][]) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [' + sizes.map((_, i) => 3 + i + ' 0 R').join(' ') + '] /Count ' + sizes.length + ' >>']
  sizes.forEach(([w, h]) => objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h + '] >>'))
  let out = '%PDF-1.4\n'
  const at: number[] = []
  objs.forEach((o, i) => { at.push(out.length); out += i + 1 + ' 0 obj\n' + o + '\nendobj\n' })
  const xref = out.length
  out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n' + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')
  return out + 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
}
const size = (p: string) => { const b = readFileSync(p); return [b.readUInt32BE(16), b.readUInt32BE(20)] }

describe.skipIf(!mac)('renderPages', () => {
  const two = join(dir, 'two.pdf')
  writeFileSync(two, pdf([[200, 400], [400, 200]]))

  it('renders every page of a PDF, long edge at most edge', async () => {
    const r = await renderPages('pdf', two, dir, 'a', { edge: 300 })
    expect(r.via).toBe('pdfkit')
    expect(r.pages).toBe(2)
    expect(r.files).toEqual([join(dir, 'a-p1.png'), join(dir, 'a-p2.png')])
    expect(size(r.files[0])).toEqual([150, 300])
    expect(size(r.files[1])).toEqual([300, 150])
  })

  it('stops at maxPages but still reports the page count', async () => {
    const r = await renderPages('pdf', two, dir, 'b', { maxPages: 1, edge: 300 })
    expect(r.pages).toBe(2)
    expect(r.files).toEqual([join(dir, 'b-p1.png')])
  })

  it('renders page 1 of a docx with Quick Look', async () => {
    const docx = join(dir, 'd.docx')
    const zip = join(dir, 'zip.py')
    writeFileSync(zip, [
      'import zipfile,sys',
      'z=zipfile.ZipFile(sys.argv[1],"w")',
      'z.writestr("[Content_Types].xml","<?xml version=\\"1.0\\"?><Types xmlns=\\"http://schemas.openxmlformats.org/package/2006/content-types\\"><Default Extension=\\"rels\\" ContentType=\\"application/vnd.openxmlformats-package.relationships+xml\\"/><Override PartName=\\"/word/document.xml\\" ContentType=\\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\\"/></Types>")',
      'z.writestr("_rels/.rels","<?xml version=\\"1.0\\"?><Relationships xmlns=\\"http://schemas.openxmlformats.org/package/2006/relationships\\"><Relationship Id=\\"r1\\" Type=\\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\\" Target=\\"word/document.xml\\"/></Relationships>")',
      'z.writestr("word/document.xml","<?xml version=\\"1.0\\"?><w:document xmlns:w=\\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\\"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>")',
      'z.close()',
    ].join('\n'))
    execFileSync('/usr/bin/python3', [zip, docx])
    const r = await renderPages('docx', docx, dir, 'c', { edge: 400 })
    expect(r.via).toBe('quicklook')
    expect(r.files).toEqual([join(dir, 'c-p1.png')])
    const [w, h] = size(r.files[0])
    expect(Math.max(w, h)).toBeLessThanOrEqual(400)
    expect(Math.max(w, h)).toBeGreaterThan(0)
  })

  it('returns an empty result for a missing file', async () => {
    expect(await renderPages('pdf', join(dir, 'nope.pdf'), dir, 'd')).toMatchObject({ pages: null, files: [] })
    expect(await renderPages('docx', join(dir, 'nope.docx'), dir, 'd')).toMatchObject({ pages: null, files: [] })
  })
})

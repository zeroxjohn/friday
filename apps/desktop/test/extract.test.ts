import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { docPages, extractText } from '../src/main/files/extract'

const fx = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures/office', name)))
const mac = process.platform === 'darwin'

describe('extractText', () => {
  it('reads a docx: heading, paragraphs and table cells', async () => {
    const t = await extractText('docx', fx('plan.docx'))
    expect(t).toContain('Launch plan')
    expect(t).toContain('Owner: John & team')
    expect(t).toContain('Nov 30')
    expect(t).not.toMatch(/\n{3,}/)
  })

  it('reads a pptx in presentation order, with titles, bullets and notes', async () => {
    const t = await extractText('pptx', fx('deck.pptx'))
    expect(t).toBe(
      [
        '## Slide 1: Wrap up\nThanks\nQuestions?\nNotes:\nLeave time for questions',
        '## Slide 2: Intro\nHello board\nSecond point\nNotes:\nSay hi first',
        '## Slide 3: Middle\nOnly bullet',
      ].join('\n\n'),
    )
    expect(await docPages('pptx', fx('deck.pptx'))).toBe(3)
  })

  it('reads an xlsx: sheets in order, tab-separated, empty rows skipped', async () => {
    const t = await extractText('xlsx', fx('book.xlsx'))
    expect(t).toBe('## Sheet: Budget\nItem\tCost\tPaid\nRent\t1200.5\tTRUE\nTea & cake\t8\tFALSE\n\n## Sheet: Notes\n\tlate')
    expect(await docPages('xlsx', fx('book.xlsx'))).toBeNull()
  })

  it('caps a sheet at 2000 rows', async () => {
    const zip = new JSZip()
    zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="Big" sheetId="1" r:id="rId1"/></sheets></workbook>')
    zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
    const rows = Array.from({ length: 2005 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join('')
    zip.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData>${rows}</sheetData></worksheet>`)
    const t = await extractText('xlsx', await zip.generateAsync({ type: 'uint8array' }))
    expect(t.split('\n')).toHaveLength(2002)
    expect(t.endsWith('… 5 more rows')).toBe(true)
  })

  it.skipIf(!mac)('reads a pdf page by page', async () => {
    expect(await extractText('pdf', fx('two-pages.pdf'))).toBe('## Page 1\nFirst page text\n\n## Page 2\nSecond page text')
    expect(await docPages('pdf', fx('two-pages.pdf'))).toBe(2)
  })

  it.skipIf(mac)('returns no pdf text off macOS', async () => {
    expect(await extractText('pdf', fx('two-pages.pdf'))).toBe('')
  })
})


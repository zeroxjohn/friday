import { describe, expect, it } from 'vitest'
import { FileName, FilesCheckRequest, fileKind } from '../src/files'
import { LIMITS } from '../src/protocol'

const h = 'ab'.repeat(32)

describe('FileName', () => {
  it('takes the original, the render copy, the page images and the page list, and nothing else', () => {
    for (const name of [`${h}.png`, `${h}.jpg`, `${h}.svg`, `${h}.tiff`, `${h}.docx`, `${h}.pdf`, `${h}.ipynb`, `${h}.doc`, `${h}.ppt`, `${h}.xls`, `${h}.odt`, `${h}.odp`, `${h}.ods`, `${h}.rtf`, `${h}-converted.pdf`, `${h}-render.webp`, `${h}-p1.png`, `${h}-p24.png`, `${h}-pages.json`])
      expect(FileName.safeParse(name).success, name).toBe(true)
    const bad = [
      `../${h}.png`, `${h}.png/..`, `x/${h}.png`, `${h.toUpperCase()}.png`, `${h.slice(1)}.png`, `${h}0.png`, `${h}.exe`, `${h}.PNG`, `${h}.jpeg`,
      `${h}-text.txt`, `${h}-render.png`, `${h}-p0.png`, `${h}-p01.png`, `${h}-p1.webp`, `${h}-pages.txt`, h, `${h}.png `, '', `${h}.IPYNB`, `${h}-render.ipynb`, `notebook.ipynb`,
    ]
    for (const name of bad) expect(FileName.safeParse(name).success, name).toBe(false)
  })

  it('names the sha256 only of an original, and the content type of every kind', () => {
    const kind = (name: string) => fileKind(FileName.parse(name))
    expect(kind(`${h}.jpg`)).toEqual({ sha256: h, contentType: 'image/jpeg' })
    expect(kind(`${h}.pdf`)).toEqual({ sha256: h, contentType: 'application/pdf' })
    expect(kind(`${h}.ipynb`)).toEqual({ sha256: h, contentType: 'application/x-ipynb+json' })
    expect(kind(`${h}-render.webp`)).toEqual({ sha256: null, contentType: 'image/webp' })
    expect(kind(`${h}-p3.png`)).toEqual({ sha256: null, contentType: 'image/png' })
    expect(kind(`${h}-converted.pdf`)).toEqual({ sha256: null, contentType: 'application/pdf' })
    expect(kind(`${h}.doc`)).toEqual({ sha256: h, contentType: 'application/msword' })
    expect(kind(`${h}-pages.json`)).toEqual({ sha256: null, contentType: 'application/json' })
  })
})

describe('FilesCheckRequest', () => {
  it('refuses more than LIMITS.checkNames names', () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `${i.toString(16).padStart(64, '0')}.png`)
    expect(FilesCheckRequest.safeParse({ names: names(LIMITS.checkNames) }).success).toBe(true)
    expect(FilesCheckRequest.safeParse({ names: names(LIMITS.checkNames + 1) }).success).toBe(false)
  })
})

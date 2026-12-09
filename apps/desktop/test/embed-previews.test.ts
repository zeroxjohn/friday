// The board canvas's pictures of embeds and file pages (canvas/images.ts, notebook/output/staticCard.ts).
import { afterAll, describe, expect, it, vi } from 'vitest'
import { fileThumb } from '../src/renderer/canvas/images'
import { outputLines, outputText } from '../src/renderer/notebook/output/staticCard'
import type { NbOutput } from '../src/shared/notebook'

let loads = 0
vi.stubGlobal('Image', class { decoding = ''; crossOrigin = ''; src = ''; decode() { loads++; return Promise.resolve() } })
afterAll(() => { vi.unstubAllGlobals() })

/** One synchronous draw of page 2 of each file's card, then the draw's end. The count of pages it had to load. */
async function draw(files: string[]) {
  const before = loads
  for (const f of files) fileThumb(f, false, 2)
  await Promise.resolve()
  return loads - before
}
const cards = (n: number, name: string) => Array.from({ length: n }, (_, i) => name + i)

describe('decoded pages of file cards', () => {
  it('keeps every page of one draw, however many cards, so the next draw loads none', async () => {
    const files = cards(12, 'a')
    expect(await draw(files)).toBe(12)
    expect(await draw(files)).toBe(0)
    expect(await draw(files)).toBe(0)
  })

  it('still drops the least recently drawn pages that no draw in progress needs', async () => {
    await draw(cards(8, 'b'))
    await draw(cards(8, 'c'))
    expect(await draw(cards(8, 'c'))).toBe(0)
    expect(await draw(['b0'])).toBe(1)
  })
})

describe('outputText', () => {
  it('keeps what each line wrote after its last \\r, with no blank lines at the end, and reads an output once', () => {
    const o: NbOutput = { output_type: 'stream', name: 'stdout', text: '10%\r100%\ndone\n\n' }
    expect(outputText(o)).toBe('100%\ndone\n\n')
    expect(outputLines(o)).toEqual(['100%', 'done'])
    expect(outputLines(o)).toBe(outputLines(o))
    expect(outputLines({ ...o, text: o.text + 'more\n' })).toEqual(['100%', 'done', '', 'more'])
  })
})

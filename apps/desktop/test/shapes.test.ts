// A shape and the words written in it are one shape (John, FRID-43): selecting the "friday-board MCP" box, which the
// seed builds as a rectangle grouped with a title and a subtitle text, draws, counts and sends only the rectangle.
import { describe, expect, it } from 'vitest'
import { foldedTexts, selectedShapes, type ShapeLike } from '../src/shared/shapes'
import { askContext } from '../src/renderer/agent/ask'

const rect = (id: string, x: number, y: number, g: string[] = []): ShapeLike => ({ id, type: 'rectangle', x, y, width: 200, height: 80, groupIds: g })
const text = (id: string, x: number, y: number, t: string, o: Partial<ShapeLike> = {}): ShapeLike => ({ id, type: 'text', x, y, width: 120, height: 20, text: t, ...o })

// the seed's box: a rectangle grouped with its title and subtitle
const mcp = [rect('mcp', 0, 0, ['g1']), text('title', 40, 15, 'friday-board MCP', { groupIds: ['g1'] }), text('sub', 40, 45, 'localhost HTTP + stdio shim', { groupIds: ['g1'] })]
// a shape with a bound text, as the canvas makes it
const bound = [rect('lib', 400, 0), text('lib-t', 440, 30, 'Board library', { containerId: 'lib' })]
// a free text that stands alone, and a grouped text outside its group's shape (a caption under it)
const loose = [text('note', 0, 300, 'Dashed: not built yet.'), rect('box', 0, 500, ['g2']), text('caption', 0, 600, 'under the box', { groupIds: ['g2'] })]
const all = [...mcp, ...bound, ...loose]

describe('a shape and its words are one shape', () => {
  it('a click on the seed box (its whole group) is one shape, the rectangle, with its words top to bottom', () => {
    expect(selectedShapes(['mcp', 'title', 'sub'], all)).toEqual([{ id: 'mcp', type: 'rectangle', words: ['friday-board MCP', 'localhost HTTP + stdio shim'] }])
  })

  it('the ask box says the shape\'s words, not "3 shapes", and suggests about it', () => {
    const s = selectedShapes(['mcp', 'title', 'sub'], all).map((x) => ({ type: x.type, text: x.words[0], label: x.words[0] ?? null }))
    expect(askContext(s)).toEqual({ label: 'friday-board MCP', suggestion: 'Explain what friday-board MCP does' })
  })

  it('only the shape gets an outline: its texts are folded into it', () => {
    expect([...foldedTexts(new Set(['mcp', 'title', 'sub']), all)].sort()).toEqual(['sub', 'title'])
  })

  it('a bound text belongs to its container', () => {
    expect(selectedShapes(['lib-t', 'lib'], all)).toEqual([{ id: 'lib', type: 'rectangle', words: ['Board library'] }])
  })

  it('⌘A: every shape once, each with its words; free texts stay texts; a text outside its group\'s shape stays its own', () => {
    const everything = all.filter((e) => !e.containerId).map((e) => e.id)
    expect(selectedShapes(everything, all).map((s) => s.id)).toEqual(['mcp', 'lib', 'note', 'box', 'caption'])
    expect([...foldedTexts(new Set(everything), all)].sort()).toEqual(['sub', 'title'])
  })

  it('a text alone in the selection is not folded: its shape is not selected', () => {
    expect(foldedTexts(new Set(['title']), all).size).toBe(0)
  })
})

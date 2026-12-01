// The Share dialog warns which parts of a board a snapshot link freezes (docs/share.md): "2 notebooks and 1 web page".
import { describe, expect, it } from 'vitest'
import { isLive, liveParts } from '../src/renderer/canvas/live'
import type { Element } from '../src/renderer/canvas/types'

const el = (type: string) => ({ type }) as Element

describe('liveParts', () => {
  it('is null for a board of plain shapes', () => {
    expect(liveParts([el('rectangle'), el('arrow'), el('text')])).toBeNull()
  })
  it('counts each live type in board order, with singular and plural words', () => {
    expect(liveParts([el('web'), el('rectangle')])).toBe('1 web page')
    expect(liveParts([el('notebook'), el('web'), el('notebook')])).toBe('2 notebooks and 1 web page')
    expect(liveParts([el('graph'), el('matrix'), el('matrix'), el('notebook-output')])).toBe('1 graph, 2 matrices and 1 notebook output')
  })
  it('does not take inherited names for element types', () => {
    expect(isLive(el('toString'))).toBe(false)
  })
})

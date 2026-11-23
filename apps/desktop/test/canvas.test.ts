import { describe, expect, it } from 'vitest'
import { elementBounds, hitTest, normalizePoints } from '../src/renderer/canvas/geometry'
import { fromExcalidraw, parseFile, serialize } from '../src/renderer/canvas/io'
import { History, Scene } from '../src/renderer/canvas/scene'
import type { Element, LinearElement } from '../src/renderer/canvas/types'

const rect = (over: Partial<Element> = {}): Element => ({
  id: 'r1', type: 'rectangle', x: 0, y: 0, width: 100, height: 50, angle: 0, seed: 1, version: 1,
  strokeColor: '#000', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid',
  roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false, ...over,
} as Element)

describe('excalidraw import', () => {
  it('maps shapes, text and arrows and drops deleted and unsupported elements', () => {
    const skipped: Record<string, number> = {}
    const out = fromExcalidraw([
      { id: 'a', type: 'rectangle', x: 10, y: 20, width: 30, height: 40, roundness: { type: 3 }, strokeColor: '#e03131' },
      { id: 'b', type: 'arrow', x: 100, y: 100, width: 50, height: 20, points: [[0, 0], [-50, 20]], endArrowhead: 'triangle_outline' },
      { id: 'c', type: 'text', x: 0, y: 0, text: 'hi', fontSize: 28, fontFamily: 5 },
      { id: 'd', type: 'ellipse', isDeleted: true },
      { id: 'e', type: 'image' },
    ], skipped)
    expect(out.map((e) => e.type)).toEqual(['rectangle', 'arrow', 'text'])
    expect(out[0]).toMatchObject({ x: 10, y: 20, rounded: true, strokeColor: '#e03131' })
    const arrow = out[1] as LinearElement
    // points are re-anchored so the box starts at the leftmost point
    expect(arrow.x).toBe(50)
    expect(arrow.points).toEqual([[50, 0], [0, 20]])
    expect(arrow.endArrowhead).toBe('triangle')
    expect(out[2]).toMatchObject({ fontFamily: 'hand', fontSize: 28 })
    expect(skipped).toEqual({ image: 1 })
  })

  it('reads a friday file back exactly', () => {
    const els = [rect()]
    const loaded = parseFile(serialize(els, { scrollX: 1, scrollY: 2, zoom: 3 }))
    expect(loaded.format).toBe('friday')
    expect(loaded.elements).toEqual(els)
    expect(loaded.viewport).toEqual({ scrollX: 1, scrollY: 2, zoom: 3 })
  })

  it('rejects files that are not drawings', () => {
    expect(() => parseFile('{"hello":1}')).toThrow(/not a friday or Excalidraw/)
    expect(() => parseFile('nope')).toThrow(/not valid JSON/)
  })
})

describe('geometry', () => {
  it('hits the outline of an unfilled rectangle but not its middle', () => {
    const r = rect()
    expect(hitTest(r, 0, 25, 4)).toBe(true)
    expect(hitTest(r, 50, 25, 4)).toBe(false)
    expect(hitTest({ ...r, backgroundColor: '#fff' }, 50, 25, 4)).toBe(true)
  })

  it('includes rotation in bounds', () => {
    const b = elementBounds(rect({ angle: Math.PI / 2 }))
    expect(b.minX).toBeCloseTo(25)
    expect(b.maxX).toBeCloseTo(75)
    expect(b.minY).toBeCloseTo(-25)
  })

  it('keeps a rotated line in place when its points are re-anchored', () => {
    const line = { ...rect({ type: 'line' as never, angle: 0.7 }), points: [[-10, -10], [40, 20]], startArrowhead: null, endArrowhead: null } as unknown as LinearElement
    const before = line.points.map(([x, y]) => world(line, x, y))
    const n = normalizePoints(line)
    const after = n.points.map(([x, y]) => world(n, x, y))
    after.forEach((p, i) => { expect(p[0]).toBeCloseTo(before[i][0]); expect(p[1]).toBeCloseTo(before[i][1]) })
  })
})

function world(el: Element, px: number, py: number) {
  const cx = el.x + el.width / 2, cy = el.y + el.height / 2
  const x = el.x + px - cx, y = el.y + py - cy
  return [cx + x * Math.cos(el.angle) - y * Math.sin(el.angle), cy + x * Math.sin(el.angle) + y * Math.cos(el.angle)]
}

describe('history', () => {
  it('undoes and redoes add, update, delete and reorder', () => {
    const s = new Scene(), h = new History()
    h.reset(s)
    s.add(rect({ id: 'a' }), rect({ id: 'b' }))
    h.commit(s, ['a'])
    s.update('a', { x: 99 })
    h.commit(s, ['a'])
    s.reorder(new Set(['a']), 'front')
    h.commit(s, ['a'])
    s.remove(['b'])
    h.commit(s, [])
    expect(s.elements.map((e) => e.id)).toEqual(['a'])
    h.undo(s)
    expect(s.elements.map((e) => e.id)).toEqual(['b', 'a'])
    h.undo(s)
    expect(s.elements.map((e) => e.id)).toEqual(['a', 'b'])
    expect(h.undo(s)).toEqual(['a'])
    expect(s.get('a')!.x).toBe(0)
    h.undo(s)
    expect(s.elements).toEqual([])
    h.redo(s); h.redo(s); h.redo(s); h.redo(s)
    expect(s.elements.map((e) => e.id)).toEqual(['a'])
    expect(s.get('a')!.x).toBe(99)
    expect(h.canRedo).toBe(false)
  })

  it('records nothing when nothing changed', () => {
    const s = new Scene(), h = new History()
    h.reset(s)
    expect(h.commit(s, [])).toBe(false)
    expect(h.canUndo).toBe(false)
  })
})

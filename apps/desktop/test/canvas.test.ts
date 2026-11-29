import { describe, expect, it } from 'vitest'
import { bindingTarget, globalPoints, placeBoundEnds } from '../src/renderer/canvas/binding'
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
      { id: 'e', type: 'embeddable' },
    ], skipped)
    expect(out.map((e) => e.type)).toEqual(['rectangle', 'arrow', 'text'])
    expect(out[0]).toMatchObject({ x: 10, y: 20, rounded: true, strokeColor: '#e03131' })
    const arrow = out[1] as LinearElement
    // points are re-anchored so the box starts at the leftmost point
    expect(arrow.x).toBe(50)
    expect(arrow.points).toEqual([[50, 0], [0, 20]])
    expect(arrow.endArrowhead).toBe('triangle')
    expect(out[2]).toMatchObject({ fontFamily: 'hand', fontSize: 28 })
    expect(skipped).toEqual({ embeddable: 1 })
  })

  it('maps an image element with its file id and mirror, and reads the files map', () => {
    const loaded = parseFile(JSON.stringify({
      type: 'excalidraw', elements: [{ id: 'i', type: 'image', x: 1, y: 2, width: 30, height: 20, fileId: 'abc', scale: [-1, 1] }],
      files: { abc: { id: 'abc', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' }, bad: { id: 'bad', dataURL: 'http://x' } },
    }))
    expect(loaded.elements[0]).toMatchObject({ type: 'image', fileId: 'abc', status: 'saved', scale: [-1, 1], width: 30, height: 20 })
    expect(Object.keys(loaded.files ?? {})).toEqual(['abc'])
  })

  it('writes and reads the files map of a friday file', () => {
    const files = { f: { id: 'f', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' } }
    const loaded = parseFile(serialize([rect()], { scrollX: 0, scrollY: 0, zoom: 1 }, files))
    expect(loaded.files).toEqual(files)
    expect(JSON.parse(serialize([rect()], { scrollX: 0, scrollY: 0, zoom: 1 }, {}))).not.toHaveProperty('files')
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

  it('a take is no undo step: undo skips it and keeps what another device wrote', () => {
    const s = new Scene(), h = new History()
    h.reset(s)
    s.add(rect({ id: 'mine' }))
    h.commit(s, ['mine'])
    // another device adds an element and the page takes it
    s.replaceAll([...s.elements, rect({ id: 'theirs' })])
    h.take(s, ['theirs'])
    expect(h.commit(s, [])).toBe(false)
    h.undo(s)
    expect(s.elements.map((e) => e.id)).toEqual(['theirs'])
    expect(h.canUndo).toBe(false)
    // back where it was: under the element that came after it
    h.redo(s)
    expect(s.elements.map((e) => e.id)).toEqual(['mine', 'theirs'])
  })

  it('a step forgets an element another device wrote since, and a step left empty is dropped', () => {
    const s = new Scene(), h = new History()
    h.reset(s)
    s.add(rect({ id: 'a' }), rect({ id: 'b' }))
    h.commit(s, [])
    s.update('a', { x: 10 })
    h.commit(s, ['a'])
    s.update('a', { x: 20 })
    s.update('b', { x: 20 })
    h.commit(s, ['a', 'b'])
    // another device moves a
    s.replaceAll([rect({ id: 'a', x: 500 }), s.get('b')!])
    h.take(s, ['a'])
    h.undo(s)
    expect([s.get('a')!.x, s.get('b')!.x]).toEqual([500, 0])
    // the step that held only a is gone, so the next undo is the one that made both
    h.undo(s)
    expect(s.elements.map((e) => e.id)).toEqual(['a'])
    expect(s.get('a')!.x).toBe(500)
    expect(h.canUndo).toBe(false)
    h.redo(s); h.redo(s)
    expect([s.get('a')!.x, s.get('b')!.x]).toEqual([500, 20])
    expect(h.canRedo).toBe(false)
  })

  it('undo does not bring back an element another device deleted', () => {
    const s = new Scene(), h = new History()
    h.reset(s)
    s.add(rect({ id: 'a' }), rect({ id: 'b' }))
    h.commit(s, [])
    s.update('a', { x: 10 })
    s.update('b', { x: 10 })
    h.commit(s, [])
    s.replaceAll([s.get('b')!])
    h.take(s, ['a'])
    h.undo(s)
    expect(s.elements.map((e) => [e.id, e.x])).toEqual([['b', 0]])
  })

  it('undo of a reorder keeps an element another device added after it', () => {
    const s = new Scene(), h = new History()
    h.reset(s)
    s.add(rect({ id: 'a' }), rect({ id: 'b' }))
    h.commit(s, [])
    s.reorder(new Set(['a']), 'front')
    h.commit(s, ['a'])
    s.replaceAll([...s.elements, rect({ id: 'theirs' })])
    h.take(s, ['theirs'])
    h.undo(s)
    expect(s.elements.map((e) => e.id)).toEqual(['a', 'b', 'theirs'])
    h.redo(s)
    expect(s.elements.map((e) => e.id)).toEqual(['b', 'a', 'theirs'])
  })

  it('a take leaves a change in progress for the next commit', () => {
    const s = new Scene(), h = new History()
    h.reset(s)
    s.add(rect({ id: 'a' }))
    h.commit(s, [])
    s.update('a', { x: 7 })
    s.replaceAll([...s.elements, rect({ id: 'theirs' })])
    h.take(s, ['theirs'])
    expect(h.commit(s, ['a'])).toBe(true)
    h.undo(s)
    expect(s.elements.map((e) => [e.id, e.x])).toEqual([['a', 0], ['theirs', 0]])
  })

  it('records nothing when nothing changed', () => {
    const s = new Scene(), h = new History()
    h.reset(s)
    expect(h.commit(s, [])).toBe(false)
    expect(h.canUndo).toBe(false)
  })
})

describe('arrow binding', () => {
  const x = (id: string, x: number) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 80, angle: 0, strokeWidth: 2, roughness: 0, groupIds: [], roundness: null })
  const arrow = (startBinding: unknown, endBinding: unknown) => ({ id: 'a', type: 'arrow', x: 106, y: 40, width: 188, height: 0, angle: 0, strokeWidth: 2, groupIds: [], points: [[0, 0], [188, 0]], startBinding, endBinding })

  it('imports v2 and migrates v1 Excalidraw bindings', () => {
    const v2 = fromExcalidraw([x('r1', 0), x('r2', 300), arrow({ elementId: 'r1', mode: 'orbit', fixedPoint: [0.5, 0.5] }, { elementId: 'r2', mode: 'inside', fixedPoint: [0.2, 0.5] })])[2] as LinearElement
    expect(v2.startBinding).toEqual({ elementId: 'r1', mode: 'orbit', fixedPoint: [0.5, 0.5] })
    expect(v2.endBinding).toEqual({ elementId: 'r2', mode: 'inside', fixedPoint: [0.2, 0.5] })
    const v1 = fromExcalidraw([x('r1', 0), x('r2', 300), arrow({ elementId: 'r1', focus: 0, gap: 6 }, { elementId: 'missing', focus: 0, gap: 6 })])[2] as LinearElement
    // the start is next to r1's right side midpoint, so it aims there
    expect(v1.startBinding).toEqual({ elementId: 'r1', mode: 'orbit', fixedPoint: [1, 0.5] })
    expect(v1.endBinding).toBeNull()
  })

  it('places orbit ends on the outline plus the gap, toward the other focus', () => {
    const [r1, r2] = fromExcalidraw([x('r1', 0), x('r2', 300)])
    const a = fromExcalidraw([arrow(null, null)])[0] as LinearElement
    const bound = placeBoundEnds({ ...a, startBinding: { elementId: 'r1', mode: 'orbit', fixedPoint: [0.5, 0.5] }, endBinding: { elementId: 'r2', mode: 'orbit', fixedPoint: [0.5, 0.5] } }, (id) => (id === 'r1' ? r1 : r2))
    const [s, e] = globalPoints(bound)
    expect(s[0]).toBeCloseTo(106, 1)
    expect(e[0]).toBeCloseTo(294, 1)
    expect(s[1]).toBeCloseTo(40, 1)
    expect(e[1]).toBeCloseTo(40, 1)
  })

  it('binds to the closest outline within reach, not to shapes far away', () => {
    const els = fromExcalidraw([x('r1', 0), x('r2', 300)])
    expect(bindingTarget(els, 110, 40, 1)?.id).toBe('r1')
    expect(bindingTarget(els, 290, 40, 1)?.id).toBe('r2')
    expect(bindingTarget(els, 200, 40, 1)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { boardBounds, fitBounds, MINIMAP_PAD, union, viewBounds } from '../src/renderer/canvas/minimap'
import type { Element } from '../src/renderer/canvas/types'

const rect = (over: Partial<Element> = {}): Element => ({
  id: 'r' + Math.random(), type: 'rectangle', x: 0, y: 0, width: 100, height: 50, angle: 0, seed: 1, version: 1,
  strokeColor: '#000', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid',
  roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false, ...over,
} as Element)

// world -> minimap px
const at = (f: { scale: number; x: number; y: number }, x: number, y: number) => [x * f.scale + f.x, y * f.scale + f.y]

describe('minimap fit', () => {
  it('has no board box for an empty board, so the fit is the viewport alone', () => {
    expect(boardBounds([])).toBeNull()
    const v = viewBounds({ scrollX: 0, scrollY: 0, zoom: 1 }, 1440, 900)
    const f = fitBounds(union(null, v), 208, 144)
    const [x0, y0] = at(f, v.minX, v.minY), [x1, y1] = at(f, v.maxX, v.maxY)
    expect(x0).toBeGreaterThanOrEqual(MINIMAP_PAD - 1e-9)
    expect(x1).toBeLessThanOrEqual(208 - MINIMAP_PAD + 1e-9)
    expect(y0).toBeGreaterThanOrEqual(MINIMAP_PAD - 1e-9)
    expect(y1).toBeLessThanOrEqual(144 - MINIMAP_PAD + 1e-9)
  })

  it('takes the board and the viewport together, centred, keeping the shape', () => {
    const b = boardBounds([rect({ x: 0, y: 0 }), rect({ x: 900, y: 400, width: 100, height: 100 })])!
    expect(b).toEqual({ minX: 0, minY: 0, maxX: 1000, maxY: 500 })
    const v = viewBounds({ scrollX: -2000, scrollY: 0, zoom: 2 }, 400, 300)
    expect([v.minX, v.minY + 0, v.maxX, v.maxY]).toEqual([2000, 0, 2200, 150])
    const f = fitBounds(union(b, v), 208, 144)
    const [x0] = at(f, 0, 0), [x1] = at(f, 2200, 0)
    expect(x0).toBeCloseTo(MINIMAP_PAD)
    expect(x1).toBeCloseTo(208 - MINIMAP_PAD)
  })

  it('fits a very wide board to the width and a very tall one to the height, centred on the other axis', () => {
    const wide = fitBounds({ minX: 0, minY: 0, maxX: 100000, maxY: 10 }, 208, 144)
    expect(at(wide, 0, 5)[0]).toBeCloseTo(MINIMAP_PAD)
    expect(at(wide, 0, 5)[1]).toBeCloseTo(72)
    expect(at(wide, 100000, 5)[0]).toBeCloseTo(208 - MINIMAP_PAD)
    const tall = fitBounds({ minX: 0, minY: 0, maxX: 10, maxY: 100000 }, 208, 144)
    expect(at(tall, 5, 0)[0]).toBeCloseTo(104)
    expect(at(tall, 5, 0)[1]).toBeCloseTo(MINIMAP_PAD)
    expect(at(tall, 5, 100000)[1]).toBeCloseTo(144 - MINIMAP_PAD)
  })

  it('gives a single element, or a zero-size one, a finite fit', () => {
    const one = boardBounds([rect({ x: 50, y: 60, width: 0, height: 0 })])!
    const f = fitBounds(one, 208, 144)
    expect(Number.isFinite(f.scale) && f.scale > 0).toBe(true)
    expect(at(f, 50, 60).map((n) => Math.round(n))).toEqual([104, 72])
  })
})

import { describe, expect, it } from 'vitest'
import { assignLayers } from '../src/renderer/canvas/layers'
import type { Bounds } from '../src/renderer/canvas/types'

const box = (x: number, y: number, w = 10, h = 10): Bounds => ({ minX: x, minY: y, maxX: x + w, maxY: y + h })
// 'p' is any element drawn through the dark filter, 'i' an image drawn with none
const layers = (items: [string, Bounds][], pad = 0) => [...assignLayers(items.map((i) => i[1]), items.map((i) => i[0] === 'i'), pad)]

describe('assignLayers', () => {
  it('keeps everything on layer 0 and images on layer 1 when nothing overlaps an image', () => {
    expect(layers([['p', box(0, 0)], ['p', box(50, 0)], ['i', box(100, 0)], ['p', box(150, 0)]])).toEqual([0, 0, 1, 0])
  })

  it('puts a shape drawn after an image above it, and one drawn before it below it', () => {
    expect(layers([['p', box(0, 0)], ['i', box(5, 5)], ['p', box(8, 8)]])).toEqual([0, 1, 2])
  })

  it('stacks alternating overlaps one layer each, so the order of drawing stays the order of the picture', () => {
    expect(layers([['p', box(0, 0)], ['i', box(2, 2)], ['p', box(4, 4)], ['i', box(6, 6)], ['p', box(8, 8)]])).toEqual([0, 1, 2, 3, 4])
  })

  it('lifts a later shape over an earlier one that was lifted, even when it misses the image', () => {
    // b overlaps the image and goes above it; c overlaps only b, and was drawn after b, so it is above b too
    expect(layers([['i', box(0, 0)], ['p', box(8, 8)], ['p', box(16, 16)]])).toEqual([1, 2, 2])
    // d overlaps nothing that was lifted: it stays down
    expect(layers([['i', box(0, 0)], ['p', box(8, 8)], ['p', box(40, 40)]])).toEqual([1, 2, 0])
  })

  it('keeps two images that overlap in order, the later one above', () => {
    expect(layers([['p', box(0, 0)], ['i', box(2, 2)], ['i', box(4, 4)]])).toEqual([0, 1, 1])
    expect(layers([['i', box(0, 0)], ['p', box(2, 2)], ['i', box(4, 4)]])).toEqual([1, 2, 3])
  })

  it('counts elements that come within pad of each other as overlapping', () => {
    expect(layers([['i', box(0, 0)], ['p', box(12, 0)]], 0)).toEqual([1, 0])
    expect(layers([['i', box(0, 0)], ['p', box(12, 0)]], 3)).toEqual([1, 2])
  })

  it('stops at layer 5 and keeps the kind of every layer', () => {
    const items: [string, Bounds][] = Array.from({ length: 12 }, (_, n) => [n % 2 ? 'i' : 'p', box(n, n)])
    const out = layers(items)
    expect(Math.max(...out)).toBeLessThanOrEqual(5)
    out.forEach((l, n) => expect(l % 2).toBe(n % 2))
    // order still never goes down: each element is on the layer of the one before it or above
    expect(out.every((l, n) => !n || l >= out[n - 1] - 1)).toBe(true)
  })
})

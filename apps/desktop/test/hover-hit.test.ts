import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cachedBounds, elementBounds, hitTest } from '../src/renderer/canvas/geometry'
import type { Element, TextElement } from '../src/renderer/canvas/types'

// a canvas that makes every character `em` px wide and counts how often it is asked
let em = 10
let calls = 0
const fonts = new EventTarget()
vi.stubGlobal('document', {
  fonts,
  createElement: () => ({ getContext: () => ({ font: '', measureText: (s: string) => (calls++, { width: s.length * em }) }) }),
})
// after the stub: boundText listens for late fonts as soon as it loads
const { labelHit, layoutBoundText, movedBoundText } = await import('../src/renderer/canvas/boundText')

const rect = (over: Partial<Element> = {}): Element => ({
  id: 'r', type: 'rectangle', x: 100, y: 100, width: 210, height: 110, angle: 0, seed: 1, version: 1,
  strokeColor: '#000', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid',
  roughness: 1, opacity: 100, rounded: false, groupIds: [], locked: false, ...over,
} as Element)
// each test writes its own words, so no test reads a width another one cached
let n = 0
const label = (over: Partial<TextElement> = {}): TextElement => ({
  ...rect(), id: 't', type: 'text', containerId: 'r', text: 'abcd ' + ++n, fontSize: 20, fontFamily: 'hand',
  textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25, x: 105, y: 105, width: 200, height: 25, ...over,
} as TextElement)

beforeEach(() => { calls = 0; em = 10 })

describe('labelHit', () => {
  it('hits only the written part, by alignment', () => {
    // six or seven characters, 10 px each, in a 200 px box at x 105, y 105 to 130
    for (const [textAlign, from] of [['left', 105], ['center', 205], ['right', 305]] as const) {
      const t = label({ textAlign })
      const w = t.text.length * 10
      const x0 = textAlign === 'left' ? from : textAlign === 'center' ? from - w / 2 : from - w
      expect(labelHit(t, x0 + 1, 117), textAlign).toBe(true)
      expect(labelHit(t, x0 + w - 1, 117), textAlign).toBe(true)
      expect(labelHit(t, x0 - 1, 117), textAlign).toBe(false)
      expect(labelHit(t, x0 + w + 1, 117), textAlign).toBe(false)
    }
  })

  it('turns with its shape', () => {
    const t = label({ angle: Math.PI / 2 })
    expect(labelHit(t, 205, 117.5 + 25)).toBe(true)
    expect(labelHit(t, 205 + 40, 117.5)).toBe(false)
  })

  it('measures nothing above or below the box', () => {
    const t = label()
    expect(labelHit(t, 205, 104)).toBe(false)
    expect(labelHit(t, 205, 131)).toBe(false)
    expect(calls).toBe(0)
  })

  it('measures a text once, until what it wraps by changes or a font arrives', () => {
    const t = label({ textAlign: 'left' })
    expect(labelHit(t, 200, 117)).toBe(false)
    const first = calls
    expect(first).toBeGreaterThan(0)
    for (let i = 0; i < 20; i++) labelHit(t, 200, 117)
    // a moved or recoloured copy is the same text
    labelHit({ ...t, x: 0, strokeColor: '#f00' }, 20, 117)
    expect(calls).toBe(first)

    labelHit({ ...t, fontSize: 24 }, 200, 117)
    expect(calls).toBeGreaterThan(first)

    em = 20
    fonts.dispatchEvent(new Event('loadingdone'))
    expect(labelHit(t, 200, 117)).toBe(true)
  })

  it('shares the widest line with the layout', () => {
    const { text } = layoutBoundText(rect(), label())
    const laid = calls
    labelHit(text, text.x + text.width / 2, text.y + 1)
    layoutBoundText(rect({ x: 400 }), text)
    expect(calls).toBe(laid)
  })
})

describe('movedBoundText', () => {
  it('shifts a label to where a layout would put it', () => {
    for (const type of ['rectangle', 'ellipse', 'diamond'] as const) {
      for (const angle of [0, 0.7]) {
        const from = rect({ type, angle, width: 300, height: 200 } as Partial<Element>)
        const { container, text } = layoutBoundText(from, label())
        const to = { ...container, x: container.x + 33.25, y: container.y - 71.5 }
        const shifted = movedBoundText(container, to, text)!
        const laid = layoutBoundText(to, text).text
        expect(shifted.x).toBeCloseTo(laid.x, 8)
        expect(shifted.y).toBeCloseTo(laid.y, 8)
        expect([shifted.width, shifted.height, shifted.angle, shifted.version]).toEqual([laid.width, laid.height, laid.angle, laid.version])
      }
    }
  })

  it('keeps the same label when the shape did not move, and asks for a layout when more than x and y changed', () => {
    const c = rect(), t = label()
    expect(movedBoundText(c, { ...c, version: 2 }, t)).toBe(t)
    expect(movedBoundText(c, { ...c, width: 300 }, t)).toBeNull()
    expect(movedBoundText(c, { ...c, height: 300 }, t)).toBeNull()
    expect(movedBoundText(c, { ...c, angle: 1 }, t)).toBeNull()
  })
})

describe('cachedBounds', () => {
  it('is elementBounds, kept for the element object', () => {
    const r = rect({ angle: 0.4 })
    expect(cachedBounds(r)).toEqual(elementBounds(r))
    expect(cachedBounds(r)).toBe(cachedBounds(r))
    expect(cachedBounds({ ...r, x: 500 }).minX).toBeCloseTo(cachedBounds(r).minX + 400)
  })

  it('gives hitTest the new box of a changed element', () => {
    const r = rect()
    expect(hitTest(r, 100, 150, 4)).toBe(true)
    expect(hitTest({ ...r, x: 500 }, 100, 150, 4)).toBe(false)
    expect(hitTest({ ...r, x: 500 }, 500, 150, 4)).toBe(true)
  })
})

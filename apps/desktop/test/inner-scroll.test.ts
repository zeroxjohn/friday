import { describe, expect, it, vi } from 'vitest'
import { wheelInScroller } from '../src/renderer/canvas/innerScroll'

type Box = { nodeType: 1; parentElement: Box | null; scrollHeight: number; clientHeight: number; scrollWidth: number; clientWidth: number; style: { overflowX: string; overflowY: string } }
const box = (parent: Box | null, over: Partial<Box> = {}): Box =>
  ({ nodeType: 1, parentElement: parent, scrollHeight: 100, clientHeight: 100, scrollWidth: 100, clientWidth: 100, style: { overflowX: 'visible', overflowY: 'visible' }, ...over })
const wheel = (target: Box, over: Partial<WheelEvent> = {}) =>
  ({ target: target as unknown as EventTarget, deltaX: 0, deltaY: 40, ctrlKey: false, metaKey: false, shiftKey: false, ...over })

describe('wheelInScroller', () => {
  vi.stubGlobal('getComputedStyle', (n: Box) => n.style)
  const layer = box(null)
  const card = box(layer)
  const body = box(card, { scrollHeight: 600, clientHeight: 200, style: { overflowX: 'hidden', overflowY: 'auto' } })
  const text = box(body)

  it('keeps a wheel over a scrolling card body in the card, at its ends too, so the board does not pan', () => {
    expect(wheelInScroller(wheel(text), layer as unknown as Element)).toBe(true)
    expect(wheelInScroller(wheel(text, { deltaY: -40 }), layer as unknown as Element)).toBe(true)
  })
  it('lets a pinch zoom the board', () => {
    expect(wheelInScroller(wheel(text, { ctrlKey: true }), layer as unknown as Element)).toBe(false)
  })
  it('lets the wheel pan the board over a card whose content fits', () => {
    const fits = box(card, { style: { overflowX: 'hidden', overflowY: 'auto' } })
    expect(wheelInScroller(wheel(box(fits)), layer as unknown as Element)).toBe(false)
  })
  it('gives a sideways wheel to a strip that scrolls sideways, and an up-down wheel to the board', () => {
    const strip = box(card, { scrollWidth: 900, clientWidth: 300, style: { overflowX: 'auto', overflowY: 'hidden' } })
    expect(wheelInScroller(wheel(box(strip), { deltaX: 40, deltaY: 2 }), layer as unknown as Element)).toBe(true)
    expect(wheelInScroller(wheel(box(strip)), layer as unknown as Element)).toBe(false)
  })
})

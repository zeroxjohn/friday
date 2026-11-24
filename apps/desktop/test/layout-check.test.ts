import { describe, expect, it } from 'vitest'
import { Diagram, type Measure } from '../src/renderer/boards/seeds/diagram'
import { checkLayout } from '../src/renderer/boards/seeds/layoutCheck'
import type { LinearElement } from '../src/renderer/canvas/types'

// The layout check must catch each kind of crowding it is there for. Each case is the smallest board that breaks
// one rule; the same board with room passes.
const measure: Measure = (text, size) => {
  const lines = text.split('\n')
  return { width: Math.ceil(Math.max(...lines.map((l) => l.length)) * size * 0.55), height: Math.ceil(lines.length * size * 1.25) }
}
const diagram = () => new Diagram(measure, {
  stroke: '#1e1e1e', fill: '#ffffff', fillStyle: 'solid', ink: '#1e1e1e', subInk: '#6b6b6b', strokeStyle: 'solid',
  strokeWidth: 2, roughness: 1, font: 'hand', size: 28, shape: 'rectangle',
})
const rules = (d: Diagram) => checkLayout(d.elements, measure).map((v) => v.rule)

describe('layout check', () => {
  it('passes two boxes with room and a labelled arrow between them', () => {
    const d = diagram()
    d.box('a', 0, 0, 200, 120, 'A')
    d.box('b', 480, 0, 200, 120, 'B')
    d.arrow('a', 'b', { label: 'calls' })
    expect(checkLayout(d.elements, measure)).toEqual([])
  })

  it('fails two boxes closer than the gap, and two that overlap', () => {
    const d = diagram()
    d.box('a', 0, 0, 200, 120, 'A')
    d.box('b', 230, 0, 200, 120, 'B')
    expect(rules(d)).toEqual(['gap'])
    const e = diagram()
    e.box('a', 0, 0, 200, 120, 'A')
    e.box('b', 100, 60, 200, 120, 'B')
    expect(rules(e)).toContain('overlap')
  })

  it('fails text too close to a box, inside it or outside it, measured again rather than trusted', () => {
    const d = diagram()
    d.box('a', 0, 0, 200, 60, 'A long title')
    expect(rules(d)).toContain('inset')
    const e = diagram()
    e.box('a', 0, 0, 200, 120, 'A')
    e.text(220, 0, 'note')
    expect(rules(e)).toEqual(['gap'])
    const f = diagram()
    f.box('a', 0, 0, 200, 120, 'A')
    const t = f.text(260, 0, 'note')
    t.width = 1
    expect(checkLayout(f.elements, measure)).toEqual([])
    t.x = 230
    expect(rules(f)).toEqual(['gap'])
  })

  it('fails an arrow label crowding the boxes, and one too close to its own arrow', () => {
    const d = diagram()
    d.box('a', 0, 0, 200, 120, 'A')
    d.box('b', 320, 0, 200, 120, 'B')
    d.arrow('a', 'b', { label: 'label' })
    expect(rules(d)).toEqual(['gap', 'gap'])
    const e = diagram()
    e.box('a', 0, 0, 200, 120, 'A')
    e.box('b', 480, 0, 200, 120, 'B')
    e.arrow('a', 'b', { label: 'calls' })
    e.elements[e.elements.length - 1].y += 14
    expect(rules(e)).toEqual(['label'])
  })

  it('fails an arrow that crosses or grazes a box it is not bound to', () => {
    const d = diagram()
    d.box('a', 0, 0, 200, 120, 'A')
    d.box('mid', 300, 20, 120, 80, 'M')
    d.box('b', 520, 0, 200, 120, 'B')
    d.arrow('a', 'b')
    expect(rules(d)).toContain('clear')
  })

  it('fails an arrow that is not bound at both ends', () => {
    const d = diagram()
    d.box('a', 0, 0, 200, 120, 'A')
    d.box('b', 480, 0, 200, 120, 'B')
    const a = d.arrow('a', 'b') as LinearElement
    a.endBinding = null
    expect(rules(d)).toEqual(['unbound'])
  })

  it('fails any monospace text', () => {
    const d = diagram()
    d.text(0, 0, 'board_read()', { font: 'code' })
    expect(rules(d)).toEqual(['monospace'])
  })

  it('lets an arrow leave the frame that holds its start, and checks boxes against the frame edges', () => {
    const d = diagram()
    d.frame('f', 0, 0, 300, 300, 'Frame', { fill: '#f7f7f4', stroke: '#f7f7f4' })
    d.box('a', 50, 120, 200, 120, 'A')
    d.box('b', 600, 120, 200, 120, 'B')
    d.arrow('a', 'b', { label: 'out' })
    expect(checkLayout(d.elements, measure)).toEqual([])
    const e = diagram()
    e.frame('f', 0, 0, 300, 300, 'Frame')
    e.box('a', 20, 120, 200, 120, 'A')
    expect(rules(e)).toEqual(['gap'])
  })
})

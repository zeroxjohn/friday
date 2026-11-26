// The diagram plan's schema: what a planner may say, and the mistakes it gets back as fixable messages.
import { describe, expect, it } from 'vitest'
import { DiagramPlan, PLAN_JSON_SCHEMA, parsePlan } from '../src/main/diagram/plan'
import { FOUNDATIONS, K4 } from './fixtures/plans'

describe('the diagram plan', () => {
  it('takes the 4-node graph and the Foundations explainer, with defaults filled in', () => {
    const k4 = parsePlan(K4)
    expect(k4.ok).toBe(true)
    if (k4.ok) {
      expect(k4.plan.groups).toEqual([])
      expect(k4.plan.sections[0].nodes.every((n) => n.role === 'plain' && n.shape === 'rectangle')).toBe(true)
    }
    const f = parsePlan(FOUNDATIONS)
    expect(f.ok).toBe(true)
    if (f.ok) expect(f.plan.sections[0].nodes.map((n) => n.picture?.kind)).toEqual(['token', 'vector', 'network', 'dot', 'bars', 'loop'])
  })

  it('has no coordinates anywhere: the plan says what, the layout engine says where', () => {
    const text = JSON.stringify(PLAN_JSON_SCHEMA)
    for (const word of ['"x"', '"y"', '"width"', '"height"', '"points"']) expect(text).not.toContain(word)
  })

  it('refuses words that do not fit a box, so paragraphs go into the note', () => {
    const r = parsePlan({ sections: [{ id: 's', nodes: [{ id: 'n', label: 'A label that is much longer than forty characters' }] }] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0]).toMatch(/sections\.0\.nodes\.0\.label/)
  })

  it('names each broken reference: an edge to nowhere, a self-loop, a group across sections, a duplicate id', () => {
    const r = parsePlan({
      sections: [{ id: 's1', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }, { id: 's2', nodes: [{ id: 'a', label: 'again' }, { id: 'c', label: 'C' }] }],
      edges: [{ from: 'a', to: 'zz' }, { from: 'b', to: 'b' }, { from: 'b', to: 'c' }],
      groups: [{ id: 'g', label: 'G', nodes: ['b', 'c'] }],
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    const all = r.errors.join('\n')
    expect(all).toContain('duplicate id a')
    expect(all).toContain('names no node: zz')
    expect(all).toContain('joins a node to itself')
    expect(all).toContain('joins two sections')
    expect(all).toContain('group g spans sections')
  })

  it('checks a picture against itself: one id per token piece, dot vectors of one length, a square attention grid', () => {
    const node = (picture: unknown) => ({ sections: [{ id: 's', nodes: [{ id: 'n', label: 'N', picture }] }] })
    expect(parsePlan(node({ kind: 'token', pieces: ['eat', 'ing'], ids: [1] })).ok).toBe(false)
    expect(parsePlan(node({ kind: 'dot', a: [1, 2], b: [1, 2, 3] })).ok).toBe(false)
    expect(parsePlan(node({ kind: 'grid', tokens: ['a', 'b'], scores: [[1, 0], [0]] })).ok).toBe(false)
    expect(parsePlan(node({ kind: 'bars', scores: [2, 1, 0.1] })).ok).toBe(true)
    expect(parsePlan(node({ kind: 'mystery' })).ok).toBe(false)
  })

  it('allows at most 40 boxes', () => {
    const nodes = Array.from({ length: 10 }, (_, i) => ({ id: 'n' + i, label: 'N' }))
    const sections = Array.from({ length: 5 }, (_, s) => ({ id: 's' + s, nodes: nodes.map((n) => ({ ...n, id: n.id + '_' + s })) }))
    expect(DiagramPlan.safeParse({ sections }).success).toBe(false)
  })
})

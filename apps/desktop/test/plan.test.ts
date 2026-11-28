// The diagram plan's schema: what a planner may say, and the mistakes it gets back as fixable messages.
import { describe, expect, it } from 'vitest'
import { DiagramPlan, PLAN_JSON_SCHEMA, TEXT_LIMITS, parsePlan } from '../src/main/diagram/plan'
import { COORDINATOR_DRAW_RULES, DRAWER_INSTRUCTIONS, PLANNER_INSTRUCTIONS } from '../src/main/diagram/prompts'
import { FOUNDATIONS, INFO_GAIN, K4 } from './fixtures/plans'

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
    // a graph's x, y and points are maths ranges and points on its own axes, never board places
    const text = JSON.stringify(PLAN_JSON_SCHEMA, (k, v) => (k === 'graph' ? undefined : v))
    for (const word of ['"x"', '"y"', '"width"', '"height"', '"points"']) expect(text).not.toContain(word)
  })

  it("explains an operation on the person's data with their real values: the chat computes them, the planner copies them, the plan says where they come from", () => {
    expect(COORDINATOR_DRAW_RULES).toMatch(/compute first, then draw/)
    expect(COORDINATOR_DRAW_RULES).toMatch(/sums to 1/)
    expect(PLANNER_INSTRUCTIONS).toMatch(/Copy those values exactly/)
    expect(PLANNER_INSTRUCTIONS).toMatch(/chain of live matrices/)
    expect(PLANNER_INSTRUCTIONS).toMatch(/real-data rule wins over the research, three-texts and section 0 rules/)
    expect(PLANNER_INSTRUCTIONS).toMatch(/except on a board that explains an operation on the person's data/)
    expect(COORDINATOR_DRAW_RULES).toMatch(/real values win over the explainer rules/)
    expect(DRAWER_INSTRUCTIONS).toMatch(/Never change a number/)
    expect(JSON.stringify(PLAN_JSON_SCHEMA.properties)).toContain('"data"')
    const r = parsePlan({ data: 'makemore names.txt: first 6 of 228146 rows', sections: [{ id: 's', nodes: [{ id: 'n', label: 'x_enc' }] }] })
    expect(r.ok && r.plan.data).toBe('makemore names.txt: first 6 of 228146 rows')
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

  it('takes a live graph or matrix in place of a picture, and checks its spec', () => {
    const node = (extra: Record<string, unknown>) => ({ sections: [{ id: 's', nodes: [{ id: 'n', label: 'N', ...extra }] }] })
    const graph = { x: [-3, 3], y: [-1, 3], plots: [{ kind: 'function', y: 'relu(x)', derivative: true }] }
    const matrix = { values: [[0.9, 0.1], [0.2, 0.8]], rows: ['cat', 'sat'], cols: ['cat', 'sat'] }
    const g = parsePlan(node({ graph }))
    expect(g.ok).toBe(true)
    if (g.ok) expect(g.plan.sections[0].nodes[0].graph?.plots?.[0]).toMatchObject({ y: 'relu(x)' })
    expect(parsePlan(node({ matrix })).ok).toBe(true)
    const both = parsePlan(node({ graph, matrix }))
    expect(both.ok).toBe(false)
    if (!both.ok) expect(both.errors.join('\n')).toContain('give one of picture, graph or matrix')
    const bad = parsePlan(node({ matrix: { values: [[1, 2], [3]] } }))
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors.join('\n')).toContain('n.matrix.values.1')
    expect(parsePlan(node({ graph: { ...graph, plots: [{ kind: 'function', y: 'import(\'x\')' }] } })).ok).toBe(false)
  })

  it('allows at most 40 boxes', () => {
    const nodes = Array.from({ length: 10 }, (_, i) => ({ id: 'n' + i, label: 'N' }))
    const sections = Array.from({ length: 5 }, (_, s) => ({ id: 's' + s, nodes: nodes.map((n) => ({ ...n, id: n.id + '_' + s })) }))
    expect(DiagramPlan.safeParse({ sections }).success).toBe(false)
  })

  describe('explainer text: definition, explanation and worked example beside a short box', () => {
    const node = (extra: Record<string, unknown>) => ({ sections: [{ id: 's', nodes: [{ id: 'n', label: 'N', ...extra }] }] })
    const explain = ['One.', 'Two.', 'Three.']

    it('takes a definition with its source, 3 to 6 sentences and an example', () => {
      const r = parsePlan(INFO_GAIN)
      expect(r.ok).toBe(true)
      if (!r.ok) return
      const gain = r.plan.sections[0].nodes[1]
      expect(gain.definition).toEqual({ text: 'The expected reduction in entropy from a test on an attribute.', source: 'AIMA 4e, slide 16' })
      expect(gain.explain).toHaveLength(4)
      expect(gain.example).toContain('0.541')
    })

    it('refuses a definition with no source', () => {
      const r = parsePlan(node({ definition: { text: 'A measure of uncertainty.' } }))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.errors.join('\n')).toMatch(/definition\.source/)
    })

    it('asks for 3 to 6 explanation sentences, each at most the sentence limit', () => {
      expect(parsePlan(node({ explain: ['One.', 'Two.'] })).ok).toBe(false)
      expect(parsePlan(node({ explain: Array(7).fill('More.') })).ok).toBe(false)
      expect(parsePlan(node({ explain: Array(6).fill('More.') })).ok).toBe(true)
      expect(parsePlan(node({ explain: ['x'.repeat(TEXT_LIMITS.sentence + 1), 'Two.', 'Three.'] })).ok).toBe(false)
    })

    it('has room for the full text, more than the old 3-sentence note', () => {
      expect(TEXT_LIMITS.definition).toBeGreaterThanOrEqual(300)
      expect(TEXT_LIMITS.example).toBeGreaterThanOrEqual(400)
      expect(TEXT_LIMITS.sentence * TEXT_LIMITS.sentencesMax).toBeGreaterThan(TEXT_LIMITS.note * 4)
      expect(parsePlan(node({ example: 'x'.repeat(TEXT_LIMITS.example) })).ok).toBe(true)
      expect(parsePlan(node({ example: 'x'.repeat(TEXT_LIMITS.example + 1) })).ok).toBe(false)
    })

    it('refuses a note next to the explainer text, so the meaning is in one place', () => {
      const r = parsePlan(node({ note: 'Short.', explain }))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.errors.join('\n')).toContain('give note or definition/explain/example')
    })

    it('keeps the box itself short: the label limit still holds', () => {
      expect(parsePlan(node({ label: 'Information gain is the expected reduction in entropy', explain })).ok).toBe(false)
    })

    it('puts the new fields in the JSON Schema the planner reads', () => {
      const text = JSON.stringify(PLAN_JSON_SCHEMA)
      for (const k of ['"definition"', '"explain"', '"example"', '"source"']) expect(text).toContain(k)
    })
  })
})

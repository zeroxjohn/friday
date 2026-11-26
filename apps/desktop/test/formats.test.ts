// The section formats (plan.ts SECTION_FORMATS, diagram/formats.ts): each lays out with the layout check passing, draws
// its own structure, and keeps the explainer's definition, explanation and example. The plan below is one explainer
// that uses all seven formats, the way the planner should mix them.
import { describe, expect, it } from 'vitest'
import { layoutPlan, type LayoutResult } from '../src/main/diagram/layout'
import { DiagramPlan, parsePlan, SECTION_FORMATS } from '../src/main/diagram/plan'

type El = Record<string, unknown>
const ENTROPY = {
  definition: { text: 'Entropy quantifies the average level of uncertainty or information associated with the variable\'s possible outcomes.', source: 'Wikipedia: Entropy (information theory)' },
  explain: ['For a Yes/No node, q is the share of Yes examples.', 'B(q) = −(q log₂ q + (1−q) log₂(1−q)).', 'A 50/50 node has the most uncertainty: B(0.5) = 1 bit.'],
  example: 'The 12 restaurant examples are 6 Yes and 6 No, so q = 0.5 and B = 1 bit.',
}

export const MIXED = {
  title: 'Decision trees, in seven formats',
  sections: [
    { id: 'big', title: '0 · The whole idea', nodes: [
      { id: 'data', label: 'Examples', subtitle: 'attributes → label', role: 'plain' },
      { id: 'learn', label: 'Learner', subtitle: 'picks a test per node', role: 'mechanism' },
      { id: 'tree', label: 'Tree', subtitle: 'a rule per path', role: 'key' },
    ] },
    { id: 'term', title: '1 · What is entropy?', format: 'card', nodes: [{ id: 'entropy', label: 'Entropy', subtitle: 'uncertainty, in bits', role: 'key', ...ENTROPY }] },
    { id: 'algo', title: '2 · How does the learner grow a tree?', format: 'steps', lead: 'The learner repeats four steps until every branch is pure or no test is left.', nodes: [
      { id: 's1', label: 'Score each attribute', note: 'Gain(A) = B(before) − Remainder(A).' },
      { id: 's2', label: 'Split on the best', note: 'Patrons has the largest gain: 0.541 bits.' },
      { id: 's3', label: 'Recurse on each branch', note: 'Each branch keeps only its own examples.' },
      { id: 's4', label: 'Stop and label', note: 'A pure branch becomes a leaf with its label.' },
    ] },
    { id: 'vs', title: '3 · Which split measure?', format: 'compare', aspects: ['Measures', 'Range (2 classes)', 'Used by'], nodes: [
      { id: 'gainm', label: 'Information gain', role: 'mechanism', cells: ['Fall in entropy after the split', '0 to 1 bit', 'ID3, C4.5'] },
      { id: 'gini', label: 'Gini impurity', role: 'build', cells: ['Chance that two random picks differ', '0 to 0.5', 'CART'] },
    ] },
    { id: 'hist', title: '4 · Where did trees come from?', format: 'timeline', nodes: [
      { id: 'cls', label: 'CLS', when: '1966', note: 'Hunt\'s Concept Learning System.' },
      { id: 'cart', label: 'CART', when: '1984', note: 'Breiman et al.: Gini and pruning.' },
      { id: 'id3', label: 'ID3', when: '1986', note: 'Quinlan: split on information gain.' },
    ] },
    { id: 'loop', title: '5 · How is a tree pruned?', format: 'cycle', nodes: [
      { id: 'grow', label: 'Grow', note: 'Grow the full tree on the training set.' },
      { id: 'test', label: 'Test a node', note: 'Run a χ² test on a node whose children are all leaves.' },
      { id: 'cut', label: 'Cut', role: 'cost', note: 'Replace the node with a leaf when the test finds no pattern.' },
    ] },
    { id: 'tips', title: '6 · What to remember', format: 'bullets', lead: 'Trees are easy to read, but they overfit when they grow without limits.', nodes: [
      { id: 't1', label: 'Readable', note: 'Each path from the root to a Yes leaf is one rule.' },
      { id: 't2', label: 'Greedy', note: 'The learner picks the best test now; it never looks back.' },
      { id: 't3', label: 'Overfits', note: 'Prune, or stop at a minimum number of examples per leaf.' },
    ] },
  ],
  edges: [{ from: 'data', to: 'learn' }, { from: 'learn', to: 'tree' }],
}

const plan = (p: unknown) => DiagramPlan.parse(p)
const byId = (r: LayoutResult, id: string) => r.elements.find((e) => e.id === id)!
const of = (r: LayoutResult, id: string) => ({ x: Number(byId(r, id).x), y: Number(byId(r, id).y), w: Number(byId(r, id).width), h: Number(byId(r, id).height) })
const arrows = (r: LayoutResult, prefix: string) => r.elements.filter((e) => e.type === 'arrow' && String(e.id).startsWith(prefix))
const ends = (a: El) => [(a.startBinding as El).elementId, (a.endBinding as El).elementId]

describe('section formats', () => {
  it('the mixed explainer parses with every format, and lays out with the layout check passing', async () => {
    const parsed = parsePlan(MIXED)
    expect(parsed.ok ? [] : parsed.errors).toEqual([])
    const p = plan(MIXED)
    expect(new Set(p.sections.map((s) => s.format))).toEqual(new Set(SECTION_FORMATS))
    const r = await layoutPlan(p, { prefix: 'm_', origin: [500, 300] })
    expect(r.problems).toEqual([])
    expect(r.attempts).toBe(1)
  })

  async function only(id: string, prefix = 'x_') {
    const p = plan({ ...MIXED, title: undefined, sections: MIXED.sections.filter((s) => s.id === id), edges: id === 'big' ? MIXED.edges : [] })
    const r = await layoutPlan(p, { prefix })
    expect(r.problems).toEqual([])
    return r
  }

  it('map stays the default: no format means boxes joined by arrows', async () => {
    expect(plan(MIXED).sections[0].format).toBe('map')
    const r = await only('big')
    expect(arrows(r, 'x_edge-').map(ends)).toEqual([['x_data', 'x_learn'], ['x_learn', 'x_tree']])
  })

  it('steps: numbered circles in order down the left, each joined to the next, the text to the right; the lead above', async () => {
    const r = await only('algo')
    const circles = ['s1', 's2', 's3', 's4'].map((n) => byId(r, 'x_' + n))
    expect(circles.every((c) => c.type === 'ellipse')).toBe(true)
    expect(circles.map((c) => r.elements.find((e) => e.containerId === c.id)!.text)).toEqual(['1', '2', '3', '4'])
    const ys = circles.map((c) => Number(c.y))
    expect([...ys].sort((a, b) => a - b)).toEqual(ys)
    expect(new Set(circles.map((c) => Number(c.x))).size).toBe(1)
    expect(arrows(r, 'x_algo-step-').map(ends)).toEqual([['x_s1', 'x_s2'], ['x_s2', 'x_s3'], ['x_s3', 'x_s4']])
    const title = of(r, 'x_s1-title'), note = of(r, 'x_s1-note'), c = of(r, 'x_s1')
    expect(title.x).toBeGreaterThanOrEqual(c.x + c.w + 40)
    expect(note.y).toBeGreaterThan(title.y)
    expect(byId(r, 'x_s1-note').text).toContain('Gain(A)')
    expect(of(r, 'x_section-algo-lead').y).toBeLessThan(c.y)
  })

  it('compare: one header box per option, one row per aspect, a cell where they meet, rules between the rows', async () => {
    const r = await only('vs')
    const heads = [of(r, 'x_gainm'), of(r, 'x_gini')]
    expect(heads[0].y).toBe(heads[1].y)
    expect(heads[1].x).toBeGreaterThan(heads[0].x + heads[0].w)
    for (let row = 0; row < 3; row++) {
      const name = of(r, 'x_vs-aspect-' + row), a = of(r, 'x_gainm-cell-' + row), b = of(r, 'x_gini-cell-' + row)
      expect(a.y).toBe(name.y)
      expect(b.y).toBe(name.y)
      expect(a.x).toBe(heads[0].x)
      expect(b.x).toBe(heads[1].x)
      expect(a.y).toBeGreaterThan(heads[0].y + heads[0].h)
    }
    expect(byId(r, 'x_gini-cell-2').text).toBe('CART')
    expect(r.elements.filter((e) => e.type === 'line')).toHaveLength(2)
  })

  it('timeline: dots left to right in the plan\'s order, joined by arrows, the time above and the event below', async () => {
    const r = await only('hist')
    const dots = ['cls', 'cart', 'id3'].map((n) => of(r, 'x_' + n))
    expect(new Set(dots.map((d) => d.y)).size).toBe(1)
    expect(dots[1].x).toBeGreaterThan(dots[0].x)
    expect(dots[2].x).toBeGreaterThan(dots[1].x)
    expect(arrows(r, 'x_hist-next-').map(ends)).toEqual([['x_cls', 'x_cart'], ['x_cart', 'x_id3']])
    expect(byId(r, 'x_id3-when').text).toBe('1986')
    expect(of(r, 'x_id3-when').y + of(r, 'x_id3-when').h).toBeLessThan(dots[2].y)
    expect(of(r, 'x_id3-title').y).toBeGreaterThan(dots[2].y + dots[2].h)
  })

  it('cycle: the stages on a circle, each joined to the next and the last back to the first; their text in a list below', async () => {
    const r = await only('loop')
    expect(arrows(r, 'x_loop-next-').map(ends)).toEqual([['x_grow', 'x_test'], ['x_test', 'x_cut'], ['x_cut', 'x_grow']])
    const grow = of(r, 'x_grow'), test = of(r, 'x_test'), cut = of(r, 'x_cut')
    expect(grow.y).toBeLessThan(test.y)
    expect(test.x).toBeGreaterThan(cut.x)
    const bottom = Math.max(...[grow, test, cut].map((b) => b.y + b.h))
    expect(of(r, 'x_grow-note').y).toBeGreaterThan(bottom)
    expect(byId(r, 'x_cut-note').text).toMatch(/^Cut: Replace/)
  })

  it('card: the term, the definition with its source, the explanation and the example, in that order inside one frame', async () => {
    const r = await only('term')
    const frame = of(r, 'x_entropy')
    expect(byId(r, 'x_entropy').type).toBe('rectangle')
    const parts = ['term', 'sub', 'def', 'src', 'explain', 'example'].map((k) => of(r, 'x_entropy-' + k))
    for (const [i, p] of parts.entries()) {
      expect(p.x).toBeGreaterThanOrEqual(frame.x + 24)
      expect(p.x + p.w).toBeLessThanOrEqual(frame.x + frame.w - 24)
      if (i) expect(p.y).toBeGreaterThan(parts[i - 1].y)
    }
    expect(byId(r, 'x_entropy-src').text).toBe('(Wikipedia: Entropy (information theory))')
    expect(byId(r, 'x_entropy-example').text).toContain('q = 0.5')
  })

  it('bullets: one item per node in order, the name then its text, under the lead; no shapes and no arrows', async () => {
    const r = await only('tips')
    const items = ['t1', 't2', 't3'].map((n) => byId(r, 'x_' + n))
    expect(items.every((e) => e.type === 'text' && String(e.text).startsWith('• '))).toBe(true)
    expect(String(items[0].text).replace(/\n\s+/g, ' ')).toBe('• Readable: Each path from the root to a Yes leaf is one rule.')
    expect(Number(items[1].y)).toBeGreaterThan(Number(items[0].y))
    expect(r.elements.filter((e) => e.type === 'arrow' || (e.type !== 'text' && !String(e.id).startsWith('x_section-')))).toEqual([])
  })

  it('refuses what a format cannot draw, with a message the planner can act on', () => {
    const bad = parsePlan({ sections: [
      { id: 'a', format: 'steps', nodes: [{ id: 'p', label: 'P' }, { id: 'q', label: 'Q' }] },
      { id: 'b', format: 'compare', aspects: ['Speed', 'Cost'], nodes: [{ id: 'x', label: 'X', cells: ['fast'] }, { id: 'y', label: 'Y', cells: ['slow', 'cheap'], note: 'n' }] },
      { id: 'c', format: 'timeline', nodes: [{ id: 'e1', label: 'E1' }, { id: 'e2', label: 'E2', when: '2020' }] },
      { id: 'd', format: 'bullets', nodes: [{ id: 'b1', label: 'B1', picture: { kind: 'network', layers: [2, 2] } }, { id: 'b2', label: 'B2', when: '1999' }] },
      { id: 'e', format: 'cycle', nodes: [{ id: 'c1', label: 'C1' }, { id: 'c2', label: 'C2' }] },
      { id: 'f', aspects: ['A', 'B'], nodes: [{ id: 'm', label: 'M', cells: ['1', '2'] }] },
    ], edges: [{ from: 'p', to: 'q' }] })
    expect(bad.ok).toBe(false)
    const errors = bad.ok ? [] : bad.errors.join('\n')
    for (const want of [
      'edge 0 is in a, a steps section: it draws its own order',
      'x: a compare option needs one cell per aspect (2)',
      'y: a compare option keeps its text in cells',
      'e1: a timeline event needs when',
      'b1: a bullets section draws no picture',
      'b2: when is for timeline sections only',
      'e: a cycle section has 3 to 6 nodes (2)',
      'f: aspects are for compare sections only',
      'm: cells are for compare sections only',
    ]) expect(errors).toContain(want)
  })
})

// The layout engine: a plan in, board elements out, and the layout check passes on what comes out. These are the
// guarantees the drawer relies on: no overlaps, 40-unit gaps, 24-unit insets, every arrow bound and clear of other boxes.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools } from '../src/main/coordinator/boardTools'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { checkPlaced, layoutPlan, sideText, type LayoutResult } from '../src/main/diagram/layout'
import { DiagramPlan, type PlanNode } from '../src/main/diagram/plan'
import { dotProduct, softmaxPercents } from '../src/main/diagram/pictures'
import { FOUNDATIONS, INFO_GAIN, K4 } from './fixtures/plans'

type El = Record<string, unknown>
const SHAPES = new Set(['rectangle', 'ellipse', 'diamond'])
const plan = (p: unknown) => DiagramPlan.parse(p)
const box = (e: El) => ({ x0: Number(e.x), y0: Number(e.y), x1: Number(e.x) + Number(e.width), y1: Number(e.y) + Number(e.height) })
const isPicturePart = (e: El) => (e.groupIds as string[] | undefined)?.some((g) => g.startsWith('picture:') && g !== 'picture:' + e.id)

/** Shapes that are not inside one another (cards, frames of pictures), pairwise: no overlap, and 40 units apart. */
function gaps(r: LayoutResult) {
  const shapes = r.elements.filter((e) => SHAPES.has(String(e.type)) && !isPicturePart(e))
  let min = Infinity
  for (const [i, a] of shapes.entries()) {
    for (const b of shapes.slice(i + 1)) {
      const A = box(a), B = box(b)
      const inside = (o: typeof A, n: typeof A) => n.x0 >= o.x0 && n.y0 >= o.y0 && n.x1 <= o.x1 && n.y1 <= o.y1
      if (inside(A, B) || inside(B, A)) continue
      const overlap = A.x0 < B.x1 && B.x0 < A.x1 && A.y0 < B.y1 && B.y0 < A.y1
      expect(overlap, a.id + ' overlaps ' + b.id).toBe(false)
      min = Math.min(min, Math.hypot(Math.max(0, B.x0 - A.x1, A.x0 - B.x1), Math.max(0, B.y0 - A.y1, A.y0 - B.y1)))
    }
  }
  return min
}

describe('the layout engine', () => {
  it("lays out John's 4-node fully connected graph as a level square: 6 bound arrows, no overlaps, the check passes", async () => {
    const r = await layoutPlan(plan(K4), { prefix: 't_' })
    expect(r.problems).toEqual([])
    const cards = ['a', 'b', 'c', 'd'].map((n) => r.elements.find((e) => e.id === 't_' + n)!)
    expect(new Set(cards.map((c) => Number(c.y))).size).toBe(2)
    expect(new Set(cards.map((c) => Number(c.x))).size).toBe(2)
    const arrows = r.elements.filter((e) => e.type === 'arrow')
    expect(arrows).toHaveLength(6)
    for (const a of arrows) expect([a.startBinding, a.endBinding].every((b) => b && typeof b === 'object')).toBe(true)
    expect(gaps(r)).toBeGreaterThanOrEqual(40)
  })

  it('puts a live graph or matrix beside its box, in place of a picture, and the check passes', async () => {
    const r = await layoutPlan(plan({ title: 'Activations', sections: [{ id: 's', title: '1 · Activations', nodes: [
      { id: 'sig', label: 'Sigmoid', note: 'Squashes any number into 0 to 1.', graph: { x: [-6, 6], y: [-0.2, 1.2], params: [{ name: 'k', min: 0.5, max: 3, value: 1 }], plots: [{ kind: 'function', y: 'sigmoid(k*x)', derivative: true }] } },
      { id: 'att', label: 'Attention', note: 'Each row adds up to 1.', matrix: { values: [[0.7, 0.3], [0.4, 0.6]], rows: ['cat', 'sat'], cols: ['cat', 'sat'] } },
    ] }] }), { prefix: 'g_' })
    expect(r.problems).toEqual([])
    const card = r.elements.find((e) => e.id === 'g_sig')!, graph = r.elements.find((e) => e.id === 'g_sig-graph')!
    const matrix = r.elements.find((e) => e.id === 'g_att-matrix')!
    expect(graph.type).toBe('graph')
    expect(matrix).toMatchObject({ type: 'matrix', spec: { rows: ['cat', 'sat'] } })
    expect(Number(graph.x)).toBeGreaterThanOrEqual(Number(card.x) + Number(card.width) + 40)
    expect(Number(graph.y)).toBeLessThan(Number(card.y) + Number(card.height))
    expect(Number(graph.y) + Number(graph.height)).toBeGreaterThan(Number(card.y))
  })

  it("lays out an operation on the person's data as a chain of live matrices with operator arrows, the source line under the title", async () => {
    // makemore: the first 6 of 228146 bigram inputs (".emma" then "."), W = torch.randn((27,27), seed 2147483647)
    const idx = [0, 5, 13, 13, 1, 0]
    const W: Record<number, number[]> = {
      0: [1.57, -0.24, -0.03, -1.1, 0.29, -0.03, -1.55, 0.6, 0.08, 0.9, -0.47, 0.79, -0.33, -0.43, 1.37, 2.93, 1.56, -1.63, 0.68, -0.84, 0.98, -0.15, -1.48, 0.45, -0.07, 2.5, 2.44],
      5: [0.47, 1.48, 0.32, 1.06, 2.4, 0.47, -0.66, 0.62, -0.62, 0.51, 1.36, 0.23, -0.46, -0.0, -0.51, 0.56, 0.47, -1.39, 1.62, 0.17, 0.99, 0.51, 1.02, -1.91, -0.43, -2.13, 0.96],
      13: [0.19, 1.05, 0.63, 0.26, 0.96, -0.25, 0.02, -0.03, 1.56, -0.45, -1.23, 1.12, -0.67, 0.04, -0.56, -0.83, 0.82, -0.75, 0.93, -1.48, -0.21, -1.19, -0.66, -0.23, 1.54, 0.6, -0.71],
      1: [-0.67, -1.22, 0.3, -1.07, 0.73, 0.05, 1.31, -0.8, -0.85, -1.81, 1.25, -1.23, 1.22, -0.96, -0.23, -0.35, 0.33, -1.33, 1.12, 0.6, 0.46, 0.05, -1.74, 0.12, 0.8, 0.54, -1.16],
    }
    const rows = ['0 . (.)', '1 e (.e)', '2 m (em)', '3 m (mm)', '4 a (ma)', '5 . (a.)']
    const p = plan({
      title: 'x_enc @ W = logits', data: 'makemore names.txt: first 6 of 228146 rows; W = torch.randn((27,27), seed 2147483647)',
      sections: [{ id: 's', title: '1 · One bigram step', nodes: [
        { id: 'xenc', label: 'x_enc', subtitle: '6×27 of 228146×27', matrix: { title: 'first 6 of 228146 rows', values: idx.map((i) => Array.from({ length: 27 }, (_, j) => (j === i ? 1 : 0))), rows, scale: 'sequential', showValues: false } },
        { id: 'logits', label: 'logits', subtitle: '6×27 of 228146×27', matrix: { title: 'W rows 0, 5, 13, 13, 1, 0', values: idx.map((i) => W[i]), rows, scale: 'diverging', showValues: false } },
      ] }],
      edges: [{ from: 'xenc', to: 'logits', label: '@ W =' }],
    })
    const r = await layoutPlan(p, { prefix: 'd_' })
    expect(r.problems).toEqual([])
    expect(r.skippedEdges).toEqual([])
    const title = r.elements.find((e) => e.id === 'd_plan-title')!, data = r.elements.find((e) => e.id === 'd_plan-data')!
    expect(data).toMatchObject({ type: 'text', text: expect.stringContaining('first 6 of 228146 rows') })
    expect(Number(data.y)).toBeGreaterThan(Number(title.y) + Number(title.height))
    expect(Number(data.y) + Number(data.height)).toBeLessThan(Number(r.elements.find((e) => e.id === 'd_section-s')!.y))
    expect(r.elements.find((e) => e.id === 'd_edge-0-label')).toMatchObject({ text: '@ W =' })
    expect(r.elements.find((e) => e.id === 'd_logits-matrix')).toMatchObject({ type: 'matrix', spec: { rows, scale: 'diverging' } })
  })

  it('gives the title and data lines ids that no plan node can take, so a node named "title" or "data" keeps its own element', async () => {
    const p = plan({
      title: 'A board', data: 'where the numbers come from',
      sections: [{ id: 's', nodes: [{ id: 'title', label: 'Title node' }, { id: 'data', label: 'Data node' }] }],
      edges: [{ from: 'title', to: 'data' }],
    })
    const r = await layoutPlan(p, { prefix: 'u_' })
    const idList = r.elements.map((e) => String(e.id))
    expect(new Set(idList).size).toBe(idList.length)
    expect(r.problems).toEqual([])
    expect(r.boxes).toMatchObject({ title: 'u_title', data: 'u_data' })
    expect(r.elements.find((e) => e.id === 'u_title')).toMatchObject({ type: 'rectangle' })
    expect(r.elements.find((e) => e.id === 'u_data')).toMatchObject({ type: 'rectangle' })
    expect(r.elements.find((e) => e.id === 'u_plan-title')).toMatchObject({ type: 'text', text: 'A board' })
    expect(r.elements.find((e) => e.id === 'u_plan-data')).toMatchObject({ type: 'text', text: 'where the numbers come from' })
  })

  it('lays out the Foundations explainer: one titled section, six boxes each with its picture and note, the check passes', async () => {
    const r = await layoutPlan(plan(FOUNDATIONS), { prefix: 'f_', origin: [1000, 200] })
    expect(r.problems).toEqual([])
    expect(r.elements.filter((e) => String(e.id).endsWith('-pic'))).toHaveLength(6)
    expect(r.elements.filter((e) => String(e.id).endsWith('-note'))).toHaveLength(6)
    const placed = r.elements.filter((e) => !e.containerId)
    expect(Math.min(...placed.map((e) => Number(e.x)))).toBe(1000)
    expect(Math.min(...placed.map((e) => Number(e.y)))).toBe(200)
    expect(gaps(r)).toBeGreaterThanOrEqual(40)
    // a picture sits beside its box, not under the next one
    const token = r.elements.find((e) => e.id === 'f_token')!, pic = r.elements.find((e) => e.id === 'f_token-pic')!
    expect(Number(pic.x)).toBeGreaterThanOrEqual(Number(token.x) + Number(token.width) + 40)
  })

  it('writes an explainer box\'s side text in order: definition with source, explanation, worked example; the check passes', async () => {
    const p = plan(INFO_GAIN)
    const side = sideText(p.sections[0].nodes[1])!
    expect(side.text.split('\n\n')).toEqual([
      'The expected reduction in entropy from a test on an attribute.\n(AIMA 4e, slide 16)',
      p.sections[0].nodes[1].explain!.join(' '),
      'Example: ' + p.sections[0].nodes[1].example,
    ])
    const r = await layoutPlan(p, { prefix: 'g_' })
    expect(r.problems).toEqual([])
    const note = r.elements.find((e) => e.id === 'g_gain-note')!, card = r.elements.find((e) => e.id === 'g_gain')!
    expect(String(note.text)).toContain('0.541 bits')
    expect(String(note.text)).toContain('(AIMA 4e, slide 16)')
    // wrapped as prose, not as a 30-letter column, and beside its box
    expect(Math.max(...String(note.text).split('\n').map((s) => s.length))).toBeGreaterThan(40)
    expect(Number(note.x)).toBeGreaterThanOrEqual(Number(card.x) + Number(card.width) + 40)
    expect(gaps(r)).toBeGreaterThanOrEqual(40)
  })

  it('draws an explainer chain as a table: boxes on one centre line, arrows only between neighbours', async () => {
    const r = await layoutPlan(plan(FOUNDATIONS), { prefix: 'x_' })
    expect(r.problems).toEqual([])
    const centres = ['token', 'embedding', 'layer', 'dot', 'softmax', 'training'].map((n) => { const e = r.elements.find((x) => x.id === 'x_' + n)!; return Number(e.x) + Number(e.width) / 2 })
    expect(new Set(centres.map(Math.round)).size).toBe(1)
    const ys = ['token', 'embedding', 'layer', 'dot', 'softmax', 'training'].map((n) => Number(r.elements.find((x) => x.id === 'x_' + n)!.y))
    expect([...ys].sort((a, b) => a - b)).toEqual(ys)
    expect(r.elements.filter((e) => e.type === 'arrow')).toHaveLength(5)
    expect(r.skippedEdges).toEqual([])
    const pics = r.elements.filter((e) => String(e.id).endsWith('-pic')).map((e) => Number(e.x))
    expect(new Set(pics).size).toBe(1)
  })

  it('draws an explainer section whose arrows skip a box as a flow, and keeps every arrow', async () => {
    const r = await layoutPlan(plan({ ...FOUNDATIONS, edges: [...(FOUNDATIONS.edges ?? []), { from: 'token', to: 'softmax' }] }), { prefix: 'x_' })
    expect(r.problems).toEqual([])
    expect(r.skippedEdges).toEqual([])
    expect(r.elements.filter((e) => e.type === 'arrow')).toHaveLength(6)
  })

  it('keeps every label 24 units inside its box, by the check\'s own wrapping and measure', async () => {
    const long: PlanNode[] = ['Embedding lookup table', 'Neural network layer', 'A', 'Positional encoding of the sequence'].map((label, i) => ({ id: 'n' + i, label, subtitle: i % 2 ? 'with a short line under it' : undefined, role: 'plain', shape: i === 3 ? 'ellipse' : 'rectangle' }))
    const r = await layoutPlan(plan({ sections: [{ id: 's', nodes: long }], edges: [{ from: 'n0', to: 'n1' }, { from: 'n1', to: 'n2' }, { from: 'n0', to: 'n3' }] }), { prefix: 'l_' })
    expect(r.problems.filter((p) => p.rule === 'inset' || p.rule === 'overflow')).toEqual([])
    expect(r.problems).toEqual([])
  })

  it('draws a group as a tile around its boxes, 40 units clear of them', async () => {
    const r = await layoutPlan(plan({
      sections: [{ id: 's', title: '1 · Serving', nodes: [{ id: 'api', label: 'API' }, { id: 'q', label: 'Queue' }, { id: 'w', label: 'Worker' }, { id: 'db', label: 'Database', role: 'build' }] }],
      edges: [{ from: 'api', to: 'q', label: 'enqueue' }, { from: 'q', to: 'w' }, { from: 'w', to: 'db' }, { from: 'api', to: 'db', dashed: true }],
      groups: [{ id: 'async', label: 'Async path', nodes: ['q', 'w'] }],
    }), { prefix: 'g_' })
    expect(r.problems).toEqual([])
    const tile = r.elements.find((e) => e.id === 'g_group-async')!
    for (const id of ['g_q', 'g_w']) {
      const b = box(r.elements.find((e) => e.id === id)!), t = box(tile)
      expect(Math.min(b.x0 - t.x0, b.y0 - t.y0, t.x1 - b.x1, t.y1 - b.y1)).toBeGreaterThanOrEqual(40)
    }
  })

  it('passes the check on 12 generated plans: chains, fans, diamonds, several sections, pictures and notes', async () => {
    let seed = 7
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const words = ['Cache', 'Planner', 'Request router', 'Token', 'Retry with backoff', 'Index', 'Model', 'Store']
    for (let t = 0; t < 12; t++) {
      const sections = Array.from({ length: 1 + (t % 3) }, (_, s) => ({
        id: 's' + s, title: t % 2 ? s + ' · Part ' + s : undefined,
        nodes: Array.from({ length: 2 + Math.floor(rnd() * 4) }, (_, i) => ({
          id: 's' + s + 'n' + i, label: words[Math.floor(rnd() * words.length)],
          ...(rnd() < 0.3 ? { note: 'A short line of why, as plain text beside the box.' } : {}),
          ...(rnd() < 0.3 ? { picture: { kind: 'bars', scores: [2, 1, 0.1] } } : {}),
        })),
      }))
      const edges = sections.flatMap((s) => s.nodes.slice(1).map((n, i) => ({ from: s.nodes[rnd() < 0.5 ? 0 : i].id, to: n.id })))
      const r = await layoutPlan(plan({ sections, edges }), { prefix: 'r' + t + '_' })
      expect(r.problems, 'plan ' + t).toEqual([])
    }
  })

  it('reports what is left, instead of hiding it, when no layout passes', () => {
    const problems = checkPlaced([
      { id: 'a', type: 'rectangle', x: 0, y: 0, width: 100, height: 80 },
      { id: 'b', type: 'rectangle', x: 110, y: 0, width: 100, height: 80 },
    ])
    expect(problems.map((p) => p.rule)).toEqual(['gap'])
  })
})

describe('the concept pictures', () => {
  it('computes the numbers it shows: softmax shares that add up to 100, a dot product', () => {
    expect(softmaxPercents([2, 1, 0.1])).toEqual([66, 24, 10])
    expect(softmaxPercents([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100)
    expect(dotProduct([1, 3, -1], [2, 0, 4])).toBe(-2)
  })

  it('writes the dot product the skill shows: 1·2 + 3·0 + −1·4 = −2', async () => {
    const r = await layoutPlan(plan(FOUNDATIONS), { prefix: 'p_' })
    expect(r.elements.some((e) => e.text === '1·2 + 3·0 + −1·4 = −2')).toBe(true)
    expect(r.elements.filter((e) => /^\d+%$/.test(String(e.text))).map((e) => e.text)).toEqual(['66%', '24%', '10%'])
  })
})

describe('board_layout', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

  it('puts the plan on the board as one patch, right of what is there, and the patch\'s own check says ok', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-layout-'))
    dirs.push(dir)
    const boards = new BoardStore(join(dir, 'friday.db'))
    const coord = new CoordinatorStore(() => boards.db)
    const board = boards.create({ title: 'b', elements: [{ id: 'mine', type: 'rectangle', x: 0, y: 0, width: 200, height: 100 }] })
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
    const out = await tools.run('board_layout', { plan: K4 }, { boardId: board.id, runId: null, toolCallId: null, messageId: null })
    expect(out.isError).toBe(false)
    const body = JSON.parse(out.text) as { elements: number; boxes: Record<string, string>; region: { x: number }; layout: { ok: boolean } }
    expect(body.layout.ok).toBe(true)
    expect(body.region.x).toBe(360)
    expect(Object.keys(body.boxes)).toEqual(['a', 'b', 'c', 'd'])
    expect(body.elements).toBe(1 + 4 + 4 + 6)
  })

  it('answers a broken plan with the lines to fix, and changes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-layout-'))
    dirs.push(dir)
    const boards = new BoardStore(join(dir, 'friday.db'))
    const coord = new CoordinatorStore(() => boards.db)
    const board = boards.create({ title: 'b', elements: [] })
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
    const out = await tools.run('board_layout', { plan: { sections: [{ id: 's', nodes: [{ id: 'a', label: 'A' }] }], edges: [{ from: 'a', to: 'b' }] } }, { boardId: board.id, runId: null, toolCallId: null, messageId: null })
    expect(out.isError).toBe(true)
    expect(out.text).toContain('edges.0: edge 0 names no node: b')
    expect(boards.get(board.id)?.rev).toBe(board.rev)
  })
})

// John's "Intelligence" board (2026-11-26): two drawings of decision trees on top of each other, trees drawn as one
// column with their branches left out, the branches then drawn by hand as long loops, and notes too small to read. Each
// case is built from the real plans (fixtures/intelligence.ts) and pins one cause.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools, type ToolContext } from '../src/main/coordinator/boardTools'
import { normalizeElement, readScene } from '../src/main/coordinator/elements'
import { lintLayout } from '../src/main/coordinator/lint'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { layoutPlan, type LayoutResult } from '../src/main/diagram/layout'
import { DiagramPlan, parsePlan } from '../src/main/diagram/plan'
import { DRAWER_ARROWS, INTELLIGENCE_1, INTELLIGENCE_2 } from './fixtures/intelligence'
import { drawSetup } from './draw.test'

type El = Record<string, unknown>
const plan = (p: unknown) => DiagramPlan.parse(p)
const bb = (e: El) => {
  if (Array.isArray(e.points)) {
    const xs = (e.points as number[][]).map((p) => Number(e.x) + p[0]), ys = (e.points as number[][]).map((p) => Number(e.y) + p[1])
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
  }
  return { x0: Number(e.x), y0: Number(e.y), x1: Number(e.x) + Number(e.width ?? 0), y1: Number(e.y) + Number(e.height ?? 0) }
}
const overlap = (a: El, b: El) => { const A = bb(a), B = bb(b); return A.x0 < B.x1 && B.x0 < A.x1 && A.y0 < B.y1 && B.y0 < A.y1 }

/** Every element of a section (its boxes, labels, notes, graphs and arrows) lies inside the section's tile. */
function insideTiles(r: LayoutResult, p: DiagramPlan, prefix: string) {
  const out: string[] = []
  for (const s of p.sections) {
    const tile = bb(r.elements.find((e) => e.id === prefix + 'section-' + s.id)!)
    const ids = new Set(s.nodes.map((n) => n.id))
    const mine = r.elements.filter((e) => {
      const id = String(e.id).slice(prefix.length)
      const edge = /^edge-(\d+)/.exec(id)
      return !e.containerId && (edge ? ids.has(p.edges[Number(edge[1])].from) : [...ids].some((n) => id === n || id.startsWith(n + '-')))
    })
    for (const e of mine) {
      const b = bb(e)
      if (b.x0 < tile.x0 || b.y0 < tile.y0 || b.x1 > tile.x1 || b.y1 > tile.y1) out.push(String(e.id))
    }
  }
  return out
}

describe("the Intelligence board's plans, through the layout engine", () => {
  for (const [name, raw, arrows] of [['first draw (8 sections)', INTELLIGENCE_1, 28], ['second draw (3 sections)', INTELLIGENCE_2, 16]] as const) {
    it(name + ': every arrow drawn, no diamond on another, every part inside its section, notes readable, the check passes', async () => {
      const p = plan(raw)
      const r = await layoutPlan(p, { prefix: 'i_', origin: [859, -76] })
      expect(r.problems).toEqual([])
      expect(r.skippedEdges).toEqual([])
      expect(r.elements.filter((e) => e.type === 'arrow')).toHaveLength(arrows)
      const diamonds = r.elements.filter((e) => e.type === 'diamond')
      for (const [i, a] of diamonds.entries()) for (const b of diamonds.slice(i + 1)) expect(overlap(a, b), a.id + ' on ' + b.id).toBe(false)
      expect(insideTiles(r, p, 'i_')).toEqual([])
      const isPicturePart = (e: El) => (e.groupIds as string[] | undefined)?.some((g) => g.startsWith('picture:'))
      const free = r.elements.filter((e) => e.type === 'text' && !e.containerId && !isPicturePart(e))
      expect(free.filter((e) => Number(e.fontSize) < 18).map((e) => e.id)).toEqual([])
    })
  }

  it('draws the restaurant tree as a tree: Patrons? has its three branches below it, side by side', async () => {
    const r = await layoutPlan(plan(INTELLIGENCE_2), { prefix: 't_' })
    const at = (id: string) => bb(r.elements.find((e) => e.id === 't_' + id)!)
    const [none, some, hungry] = ['pnone', 'psome', 'hungry'].map(at)
    for (const k of [none, some, hungry]) expect(k.y0).toBeGreaterThan(at('patrons').y1)
    expect(new Set([none.x0, some.x0, hungry.x0]).size).toBe(3)
  })

  it('takes the whole tree in one section now (13 boxes), where the 10-box cap made the planner cut it in two', async () => {
    const one = structuredClone(INTELLIGENCE_1) as { sections: { id: string; nodes: { id: string }[] }[]; edges: { from: string; to: string }[] }
    const top = one.sections.find((s) => s.id === 's2')!, rest = one.sections.find((s) => s.id === 's2b')!
    top.nodes = [...top.nodes.filter((n) => n.id !== 'type'), ...rest.nodes.map((n) => (n.id === 'type2' ? { ...n, id: 'type' } : n))]
    one.sections = one.sections.filter((s) => s !== rest)
    one.edges = one.edges.map((e) => ({ ...e, from: e.from === 'type2' ? 'type' : e.from }))
    expect(top.nodes).toHaveLength(13)
    const parsed = parsePlan(one)
    expect(parsed.ok).toBe(true)
    const r = await layoutPlan(plan(one), { prefix: 'w_' })
    expect(r.problems).toEqual([])
    expect(r.skippedEdges).toEqual([])
  })

  it('tells the planner how to keep a tree whole when an edge joins two sections', () => {
    const r = parsePlan({ sections: [{ id: 'a', nodes: [{ id: 'x', label: 'X' }] }, { id: 'b', nodes: [{ id: 'y', label: 'Y' }] }], edges: [{ from: 'x', to: 'y' }] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors[0]).toContain('Put both boxes in one section (up to 16 boxes)')
  })
})

describe('the Intelligence board, on a board', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
  /** The slides and the summary as John left them (file cards stand in as plain rectangles of the same size). */
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'friday-intel-'))
    dirs.push(dir)
    const boards = new BoardStore(join(dir, 'friday.db'))
    const coord = new CoordinatorStore(() => boards.db)
    const board = boards.create({ title: 'Intelligence', elements: [
      { id: 'docx', type: 'rectangle', x: -199, y: -2512, width: 1300, height: 2293 },
      { id: 'pptx', type: 'rectangle', x: -112, y: -76, width: 810, height: 838 },
    ] })
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
    const ctx = (stage?: ToolContext['stage']): ToolContext => ({ boardId: board.id, runId: null, toolCallId: null, messageId: null, ...(stage ? { stage } : {}) })
    return { boards, board, tools, ctx }
  }

  it('puts the second drawing beside the first, not on it, though both are drawn near the slides', async () => {
    const { boards, board, tools, ctx } = setup()
    const first = JSON.parse((await tools.run('board_layout', { plan: INTELLIGENCE_1, near: 'pptx' }, ctx())).text) as { region: { x: number; y: number; width: number; height: number } }
    const out = await tools.run('board_layout', { plan: INTELLIGENCE_2, near: 'pptx' }, ctx())
    expect(out.isError).toBe(false)
    const second = JSON.parse(out.text) as { region: { x: number; width: number }; layout: { ok: boolean } }
    // right of the slides would touch the summary above them (its bottom edge is 17 units into the margin): right of both
    expect(first.region.x).toBe(1101 + 160)
    expect(second.region.x).toBeGreaterThanOrEqual(first.region.x + first.region.width + 160)
    expect(second.layout.ok).toBe(true)
    const els = readScene(boards, board.id).rows.map((r) => r.el)
    const tiles = els.filter((e) => /section-[\w]+$/.test(String(e.id)))
    for (const [i, a] of tiles.entries()) for (const b of tiles.slice(i + 1)) expect(overlap(a, b), a.id + ' on ' + b.id).toBe(false)
  })

  it("refuses the drawer's own arrows for the missing branches, a move and a delete; it takes new words", async () => {
    const { tools, ctx } = setup()
    const drawn = JSON.parse((await tools.run('board_layout', { plan: INTELLIGENCE_1, near: 'pptx' }, ctx())).text) as { rev: number; boxes: Record<string, string> }
    const prefix = drawn.boxes.patrons.slice(0, -'patrons'.length)
    const drawer = ctx({ role: 'drawer' })
    const arrows = await tools.run('board_apply_patch', { baseRev: drawn.rev, put: DRAWER_ARROWS.map((a) => ({ ...a, id: prefix + String(a.id) })) }, drawer)
    expect(arrows.isError).toBe(true)
    expect(arrows.text).toMatch(/^Refused: a drawer does not add elements/)
    const move = await tools.run('board_apply_patch', { baseRev: drawn.rev, put: [{ id: drawn.boxes.patrons, x: 1330 }] }, drawer)
    expect(move.text).toMatch(/^Refused: the drawer changes words only.*x cannot change/)
    expect((await tools.run('board_apply_patch', { baseRev: drawn.rev, del: [drawn.boxes.patrons] }, drawer)).text).toMatch(/^Refused: a drawer does not delete/)
    const words = await tools.run('board_apply_patch', { baseRev: drawn.rev, put: [{ id: drawn.boxes.pnone + '-label', text: 'No\nPatrons = None' }] }, drawer)
    expect(words.isError).toBe(false)
  })

  it('lets the fixer move a box, and refuses it a new element', async () => {
    const { tools, ctx } = setup()
    const drawn = JSON.parse((await tools.run('board_layout', { plan: INTELLIGENCE_2, near: 'pptx' }, ctx())).text) as { rev: number; boxes: Record<string, string> }
    const fixer = ctx({ role: 'fixer', round: 1, cap: 2 })
    expect((await tools.run('board_apply_patch', { baseRev: drawn.rev, put: [{ id: 'new', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }] }, fixer)).text).toMatch(/^Refused: a fixer does not add elements/)
    expect((await tools.run('board_apply_patch', { baseRev: drawn.rev, put: [{ id: drawn.boxes.size, x: 5000 }] }, fixer)).isError).toBe(false)
  })
})

describe('the layout check, on what the Intelligence board got wrong', () => {
  const board = (...parts: El[]) => { const live = new Map(parts.map((p) => [String(p.id), String(p.type)])); return parts.map((p) => normalizeElement(p, null, live)) }
  const rules = (els: El[]) => lintLayout(els, new Set(els.map((e) => String(e.id)))).problems.map((p) => p.rule)
  const tile = { id: 'tile', type: 'rectangle', x: 0, y: 0, width: 600, height: 700 }
  const box = (id: string, x: number, y: number) => ({ id, type: 'rectangle', x, y, width: 200, height: 100 })

  it('flags an arrow that leaves the section holding both its boxes: the drawer\'s loop round the column', () => {
    const loop = { id: 'loop', type: 'arrow', x: 300, y: 150, points: [[0, 0], [400, 0], [400, 400], [0, 400]], startBinding: { elementId: 'a', fixedPoint: [1, 0.5], mode: 'orbit' }, endBinding: { elementId: 'b', fixedPoint: [1, 0.5], mode: 'orbit' } }
    expect(rules(board(tile, box('a', 100, 100), box('b', 100, 500), loop))).toContain('escape')
  })

  it('counts a graph or a matrix as a shape: one laid over a box is an overlap', () => {
    const graph = { id: 'g', type: 'graph', x: 150, y: 120, width: 480, height: 396, spec: { x: [0, 1], y: [0, 1], plots: [{ kind: 'function', y: 'x' }] } }
    expect(rules(board(box('a', 100, 100), graph))).toContain('overlap')
  })

  it('flags a note too small to read at fit zoom', () => {
    expect(rules(board({ id: 'n', type: 'text', x: 0, y: 0, text: 'Each example lists attribute values.', fontSize: 16 }))).toEqual(['small'])
    expect(rules(board({ id: 'n', type: 'text', x: 0, y: 0, text: 'Each example lists attribute values.', fontSize: 20 }))).toEqual([])
  })
})

describe('draw, as it went wrong on the Intelligence board', () => {
  it('runs one drawing at a time per board: a second draw while one runs is refused, not drawn on top', async () => {
    process.env.FRIDAY_AGENT_FAKE_DELAY_MS = '15'
    try {
      const { service, board, settle } = await drawSetup('draw')
      await service.send({ boardId: board.id, text: 'draw a 4-node fully connected graph' })
      let session = ''
      for (let i = 0; i < 400 && !session; i++) {
        const s = service.open(board.id)
        if (s.runs.some((r) => r.role === 'planner')) session = String(s.session?.id ?? '')
        else await new Promise((r) => setTimeout(r, 5))
      }
      const again = await service.runBoardTool(session, 'mcp__friday-board__draw', { request: 'the same graph again' }, null)
      expect(again.isError).toBe(true)
      expect(again.text).toMatch(/^A drawing is already running on this board/)
      const snap = await settle()
      expect(snap.runs.filter((r) => r.role === 'planner')).toHaveLength(1)
    } finally {
      delete process.env.FRIDAY_AGENT_FAKE_DELAY_MS
    }
  })

  it('lays the plan out again, instead of calling the fixer, when the drawer leaves many problems', async () => {
    const { service, host, board, settle } = await drawSetup('draw-relayout')
    await service.send({ boardId: board.id, text: 'six steps' })
    const snap = await settle()
    expect(host.opened.some((o) => o.instructions.startsWith('You are the fixer'))).toBe(false)
    const draw = JSON.parse(String(snap.toolCalls.find((t) => t.name.endsWith('__draw'))!.output)) as { layoutCheck: { afterDraw: number; relaid?: boolean } }
    expect(draw.layoutCheck).toMatchObject({ afterDraw: 0, relaid: true })
    expect(board.id).toBeTruthy()
  })
})

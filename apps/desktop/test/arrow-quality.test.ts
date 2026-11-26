// Arrow quality on dense boards (John, 2026-11-26: "in graphs that have lots of relations and boxes the arrows are not
// super accurate / presentable"). The plans are the ones audited on his boards: FRID-72's decision-tree plan, the two
// Intelligence plans, and two hand-drawn boards (t3code's data model, AI 3's request flow, which has a cycle) turned
// into plans. Before this change the engine drew them with (crossings / labels on lines / curved / ends off the port):
//   FRID-72 5 / 4 / 11 / 13, Intelligence 1 5 / 6 / 7 / 12, Intelligence 2 0 / 5 / 6 / 8, t3code 0 / 0 / 3 / 0,
//   AI 3 1 / 0 / 3 / 1, and AI 3's cycle took a 1.86× detour round the whole section.
import { describe, expect, it } from 'vitest'
import { normalizeElement } from '../src/main/coordinator/elements'
import { placeArrows } from '../src/main/coordinator/arrows'
import { layoutPlan, outlineTop } from '../src/main/diagram/layout'
import { DiagramPlan } from '../src/main/diagram/plan'
import { arrowStats } from '../src/renderer/boards/seeds/arrowCheck'
import { checkLayout, LAYOUT } from '../src/renderer/boards/seeds/layoutCheck'
import type { Element } from '../src/renderer/canvas/types'
import { INTELLIGENCE_1, INTELLIGENCE_2 } from './fixtures/intelligence'
import { K4 } from './fixtures/plans'
import FRID72 from './fixtures/frid72-plan.json'
import T3CODE from './fixtures/t3code-plan.json'
import AI3 from './fixtures/ai3-flow-plan.json'

type El = Record<string, unknown>

/** The plan laid out and stored the way board_apply_patch stores it: normalised, bound ends on the outlines. */
async function drawn(raw: unknown) {
  const r = await layoutPlan(DiagramPlan.parse(raw), { prefix: 'q_' })
  const live = new Map(r.elements.map((e) => [String(e.id), String(e.type)]))
  const board = new Map(r.elements.map((e) => [String(e.id), normalizeElement(e, null, live)]))
  for (const a of placeArrows(board, new Set(board.keys()))) board.set(String(a.id), a)
  return [...board.values()] as unknown as Element[]
}

const measure = (text: string, fontSize: number) => ({ width: text.length * fontSize * 0.58, height: fontSize * 1.25 })

describe('arrows on dense plans', () => {
  for (const [name, raw] of [['FRID-72', FRID72], ['Intelligence 1', INTELLIGENCE_1], ['Intelligence 2', INTELLIGENCE_2], ['t3code', T3CODE], ['AI 3 (a cycle)', AI3]] as const) {
    it(name + ': no crossings, no curves, no labels on lines, every end on its port, no detours', async () => {
      const st = arrowStats(await drawn(raw))
      expect(st.arrows).toBeGreaterThan(5)
      expect({ crossings: st.crossings, curved: st.curved, labelsOnLines: st.labelsOnLines, offPort: st.offPort, bundles: st.bundles, detours: st.detours })
        .toEqual({ crossings: 0, curved: 0, labelsOnLines: 0, offPort: 0, bundles: 0, detours: 0 })
      expect(st.maxDetour).toBeLessThanOrEqual(1.2)
    })
  }

  it('fans a tree out from one trunk under each test, with square elbows, and lands each head on the diamond or ellipse it points at', async () => {
    const els = await drawn(FRID72)
    const byId = new Map(els.map((e) => [e.id, e]))
    const arrows = els.filter((e) => e.type === 'arrow') as (Element & { points: [number, number][]; rounded: boolean; startBinding: { elementId: string; fixedPoint: [number, number] }; endBinding: { elementId: string; fixedPoint: [number, number] } })[]
    const fromPatrons = arrows.filter((a) => a.startBinding.elementId === 'q_tpatrons')
    expect(fromPatrons).toHaveLength(3)
    // one trunk: every arrow leaves the diamond's bottom point
    for (const a of fromPatrons) expect(a.startBinding.fixedPoint).toEqual([0.5, 1])
    for (const a of arrows) {
      expect(a.rounded).toBe(false)
      const pts = a.points
      // every leg is horizontal or vertical
      for (let i = 1; i < pts.length; i++) expect(Math.min(Math.abs(pts[i][0] - pts[i - 1][0]), Math.abs(pts[i][1] - pts[i - 1][1]))).toBeLessThan(0.5)
      const t = byId.get(a.endBinding.elementId)!
      if (t.type === 'diamond' || t.type === 'ellipse') expect(a.endBinding.fixedPoint[1]).toBeCloseTo(outlineTop(t.type, a.endBinding.fixedPoint[0]), 5)
    }
  })

  it('loops a cycle back up on the left of its boxes, not round the whole section', async () => {
    const els = await drawn(AI3)
    const plan = DiagramPlan.parse(AI3)
    const backId = 'q_edge-' + plan.edges.findIndex((e) => e.from === 'mwv9muii27e89zrr' && e.to === 'mwv9muii2bf6agpm')
    const a = els.find((e) => e.id === backId) as unknown as { startBinding: { fixedPoint: number[] }; endBinding: { fixedPoint: number[] } }
    expect(a.startBinding.fixedPoint).toEqual([0, 0.5])
    expect(a.endBinding.fixedPoint).toEqual([0, 0.5])
  })
})

describe('the layout check on arrows', () => {
  const box = (id: string, x: number, y: number): El => ({ id, type: 'rectangle', x, y, width: 120, height: 60, angle: 0, groupIds: [], rounded: true })
  const arrow = (id: string, from: string, to: string, pts: [number, number][], rounded = false): El => ({
    id, type: 'arrow', x: pts[0][0], y: pts[0][1], width: 0, height: 0, angle: 0, groupIds: [], rounded,
    points: pts.map(([x, y]) => [x - pts[0][0], y - pts[0][1]]), startArrowhead: null, endArrowhead: 'arrow',
    startBinding: { elementId: from, fixedPoint: [0.5, 1] }, endBinding: { elementId: to, fixedPoint: [0.5, 0] },
  })
  const rules = (els: El[]) => checkLayout(els as unknown as Element[], measure, LAYOUT).map((v) => v.rule)

  it('reports two elbow arrows that cross, and not two straight ones that cross wide, as in a fully connected graph', () => {
    const boxes = [box('a', 0, 0), box('b', 400, 0), box('c', 0, 400), box('d', 400, 400)]
    const elbows = [arrow('ad', 'a', 'd', [[40, 62], [40, 230], [460, 230], [460, 398]]), arrow('bc', 'b', 'c', [[440, 62], [440, 200], [80, 200], [80, 398]])]
    expect(rules([...boxes, ...elbows])).toContain('cross')
    const straight = [arrow('ad', 'a', 'd', [[122, 62], [398, 398]]), arrow('bc', 'b', 'c', [[398, 62], [122, 398]])]
    expect(rules([...boxes, ...straight])).not.toContain('cross')
  })

  it('reports an arrow that wanders, judged as drawn: a rounded arrow is the curve through its points', () => {
    const boxes = [box('a', 0, 0), box('b', 0, 300)]
    const loop = arrow('ab', 'a', 'b', [[60, 62], [60, 120], [700, 120], [700, 260], [60, 260], [60, 298]])
    expect(rules([...boxes, loop])).toContain('detour')
    expect(rules([...boxes, arrow('ab', 'a', 'b', [[60, 62], [60, 298]])])).not.toContain('detour')
  })

  it('K4, the engine\'s ring of four boxes, still passes: its two diagonals cross square on', async () => {
    const st = arrowStats(await drawn(K4))
    expect(st.crossings).toBe(1)
    expect(rules((await drawn(K4)) as unknown as El[])).not.toContain('cross')
  })
})

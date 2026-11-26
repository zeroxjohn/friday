// John's example (2026-11-25): four circles w1–w4, every pair joined by an arrow bound centre to centre with
// fixedPoint [0.5, 0.5]. Before the fix board_apply_patch stored the agent's centre points, so every arrowhead sat on
// a label. Each bound end must stop at its circle's outline, a gap outside it, and clear of its label.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools } from '../src/main/coordinator/boardTools'
import { CoordinatorStore } from '../src/main/coordinator/store'

type El = Record<string, unknown> & { x: number; y: number; width: number; height: number }

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'friday-arrow-clip-'))
  dirs.push(dir)
  const boards = new BoardStore(join(dir, 'friday.db'))
  const coord = new CoordinatorStore(() => boards.db)
  const board = boards.create({ title: 'w1–w4' })
  const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
  const patch = async (args: Record<string, unknown>) => {
    const out = await tools.run('board_apply_patch', args, { boardId: board.id, runId: null, toolCallId: null, messageId: null })
    expect(out.isError).toBe(false)
    return JSON.parse(out.text) as { rev: number }
  }
  const stored = () => Object.fromEntries((JSON.parse(boards.open(board.id).elements) as El[]).map((e) => [e.id as string, e]))
  return { boards, board, patch, stored }
}

const R = 130
const CIRCLES = [['w1', 0, 0], ['w2', 620, 0], ['w3', 0, 620], ['w4', 620, 620]] as const
const centre = (id: string) => { const c = CIRCLES.find((k) => k[0] === id)!; return [c[1] + R, c[2] + R] }
const bind = (elementId: string) => ({ elementId, fixedPoint: [0.5, 0.5], mode: 'orbit' })
const PAIRS = [['w1', 'w2'], ['w1', 'w3'], ['w1', 'w4'], ['w2', 'w3'], ['w2', 'w4'], ['w3', 'w4']]

/** The agent's patch, as it sent it: circles, their labels, and arrows from centre to centre. */
const fullyConnected = () => [
  ...CIRCLES.flatMap(([id, x, y]) => [
    { id, type: 'ellipse', x, y, width: 2 * R, height: 2 * R, backgroundColor: '#a5d8ff' },
    { id: id + 't', type: 'text', text: id, containerId: id },
  ]),
  ...PAIRS.map(([a, b]) => {
    const [ax, ay] = centre(a), [bx, by] = centre(b)
    return { id: a + b, type: 'arrow', x: ax, y: ay, points: [[0, 0], [bx - ax, by - ay]], startBinding: bind(a), endBinding: bind(b) }
  }),
]

const ends = (a: El) => {
  const pts = a.points as [number, number][]
  return [pts[0], pts[pts.length - 1]].map(([x, y]) => [a.x + x, a.y + y])
}

describe('a bound arrow end stops at its shape\'s outline', () => {
  it('clips John\'s four connected circles to their outlines, with a gap, clear of the labels', async () => {
    const t = setup()
    await t.patch({ baseRev: 0, put: fullyConnected() })
    const s = t.stored()
    for (const [a, b] of PAIRS) {
      const [start, end] = ends(s[a + b])
      for (const [p, id] of [[start, a], [end, b]] as const) {
        const [cx, cy] = centre(id)
        const d = Math.hypot(p[0] - cx, p[1] - cy)
        // the gap is 5 + strokeWidth / 2 = 6 outside the outline (canvas/binding.ts bindingGap)
        expect(d).toBeGreaterThan(R + 4)
        expect(d).toBeLessThan(R + 8)
      }
    }
  })

  it('moves the bound ends again when a later patch moves a circle', async () => {
    const t = setup()
    const { rev } = await t.patch({ baseRev: 0, put: fullyConnected() })
    await t.patch({ baseRev: rev, put: [{ id: 'w4', x: 900, y: 620 }] })
    const s = t.stored()
    const [, end] = ends(s.w3w4)
    const d = Math.hypot(end[0] - (900 + R), end[1] - (620 + R))
    expect(d).toBeGreaterThan(R + 4)
    expect(d).toBeLessThan(R + 8)
  })

  it('stops at a rectangle\'s edge too', async () => {
    const t = setup()
    await t.patch({ baseRev: 0, put: [
      { id: 'a', type: 'rectangle', x: 0, y: 0, width: 200, height: 100 },
      { id: 'b', type: 'rectangle', x: 400, y: 0, width: 200, height: 100 },
      { id: 'ab', type: 'arrow', x: 100, y: 50, points: [[0, 0], [400, 0]], startBinding: bind('a'), endBinding: bind('b') },
    ] })
    const [start, end] = ends(t.stored().ab)
    expect(start[0]).toBeCloseTo(206, 0)
    expect(end[0]).toBeCloseTo(394, 0)
  })
})

// The layout check board_apply_patch returns (coordinator/lint.ts). One case per rule: the smallest board that breaks
// it, and the patch result that carries it. Problems away from what the patch touched are not reported.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools } from '../src/main/coordinator/boardTools'
import { normalizeElement } from '../src/main/coordinator/elements'
import { lintLayout } from '../src/main/coordinator/lint'
import { CoordinatorStore } from '../src/main/coordinator/store'

type El = Record<string, unknown>

/** Elements as board_apply_patch stores them, without arrow placement: what an agent's points say. */
function board(...parts: El[]) {
  const live = new Map(parts.map((p) => [String(p.id), String(p.type)]))
  return parts.map((p) => normalizeElement(p, null, live))
}
const box = (id: string, x: number, y: number, w = 200, h = 100, type = 'rectangle') => ({ id, type, x, y, width: w, height: h })
const label = (id: string, text: string) => ({ id: id + 't', type: 'text', text, containerId: id })
const bind = (elementId: string, fixedPoint = [0.5, 0.5]) => ({ elementId, fixedPoint, mode: 'orbit' })
const arrow = (id: string, from: [number, number], to: [number, number], a?: string, b?: string, extra: El = {}) => ({
  id, type: 'arrow', x: from[0], y: from[1], points: [[0, 0], [to[0] - from[0], to[1] - from[1]]],
  ...(a ? { startBinding: bind(a) } : {}), ...(b ? { endBinding: bind(b) } : {}), ...extra,
})
const rules = (els: El[], touched = els.map((e) => String(e.id))) => lintLayout(els, new Set(touched)).problems.map((p) => p.rule)

describe('the layout check on a patch', () => {
  it('passes two labelled boxes with room and a clipped arrow between them', () => {
    expect(rules(board(box('a', 0, 0), label('a', 'API'), box('b', 400, 0), label('b', 'Queue'), arrow('ab', [206, 50], [394, 50], 'a', 'b')))).toEqual([])
  })

  it('flags overlapping shapes', () => {
    expect(rules(board(box('a', 0, 0), box('b', 100, 50)))).toContain('overlap')
  })

  it('flags parts closer than 40 units', () => {
    const found = lintLayout(board(box('a', 0, 0), box('b', 220, 0)), new Set(['a', 'b'])).problems
    expect(found).toEqual([expect.objectContaining({ rule: 'gap', ids: ['a', 'b'], distance: 20, min: 40 })])
  })

  it('flags text less than 24 units from its box edge, and text bigger than its box', () => {
    expect(rules(board(box('a', 0, 0, 200, 60), label('a', 'Retry')))).toContain('inset')
    expect(rules(board(box('a', 0, 0, 120, 40), label('a', 'A long label that wraps onto many lines in a small box')))).toContain('overflow')
  })

  it('flags an arrow that runs over a label: John\'s centre-to-centre arrows as the agent sent them', () => {
    const els = board(box('w1', 0, 0, 260, 260, 'ellipse'), label('w1', 'w1'), box('w2', 620, 0, 260, 260, 'ellipse'), label('w2', 'w2'),
      arrow('w1w2', [130, 130], [750, 130], 'w1', 'w2'))
    expect(rules(els)).toContain('covered')
  })

  it('flags an arrow that crosses or grazes a shape it does not join', () => {
    const els = board(box('a', 0, 0), box('mid', 300, 20, 100, 60), box('b', 500, 0), arrow('ab', [206, 50], [494, 50], 'a', 'b'))
    expect(rules(els)).toContain('clear')
    const graze = board(box('a', 0, 0), box('mid', 300, 70, 100, 60), box('b', 500, 0), arrow('ab', [206, 50], [494, 50], 'a', 'b'))
    expect(rules(graze)).toContain('clear')
  })

  it('flags arrowheads that land on one spot', () => {
    const els = board(box('a', 0, 0), box('b', 0, 300), box('c', 400, 150),
      arrow('ac', [100, 106], [394, 200], 'a', 'c'), arrow('bc', [100, 294], [394, 202], 'b', 'c'))
    expect(rules(els)).toContain('heads')
  })

  it('flags an arrow that is not bound at both ends', () => {
    expect(rules(board(box('a', 0, 0), box('b', 400, 0), arrow('ab', [206, 50], [394, 50], 'a')))).toContain('unbound')
  })

  it('reports only problems that involve what the patch touched', () => {
    const els = board(box('a', 0, 0), box('b', 100, 50), box('c', 1000, 0))
    expect(rules(els, ['c'])).toEqual([])
    expect(rules(els, ['b'])).toEqual(['overlap'])
  })
})

describe('board_apply_patch returns the check', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-lint-'))
    dirs.push(dir)
    const boards = new BoardStore(join(dir, 'friday.db'))
    const coord = new CoordinatorStore(() => boards.db)
    const b = boards.create({ title: 'Lint' })
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
    return async (args: El) => JSON.parse((await tools.run('board_apply_patch', args, { boardId: b.id, runId: null, toolCallId: null, messageId: null })).text)
  }

  it('says ok, and asks for one look, when John\'s four circles are drawn: their arrows are clipped now', async () => {
    const patch = setup()
    const R = 130, at = { w1: [0, 0], w2: [620, 0], w3: [0, 620], w4: [620, 620] } as Record<string, number[]>
    const c = (id: string) => [at[id][0] + R, at[id][1] + R] as [number, number]
    const pairs = [['w1', 'w2'], ['w1', 'w3'], ['w1', 'w4'], ['w2', 'w3'], ['w2', 'w4'], ['w3', 'w4']]
    const res = await patch({ baseRev: 0, put: [
      ...Object.keys(at).flatMap((id) => [box(id, at[id][0], at[id][1], 2 * R, 2 * R, 'ellipse'), label(id, id)]),
      ...pairs.map(([a, b]) => arrow(a + b, c(a), c(b), a, b)),
    ] })
    expect(res.layout).toMatchObject({ ok: true, snapshot: expect.stringContaining('board_snapshot') })
  })

  it('lists the problems with what to do, and stays quiet about a clean small edit', async () => {
    const patch = setup()
    const res = await patch({ baseRev: 0, put: [box('a', 0, 0), box('b', 220, 0)] })
    expect(res.layout.ok).toBe(false)
    expect(res.layout.problems[0]).toMatchObject({ rule: 'gap', ids: ['a', 'b'], distance: 20, min: 40, fix: expect.any(String) })
    expect(res.layout.next).toMatch(/at most 2 rounds/)
    const fixed = await patch({ baseRev: res.rev, put: [{ id: 'b', x: 400 }] })
    expect(fixed.layout).toEqual({ ok: true })
  })
})

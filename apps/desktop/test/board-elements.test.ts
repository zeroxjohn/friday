// What board_apply_patch stores: an agent's partial elements, completed in friday's model (coordinator/elements.ts).
// Arrow bindings and groups survive when they are valid, a binding to a missing element is dropped, and a text keeps
// the width the agent measured.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools } from '../src/main/coordinator/boardTools'
import { normalizeElement } from '../src/main/coordinator/elements'
import { CoordinatorStore } from '../src/main/coordinator/store'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'friday-elements-'))
  dirs.push(dir)
  const boards = new BoardStore(join(dir, 'friday.db'))
  const coord = new CoordinatorStore(() => boards.db)
  const board = boards.create({ title: 'Bindings' })
  const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
  const patch = async (args: Record<string, unknown>) => {
    const out = await tools.run('board_apply_patch', args, { boardId: board.id, runId: null, toolCallId: null, messageId: null })
    return JSON.parse(out.text) as { rev: number; applied: { put: string[] }; conflicts: unknown[] }
  }
  const stored = () => Object.fromEntries((JSON.parse(boards.open(board.id).elements) as Record<string, unknown>[]).map((e) => [e.id as string, e]))
  const read = () => boards.open(board.id).rev
  return { boards, board, patch, stored, read }
}

const bind = (elementId: string) => ({ elementId, fixedPoint: [0.5, 0.5], mode: 'orbit' })
const BOXES = [
  { id: 'a', type: 'rectangle', x: 0, y: 0, width: 160, height: 80 },
  { id: 'b', type: 'rectangle', x: 400, y: 0, width: 160, height: 80 },
]

describe('board_apply_patch keeps what the agent drew', () => {
  it('keeps the bindings of a new arrow when both ends are on the board', async () => {
    const t = setup()
    const arrow = { id: 'ab', type: 'arrow', x: 160, y: 40, width: 240, height: 0, points: [[0, 0], [240, 0]], startBinding: bind('a'), endBinding: bind('b') }
    await t.patch({ baseRev: 0, put: [...BOXES, arrow] })
    expect(t.stored().ab).toMatchObject({ startBinding: bind('a'), endBinding: bind('b') })
  })

  it('binds to a shape made in the same patch, and to one made in an earlier patch', async () => {
    const t = setup()
    await t.patch({ baseRev: 0, put: [BOXES[0]] })
    await t.patch({ baseRev: t.read(), put: [BOXES[1], { id: 'ab', type: 'arrow', x: 160, y: 40, points: [[0, 0], [240, 0]], startBinding: bind('a'), endBinding: bind('b') }] })
    expect(t.stored().ab).toMatchObject({ startBinding: bind('a'), endBinding: bind('b') })
  })

  it('drops a binding to a missing element, to itself, to a deleted one, and to a shape an arrow cannot bind to', async () => {
    const t = setup()
    await t.patch({ baseRev: 0, put: [...BOXES, { id: 'free', type: 'freedraw', x: 0, y: 200, points: [[0, 0], [10, 10]] }] })
    await t.patch({
      baseRev: t.read(), del: ['b'],
      put: [
        { id: 'one', type: 'arrow', x: 160, y: 40, points: [[0, 0], [240, 0]], startBinding: bind('a'), endBinding: bind('nope') },
        { id: 'two', type: 'arrow', x: 160, y: 40, points: [[0, 0], [240, 0]], startBinding: bind('two'), endBinding: bind('b') },
        { id: 'three', type: 'arrow', x: 160, y: 40, points: [[0, 0], [240, 0]], startBinding: bind('free'), endBinding: { elementId: 'a' } },
      ],
    })
    const s = t.stored()
    expect(s.one).toMatchObject({ startBinding: bind('a'), endBinding: null })
    expect(s.two).toMatchObject({ startBinding: null, endBinding: null })
    expect(s.three).toMatchObject({ startBinding: null, endBinding: null })
  })

  it('drops the binding of an existing arrow when its shape is deleted, keeps it otherwise, and clears it on null', async () => {
    const t = setup()
    await t.patch({ baseRev: 0, put: [...BOXES, { id: 'ab', type: 'arrow', x: 160, y: 40, points: [[0, 0], [240, 0]], startBinding: bind('a'), endBinding: bind('b') }] })
    await t.patch({ baseRev: t.read(), put: [{ id: 'ab', x: 170 }] })
    // a bound end stays at its shape's outline, 6 units out, wherever the patch put the arrow
    expect(t.stored().ab).toMatchObject({ x: 166, startBinding: bind('a'), endBinding: bind('b') })
    await t.patch({ baseRev: t.read(), put: [{ id: 'ab', startBinding: null }] })
    expect(t.stored().ab).toMatchObject({ startBinding: null, endBinding: bind('b') })
    await t.patch({ baseRev: t.read(), del: ['b'], put: [{ id: 'ab', x: 171 }] })
    expect(t.stored().ab).toMatchObject({ endBinding: null })
  })

  it('keeps groupIds, and an update that gives none keeps the stored ones', async () => {
    const t = setup()
    await t.patch({ baseRev: 0, put: [{ ...BOXES[0], groupIds: ['g1'] }, { id: 'title', type: 'text', text: 'Thread', x: 10, y: 10, groupIds: ['g1', 'g2'] }] })
    expect(t.stored().a).toMatchObject({ groupIds: ['g1'] })
    expect(t.stored().title).toMatchObject({ groupIds: ['g1', 'g2'] })
    await t.patch({ baseRev: t.read(), put: [{ id: 'a', x: 5 }, { id: 'title', groupIds: 'bad' }] })
    expect(t.stored().a).toMatchObject({ x: 5, groupIds: ['g1'] })
    expect(t.stored().title).toMatchObject({ groupIds: ['g1', 'g2'] })
  })

  it('keeps the width and height an agent gives a text, and estimates only what it leaves out', async () => {
    const t = setup()
    await t.patch({ baseRev: 0, put: [{ id: 'm', type: 'text', text: 'Thread', x: 0, y: 0, width: 77, height: 31 }, { id: 'g', type: 'text', text: 'Thread', x: 0, y: 100 }] })
    expect(t.stored().m).toMatchObject({ width: 77, height: 31 })
    expect(t.stored().g).toMatchObject({ width: Math.round(6 * 20 * 0.58), height: 25 })
    await t.patch({ baseRev: t.read(), put: [{ id: 'm', x: 9 }] })
    expect(t.stored().m).toMatchObject({ x: 9, width: 77, height: 31 })
    await t.patch({ baseRev: t.read(), put: [{ id: 'm', text: 'Thread of work' }] })
    expect(t.stored().m).toMatchObject({ width: Math.round(14 * 20 * 0.58), height: 25 })
  })

  it('keeps the seed an agent gives, so a rebuilt board is drawn the same, and makes one otherwise', async () => {
    const t = setup()
    await t.patch({ baseRev: 0, put: [{ ...BOXES[0], seed: 12345 }, BOXES[1]] })
    expect(t.stored().a).toMatchObject({ seed: 12345 })
    expect(typeof t.stored().b.seed).toBe('number')
    await t.patch({ baseRev: t.read(), put: [{ id: 'a', x: 1 }] })
    expect(t.stored().a).toMatchObject({ seed: 12345, x: 1 })
  })

  it('checks the shape of a binding without a board to check it against', () => {
    const ok = normalizeElement({ id: 'x', type: 'arrow', startBinding: bind('a'), endBinding: { elementId: 'b', fixedPoint: ['x', 1] } }, null)
    expect(ok.startBinding).toEqual(bind('a'))
    expect(ok.endBinding).toBeNull()
  })
})

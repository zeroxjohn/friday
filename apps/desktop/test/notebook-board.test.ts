// Notebook cards and dragged-out outputs on the board (captain drive handoffs/notebook-spec.md, rungs 8 and 9): what an
// agent's patch stores for them, that a .friday file keeps them, how the page follows main's events, and where the
// Notebook tool puts a card, all without a window.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { normalizeElement } from '../src/main/coordinator/elements'
import { Editor } from '../src/renderer/canvas/editor'
import { parseFile, serialize } from '../src/renderer/canvas/io'
import type { Element, NotebookElement, NotebookOutputElement } from '../src/renderer/canvas/types'
import { applyEvent } from '../src/renderer/notebook/output/docs'
import { NOTEBOOK_CARD, OUTPUT_BOX } from '../src/renderer/notebook/output/staticCard'
import { TOOLS } from '../src/renderer/ui/tools'
import type { NotebookDoc } from '../src/shared/notebook'

beforeAll(() => { vi.stubGlobal('requestAnimationFrame', () => 0) })

const doc = (over: Partial<NotebookDoc> = {}): NotebookDoc => ({
  notebookId: 'nb1', boardId: 'b1', title: 'Untitled notebook', path: '/tmp/nb1.ipynb', rev: 1,
  cells: [{ id: 'c1', cell_type: 'code', source: 'print(6*7)', execution_count: null, outputs: [], metadata: {} }], ...over,
})

describe('normalizeElement', () => {
  it('keeps a notebook card on its notebook and takes a new title', () => {
    const made = normalizeElement({ type: 'notebook', x: 10, y: 20, width: 560, height: 420, notebookId: 'nb1', path: '/p/nb1.ipynb', title: 'Fit' }, null)
    expect(made).toMatchObject({ type: 'notebook', notebookId: 'nb1', path: '/p/nb1.ipynb', title: 'Fit', width: 560, height: 420, strokeColor: 'transparent' })
    const moved = normalizeElement({ id: made.id, x: 99, notebookId: 'other', path: '/elsewhere', title: 'Fit 2' }, made)
    expect(moved).toMatchObject({ x: 99, notebookId: 'nb1', path: '/p/nb1.ipynb', title: 'Fit 2' })
  })

  it('keeps an output element on its notebook and cell', () => {
    const made = normalizeElement({ type: 'notebook-output', notebookId: 'nb1', cellId: 'c1', width: 300, height: 200 }, null)
    expect(made).toMatchObject({ type: 'notebook-output', notebookId: 'nb1', cellId: 'c1', width: 300, height: 200 })
    expect(normalizeElement({ id: made.id, y: 5, cellId: 'c9' }, made)).toMatchObject({ y: 5, cellId: 'c1' })
  })

  it('lets an arrow bind to either', () => {
    const live = new Map([['n', 'notebook'], ['o', 'notebook-output']])
    const arrow = normalizeElement({ type: 'arrow', startBinding: { elementId: 'n', fixedPoint: [0.5, 1] }, endBinding: { elementId: 'o', fixedPoint: [0.5, 0] } }, null, live)
    expect(arrow.startBinding).toMatchObject({ elementId: 'n' })
    expect(arrow.endBinding).toMatchObject({ elementId: 'o' })
  })
})

describe('.friday files', () => {
  it('keep both element types with their fields', () => {
    const base = { x: 0, y: 0, width: 560, height: 420, angle: 0, seed: 1, version: 1, strokeColor: 'transparent', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, rounded: true, groupIds: [], locked: false } satisfies Omit<Element, 'id' | 'type'>
    const notebook: NotebookElement = { ...base, id: 'n', type: 'notebook', notebookId: 'nb1', path: '/p/nb1.ipynb', title: 'Fit' }
    const output: NotebookOutputElement = { ...base, id: 'o', type: 'notebook-output', notebookId: 'nb1', cellId: 'c1' }
    const els: Element[] = [notebook, output]
    const back = parseFile(serialize(els, { scrollX: 0, scrollY: 0, zoom: 1 })).elements
    expect(back).toEqual(els)
  })
})

describe('the page copy of a notebook', () => {
  it('clears a cell when its run starts, appends outputs, joins streams and sets the count when it ends', () => {
    let d = doc({ cells: [{ ...doc().cells[0], outputs: [{ output_type: 'stream', name: 'stdout', text: 'old\n' }] }] })
    d = applyEvent(d, { type: 'cell', notebookId: 'nb1', cellId: 'c1', running: true, executionCount: null })
    expect(d.cells[0].outputs).toEqual([])
    d = applyEvent(d, { type: 'output', notebookId: 'nb1', cellId: 'c1', output: { output_type: 'stream', name: 'stdout', text: '4' } })
    d = applyEvent(d, { type: 'output', notebookId: 'nb1', cellId: 'c1', output: { output_type: 'stream', name: 'stdout', text: '2\n' } })
    expect(d.cells[0].outputs).toEqual([{ output_type: 'stream', name: 'stdout', text: '42\n' }])
    d = applyEvent(d, { type: 'cell', notebookId: 'nb1', cellId: 'c1', running: false, executionCount: 1, ok: true })
    expect(d.cells[0].execution_count).toBe(1)
    const png = { output_type: 'display_data', data: { 'image/png': 'AAAA' }, metadata: {} } as const
    d = applyEvent(d, { type: 'output', notebookId: 'nb1', cellId: 'c1', output: png, clear: true })
    expect(d.cells[0].outputs).toEqual([png])
  })

  it('ignores other notebooks, unknown cells, queued runs and older docs', () => {
    const d = doc({ rev: 5 })
    expect(applyEvent(d, { type: 'output', notebookId: 'nb2', cellId: 'c1', output: { output_type: 'stream', name: 'stdout', text: 'x' } })).toBe(d)
    expect(applyEvent(d, { type: 'output', notebookId: 'nb1', cellId: 'zz', output: { output_type: 'stream', name: 'stdout', text: 'x' } })).toBe(d)
    expect(applyEvent(d, { type: 'cell', notebookId: 'nb1', cellId: 'c1', running: true, queued: true, executionCount: null })).toBe(d)
    expect(applyEvent(d, { type: 'doc', doc: doc({ rev: 4, title: 'old' }) })).toBe(d)
    expect(applyEvent(d, { type: 'doc', doc: doc({ rev: 6, title: 'new' }) }).title).toBe('new')
  })
})

describe('the Notebook tool', () => {
  const setup = () => {
    const ed = new Editor()
    const create = vi.fn(async ({ boardId }: { boardId: string }) => doc({ boardId }))
    ed.notebooks = { create } as unknown as NonNullable<Editor['notebooks']>
    ed.boardId = () => 'b1'
    return { ed, create }
  }

  it('is N on the toolbar, a key no other tool uses', () => {
    expect(TOOLS.find((t) => t.id === 'notebook')?.key).toBe('N')
    expect(TOOLS.filter((t) => t.key.toUpperCase() === 'N')).toHaveLength(1)
  })

  it('places a card centred on the click, as one undo step, selected and focused, and goes back to selection', async () => {
    const { ed, create } = setup()
    ed.setTool('notebook')
    await ed.placeNotebook([100, 200])
    expect(create).toHaveBeenCalledWith({ boardId: 'b1' })
    const el = ed.scene.elements[0] as NotebookElement
    expect(el).toMatchObject({ type: 'notebook', notebookId: 'nb1', path: '/tmp/nb1.ipynb', width: NOTEBOOK_CARD.width, height: NOTEBOOK_CARD.height })
    expect([el.x + el.width / 2, el.y + el.height / 2]).toEqual([100, 200])
    expect([...ed.selection]).toEqual([el.id])
    expect(ed.tool).toBe('selection')
    expect((ed as unknown as { focused: string }).focused).toBe(el.id)
    ed.undo()
    expect(ed.scene.elements).toHaveLength(0)
    ed.redo()
    expect(ed.scene.elements.map((e) => e.id)).toEqual([el.id])
  })

  it('places at the centre of the view without a point, and keeps the tool when it is locked on', async () => {
    const { ed } = setup()
    ed.viewport = { scrollX: -1000, scrollY: -500, zoom: 1 }
    ed.locked = true
    ed.setTool('notebook')
    await ed.placeNotebook()
    const el = ed.scene.elements[0]
    expect([el.x + el.width / 2, el.y + el.height / 2]).toEqual(ed.screenToWorld(0, 0))
    expect(ed.tool).toBe('notebook')
  })

  it('says why and adds nothing without an open board', async () => {
    const { ed, create } = setup()
    ed.boardId = () => null
    const notify = vi.fn()
    ed.notify = notify
    await ed.placeNotebook([0, 0])
    expect(create).not.toHaveBeenCalled()
    expect(ed.scene.elements).toHaveLength(0)
    expect(notify).toHaveBeenCalled()
  })

  it('drops an output as an element the size it had on screen, padded and kept within bounds', () => {
    const { ed } = setup()
    const el = ed.placeNotebookOutput('nb1', 'c1', [50, 60], { w: 200, h: 100 })
    expect(el).toMatchObject({ type: 'notebook-output', notebookId: 'nb1', cellId: 'c1', x: 50 - OUTPUT_BOX.pad, y: 60 - OUTPUT_BOX.pad, width: 200 + 2 * OUTPUT_BOX.pad, height: 100 + 2 * OUTPUT_BOX.pad })
    expect([...ed.selection]).toEqual([el.id])
    const big = ed.placeNotebookOutput('nb1', 'c1', [0, 0], { w: 5000, h: 1 })
    expect([big.width, big.height]).toEqual([OUTPUT_BOX.maxW, OUTPUT_BOX.minH])
    ed.undo()
    expect(ed.scene.elements).toHaveLength(1)
  })
})

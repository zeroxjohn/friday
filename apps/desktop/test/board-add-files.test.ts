// board_add_files (coordinator/boardTools.ts): which local files it takes (files/localFile.ts), where a row of cards goes
// (coordinator/place.ts), and the one patch it makes, against a fake importer in place of the page's readAnyFile and a
// fake notebook service.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools, setNotebookApi, type FileImporter } from '../src/main/coordinator/boardTools'
import { readScene } from '../src/main/coordinator/elements'
import { CoordinatorStore, describeTool } from '../src/main/coordinator/store'
import { MARGIN, placeRow, ROW_GAP, rowAt, type Box } from '../src/main/coordinator/place'
import { checkLocalFile, resolveLocalPath } from '../src/main/files/localFile'
import type { NotebookApi } from '../src/main/notebook/api'
import { NotebookStore } from '../src/main/notebook/store'
import { MAX_IMAGE_BYTES } from '../src/shared/images'

const cleanup: (() => unknown)[] = []
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f()
  setNotebookApi(null)
})

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), 'friday-add-files-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const near = (a: Box, b: Box) => !(a.x + a.w + MARGIN <= b.x || b.x + b.w + MARGIN <= a.x || a.y + a.h + MARGIN <= b.y || b.y + b.h + MARGIN <= a.y)

describe('placeRow', () => {
  const sizes = [{ w: 280, h: 432 }, { w: 280, h: 64 }]

  it('lays the cards left to right, tops aligned, ROW_GAP apart', () => {
    const row = rowAt(sizes, 100, 50)
    expect(row).toEqual([{ x: 100, y: 50, w: 280, h: 432 }, { x: 100 + 280 + ROW_GAP, y: 50, w: 280, h: 64 }])
  })

  it('keeps the wanted spot when it is free', () => {
    expect(placeRow(sizes, [{ x: 2000, y: 2000, w: 100, h: 100 }], 0, 0)[0]).toMatchObject({ x: 0, y: 0 })
  })

  it('moves the row to the nearest spot that keeps MARGIN from everything', () => {
    const obstacles = [{ x: -50, y: -50, w: 400, h: 300 }, { x: 500, y: 600, w: 200, h: 200 }]
    const row = placeRow(sizes, obstacles, 0, 0)
    for (const card of row) for (const o of obstacles) expect(near(card, o)).toBe(false)
    expect(row[1].x - row[0].x).toBe(280 + ROW_GAP)
    expect(row[1].y).toBe(row[0].y)
    // the nearest free spot, not the far side of the board
    expect(Math.hypot(row[0].x, row[0].y)).toBeLessThan(800)
  })

  it('goes under everything when no spot near is free', () => {
    const wall = [{ x: -5000, y: -5000, w: 10000, h: 10000 }]
    const row = placeRow(sizes, wall, 0, 0)
    expect(row[0].y).toBeGreaterThanOrEqual(5000 + MARGIN)
  })
})

describe('checkLocalFile', () => {
  it('resolves absolute, ~/ and project-relative paths, and refuses a relative one without a project', () => {
    expect(resolveLocalPath('/a/b.pdf', null)).toEqual({ path: '/a/b.pdf' })
    expect(resolveLocalPath('~/x.pdf', null)).toEqual({ path: join(homedir(), 'x.pdf') })
    expect(resolveLocalPath('nlp/a.pdf', '/proj')).toEqual({ path: '/proj/nlp/a.pdf' })
    expect(resolveLocalPath('nlp/a.pdf', null)).toMatchObject({ reason: expect.stringMatching(/no project folder/) })
  })

  it('takes a readable regular file, and says why for anything else', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'a.pdf'), '%PDF-1.4')
    writeFileSync(join(dir, 'empty.pdf'), '')
    writeFileSync(join(dir, 'secret.pdf'), '%PDF-1.4')
    chmodSync(join(dir, 'secret.pdf'), 0o000)
    mkdirSync(join(dir, 'folder'))
    symlinkSync(join(dir, 'a.pdf'), join(dir, 'link.pdf'))
    expect(await checkLocalFile('a.pdf', dir)).toEqual({ path: join(dir, 'a.pdf'), name: 'a.pdf', size: 8 })
    expect(await checkLocalFile(join(dir, 'link.pdf'), null)).toMatchObject({ name: 'link.pdf', size: 8 })
    expect(await checkLocalFile('missing.pdf', dir)).toEqual({ reason: 'does not exist' })
    expect(await checkLocalFile('empty.pdf', dir)).toEqual({ reason: 'is empty' })
    expect(await checkLocalFile('folder', dir)).toMatchObject({ reason: expect.stringMatching(/^is a folder/) })
    expect(await checkLocalFile('/dev/null', null)).toEqual({ reason: 'is not a regular file' })
    if (process.getuid?.() !== 0) expect(await checkLocalFile('secret.pdf', dir)).toEqual({ reason: 'cannot be read: permission denied' })
  })

  it('refuses a file over the 200 MiB import limit without reading it', async () => {
    const dir = tmp()
    const big = join(dir, 'big.pdf')
    writeFileSync(big, '')
    const { truncateSync } = await import('node:fs')
    truncateSync(big, MAX_IMAGE_BYTES + 1)
    expect(await checkLocalFile(big, null)).toEqual({ reason: 'is larger than 200 MB, the import limit' })
  })
})

describe('NotebookStore.adopt', () => {
  it('opens an .ipynb friday did not make where it is, once, and refuses a file that is not a notebook', async () => {
    const dir = tmp()
    const store = new NotebookStore(join(dir, 'index.json'), 400, 0)
    const path = join(dir, 'Lab 3.ipynb')
    const text = JSON.stringify({ nbformat: 4, nbformat_minor: 4, metadata: {}, cells: [{ cell_type: 'code', source: ['x = 1\n', 'x'], outputs: [], execution_count: null, metadata: {} }] })
    writeFileSync(path, text)
    const doc = await store.adopt(path, 'b1')
    expect(doc).toMatchObject({ boardId: 'b1', path, title: 'Lab 3' })
    expect(doc.cells.map((c) => c.source)).toEqual(['x = 1\nx'])
    expect((await store.adopt(path, 'b1')).notebookId).toBe(doc.notebookId)
    expect(readFileSync(path, 'utf8')).toBe(text)
    writeFileSync(join(dir, 'v3.ipynb'), JSON.stringify({ nbformat: 3, worksheets: [] }))
    await expect(store.adopt(join(dir, 'v3.ipynb'), 'b1')).rejects.toThrow(/nbformat 4/)
    writeFileSync(join(dir, 'bad.ipynb'), 'not json')
    await expect(store.adopt(join(dir, 'bad.ipynb'), 'b1')).rejects.toThrow(/not JSON/)
  })
})

describe('board_add_files', () => {
  function setup(elements: Record<string, unknown>[] = [], view: [number, number] | null = [1000, 1000]) {
    const dir = tmp()
    const boards = new BoardStore(join(dir, 'friday.db'))
    cleanup.push(() => boards.close())
    const coord = new CoordinatorStore(() => boards.db)
    const board = boards.create({ title: 'Papers', elements })
    const reads: string[] = []
    const importer: FileImporter = {
      projectDir: () => dir,
      view: async () => view,
      async read(f) {
        reads.push(f.name)
        if (f.name.endsWith('.txt')) return { error: '“' + f.name + '” is not a file friday can put on the board. Use an image, or a Word, PowerPoint, Excel or PDF file.' }
        return { card: { type: 'file', width: 280, height: 432, fileId: 'a'.repeat(64), kind: 'pdf', name: f.name, mimeType: 'application/pdf', sizeBytes: f.size, pages: 3, rendered: 3 } }
      },
    }
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {}, importer })
    const call = async (args: Record<string, unknown>) => {
      const out = await tools.run('board_add_files', args, { boardId: board.id, runId: null, toolCallId: null, messageId: null })
      return { ...out, body: out.text.startsWith('{') ? JSON.parse(out.text) : null }
    }
    return { dir, boards, board, call, reads }
  }

  it('adds two PDFs as file cards in one patch, in a row at the view centre, and skips the rest with reasons', async () => {
    const { dir, boards, board, call, reads } = setup()
    mkdirSync(join(dir, 'nlp'))
    writeFileSync(join(dir, 'nlp/chapter23.pdf'), '%PDF-1.4 one')
    writeFileSync(join(dir, 'nlp/summary.pdf'), '%PDF-1.4 two')
    writeFileSync(join(dir, 'notes.txt'), 'hi')
    const rev = readScene(boards, board.id).rev
    const r = await call({ paths: ['nlp/chapter23.pdf', join(dir, 'nlp/summary.pdf'), 'notes.txt', 'gone.pdf', 'nlp/chapter23.pdf'] })
    expect(r.isError).toBe(false)
    expect(reads).toEqual(['chapter23.pdf', 'summary.pdf', 'notes.txt'])
    expect(r.body.added.map((a: { path: string; type: string }) => [a.path, a.type])).toEqual([['nlp/chapter23.pdf', 'file'], [join(dir, 'nlp/summary.pdf'), 'file']])
    expect(r.body.skipped).toEqual([
      { path: 'notes.txt', reason: 'is not a file friday can put on the board. Use an image, or a Word, PowerPoint, Excel or PDF file' },
      { path: 'gone.pdf', reason: 'does not exist' },
      { path: 'nlp/chapter23.pdf', reason: 'is listed twice' },
    ])
    expect(r.body.rev).toBe(rev + 1)
    const els = readScene(boards, board.id).rows.map((x) => x.el)
    expect(els.map((e) => [e.type, e.name, e.pages])).toEqual([['file', 'chapter23.pdf', 3], ['file', 'summary.pdf', 3]])
    // centred on the view: the row is 580 wide and 432 tall
    expect(els[0]).toMatchObject({ x: 1000 - 290, y: 1000 - 216 })
    expect(els[1].x).toBe(1000 - 290 + 300)
    expect(els[1].y).toBe(els[0].y)
  })

  it('never lands on what is in the view', async () => {
    const { dir, boards, board, call } = setup([{ id: 'box', type: 'rectangle', x: 700, y: 700, width: 600, height: 600 }])
    writeFileSync(join(dir, 'a.pdf'), '%PDF-1.4')
    writeFileSync(join(dir, 'b.pdf'), '%PDF-1.5')
    await call({ paths: ['a.pdf', 'b.pdf'] })
    const els = readScene(boards, board.id).rows.map((x) => x.el)
    const box = { x: 700, y: 700, w: 600, h: 600 }
    for (const e of els.filter((e) => e.type === 'file')) expect(near({ x: Number(e.x), y: Number(e.y), w: Number(e.width), h: Number(e.height) }, box)).toBe(false)
  })

  it('puts the row at x, y, or to the right of near', async () => {
    const { dir, boards, board, call } = setup([{ id: 'box', type: 'rectangle', x: 0, y: 0, width: 200, height: 100 }])
    writeFileSync(join(dir, 'a.pdf'), '%PDF-1.4')
    const at = await call({ paths: ['a.pdf'], x: -900, y: 40 })
    expect(readScene(boards, board.id).rows.map((x) => x.el).find((e) => e.id === at.body.added[0].id)).toMatchObject({ x: -900, y: 40 })
    const r = await call({ paths: ['a.pdf'], near: 'box' })
    expect(readScene(boards, board.id).rows.map((x) => x.el).find((e) => e.id === r.body.added[0].id)).toMatchObject({ x: 256, y: 0 })
    expect((await call({ paths: ['a.pdf'], near: 'nope' })).isError).toBe(true)
  })

  it('opens a notebook in place as a notebook card', async () => {
    const { dir, boards, board, call } = setup()
    const docs: string[] = []
    setNotebookApi({
      async adopt(a: { boardId: string; path: string }) { docs.push(a.path); return { notebookId: 'nb9', boardId: a.boardId, path: a.path, title: 'lab', cells: [], rev: 1 } },
    } as unknown as NotebookApi)
    writeFileSync(join(dir, 'lab.ipynb'), '{"nbformat":4,"cells":[]}')
    const r = await call({ paths: ['lab.ipynb'] })
    expect(r.body.added).toEqual([{ path: 'lab.ipynb', id: expect.any(String), type: 'notebook', notebookId: 'nb9' }])
    expect(docs).toEqual([join(dir, 'lab.ipynb')])
    expect(readScene(boards, board.id).rows[0].el).toMatchObject({ type: 'notebook', notebookId: 'nb9', path: join(dir, 'lab.ipynb'), title: 'lab', width: 560 })
  })

  it('is an error, with each reason, when nothing could be added', async () => {
    const { call } = setup()
    const r = await call({ paths: ['nothing.pdf'] })
    expect(r.isError).toBe(true)
    expect(r.body).toEqual({ added: [], skipped: [{ path: 'nothing.pdf', reason: 'does not exist' }] })
  })

  it('shows the file names in the chat', () => {
    expect(describeTool('mcp__friday-board__board_add_files', JSON.stringify({ paths: ['/x/nlp/chapter23_4e.pdf', 'Chapter_23_Summary.pdf'] }))).toEqual(['board.add_files', 'chapter23_4e.pdf, Chapter_23_Summary.pdf'])
  })
})

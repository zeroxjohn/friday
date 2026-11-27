// The notebook service in main against the real uv and ipykernel: one scratch env in a temp userData, made once and
// shared by every test in this file (the first make downloads from uv's cache, so it takes a while). Covers print,
// a matplotlib PNG, an error, interrupt, completion and restart, a %pip line, and the .ipynb round trip.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { NbOutput, NotebookEvent } from '../src/shared/notebook'
import { splitInstalls } from '../src/main/notebook/pip'
import { NotebookService } from '../src/main/notebook/service'
import { fromIpynb, toIpynb } from '../src/main/notebook/store'

const root = mkdtempSync(join(tmpdir(), 'friday-nb-'))
const userData = join(root, 'userData')
const project = join(root, 'project')
const BOARD = 'scratchboard1'
const PROJECT_BOARD = 'projectboard1'
let svc: NotebookService
const events: NotebookEvent[] = []

beforeAll(async () => {
  mkdirSync(project, { recursive: true })
  svc = new NotebookService({ userData, projectDir: (b) => (b === PROJECT_BOARD ? project : null), saveDelay: 20 })
  svc.onEvent((e) => events.push(e))
  await svc.envs.ensure(BOARD)
}, 110_000)

afterAll(async () => {
  await svc?.shutdownAll()
  rmSync(root, { recursive: true, force: true })
}, 20_000)

async function runCell(source: string, notebookId?: string) {
  const doc = notebookId ? await svc.patch(notebookId, { op: 'add', cell: { cell_type: 'code', source }, after: 'end' }) : await svc.create({ boardId: BOARD, cells: [{ cell_type: 'code', source }] })
  const cell = notebookId ? doc.cells[doc.cells.length - 1] : doc.cells[0]
  const r = await svc.run({ boardId: BOARD, notebookId: doc.notebookId, cellId: cell.id })
  return { r, doc, outputs: (await svc.cell(doc.notebookId, cell.id))!.outputs as NbOutput[] }
}

describe('notebook kernel', () => {
  it('runs print(1) and streams it', async () => {
    const { r, doc, outputs } = await runCell('print(1)')
    expect(r).toEqual({ ok: true, executionCount: 1, error: null })
    expect(outputs).toEqual([{ output_type: 'stream', name: 'stdout', text: '1\n' }])
    expect(events.some((e) => e.type === 'output' && e.notebookId === doc.notebookId && e.output.output_type === 'stream')).toBe(true)
    expect(svc.status(BOARD).state).toBe('idle')
  }, 60_000)

  it('shows a matplotlib plot as image/png', async () => {
    const { r, outputs } = await runCell('import matplotlib.pyplot as plt\nplt.plot([1, 3, 2])\nplt.show()')
    expect(r.ok).toBe(true)
    const png = outputs.find((o) => o.output_type === 'display_data')
    expect(png && png.output_type === 'display_data' && String(png.data['image/png']).length).toBeGreaterThan(1000)
  }, 60_000)

  it('turns 1/0 into an error output', async () => {
    const { r, outputs } = await runCell('1/0')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('ZeroDivisionError')
    expect(outputs[0]).toMatchObject({ output_type: 'error', ename: 'ZeroDivisionError' })
  }, 30_000)

  it('interrupts, completes and restarts', async () => {
    const doc = await svc.create({ boardId: BOARD, cells: [{ cell_type: 'code', source: 'import time\nx = 41\ntime.sleep(30)' }, { cell_type: 'code', source: 'print("queued")' }] })
    const [slow, next] = doc.cells
    const running = svc.run({ boardId: BOARD, notebookId: doc.notebookId, cellId: slow.id })
    const queued = svc.run({ boardId: BOARD, notebookId: doc.notebookId, cellId: next.id })
    await new Promise((res) => setTimeout(res, 1500))
    expect(await svc.interrupt(BOARD)).toBe(true)
    expect((await running).error).toContain('KeyboardInterrupt')
    expect((await queued).ok).toBe(false)
    const c = await svc.complete({ boardId: BOARD, code: 'import os\nos.pa', cursor: 'import os\nos.pa'.length })
    expect(c.matches).toContain('path')
    expect(c.start).toBe('import os\nos.'.length)
    expect(await svc.restart(BOARD)).toBe(true)
    const { outputs } = await runCell('x', doc.notebookId)
    expect(outputs[0]).toMatchObject({ output_type: 'error', ename: 'NameError' })
  }, 60_000)

  it('keeps a \\r progress loop as one line, live and in the saved file', async () => {
    const { r, doc, outputs } = await runCell('import sys, time\nfor i in range(30):\n    sys.stderr.write("\\r%d%%|%s" % (i, "#" * i)); sys.stderr.flush(); time.sleep(0.005)\nsys.stderr.write("\\n"); sys.stderr.flush()\nprint("done")')
    expect(r.ok).toBe(true)
    expect(outputs).toEqual([{ output_type: 'stream', name: 'stderr', text: '29%|' + '#'.repeat(29) + '\n' }, { output_type: 'stream', name: 'stdout', text: 'done\n' }])
    expect(events.filter((e) => e.type === 'output' && e.notebookId === doc.notebookId).length).toBeGreaterThan(1)
  }, 60_000)

  it('installs %pip lines with uv and records them in requirements.txt', async () => {
    expect(splitInstalls('%pip install -q six\n!uv pip install "attrs>=23"\nprint(2)')).toEqual({ code: '\n\nprint(2)', installs: [['six'], ['attrs>=23']] })
    const { r, outputs } = await runCell('%pip install six\nimport six\nprint(six.__name__)')
    expect(r.ok).toBe(true)
    const text = outputs.filter((o) => o.output_type === 'stream').map((o) => (o as { text: string }).text).join('')
    expect(text).toContain('Installing six')
    expect(text.trimEnd().endsWith('six')).toBe(true)
    expect(readFileSync(join(userData, 'notebook-envs/default/requirements.txt'), 'utf8')).toMatch(/^six$/m)
    expect((await svc.env(BOARD)).packages.some((p) => p.name === 'six')).toBe(true)
  }, 90_000)

  it('saves nbformat 4.5 and reads it back after a relaunch', async () => {
    const { doc } = await runCell('print("saved")')
    await svc.patch(doc.notebookId, { op: 'add', cell: { cell_type: 'markdown', source: '# Notes\nline two' }, after: null }, 'page')
    await svc.store.settle()
    const json = JSON.parse(readFileSync(doc.path, 'utf8'))
    expect(doc.path).toBe(join(userData, 'attachments/notebooks', doc.notebookId + '.ipynb'))
    expect(json).toMatchObject({ nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { name: 'python3' }, friday: { notebookId: doc.notebookId } } })
    expect(json.cells.map((c: { cell_type: string }) => c.cell_type)).toEqual(['markdown', 'code'])
    expect(json.cells[0].source).toEqual(['# Notes\n', 'line two'])
    expect(json.cells[1]).toMatchObject({ execution_count: expect.any(Number), outputs: [{ output_type: 'stream', text: ['saved\n'] }] })
    const again = new NotebookService({ userData, projectDir: () => null })
    const reread = await again.open(doc.notebookId)
    expect(reread.cells).toEqual((await svc.open(doc.notebookId)).cells)
    expect(fromIpynb(toIpynb(reread), reread).cells).toEqual(reread.cells)
  }, 30_000)

  it('puts a project notebook in <project>/notebooks and its env in <project>/.venv', async () => {
    const doc = await svc.create({ boardId: PROJECT_BOARD, title: 'Gradient descent (numpy)' })
    expect(doc.path).toBe(join(project, 'notebooks/gradient-descent-numpy.ipynb'))
    expect(existsSync(doc.path)).toBe(true)
    expect((await svc.create({ boardId: PROJECT_BOARD, title: 'Gradient descent (numpy)' })).path).toBe(join(project, 'notebooks/gradient-descent-numpy-2.ipynb'))
    expect(svc.envs.place(PROJECT_BOARD)).toMatchObject({ kind: 'project', dir: join(project, '.venv'), manifest: join(project, 'requirements.txt') })
  })
})

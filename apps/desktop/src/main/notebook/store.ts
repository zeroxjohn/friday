// Notebook files (spec §2 "Files"). Main is the only writer of a notebook's .ipynb: it keeps the doc in memory, saves
// 400 ms after the last change and flushes on quit. The file is plain nbformat 4.5 with cell ids, so Jupyter, VS Code
// and git read it as they would any notebook; friday's own ids sit in metadata.friday.
//
// Which file a notebookId names is kept in userData/notebook/index.json ({ notebooks: { id: { path, boardId } },
// ownEnv: [boardId] }). It is written at once on every create, so it survives a crash and a relaunch. A board element
// also holds the path, but main cannot read the scene, so the index is the one place open(notebookId) looks.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { CellPatch, CellType, NbCell, NbOutput, NotebookDoc } from '../../shared/notebook'

interface Index { notebooks: Record<string, { path: string; boardId: string }>; ownEnv: string[] }

export const newNotebookId = () => 'nb' + Date.now().toString(36) + randomBytes(4).toString('hex')
export const newCellId = () => randomBytes(4).toString('hex')
const CELL_ID = /^[A-Za-z0-9_-]{1,64}$/

export const cleanNotebookTitle = (t: string | undefined) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Untitled notebook'

/** "Gradient descent (numpy)" → gradient-descent-numpy. */
export const slug = (title: string) =>
  title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'notebook'

/** dir/<name>.ipynb, or dir/<name>-2.ipynb and on when that file exists. */
export function freePath(dir: string, name: string) {
  for (let i = 1; ; i++) {
    const p = join(dir, (i === 1 ? name : name + '-' + i) + '.ipynb')
    if (!existsSync(p)) return p
  }
}

export function newCell(c: { id?: string; cell_type: CellType; source: string }, taken?: (id: string) => boolean): NbCell {
  let id = c.id && CELL_ID.test(c.id) && !taken?.(c.id) ? c.id : newCellId()
  while (taken?.(id)) id = newCellId()
  return c.cell_type === 'code'
    ? { id, cell_type: 'code', source: c.source, execution_count: null, outputs: [], metadata: {} }
    : { id, cell_type: 'markdown', source: c.source, metadata: {} }
}

const joinText = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.join('') : v)
/** nbformat's multiline strings, as Jupyter writes them: one string per line, each keeping its newline. */
const lines = (s: string) => (s ? s.split(/(?<=\n)/) : [])

function readOutput(o: Record<string, unknown>): NbOutput | null {
  const data = () => Object.fromEntries(Object.entries((o.data as Record<string, unknown>) ?? {}).map(([k, v]) => [k, joinText(v)]))
  const meta = () => (o.metadata as Record<string, unknown>) ?? {}
  switch (o.output_type) {
    case 'stream': return { output_type: 'stream', name: o.name === 'stderr' ? 'stderr' : 'stdout', text: String(joinText(o.text) ?? '') }
    case 'execute_result': return { output_type: 'execute_result', execution_count: typeof o.execution_count === 'number' ? o.execution_count : null, data: data(), metadata: meta() }
    case 'display_data': return { output_type: 'display_data', data: data(), metadata: meta() }
    case 'error': return { output_type: 'error', ename: String(o.ename ?? ''), evalue: String(o.evalue ?? ''), traceback: Array.isArray(o.traceback) ? o.traceback.map(String) : [] }
    default: return null
  }
}

function writeOutput(o: NbOutput): Record<string, unknown> {
  const data = (d: Record<string, unknown>) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' && (k.startsWith('text/') || k === 'application/javascript') ? lines(v) : v]))
  switch (o.output_type) {
    case 'stream': return { name: o.name, output_type: 'stream', text: lines(o.text) }
    case 'execute_result': return { data: data(o.data), execution_count: o.execution_count, metadata: o.metadata, output_type: 'execute_result' }
    case 'display_data': return { data: data(o.data), metadata: o.metadata, output_type: 'display_data' }
    case 'error': return { ename: o.ename, evalue: o.evalue, output_type: 'error', traceback: o.traceback }
  }
}

/** An .ipynb's JSON as a NotebookDoc. Cells without an id (nbformat < 4.5) get one. */
export function fromIpynb(json: Record<string, unknown>, at: { notebookId: string; boardId: string; path: string }): NotebookDoc {
  const meta = (json.metadata as Record<string, unknown>) ?? {}
  const friday = (meta.friday as Record<string, unknown>) ?? {}
  const seen = new Set<string>()
  const cells = ((json.cells as Record<string, unknown>[]) ?? []).filter((c) => c.cell_type === 'code' || c.cell_type === 'markdown').map((c) => {
    const cell = newCell({ id: c.id as string, cell_type: c.cell_type as CellType, source: String(joinText(c.source) ?? '') }, (id) => seen.has(id))
    seen.add(cell.id)
    cell.metadata = (c.metadata as Record<string, unknown>) ?? {}
    if (cell.cell_type === 'code') {
      cell.execution_count = typeof c.execution_count === 'number' ? c.execution_count : null
      cell.outputs = ((c.outputs as Record<string, unknown>[]) ?? []).map(readOutput).filter((o): o is NbOutput => !!o)
    }
    return cell
  })
  const title = typeof friday.title === 'string' ? friday.title : basename(at.path, '.ipynb')
  return { ...at, title, cells, rev: 1 }
}

export function toIpynb(doc: NotebookDoc): Record<string, unknown> {
  return {
    cells: doc.cells.map((c) => c.cell_type === 'code'
      ? { cell_type: 'code', execution_count: c.execution_count ?? null, id: c.id, metadata: c.metadata, outputs: (c.outputs ?? []).map(writeOutput), source: lines(c.source) }
      : { cell_type: 'markdown', id: c.id, metadata: c.metadata, source: lines(c.source) }),
    metadata: {
      friday: { boardId: doc.boardId, notebookId: doc.notebookId, title: doc.title },
      kernelspec: { display_name: 'Python 3 (ipykernel)', language: 'python', name: 'python3' },
      language_info: { name: 'python' },
    },
    nbformat: 4,
    nbformat_minor: 5,
  }
}

const serialize = (doc: NotebookDoc) => JSON.stringify(toIpynb(doc), null, 1) + '\n'

export class NotebookStore {
  private docs = new Map<string, NotebookDoc>()
  private timers = new Map<string, NodeJS.Timeout>()
  private saving = new Map<string, Promise<void>>()
  private index: Index = { notebooks: {}, ownEnv: [] }

  constructor(private indexPath: string, private delay = 400) {
    try { this.index = { ...this.index, ...JSON.parse(readFileSync(indexPath, 'utf8')) } } catch { /* first use or a broken file */ }
  }

  /** Writes a new notebook's file now (not debounced), so it exists before the page or the agent points at it. */
  create(doc: NotebookDoc): NotebookDoc {
    if (existsSync(doc.path)) throw new Error('friday: a notebook already exists at ' + doc.path)
    mkdirSync(dirname(doc.path), { recursive: true })
    writeFileSync(doc.path, serialize(doc))
    this.docs.set(doc.notebookId, doc)
    this.index.notebooks[doc.notebookId] = { path: doc.path, boardId: doc.boardId }
    this.saveIndex()
    return doc
  }

  async open(notebookId: string): Promise<NotebookDoc> {
    const cached = this.docs.get(notebookId)
    if (cached) return cached
    const at = this.index.notebooks[notebookId]
    if (!at) throw new Error('friday: no notebook ' + notebookId)
    let json: Record<string, unknown>
    try { json = JSON.parse(await readFile(at.path, 'utf8')) } catch (err) {
      throw new Error('friday: cannot read the notebook at ' + at.path + ': ' + (err as Error).message)
    }
    const doc = this.docs.get(notebookId) ?? fromIpynb(json, { notebookId, boardId: at.boardId, path: at.path })
    this.docs.set(notebookId, doc)
    return doc
  }

  async patch(notebookId: string, p: CellPatch): Promise<NotebookDoc> {
    const doc = await this.open(notebookId)
    applyPatch(doc, p)
    return this.changed(doc)
  }

  /** A run's result: the cell's outputs and count, saved like any change. Null when the cell is gone. */
  async setOutputs(notebookId: string, cellId: string, outputs: NbOutput[], executionCount: number | null, save = true): Promise<NotebookDoc | null> {
    const doc = await this.open(notebookId)
    const cell = doc.cells.find((c) => c.id === cellId)
    if (!cell || cell.cell_type !== 'code') return null
    cell.outputs = outputs
    cell.execution_count = executionCount
    return save ? this.changed(doc) : doc
  }

  ownEnv(boardId: string) { return this.index.ownEnv.includes(boardId) }

  setOwnEnv(boardId: string, own: boolean) {
    const rest = this.index.ownEnv.filter((b) => b !== boardId)
    this.index.ownEnv = own ? [...rest, boardId] : rest
    this.saveIndex()
  }

  /** Writes every pending save now, synchronously: the app is quitting. */
  flush() {
    for (const [id, t] of this.timers) {
      clearTimeout(t)
      const doc = this.docs.get(id)
      if (doc) try { writeFileSync(doc.path, serialize(doc)) } catch (err) { console.error('[friday] could not save notebook ' + doc.path, err) }
    }
    this.timers.clear()
  }

  /** Resolves once every pending save is on disk (tests, and callers that hand the file to another program). */
  async settle() {
    for (const id of [...this.timers.keys()]) { clearTimeout(this.timers.get(id)); this.timers.delete(id); this.save(id) }
    await Promise.all(this.saving.values())
  }

  private changed(doc: NotebookDoc) {
    doc.rev++
    const t = this.timers.get(doc.notebookId)
    if (t) clearTimeout(t)
    this.timers.set(doc.notebookId, setTimeout(() => { this.timers.delete(doc.notebookId); this.save(doc.notebookId) }, this.delay))
    return doc
  }

  private save(id: string) {
    const prev = this.saving.get(id) ?? Promise.resolve()
    const next = prev.then(async () => {
      const doc = this.docs.get(id)
      if (!doc) return
      mkdirSync(dirname(doc.path), { recursive: true })
      await writeFile(doc.path + '.tmp', serialize(doc))
      await rename(doc.path + '.tmp', doc.path)
    }).catch((err) => console.error('[friday] could not save notebook ' + id, err))
    this.saving.set(id, next)
    void next.then(() => { if (this.saving.get(id) === next) this.saving.delete(id) })
  }

  private saveIndex() {
    mkdirSync(dirname(this.indexPath), { recursive: true })
    writeFileSync(this.indexPath + '.tmp', JSON.stringify(this.index))
    renameSync(this.indexPath + '.tmp', this.indexPath)
  }
}

/** Applies one CellPatch in place. after: null means the top of the notebook; an unknown id means the end. */
export function applyPatch(doc: NotebookDoc, p: CellPatch) {
  const at = (id: string) => {
    const i = doc.cells.findIndex((c) => c.id === id)
    if (i < 0) throw new Error('friday: no cell ' + id + ' in notebook ' + doc.notebookId)
    return i
  }
  const insertAt = (after: string | null) => {
    if (after === null) return 0
    const i = doc.cells.findIndex((c) => c.id === after)
    return i < 0 ? doc.cells.length : i + 1
  }
  switch (p.op) {
    case 'add': {
      const cell = newCell(p.cell, (id) => doc.cells.some((c) => c.id === id))
      doc.cells.splice(insertAt(p.after), 0, cell)
      return
    }
    case 'edit': doc.cells[at(p.cellId)].source = p.source; return
    case 'type': {
      const c = doc.cells[at(p.cellId)]
      if (c.cell_type === p.cell_type) return
      c.cell_type = p.cell_type
      if (p.cell_type === 'code') { c.execution_count = null; c.outputs = [] }
      else { delete c.execution_count; delete c.outputs }
      return
    }
    case 'delete': doc.cells.splice(at(p.cellId), 1); return
    case 'move': {
      if (p.after === p.cellId) return
      const [c] = doc.cells.splice(at(p.cellId), 1)
      doc.cells.splice(insertAt(p.after), 0, c)
      return
    }
    case 'clear':
      for (const c of p.cellId === null ? doc.cells : [doc.cells[at(p.cellId)]]) if (c.cell_type === 'code') { c.outputs = []; c.execution_count = null }
      return
    case 'title': doc.title = cleanNotebookTitle(p.title); return
  }
}

// Notebook files (spec §2 "Files"). Main is the only writer of a notebook's .ipynb: it keeps the doc in memory, saves
// 400 ms after the last change, flushes on quit, and every write is atomic (a hidden temp file beside it, then a rename),
// so a crash leaves the old file or the new one, never half of one. The file is plain nbformat 4.5 with cell ids, so
// Jupyter, VS Code and git read it as they would any notebook; friday's own ids sit in metadata.friday.
//
// The file is named after the notebook's title, as in Jupyter ("Gradient descent.ipynb"); a rename renames the file.
// Which file a notebookId names is kept in userData/notebook/index.json ({ notebooks: { id: { path, boardId } },
// ownEnv: [boardId] }), written at once on every create, rename and move. The file itself carries its notebookId, so a
// file renamed or moved by hand in its folder is found again, and the board element's own path is the fallback when
// the index is lost.
//
// The file is watched: a change from outside (git pull, another editor) reloads the doc when friday has nothing unsaved,
// and is reported as a conflict ('changed') when it has.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { CellPatch, CellType, NbCell, NbOutput, NotebookDoc, SaveState } from '../../shared/notebook'

interface Index { notebooks: Record<string, { path: string; boardId: string }>; ownEnv: string[] }

export const newNotebookId = () => 'nb' + Date.now().toString(36) + randomBytes(4).toString('hex')
export const newCellId = () => randomBytes(4).toString('hex')
const CELL_ID = /^[A-Za-z0-9_-]{1,64}$/

export const cleanNotebookTitle = (t: string | undefined) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Untitled notebook'

/**
 * A title as a file name, as Jupyter names files: the title itself, with the characters macOS, Windows or Linux refuse
 * (/ \ : * ? " < > | and control characters) as "-", no leading dot (a hidden file), at most 120 characters.
 */
export function fileStem(title: string) {
  // oxlint-disable-next-line no-control-regex -- control characters are what this removes
  const s = title.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().replace(/^[.\s]+/, '').slice(0, 120).trim()
  return s.replace(/[.\s]+$/, '') || 'Untitled notebook'
}

/** How files were named before: "Gradient descent (numpy)" → gradient-descent-numpy. Read, never written. */
const legacySlug = (title: string) =>
  title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'notebook'

/** dir/<name>.ipynb, or dir/<name> 2.ipynb and on when that file exists (as Finder names copies). */
export function freePath(dir: string, name: string) {
  for (let i = 1; ; i++) {
    const p = join(dir, (i === 1 ? name : name + ' ' + i) + '.ipynb')
    if (!existsSync(p)) return p
  }
}

/** The hidden file a save writes first and then renames over the notebook. */
export const tempPath = (path: string) => join(dirname(path), '.' + basename(path) + '.friday-tmp')

const sameFile = (a: string, b: string) => {
  try {
    const x = statSync(a), y = statSync(b)
    return x.ino === y.ino && x.dev === y.dev
  } catch { return false }
}

function writeAtomicSync(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(tempPath(path), text)
  renameSync(tempPath(path), path)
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
  const stem = basename(at.path, '.ipynb')
  // the title is the file's name, unless the name is that title made safe (a title with a "/" keeps it), or a name
  // friday gave files before they were named after their title (the notebook id, or a slug of the title)
  const saved = typeof friday.title === 'string' ? friday.title : null
  const title = saved !== null && [fileStem(saved), at.notebookId, legacySlug(saved)].includes(stem) ? saved : stem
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

export interface StoreEvents {
  /** The doc was replaced from disk (an outside change), or moved; the page takes it as a 'doc' event. */
  doc(doc: NotebookDoc): void
  save(notebookId: string, state: SaveState, error?: string): void
}

const notebookIdOf = (text: string) => {
  try { return (JSON.parse(text)?.metadata?.friday?.notebookId as string | undefined) ?? null } catch { return null }
}

export class NotebookStore {
  private docs = new Map<string, NotebookDoc>()
  private timers = new Map<string, NodeJS.Timeout>()
  private saving = new Map<string, Promise<void>>()
  /** The text friday last wrote or read for each notebook: a watched change with the same text is our own. */
  private written = new Map<string, string>()
  private watched = new Map<string, string>()
  /** Notebooks whose file changed on disk while friday held unsaved changes: saving waits for the person's choice. */
  private conflicts = new Set<string>()
  private index: Index = { notebooks: {}, ownEnv: [] }
  events: StoreEvents = { doc: () => {}, save: () => {} }

  constructor(private indexPath: string, private delay = 400, private watchMs = 1000) {
    try { this.index = { ...this.index, ...JSON.parse(readFileSync(indexPath, 'utf8')) } } catch { /* first use or a broken file */ }
  }

  /** Writes a new notebook's file now (not debounced), so it exists before the page or the agent points at it. */
  create(doc: NotebookDoc): NotebookDoc {
    if (existsSync(doc.path)) throw new Error('friday: a notebook already exists at ' + doc.path)
    const text = serialize(doc)
    writeAtomicSync(doc.path, text)
    this.written.set(doc.notebookId, text)
    this.docs.set(doc.notebookId, doc)
    this.index.notebooks[doc.notebookId] = { path: doc.path, boardId: doc.boardId }
    this.saveIndex()
    this.watch(doc)
    return doc
  }

  /**
   * The notebook's doc: from memory, else from its file. The file is the index's path; else the one in that folder that
   * carries this notebookId (renamed by hand); else hint, the path the board element holds (the index was lost). A save
   * that a crash left in its temp file is taken when it is newer than the file.
   */
  async open(notebookId: string, hint?: { path?: string; boardId?: string }): Promise<NotebookDoc> {
    const cached = this.docs.get(notebookId)
    if (cached) return cached
    const at = this.locate(notebookId, hint)
    if (!at) throw new Error('friday: no notebook ' + notebookId)
    this.recover(at.path, notebookId)
    let text: string, json: Record<string, unknown>
    try {
      text = await readFile(at.path, 'utf8')
      json = JSON.parse(text)
    } catch (err) {
      throw new Error('friday: cannot read the notebook at ' + at.path + ': ' + (err as Error).message)
    }
    const held = this.docs.get(notebookId)
    if (held) return held
    const doc = fromIpynb(json, { notebookId, boardId: at.boardId, path: at.path })
    this.docs.set(notebookId, doc)
    this.written.set(notebookId, text)
    const known = this.index.notebooks[notebookId]
    if (known?.path !== at.path || known?.boardId !== at.boardId) {
      this.index.notebooks[notebookId] = { path: at.path, boardId: at.boardId }
      this.saveIndex()
    }
    this.watch(doc)
    return doc
  }

  /**
   * An .ipynb that is already on disk (from Jupyter, a download, a project), shown on boardId. The file stays where it is
   * and is written only when it changes. A file friday knows already opens as that notebook; any other gets a new
   * notebookId. Throws when the file is not a notebook friday can read.
   */
  async adopt(path: string, boardId: string): Promise<NotebookDoc> {
    const known = Object.entries(this.index.notebooks).find(([, n]) => sameFile(n.path, path))
    if (known) return this.open(known[0])
    const text = await readFile(path, 'utf8')
    let json: Record<string, unknown>
    try { json = JSON.parse(text) } catch { throw new Error('is not a Jupyter notebook: it is not JSON') }
    if (json?.nbformat !== 4 || !Array.isArray(json.cells)) throw new Error('is not a Jupyter notebook friday can read (nbformat 4)')
    const notebookId = newNotebookId()
    const doc = fromIpynb(json, { notebookId, boardId, path })
    this.docs.set(notebookId, doc)
    this.written.set(notebookId, text)
    this.index.notebooks[notebookId] = { path, boardId }
    this.saveIndex()
    this.watch(doc)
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

  /**
   * Renames the notebook and its file: <same folder>/<title>.ipynb. Refuses (and changes nothing) when another file has
   * that name, as Jupyter does. A change of case only (`Notes` → `notes`) renames in place on a case-insensitive disk.
   */
  async rename(notebookId: string, title: string): Promise<NotebookDoc> {
    const doc = await this.open(notebookId)
    const clean = cleanNotebookTitle(title)
    const path = join(dirname(doc.path), fileStem(clean) + '.ipynb')
    if (path !== doc.path && existsSync(path) && !sameFile(path, doc.path)) {
      throw new Error('A notebook named “' + basename(path) + '” already exists in this folder.')
    }
    await this.settleOne(notebookId)
    if (path !== doc.path) {
      if (existsSync(doc.path)) renameSync(doc.path, path)
      this.unwatch(notebookId)
      doc.path = path
      this.index.notebooks[notebookId] = { path, boardId: doc.boardId }
      this.saveIndex()
      this.watch(doc)
    }
    doc.title = clean
    doc.rev++
    this.save(notebookId)
    await this.saving.get(notebookId)
    return doc
  }

  /** Moves the notebook to another board (its kernel), and its file to path when given (a free name there). */
  async move(notebookId: string, boardId: string, dir?: string): Promise<NotebookDoc> {
    const doc = await this.open(notebookId)
    await this.settleOne(notebookId)
    if (dir) {
      const path = freePath(dir, fileStem(doc.title))
      if (basename(path, '.ipynb') !== fileStem(doc.title)) doc.title = basename(path, '.ipynb')
      mkdirSync(dir, { recursive: true })
      writeAtomicSync(path, serialize(doc))
      this.unwatch(notebookId)
      try { unlinkSync(doc.path) } catch { /* already gone */ }
      doc.path = path
      this.written.set(notebookId, serialize(doc))
      this.watch(doc)
    }
    doc.boardId = boardId
    doc.rev++
    this.index.notebooks[notebookId] = { path: doc.path, boardId }
    this.saveIndex()
    this.save(notebookId)
    await this.saving.get(notebookId)
    return doc
  }

  /** Writes this notebook now (⌘S), and after an outside change, keeps friday's version over the file's. */
  async saveNow(notebookId: string): Promise<void> {
    await this.open(notebookId)
    this.conflicts.delete(notebookId)
    const t = this.timers.get(notebookId)
    if (t) { clearTimeout(t); this.timers.delete(notebookId) }
    this.save(notebookId)
    await this.saving.get(notebookId)
  }

  /** After an outside change: drop friday's unsaved changes and take the file's version. */
  async reload(notebookId: string): Promise<NotebookDoc> {
    const doc = await this.open(notebookId)
    const t = this.timers.get(notebookId)
    if (t) { clearTimeout(t); this.timers.delete(notebookId) }
    await this.saving.get(notebookId)
    this.conflicts.delete(notebookId)
    this.takeDisk(doc, readFileSync(doc.path, 'utf8'))
    return doc
  }

  /**
   * Compares the file with what friday last wrote (the watcher calls this; tests call it directly). Another program's
   * change reloads the doc when nothing is unsaved, else it waits for the person: 'changed'. A missing file is said.
   */
  checkDisk(notebookId: string) {
    const doc = this.docs.get(notebookId)
    if (!doc || this.saving.has(notebookId)) return
    let text: string
    try { text = readFileSync(doc.path, 'utf8') } catch {
      return this.events.save(notebookId, 'error', 'The file is gone from disk. Press ⌘S to save it again.')
    }
    if (text === this.written.get(notebookId)) return
    try { JSON.parse(text) } catch { return } // another program is still writing it
    if (this.timers.has(notebookId) || this.conflicts.has(notebookId)) {
      this.conflicts.add(notebookId)
      return this.events.save(notebookId, 'changed')
    }
    this.takeDisk(doc, text)
  }

  /** The notebook's file on this device: the open doc's or the index's path, when that file exists. */
  pathOf(notebookId: string): string | null {
    const p = this.docs.get(notebookId)?.path ?? this.index.notebooks[notebookId]?.path
    return p && existsSync(p) ? p : null
  }

  /** A change waits for its save or is being written, or the person has a Reload or Keep mine to pick: the file is not settled. */
  busy(notebookId: string) {
    return this.timers.has(notebookId) || this.saving.has(notebookId) || this.conflicts.has(notebookId)
  }

  /**
   * Another device's version (sync, docs/sync.md 3.2): the file's bytes as they are, written the way git or another
   * editor changes the file, then the outside-change path (checkDisk), so unsaved changes wait for the person
   * ('changed'). A notebook this device lacks gets a new file in dir. The file takes title as its name when that name is
   * free in its folder. The page gets the doc.
   */
  async receive(notebookId: string, text: string, at: { boardId: string; dir: string; title: string }): Promise<void> {
    await this.saving.get(notebookId)
    const doc = this.docs.get(notebookId)
    const cur = this.pathOf(notebookId)
    const named = join(cur ? dirname(cur) : at.dir, fileStem(at.title) + '.ipynb')
    const path = !cur ? freePath(at.dir, fileStem(at.title)) : named === cur || !existsSync(named) ? named : cur
    writeAtomicSync(path, text)
    if (cur && path !== cur) {
      this.unwatch(notebookId)
      try { unlinkSync(cur) } catch { /* already gone */ }
      if (doc) doc.path = path
    }
    this.index.notebooks[notebookId] = { path, boardId: this.index.notebooks[notebookId]?.boardId ?? at.boardId }
    this.saveIndex()
    if (!doc) return this.events.doc(await this.open(notebookId))
    this.watch(doc)
    this.checkDisk(notebookId)
  }

  ownEnv(boardId: string) { return this.index.ownEnv.includes(boardId) }

  setOwnEnv(boardId: string, own: boolean) {
    const rest = this.index.ownEnv.filter((b) => b !== boardId)
    this.index.ownEnv = own ? [...rest, boardId] : rest
    this.saveIndex()
  }

  /** Writes every pending save now, synchronously and atomically: the app is quitting. */
  flush() {
    for (const [id, t] of this.timers) {
      clearTimeout(t)
      const doc = this.docs.get(id)
      if (doc && !this.conflicts.has(id)) try { writeAtomicSync(doc.path, serialize(doc)) } catch (err) { console.error('[friday] could not save notebook ' + doc.path, err) }
    }
    this.timers.clear()
  }

  /** Resolves once every pending save is on disk (tests, and callers that hand the file to another program). */
  async settle() {
    for (const id of this.timers.keys()) await this.settleOne(id)
    await Promise.all(this.saving.values())
  }

  /** Stops watching every file (app quit, tests). */
  close() {
    for (const id of this.watched.keys()) this.unwatch(id)
  }

  private async settleOne(id: string) {
    const t = this.timers.get(id)
    if (t) { clearTimeout(t); this.timers.delete(id); this.save(id) }
    await this.saving.get(id)
  }

  private locate(notebookId: string, hint?: { path?: string; boardId?: string }): { path: string; boardId: string } | null {
    const known = this.index.notebooks[notebookId]
    const boardId = known?.boardId ?? hint?.boardId ?? ''
    if (known && existsSync(known.path)) return known
    const carries = (p: string) => { try { return notebookIdOf(readFileSync(p, 'utf8')) === notebookId } catch { return false } }
    if (hint?.path?.endsWith('.ipynb') && hint.path !== known?.path && existsSync(hint.path) && carries(hint.path)) return { path: hint.path, boardId }
    for (const dir of new Set([known?.path, hint?.path].filter((p): p is string => !!p).map(dirname))) {
      let names: string[] = []
      try { names = readdirSync(dir) } catch { continue }
      const hit = names.filter((n) => n.endsWith('.ipynb') && !n.startsWith('.')).map((n) => join(dir, n)).find(carries)
      if (hit) return { path: hit, boardId }
    }
    if (known && existsSync(tempPath(known.path))) return known
    return null
  }

  /** A save that a crash cut off between its write and its rename: its temp file, kept when whole and newer. */
  private recover(path: string, notebookId: string) {
    const tmp = tempPath(path)
    if (!existsSync(tmp)) return
    try {
      const newer = !existsSync(path) || statSync(tmp).mtimeMs >= statSync(path).mtimeMs
      if (newer && notebookIdOf(readFileSync(tmp, 'utf8')) === notebookId) return renameSync(tmp, path)
      unlinkSync(tmp)
    } catch (err) { console.error('[friday] could not recover the notebook save at ' + tmp, err) }
  }

  private takeDisk(doc: NotebookDoc, text: string) {
    const next = fromIpynb(JSON.parse(text), { notebookId: doc.notebookId, boardId: doc.boardId, path: doc.path })
    doc.title = next.title
    doc.cells = next.cells
    doc.rev++
    this.written.set(doc.notebookId, text)
    this.events.doc(doc)
    this.events.save(doc.notebookId, 'saved')
  }

  private watch(doc: NotebookDoc) {
    if (!this.watchMs || this.watched.get(doc.notebookId) === doc.path) return
    this.unwatch(doc.notebookId)
    const id = doc.notebookId
    watchFile(doc.path, { interval: this.watchMs, persistent: false }, (cur, prev) => {
      if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size || cur.ino !== prev.ino) this.checkDisk(id)
    })
    this.watched.set(id, doc.path)
  }

  private unwatch(id: string) {
    const p = this.watched.get(id)
    if (p) unwatchFile(p)
    this.watched.delete(id)
  }

  private changed(doc: NotebookDoc) {
    doc.rev++
    const t = this.timers.get(doc.notebookId)
    if (t) clearTimeout(t)
    else this.events.save(doc.notebookId, this.conflicts.has(doc.notebookId) ? 'changed' : 'saving')
    this.timers.set(doc.notebookId, setTimeout(() => { this.timers.delete(doc.notebookId); this.save(doc.notebookId) }, this.delay))
    return doc
  }

  private save(id: string) {
    if (this.conflicts.has(id)) return
    const prev = this.saving.get(id) ?? Promise.resolve()
    const next = prev.then(async () => {
      const doc = this.docs.get(id)
      if (!doc) return
      const text = serialize(doc)
      mkdirSync(dirname(doc.path), { recursive: true })
      await writeFile(tempPath(doc.path), text)
      await rename(tempPath(doc.path), doc.path)
      this.written.set(id, text)
      if (!this.timers.has(id)) this.events.save(id, 'saved')
    }).catch((err) => {
      console.error('[friday] could not save notebook ' + id, err)
      this.events.save(id, 'error', 'Not saved: ' + (err as Error).message)
    })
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

// The notebook card's live state: each open notebook's doc, the cells that run or wait, and each board's kernel status
// and uv log. One listener on notebook.onEvent feeds every card. Edits reach main debounced (EDIT_MS), so typing never
// waits on IPC, and a doc main sends back never overwrites an edit the page has not sent yet.
import { useEffect, useSyncExternalStore } from 'react'
import type { CellPatch, CellType, KernelStatus, NbCell, NotebookDoc, NotebookEvent, SaveState } from '../../../shared/notebook'
import { appendStream } from '../../../shared/streamText'
import { appendOutput, fromCodePoints, lastLines, toCodePoints } from './outputView'

/**
 * changed: cells whose code another writer (the agent) changed while the card was open, each with its code before. The
 * cell shows the change as a diff with Undo and Keep until the person picks one. save: the file's state as main reports
 * it; unsent: the page holds an edit main has not had yet (typing).
 */
export interface CardState {
  doc: NotebookDoc | null; error: string | null; running: ReadonlySet<string>; queued: ReadonlySet<string>; changed: ReadonlyMap<string, string>; times: ReadonlyMap<string, RunTime>
  save: SaveState; saveError: string | null; unsent: boolean
}
/** A cell's last run in this session: when it started and, once it finished, when it ended (performance.now). */
export interface RunTime { start: number; end: number | null }
/**
 * log: uv's output for the board's latest install or preparation, as terminal text (shared/streamText.ts), so its progress
 * bars update in place. since: when it started (performance.now()). ok: how the last one ended, null while it runs.
 */
export interface BoardState { kernel: KernelStatus | null; log: string; installing: boolean; since: number; ok: boolean | null }

const EDIT_MS = 300
const LOG_LINES = 400
const EMPTY_CARD: CardState = { doc: null, error: null, running: new Set(), queued: new Set(), changed: new Map(), times: new Map(), save: 'saved', saveError: null, unsent: false }
const EMPTY_BOARD: BoardState = { kernel: null, log: '', installing: false, since: 0, ok: null }

const cards = new Map<string, CardState>()
const boards = new Map<string, BoardState>()
const pending = new Map<string, { timer: number; source: string }>()
const loading = new Set<string>()
const listeners = new Set<() => void>()
let off: (() => void) | null = null

const nb = () => {
  const n = window.fridayDesktop?.notebook
  if (!n) throw new Error('Notebooks need the friday desktop app')
  return n
}
const notify = () => listeners.forEach((f) => f())
const editKey = (notebookId: string, cellId: string) => notebookId + '\u0000' + cellId
const hasUnsent = (notebookId: string) => [...pending.keys()].some((k) => k.startsWith(notebookId + '\u0000'))
const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

function setCard(id: string, fn: (c: CardState) => CardState) {
  cards.set(id, fn(cards.get(id) ?? EMPTY_CARD))
  notify()
}
function setBoard(id: string, fn: (b: BoardState) => BoardState) {
  boards.set(id, fn(boards.get(id) ?? EMPTY_BOARD))
  notify()
}
function setCells(notebookId: string, fn: (cells: NbCell[]) => NbCell[]) {
  setCard(notebookId, (c) => (c.doc ? { ...c, doc: { ...c.doc, cells: fn(c.doc.cells) } } : c))
}
const mapCell = (cellId: string, fn: (c: NbCell) => NbCell) => (cells: NbCell[]) => cells.map((c) => (c.id === cellId ? fn(c) : c))

/** Cells the page added and main has not answered for yet (notebook + cell id). */
const adding = new Set<string>()

/**
 * A doc from main, if it is not older than the one held: the page's unsent edits and a running cell's outputs stay.
 * external: main sent it on its own (an agent's edit), so a cell whose code it changed is marked changed.
 */
function takeDoc(doc: NotebookDoc, external = false) {
  const cur = cards.get(doc.notebookId) ?? EMPTY_CARD
  if (cur.doc && doc.rev < cur.doc.rev) return
  const held = new Map(cur.doc?.cells.map((c) => [c.id, c]))
  const cells = doc.cells.map((c) => {
    const edit = pending.get(editKey(doc.notebookId, c.id))
    const mine = held.get(c.id)
    if (edit) c = { ...c, source: edit.source }
    if (mine && cur.running.has(c.id)) c = { ...c, outputs: mine.outputs }
    return c
  })
  // a cell the page added whose add has not reached main yet stays, after the cell it followed
  const ids = new Set(cells.map((c) => c.id))
  const prev = cur.doc?.cells ?? []
  prev.forEach((c, i) => {
    if (ids.has(c.id) || !adding.has(editKey(doc.notebookId, c.id))) return
    cells.splice(i ? cells.findIndex((x) => x.id === prev[i - 1].id) + 1 : 0, 0, c)
    ids.add(c.id)
  })
  let changed = cur.changed
  if (external) {
    for (const c of cells) {
      const before = held.get(c.id)?.source
      if (before === undefined || before === c.source || pending.has(editKey(doc.notebookId, c.id))) continue
      if (changed === cur.changed) changed = new Map(changed)
      if (!changed.has(c.id)) (changed as Map<string, string>).set(c.id, before)
      else if (changed.get(c.id) === c.source) (changed as Map<string, string>).delete(c.id)
    }
  }
  cards.set(doc.notebookId, { ...cur, doc: { ...doc, cells }, error: null, changed, unsent: hasUnsent(doc.notebookId) })
  notify()
}

function onEvent(e: NotebookEvent) {
  if (e.type === 'kernel') return setBoard(e.status.boardId, (b) => ({ ...b, kernel: e.status }))
  if (e.type === 'install') {
    return setBoard(e.boardId, (b) => {
      const fresh = !b.installing
      let log = appendStream(fresh ? '' : b.log, (e.text ?? '') + (e.line ? e.line + '\r\n' : ''))
      if (log.length > 100_000) log = lastLines(log, LOG_LINES).text
      return { ...b, log, installing: !e.done, since: fresh ? performance.now() : b.since, ok: e.done ? !!e.ok : null }
    })
  }
  if (e.type === 'doc') return takeDoc(e.doc, true)
  if (e.type === 'save') return setCard(e.notebookId, (c) => ({ ...c, save: e.state, saveError: e.error ?? null }))
  if (!cards.get(e.notebookId)?.doc) return
  if (e.type === 'output') {
    return setCells(e.notebookId, mapCell(e.cellId, (c) => ({ ...c, outputs: appendOutput(e.clear ? [] : c.outputs ?? [], e.output) })))
  }
  setCard(e.notebookId, (c) => {
    const running = new Set(c.running), queued = new Set(c.queued)
    const wasRunning = running.has(e.cellId)
    running.delete(e.cellId)
    queued.delete(e.cellId)
    const times = new Map(c.times)
    if (e.running) times.set(e.cellId, { start: performance.now(), end: null })
    else if (wasRunning && times.has(e.cellId)) times.set(e.cellId, { ...times.get(e.cellId)!, end: performance.now() })
    if (e.running) running.add(e.cellId)
    else if (e.queued) queued.add(e.cellId)
    const cells = c.doc!.cells.map((x) => (x.id !== e.cellId || e.queued ? x : e.running ? { ...x, outputs: [] } : { ...x, execution_count: e.executionCount }))
    return { ...c, running, queued, times, doc: { ...c.doc!, cells } }
  })
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  const d = window.fridayDesktop
  if (!off && d) {
    off = d.notebook.onEvent(onEvent)
    // ⌘S (the menu's Save) also writes every open notebook now, and quit first sends the edits the cards still hold;
    // each send leaves before the app answers main's flush. The cards listen here, so the app's first load stays small.
    d.menu.onCommand((id) => { if (id === 'save') void saveNotebooks() })
    d.boards.onFlush(() => void flushEdits())
  }
  return () => { listeners.delete(fn) }
}

/** at: the board that shows the notebook and the path its element holds (main finds the file by them when it must). */
async function load(notebookId: string, at?: { boardId?: string; path?: string }) {
  if (cards.get(notebookId)?.doc || loading.has(notebookId)) return
  loading.add(notebookId)
  try { takeDoc(await nb().open(notebookId, at)) }
  catch (err) { setCard(notebookId, (c) => ({ ...c, error: message(err) })) }
  finally { loading.delete(notebookId) }
}

/** A notebook's doc and run state, opened from main on first use. */
export function useNotebook(notebookId: string, at?: { boardId?: string | null; path?: string }): CardState {
  const boardId = at?.boardId ?? undefined
  useEffect(() => { void load(notebookId, { boardId, path: at?.path }) }, [notebookId, boardId])
  return useSyncExternalStore(subscribe, () => cards.get(notebookId) ?? EMPTY_CARD)
}

/** A board's kernel status and its latest uv log. */
export function useBoardKernel(boardId: string | null): BoardState {
  return useSyncExternalStore(subscribe, () => (boardId && boards.get(boardId)) || EMPTY_BOARD)
}

export const kernelState = (boardId: string) => boards.get(boardId)?.kernel?.state ?? 'off'
export const currentDoc = (notebookId: string) => cards.get(notebookId)?.doc ?? null

async function patch(notebookId: string, p: CellPatch) {
  try { takeDoc(await nb().patch({ notebookId, patch: p })) }
  catch (err) { setCard(notebookId, (c) => ({ ...c, error: message(err) })) }
}

/** A cell's new source: shown at once, sent to main once typing pauses. */
export function editCell(notebookId: string, cellId: string, source: string) {
  const k = editKey(notebookId, cellId)
  clearTimeout(pending.get(k)?.timer)
  pending.set(k, { source, timer: window.setTimeout(() => void flushCell(notebookId, cellId), EDIT_MS) })
  setCard(notebookId, (c) => (c.doc ? { ...c, unsent: true, doc: { ...c.doc, cells: mapCell(cellId, (x) => ({ ...x, source }))(c.doc.cells) } } : c))
}

/** Sends every edit the page still holds for a notebook (null: for every notebook): before a save, a rename, or quit. */
export async function flushEdits(notebookId: string | null = null) {
  const keys = [...pending.keys()].filter((k) => notebookId === null || k.startsWith(notebookId + '\u0000'))
  await Promise.all(keys.map((k) => { const [n, c] = k.split('\u0000'); return flushCell(n, c) }))
}

/** ⌘S: every open notebook's edits sent and its file written now. */
export async function saveNotebooks() {
  await flushEdits()
  await Promise.all([...cards].filter(([, c]) => c.doc).map(([id]) => nb().save(id).catch((err) => setCard(id, (c) => ({ ...c, save: 'error', saveError: message(err) })))))
}

/** Renames the notebook and its file. Rejects with a sentence (the name is taken) and changes nothing. */
export async function renameNotebook(notebookId: string, title: string) {
  await flushEdits(notebookId)
  const r = await nb().rename({ notebookId, title })
  if ('error' in r) throw new Error(r.error)
  takeDoc(r.doc)
  return currentDoc(notebookId)!
}

/** The file changed on disk while the page had unsaved changes: take the file's version, or keep the page's. */
export async function resolveConflict(notebookId: string, keep: 'disk' | 'mine') {
  if (keep === 'mine') {
    await flushEdits(notebookId)
    return nb().save(notebookId)
  }
  for (const k of [...pending.keys()].filter((k) => k.startsWith(notebookId + '\u0000'))) { clearTimeout(pending.get(k)!.timer); pending.delete(k) }
  const doc = await nb().reload(notebookId)
  cards.set(notebookId, { ...(cards.get(notebookId) ?? EMPTY_CARD), doc, save: 'saved', saveError: null, unsent: false })
  notify()
}

export const revealNotebook = (notebookId: string) => nb().reveal(notebookId).catch(() => {})

export async function flushCell(notebookId: string, cellId: string) {
  const k = editKey(notebookId, cellId)
  const p = pending.get(k)
  if (!p) return
  clearTimeout(p.timer)
  pending.delete(k)
  await patch(notebookId, { op: 'edit', cellId, source: p.source })
}

/** Keep an agent's change: the cell drops its diff. */
export function keepChange(notebookId: string, cellId: string) {
  setCard(notebookId, (c) => {
    if (!c.changed.has(cellId)) return c
    const changed = new Map(c.changed)
    changed.delete(cellId)
    return { ...c, changed }
  })
}

/** Undo an agent's change: the cell's code goes back to what it was before, and main saves it. */
export async function undoChange(notebookId: string, cellId: string) {
  const before = cards.get(notebookId)?.changed.get(cellId)
  if (before === undefined) return
  keepChange(notebookId, cellId)
  editCell(notebookId, cellId, before)
  await flushCell(notebookId, cellId)
}

export const newCellId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12)

/** A new cell after another (null: first), empty unless a source is given; it shows at once and main saves it. */
export function addCell(notebookId: string, after: string | null, cell_type: CellType = 'code', source = ''): string {
  const id = newCellId()
  const cell: NbCell = { id, cell_type, source, metadata: {}, ...(cell_type === 'code' ? { execution_count: null, outputs: [] } : {}) }
  setCells(notebookId, (cells) => {
    const at = after === null ? 0 : (cells.findIndex((c) => c.id === after) + 1 || cells.length)
    return [...cells.slice(0, at), cell, ...cells.slice(at)]
  })
  const k = editKey(notebookId, id)
  adding.add(k)
  void patch(notebookId, { op: 'add', cell: { id, cell_type, source }, after }).finally(() => adding.delete(k))
  return id
}

/** A cell becomes code or markdown, as main does it: a code cell starts with no outputs and no count. */
export function setCellType(notebookId: string, cellId: string, cell_type: CellType) {
  const cell = currentDoc(notebookId)?.cells.find((c) => c.id === cellId)
  if (!cell || cell.cell_type === cell_type) return
  setCells(notebookId, mapCell(cellId, ({ execution_count: _n, outputs: _o, ...c }) => ({ ...c, cell_type, ...(cell_type === 'code' ? { execution_count: null, outputs: [] } : {}) })))
  void flushCell(notebookId, cellId).then(() => patch(notebookId, { op: 'type', cellId, cell_type }))
}

/** A cell moves to after another (null: the top). */
export function moveCell(notebookId: string, cellId: string, after: string | null) {
  if (after === cellId) return
  setCells(notebookId, (cells) => {
    const cell = cells.find((c) => c.id === cellId)
    if (!cell) return cells
    const rest = cells.filter((c) => c.id !== cellId)
    const at = after === null ? 0 : (rest.findIndex((c) => c.id === after) + 1 || rest.length)
    return [...rest.slice(0, at), cell, ...rest.slice(at)]
  })
  void patch(notebookId, { op: 'move', cellId, after })
}

/** Clear one code cell's outputs and count, or every cell's (null). */
export function clearOutputs(notebookId: string, cellId: string | null) {
  setCells(notebookId, (cells) => cells.map((c) => (c.cell_type !== 'code' || (cellId !== null && c.id !== cellId) ? c : { ...c, outputs: [], execution_count: null })))
  setCard(notebookId, (c) => ({ ...c, times: new Map(cellId === null ? [] : [...c.times].filter(([k]) => k !== cellId)) }))
  void patch(notebookId, { op: 'clear', cellId })
}

export function deleteCell(notebookId: string, cellId: string) {
  const k = editKey(notebookId, cellId)
  clearTimeout(pending.get(k)?.timer)
  pending.delete(k)
  setCells(notebookId, (cells) => cells.filter((c) => c.id !== cellId))
  void patch(notebookId, { op: 'delete', cellId })
}

/** Run one cell: its unsent edit goes first. Resolves when the cell finishes; outputs arrive as events meanwhile. */
export async function runCell(notebookId: string, cellId: string) {
  await flushCell(notebookId, cellId)
  const doc = currentDoc(notebookId)
  if (!doc) return { ok: false, executionCount: null, error: 'The notebook is not open' }
  try { return await nb().run({ boardId: doc.boardId, notebookId, cellId }) }
  catch (err) {
    setCard(notebookId, (c) => ({ ...c, error: message(err) }))
    return { ok: false, executionCount: null, error: message(err) }
  }
}

/** These code cells (every one when none are named) top to bottom, each waiting its turn; a failure or an interrupt stops the rest. */
export async function runAll(notebookId: string, only?: readonly string[]) {
  const ids = (currentDoc(notebookId)?.cells ?? []).filter((c) => c.cell_type === 'code' && c.source.trim() && (!only || only.includes(c.id))).map((c) => c.id)
  setCard(notebookId, (c) => ({ ...c, queued: new Set([...c.queued, ...ids]) }))
  for (const [i, id] of ids.entries()) {
    const r = await runCell(notebookId, id)
    if (r.ok) continue
    const rest = new Set(ids.slice(i + 1))
    setCard(notebookId, (c) => ({ ...c, queued: new Set([...c.queued].filter((q) => !rest.has(q))) }))
    return
  }
}

/** The kernel's completions at a cursor, in the editor's UTF-16 offsets; none while the kernel is not idle. */
export async function complete(boardId: string, code: string, cursor: number) {
  if (kernelState(boardId) !== 'idle') return null
  try {
    const r = await nb().complete({ boardId, code, cursor: toCodePoints(code, cursor) })
    return { from: fromCodePoints(code, r.start), to: fromCodePoints(code, r.end), options: r.matches }
  } catch { return null }
}

/** The kernel's help for the name at a cursor (Shift+Tab, a UTF-16 offset): its signature and docstring as text, or null. */
export async function inspect(boardId: string, code: string, cursor: number): Promise<string | null> {
  if (kernelState(boardId) !== 'idle') return null
  try { return (await nb().inspect({ boardId, code, cursor })).text }
  catch { return null }
}

export async function installPackages(boardId: string, packages: string[]) {
  try { return await nb().install({ boardId, packages }) }
  catch (err) { return { ok: false, error: message(err) } }
}

export const cancelInstall = (boardId: string) => nb().cancelInstall(boardId).catch(() => false)
export const interruptKernel = (boardId: string) => nb().interrupt(boardId).catch(() => false)
export const restartKernel = (boardId: string) => nb().restart(boardId).catch(() => false)
export const envInfo = (boardId: string) => nb().env(boardId)
export const setOwnEnv = (boardId: string, own: boolean) => nb().setOwnEnv({ boardId, own })
export { message as errorText }

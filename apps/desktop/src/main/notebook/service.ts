// NotebookService: the NotebookApi in main (spec §2–§3). It ties the .ipynb files (store.ts), the uv envs (env.ts) and
// one kernel per board (kernel.ts) together. Runs on a board go one at a time, as in Jupyter: a run that fails or is
// interrupted drops the runs queued behind it. The page's IPC and the agent's board tools both call this one instance,
// which main starts with startNotebooks() and anyone in main reaches with notebooks().
import { mkdirSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import type { CellPatch, CompleteReply, EnvInfo, InspectReply, KernelStatus, NbCell, NbOutput, NotebookDoc, NotebookEvent } from '../../shared/notebook'
import type { NotebookApi, RunResult } from './api'
import { EnvManager } from './env'
import { bridgeFile, type JupyterMsg, type Kernel, KernelManager } from './kernel'
import { splitInstalls } from './pip'
import { appendStream, termText } from '../../shared/streamText'
import { cleanNotebookTitle, fileStem, freePath, newCell, newNotebookId, NotebookStore } from './store'
import { NotebookTerminals, terminalDir } from './terminal'

/** A terminal's output or its end, for the page (notebook/ipc.ts sends these on their own channel). */
export type TerminalEvent = { type: 'data'; notebookId: string; data: string } | { type: 'exit'; notebookId: string; code: number | null }

export interface NotebookDeps {
  userData: string
  /** The project folder of a board, or null for a scratch board. */
  projectDir(boardId: string): string | null
  /** uv's path; found like a provider CLI when unset (tests point it at a known uv). */
  uv?: string
  /** The save debounce; 400 ms. */
  saveDelay?: number
  /** The terminal's shell; $SHELL when unset. */
  shell?: string
  /** How often an open notebook's file is checked for outside changes; 1000 ms, 0 for never (tests call checkDisk). */
  watchMs?: number
}

const toCodePoints = (s: string, i: number) => [...s.slice(0, i)].length
const toUtf16 = (s: string, cp: number) => [...s].slice(0, cp).join('').length

/** A Jupyter iopub message as an nbformat output; null for the ones that are not outputs. */
export function toOutput(m: JupyterMsg): NbOutput | null {
  const c = m.content
  switch (m.type) {
    case 'stream': return { output_type: 'stream', name: c.name === 'stderr' ? 'stderr' : 'stdout', text: String(c.text ?? '') }
    case 'execute_result': return { output_type: 'execute_result', execution_count: typeof c.execution_count === 'number' ? c.execution_count : null, data: (c.data as Record<string, unknown>) ?? {}, metadata: (c.metadata as Record<string, unknown>) ?? {} }
    case 'display_data': return { output_type: 'display_data', data: (c.data as Record<string, unknown>) ?? {}, metadata: (c.metadata as Record<string, unknown>) ?? {} }
    case 'error': return { output_type: 'error', ename: String(c.ename ?? ''), evalue: String(c.evalue ?? ''), traceback: Array.isArray(c.traceback) ? c.traceback.map(String) : [] }
    default: return null
  }
}

export class NotebookService implements NotebookApi {
  readonly store: NotebookStore
  readonly envs: EnvManager
  readonly kernels: KernelManager
  readonly terminals: NotebookTerminals
  private listeners = new Set<(e: NotebookEvent) => void>()
  private termListeners = new Set<(e: TerminalEvent) => void>()
  private queues = new Map<string, Promise<unknown>>()
  private epochs = new Map<string, number>()

  constructor(private deps: NotebookDeps) {
    this.store = new NotebookStore(join(deps.userData, 'notebook', 'index.json'), deps.saveDelay, deps.watchMs)
    this.store.events = {
      doc: (doc) => this.emit({ type: 'doc', doc }),
      save: (notebookId, state, error) => this.emit({ type: 'save', notebookId, state, ...(error ? { error } : {}) }),
    }
    this.envs = new EnvManager({ userData: deps.userData, projectDir: deps.projectDir, ownEnv: (b) => this.store.ownEnv(b), emit: (e) => this.emit(e), uv: deps.uv })
    this.kernels = new KernelManager({ bridgePath: bridgeFile(deps.userData), emit: (status) => this.emit({ type: 'kernel', status }) })
    const term = (e: TerminalEvent) => this.termListeners.forEach((fn) => fn(e))
    this.terminals = new NotebookTerminals(terminalDir(deps.userData), {
      data: (notebookId, data) => term({ type: 'data', notebookId, data }),
      exit: (notebookId, code) => term({ type: 'exit', notebookId, code }),
    }, deps.shell)
  }

  /**
   * The notebook's terminal: its running one (with what it has printed so far), or a new shell in the board's folder with
   * the board's env active. The env is made first if it is not there yet ('install' events show uv meanwhile).
   */
  async openTerminal(a: { notebookId: string; cols: number; rows: number }) {
    const doc = await this.store.open(a.notebookId)
    const env = await this.envs.ensure(doc.boardId)
    const cwd = env.project ?? join(this.deps.userData, 'scratch', doc.boardId)
    return { ...this.terminals.open(a.notebookId, { envDir: env.dir, cwd, path: await this.envs.path() }, a.cols, a.rows), envDir: env.dir }
  }

  onTerminal(fn: (e: TerminalEvent) => void) {
    this.termListeners.add(fn)
    return () => { this.termListeners.delete(fn) }
  }

  async create(a: { boardId: string; title?: string; cells?: { cell_type: 'code' | 'markdown'; source: string }[] }): Promise<NotebookDoc> {
    let title = cleanNotebookTitle(a.title)
    const notebookId = newNotebookId()
    const path = freePath(this.folder(a.boardId), fileStem(title))
    // "Untitled notebook 2.ipynb": the title is the file's name, as in Jupyter
    if (basename(path, '.ipynb') !== fileStem(title)) title = basename(path, '.ipynb')
    const cells: NbCell[] = []
    for (const c of a.cells?.length ? a.cells : [{ cell_type: 'code' as const, source: '' }]) cells.push(newCell(c, (id) => cells.some((x) => x.id === id)))
    return this.store.create({ notebookId, boardId: a.boardId, title, path, cells, rev: 1 })
  }

  /**
   * The notebook, as the board at.boardId shows it (at.path: the path its element holds, for a lost index). A notebook
   * shown on another board than its own moved there (cut and pasted): its kernel becomes that board's, and a scratch
   * notebook on a project board moves its file into <project>/notebooks, so it lives with the project. A file already
   * in a project folder never moves out of it: it is the person's file.
   */
  async open(notebookId: string, at?: { boardId?: string; path?: string }): Promise<NotebookDoc> {
    const doc = await this.store.open(notebookId, at)
    if (!at?.boardId || at.boardId === doc.boardId) return doc
    let project: string | null = null
    try { project = this.deps.projectDir(at.boardId) } catch { /* a missing project folder: the file stays where it is */ }
    const scratch = !relative(this.scratchFolder(), doc.path).startsWith('..')
    const moved = await this.store.move(notebookId, at.boardId, project && scratch ? join(project, 'notebooks') : undefined)
    this.emit({ type: 'doc', doc: moved })
    return moved
  }

  /** An .ipynb already on disk, shown on boardId where it is (store.adopt). One friday knows on another board moves here, as open does. */
  async adopt(a: { boardId: string; path: string }): Promise<NotebookDoc> {
    const doc = await this.store.adopt(a.path, a.boardId)
    return doc.boardId === a.boardId ? doc : this.open(doc.notebookId, { boardId: a.boardId })
  }

  /** from 'page': the page made this change and holds the result, so no 'doc' event echoes it back. A title renames the file. */
  async patch(notebookId: string, patch: CellPatch, from?: 'page'): Promise<NotebookDoc> {
    if (patch.op === 'title') return this.rename(notebookId, patch.title, from)
    const doc = await this.store.patch(notebookId, patch)
    if (from !== 'page') this.emit({ type: 'doc', doc })
    return doc
  }

  /** Renames the notebook and its .ipynb (same folder). Throws, changing nothing, when that name is taken. */
  async rename(notebookId: string, title: string, from?: 'page'): Promise<NotebookDoc> {
    const doc = await this.store.rename(notebookId, title)
    if (from !== 'page') this.emit({ type: 'doc', doc })
    return doc
  }

  /** ⌘S: write the notebook now. After an outside change it keeps friday's version (Keep mine). */
  save(notebookId: string) { return this.store.saveNow(notebookId) }

  /** After an outside change: take the file's version and drop friday's unsaved changes. */
  reload(notebookId: string) { return this.store.reload(notebookId) }

  async cell(notebookId: string, cellId: string): Promise<NbCell | null> {
    return (await this.store.open(notebookId)).cells.find((c) => c.id === cellId) ?? null
  }

  run(a: { boardId: string; notebookId: string; cellId: string }): Promise<RunResult> {
    const epoch = this.epochs.get(a.boardId) ?? 0
    const prev = this.queues.get(a.boardId)
    if (prev) this.emit({ type: 'cell', notebookId: a.notebookId, cellId: a.cellId, running: false, queued: true, executionCount: null })
    const result = (prev ?? Promise.resolve()).then(() => {
      if ((this.epochs.get(a.boardId) ?? 0) === epoch) return this.runNow(a)
      this.emit({ type: 'cell', notebookId: a.notebookId, cellId: a.cellId, running: false, executionCount: null, ok: false })
      return { ok: false, executionCount: null, error: 'Cancelled: a cell before it failed or was interrupted.' }
    })
    const tail = result.catch(() => {})
    this.queues.set(a.boardId, tail)
    void tail.then(() => { if (this.queues.get(a.boardId) === tail) this.queues.delete(a.boardId) })
    return result
  }

  async interrupt(boardId: string): Promise<boolean> {
    this.cancelQueued(boardId)
    const k = this.kernels.get(boardId)
    if (!k) return false
    await k.interrupt()
    return true
  }

  async restart(boardId: string): Promise<boolean> {
    this.cancelQueued(boardId)
    const k = this.kernels.get(boardId)
    if (k) { await k.restart(); return true }
    if (this.kernels.status(boardId).state !== 'dead') return false
    await this.kernel(boardId)
    return true
  }

  /** Completions from the running kernel; none (and no kernel start) when the board has no kernel yet. */
  async complete(a: { boardId: string; code: string; cursor: number }): Promise<CompleteReply> {
    const none = { matches: [], start: a.cursor, end: a.cursor }
    const k = this.kernels.get(a.boardId)
    if (!k || k.state === 'starting') return none
    const r = await k.complete(a.code, toCodePoints(a.code, a.cursor)).catch(() => null)
    if (!r || r.status !== 'ok') return none
    return {
      matches: Array.isArray(r.matches) ? r.matches.map(String) : [],
      start: toUtf16(a.code, Number(r.cursor_start ?? 0)), end: toUtf16(a.code, Number(r.cursor_end ?? 0)),
    }
  }

  /** The kernel's help at a cursor (Shift+Tab): its text/plain, ANSI and all; null with no idle kernel or nothing found. */
  async inspect(a: { boardId: string; code: string; cursor: number }): Promise<InspectReply> {
    const k = this.kernels.get(a.boardId)
    if (!k || k.state !== 'idle') return { text: null }
    const r = await k.inspect(a.code, toCodePoints(a.code, a.cursor)).catch(() => null)
    const data = r?.status === 'ok' && r.found ? (r.data as Record<string, unknown> | undefined) : undefined
    const text = data?.['text/plain']
    return { text: typeof text === 'string' && text ? text : null }
  }

  status(boardId: string): KernelStatus { return this.kernels.status(boardId) }

  env(boardId: string): Promise<EnvInfo> { return this.envs.info(boardId) }

  install(a: { boardId: string; packages: string[] }) { return this.envs.install(a.boardId, a.packages) }

  async cancelInstall(boardId: string): Promise<boolean> { return this.envs.cancel(boardId) }

  /** A scratch board's own env, or back to the shared one. The kernel stops; the next run starts on the new env. */
  async setOwnEnv(a: { boardId: string; own: boolean }): Promise<EnvInfo> {
    if (!this.deps.projectDir(a.boardId) && this.store.ownEnv(a.boardId) !== a.own) {
      this.store.setOwnEnv(a.boardId, a.own)
      this.cancelQueued(a.boardId)
      await this.kernels.shutdown(a.boardId)
    }
    return this.envs.info(a.boardId)
  }

  onEvent(fn: (e: NotebookEvent) => void) {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  /** Saves pending notebook changes now, synchronously (quit). */
  flush() { this.store.flush() }

  async shutdownAll() {
    this.store.flush()
    this.terminals.closeAll()
    this.store.close()
    await this.kernels.shutdownAll()
  }

  /** Where a board's new notebooks go: <project>/notebooks, or userData/attachments/notebooks for a scratch board. */
  private folder(boardId: string) {
    const project = this.deps.projectDir(boardId)
    return project ? join(project, 'notebooks') : this.scratchFolder()
  }

  /** Where a scratch board's notebooks live; notebook sync (docs/sync.md 3.2) syncs only the files in it. */
  scratchFolder() { return join(this.deps.userData, 'attachments', 'notebooks') }

  private emit(e: NotebookEvent) {
    for (const fn of this.listeners) {
      try { fn(e) } catch (err) { console.error('[friday] a notebook listener failed', err) }
    }
  }

  private cancelQueued(boardId: string) {
    this.epochs.set(boardId, (this.epochs.get(boardId) ?? 0) + 1)
  }

  /** The board's kernel, after its env is ready: a scratch board's kernel runs in userData/scratch/<boardId>. */
  private async kernel(boardId: string): Promise<Kernel> {
    const live = this.kernels.get(boardId)
    if (live) return live
    this.kernels.setStatus(boardId, 'preparing')
    try {
      const env = await this.envs.ensure(boardId)
      const cwd = env.project ?? join(this.deps.userData, 'scratch', boardId)
      mkdirSync(cwd, { recursive: true })
      return await this.kernels.start(boardId, { python: env.python, cwd, envDir: env.dir, path: await this.envs.path() })
    } catch (err) {
      this.kernels.setStatus(boardId, 'dead', (err as Error).message)
      throw err
    }
  }

  private async runNow(a: { boardId: string; notebookId: string; cellId: string }): Promise<RunResult> {
    const { boardId, notebookId, cellId } = a
    const doc = await this.store.open(notebookId)
    const cell = doc.cells.find((c) => c.id === cellId)
    if (!cell) return { ok: false, executionCount: null, error: 'friday: no cell ' + cellId }
    if (cell.cell_type !== 'code') return { ok: true, executionCount: null, error: null }
    const outputs: NbOutput[] = []
    let clear = false
    const add = (o: NbOutput) => {
      const cleared = clear
      if (clear) { outputs.length = 0; clear = false }
      const last = outputs[outputs.length - 1]
      if (o.output_type === 'stream' && last?.output_type === 'stream' && last.name === o.name) outputs[outputs.length - 1] = { ...last, text: appendStream(last.text, o.text) }
      else outputs.push(o.output_type === 'stream' ? { ...o, text: appendStream('', o.text) } : o)
      this.emit({ type: 'output', notebookId, cellId, output: o, ...(cleared ? { clear: true } : {}) })
    }
    await this.store.setOutputs(notebookId, cellId, [], cell.execution_count ?? null, false)
    this.emit({ type: 'cell', notebookId, cellId, running: true, executionCount: null })
    let result: RunResult
    try {
      const { code, installs } = splitInstalls(cell.source)
      result = { ok: true, executionCount: null, error: null }
      for (const pkgs of installs) {
        add({ output_type: 'stream', name: 'stdout', text: 'Installing ' + pkgs.join(' ') + '\n' })
        const r = await this.envs.install(boardId, pkgs, (text) => add({ output_type: 'stream', name: 'stdout', text }))
        if (!r.ok) {
          add({ output_type: 'error', ename: 'InstallError', evalue: r.error ?? 'uv failed', traceback: [] })
          result = { ok: false, executionCount: null, error: r.error }
          break
        }
      }
      if (result.ok && code.trim()) {
        const k = await this.kernel(boardId)
        const r = await k.execute(code, (m) => {
          if (m.type === 'clear_output') { clear = true; return }
          const o = toOutput(m)
          if (o) add(o)
        })
        result = { ok: r.status === 'ok', executionCount: r.executionCount, error: r.status === 'ok' ? null : [r.ename, r.evalue].filter(Boolean).join(': ') || r.status }
      }
    } catch (err) {
      const message = (err as Error).message
      add({ output_type: 'error', ename: 'KernelError', evalue: message, traceback: [] })
      result = { ok: false, executionCount: null, error: message }
    }
    if (clear) outputs.length = 0
    // the file keeps what a terminal shows: a progress bar's last frame, not every frame
    const shown = outputs.map((o) => (o.output_type === 'stream' ? { ...o, text: termText(o.text) } : o))
    const saved = await this.store.setOutputs(notebookId, cellId, shown, result.executionCount)
    if (saved) this.emit({ type: 'doc', doc: saved })
    this.emit({ type: 'cell', notebookId, cellId, running: false, executionCount: result.executionCount, ok: result.ok })
    if (!result.ok) this.cancelQueued(boardId)
    return result
  }
}

let current: NotebookService | null = null

/** Starts the one notebook service of this app (main/index.ts). */
export function startNotebooks(deps: NotebookDeps): NotebookService {
  current ??= new NotebookService(deps)
  return current
}

/** The app's notebook service, for the agent's notebook_* board tools and anything else in main. */
export function notebooks(): NotebookService {
  if (!current) throw new Error('friday: the notebook service has not started')
  return current
}

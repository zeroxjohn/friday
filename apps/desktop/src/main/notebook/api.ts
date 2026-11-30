// The notebook service's surface (spec: captain drive handoffs/notebook-spec.md §3). The IPC handlers (notebook/ipc.ts)
// and the agent's notebook_* board tools both call it, so each side can be built and tested against a fake.
import type { CellPatch, CompleteReply, InspectReply, EnvInfo, KernelStatus, NbCell, NotebookDoc, NotebookEvent } from '../../shared/notebook'

export interface RunResult { ok: boolean; executionCount: number | null; error: string | null }

export interface NotebookApi {
  /** A new notebook for a board: a file in the project's notebooks/ folder, or in userData/attachments/notebooks. */
  create(a: { boardId: string; title?: string; cells?: { cell_type: 'code' | 'markdown'; source: string }[] }): Promise<NotebookDoc>
  /** at: the board that shows it and the path its element holds; a notebook shown on another board moves there. */
  open(notebookId: string, at?: { boardId?: string; path?: string }): Promise<NotebookDoc>
  /** An .ipynb already on disk (Jupyter's, a download), shown on the board where it is; throws when it is not a notebook. */
  adopt(a: { boardId: string; path: string }): Promise<NotebookDoc>
  /** Renames the notebook and its .ipynb; throws, changing nothing, when another file has that name. */
  rename(notebookId: string, title: string, from?: 'page'): Promise<NotebookDoc>
  /** Writes the notebook now (⌘S); after an outside change, keeps friday's version. */
  save(notebookId: string): Promise<void>
  /** After an outside change, takes the file's version. */
  reload(notebookId: string): Promise<NotebookDoc>
  /** from 'page': the page made the change and holds the result, so no 'doc' event is sent for it. */
  patch(notebookId: string, patch: CellPatch, from?: 'page'): Promise<NotebookDoc>
  /** Run one cell on the board's kernel (starting env and kernel first). Resolves when the cell finishes. */
  run(a: { boardId: string; notebookId: string; cellId: string }): Promise<RunResult>
  /** The cell as saved, outputs included, after a run. */
  cell(notebookId: string, cellId: string): Promise<NbCell | null>
  interrupt(boardId: string): Promise<boolean>
  restart(boardId: string): Promise<boolean>
  complete(a: { boardId: string; code: string; cursor: number }): Promise<CompleteReply>
  /** The kernel's help for the name at a cursor (UTF-16 offset), Jupyter's inspect_request. */
  inspect(a: { boardId: string; code: string; cursor: number }): Promise<InspectReply>
  status(boardId: string): KernelStatus
  env(boardId: string): Promise<EnvInfo>
  install(a: { boardId: string; packages: string[] }): Promise<{ ok: boolean; error: string | null }>
  /** Stops the uv the board runs now: an install, or the env's first preparation. */
  cancelInstall(boardId: string): Promise<boolean>
  setOwnEnv(a: { boardId: string; own: boolean }): Promise<EnvInfo>
  onEvent(fn: (e: NotebookEvent) => void): () => void
  /** Stop every kernel friday started (app quit). */
  shutdownAll(): Promise<void>
}

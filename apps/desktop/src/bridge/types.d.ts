// The page's view of the desktop shell: one global, window.fridayDesktop, grouped by namespace.
export interface OpenedFile { path: string; name: string; text: string }
export interface DocState { path: string | null; name: string; dirty: boolean }
export type Theme = 'light' | 'dark'
export type MenuCommand =
  | 'new' | 'open' | 'save' | 'saveAs' | 'undo' | 'redo' | 'duplicate' | 'delete' | 'selectAll'
  | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'zoomFit' | 'theme' | 'help' | 'sidebar' | 'findBoard'

/** One row of the boards list. thumbnail is a data: URL or null. Times are epoch ms. */
export interface BoardSummary {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  rev: number
  elementCount: number
  activity: string
  thumbnail: string | null
  deletedAt: number | null
}

/** An open board: elements is one JSON array (in draw order) so the page parses it once; z[i] is elements[i]'s key. */
export interface BoardData {
  board: BoardSummary
  rev: number
  viewport: { scrollX: number; scrollY: number; zoom: number } | null
  elements: string
  z: string[]
}

export interface ElementPut { id: string; z: string; el: Record<string, unknown> }

/** A scene change against baseRev. put replaces whole elements; del tombstones them. */
export interface PatchArgs {
  id: string
  baseRev: number
  put: ElementPut[]
  del: string[]
  activity?: string
  actor?: string
  commandId?: string
}

export interface PatchResult {
  rev: number
  updatedAt: number
  elementCount: number
  activity: string
  /** Elements another writer changed after baseRev: their stored state (null when deleted). Not applied. */
  conflicts: { id: string; z: string | null; el: Record<string, unknown> | null }[]
}

export interface FridayDesktop {
  version: number
  features: readonly string[]
  app: { info(): Promise<{ version: string; electron: string; platform: string }> }
  file: {
    open(): Promise<OpenedFile | null>
    save(args: { path: string | null; text: string; suggestedName?: string }): Promise<{ path: string; name: string } | null>
    pending(): Promise<OpenedFile | null>
    onOpened(fn: (f: OpenedFile) => void): () => void
  }
  boards: {
    list(): Promise<{ boards: BoardSummary[]; trash: BoardSummary[]; activeId: string | null }>
    create(args: { title?: string; elements?: unknown[]; viewport?: BoardData['viewport']; source?: string; activity?: string }): Promise<BoardSummary>
    open(id: string): Promise<BoardData>
    rename(args: { id: string; title: string }): Promise<BoardSummary>
    duplicate(id: string): Promise<BoardSummary>
    trash(id: string): Promise<boolean>
    restore(id: string): Promise<BoardSummary | null>
    purge(id: string): Promise<boolean>
    patch(args: PatchArgs): Promise<PatchResult>
    setView(args: { id: string; viewport: BoardData['viewport']; thumbnail?: Uint8Array }): void
    /** First run only: the old localStorage autosave becomes a board, once. Null when it was already imported. */
    importAutosave(args: { title: string; elements: unknown[]; viewport?: BoardData['viewport'] }): Promise<BoardSummary | null>
    /** Whether this library still has to get a built-in board, once. existing: a board from an earlier build to show instead. */
    seed(name: 'architecture'): Promise<{ due: boolean; existing: string | null }>
    /** Main asks the page to write pending changes now (before quit); the page answers with flushed(). */
    onFlush(fn: () => void): () => void
    flushed(): void
  }
  doc: { setState(s: DocState): void }
  theme: { set(t: Theme): void }
  menu: { onCommand(fn: (id: MenuCommand) => void): () => void }
  window: { onFullscreen(fn: (on: boolean) => void): () => void }
  perf: { mark(name: string): void; report(data: Record<string, unknown>): Promise<boolean>; quit(): void }
}

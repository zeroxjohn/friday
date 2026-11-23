// The page's view of the desktop shell: one global, window.fridayDesktop, grouped by namespace.
export interface OpenedFile { path: string; name: string; text: string }
export interface DocState { path: string | null; name: string; dirty: boolean }
export type Theme = 'light' | 'dark'
export type MenuCommand =
  | 'new' | 'open' | 'save' | 'saveAs' | 'undo' | 'redo' | 'duplicate' | 'delete' | 'selectAll'
  | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'zoomFit' | 'theme' | 'help'

export interface FridayDesktop {
  version: number
  app: { info(): Promise<{ version: string; electron: string; platform: string }> }
  file: {
    open(): Promise<OpenedFile | null>
    save(args: { path: string | null; text: string; suggestedName?: string }): Promise<{ path: string; name: string } | null>
    pending(): Promise<OpenedFile | null>
    onOpened(fn: (f: OpenedFile) => void): () => void
  }
  doc: { setState(s: DocState): void }
  theme: { set(t: Theme): void }
  menu: { onCommand(fn: (id: MenuCommand) => void): () => void }
  window: { onFullscreen(fn: (on: boolean) => void): () => void }
  perf: { mark(name: string): void; report(data: Record<string, unknown>): Promise<boolean>; quit(): void }
}

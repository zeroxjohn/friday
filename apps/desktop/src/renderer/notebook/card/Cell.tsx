// One notebook cell: its execution count, its code (a live editor while on screen, static text otherwise) and its outputs.
// A markdown cell shows its rendered text and turns into an editor while it has focus, as in Jupyter.
import { memo, useEffect, useRef, useState, type RefObject } from 'react'
import type { NbCell } from '../../../shared/notebook'
import { Markdown } from '../../agent/Markdown'
import { MorphTooltip } from '../../components/MorphTooltip'
import { Icons } from '../../ui/icons'
import { ChangeView } from './ChangeView'
import { CellEditor, StaticCode, type CellKeys } from './Code'
import { NbIcons } from './icons'
import { Outputs } from './Outputs'

export interface CellActions {
  run(cellId: string, advance: boolean): void
  leave(): void
  edit(cellId: string, source: string): void
  remove(cellId: string): void
  focus(cellId: string): void
  focused(cellId: string): void
  complete: CellKeys['complete']
  install(cellId: string, pkg: string): Promise<{ ok: boolean; error: string | null }>
  keep(cellId: string): void
  undo(cellId: string): void
}

const seen = new Map<Element, (on: boolean) => void>()
let io: IntersectionObserver | null = null

/** Whether the element is on screen (inside the card's scroll and the window), from one observer for every cell. */
function useInView(ref: RefObject<HTMLElement | null>) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    io ??= new IntersectionObserver((es) => es.forEach((e) => seen.get(e.target)?.(e.isIntersecting)), { rootMargin: '200px' })
    seen.set(el, setOn)
    io.observe(el)
    return () => { io?.unobserve(el); seen.delete(el) }
  }, [ref])
  return on
}

const CODE_TOOLS = [
  { id: 'run', label: 'Run', shortcut: '⇧↩', icon: NbIcons.play },
  { id: 'delete', label: 'Delete cell', icon: Icons.trash },
]
const TEXT_TOOLS = [{ id: 'delete', label: 'Delete cell', icon: Icons.trash }]

export const Cell = memo(function Cell({ notebookId, cell, running, queued, live, wantFocus, changedFrom, actions }: {
  notebookId: string
  cell: NbCell
  /** An agent changed this cell's code: what it was before. The cell shows the change until Keep or Undo. */
  changedFrom?: string
  running: boolean
  queued: boolean
  /** The card is at a zoom where editors mount. */
  live: boolean
  wantFocus: boolean
  actions: CellActions
}) {
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref)
  // the editor stays while it has focus, even when the cell scrolls away
  const [held, setHeld] = useState(false)
  const [install, setInstall] = useState<{ pkg: string; busy: boolean; error: string | null } | null>(null)
  const code = cell.cell_type === 'code'
  const editor = live && (wantFocus || held || (code && inView))
  const keys: CellKeys = {
    run: () => actions.run(cell.id, false),
    runNext: () => actions.run(cell.id, true),
    leave: actions.leave,
    change: (source) => actions.edit(cell.id, source),
    focus: setHeld,
    complete: actions.complete,
  }
  const onInstall = async (pkg: string) => {
    setInstall({ pkg, busy: true, error: null })
    const r = await actions.install(cell.id, pkg)
    setInstall(r.ok ? null : { pkg, busy: false, error: r.error ?? 'The install failed' })
  }
  const count = running || queued ? '*' : cell.execution_count ?? ' '

  return (
    <div ref={ref} className="nb-cell" data-cell={cell.id} data-kind={cell.cell_type} data-editing={held || undefined}
      data-running={running || undefined} data-queued={queued || undefined}>
      <div className="nb-gutter" aria-label={code ? (running ? 'Running' : queued ? 'Waiting to run' : cell.execution_count ? 'Run ' + cell.execution_count : 'Not run') : undefined}>
        {code ? '[' + count + ']' : ''}
      </div>
      <div className="nb-body">
        {changedFrom !== undefined
          ? <ChangeView before={changedFrom} after={cell.source} onKeep={() => actions.keep(cell.id)} onUndo={() => actions.undo(cell.id)} />
          : <div className="nb-input" onPointerDown={editor ? undefined : () => actions.focus(cell.id)}>
          {editor
            ? <CellEditor editorKey={notebookId + '\u0000' + cell.id} kind={cell.cell_type} source={cell.source} keys={keys} autoFocus={wantFocus}
                onFocused={() => { setHeld(true); actions.focused(cell.id) }} />
            : code
              ? <StaticCode source={cell.source} kind="code" />
              : <div className="nb-md">{cell.source.trim() ? <Markdown text={cell.source} /> : <p className="nb-md-empty">Empty text cell</p>}</div>}
          </div>}
        {code && <Outputs cellId={cell.id} outputs={cell.outputs ?? []} install={install} onInstall={onInstall} />}
      </div>
      <MorphTooltip className="nb-cell-tools" side="bottom" aria-label="Cell" tools={code ? CODE_TOOLS : TEXT_TOOLS}
        onValueChange={(id) => (id === 'run' ? actions.run(cell.id, false) : actions.remove(cell.id))} />
    </div>
  )
})

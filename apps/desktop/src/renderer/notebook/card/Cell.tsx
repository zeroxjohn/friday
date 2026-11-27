// One notebook cell: its execution count, run time and drag handle in the gutter, its code (a live editor while on screen,
// static text otherwise) and its outputs. A markdown cell shows its rendered text and turns into an editor while it has
// focus, as in Jupyter. The current cell has Jupyter's bar on its left (blue; a ring around the editor in edit mode), and a
// press on a bar hides or shows the input or the outputs beside it, as Jupyter's collapsers do.
import { memo, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import type { NbCell } from '../../../shared/notebook'
import { Markdown } from '../../agent/Markdown'
import { MorphTooltip } from '../../components/MorphTooltip'
import { Icons } from '../../ui/icons'
import { ChangeView } from './ChangeView'
import { CellEditor, StaticCode, type CellKeys, type FindState } from './Code'
import { elapsed } from './commands'
import { NbIcons } from './icons'
import { Outputs } from './Outputs'
import type { RunTime } from './store'

export type RunThen = 'stay' | 'next' | 'insert'

export interface CellActions {
  run(cellId: string, then: RunThen): void
  /** Esc in the editor: command mode on this cell. */
  command(cellId: string): void
  /** A press on the cell off its editor: it becomes the current cell (Shift: the selection grows to it). */
  select(cellId: string, extend: boolean): void
  edge(cellId: string, dir: -1 | 1): boolean
  split(cellId: string, at: number[]): string | null
  edit(cellId: string, source: string): void
  remove(cellId: string): void
  move(cellId: string, dir: -1 | 1): void
  insertBelow(cellId: string): void
  toggle(cellId: string, part: 'input' | 'output'): void
  /** A press on the gutter: drag the cell to reorder. */
  drag(cellId: string, e: ReactPointerEvent): void
  focus(cellId: string): void
  focused(cellId: string): void
  complete: CellKeys['complete']
  inspect: CellKeys['inspect']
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

/** The run's time under the count: ticking while it runs, then its total. */
function Elapsed({ time }: { time: RunTime }) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (time.end !== null) return
    const t = window.setInterval(() => tick((n) => n + 1), 100)
    return () => window.clearInterval(t)
  }, [time.end])
  return <span className="nb-time">{elapsed((time.end ?? performance.now()) - time.start)}</span>
}

const tools = (code: boolean, first: boolean, last: boolean) => [
  ...(code ? [{ id: 'run', label: 'Run', shortcut: '⇧↩', icon: NbIcons.play }] : []),
  { id: 'up', label: 'Move up', shortcut: '⌃⇧↑', icon: NbIcons.up, disabled: first },
  { id: 'down', label: 'Move down', shortcut: '⌃⇧↓', icon: NbIcons.down, disabled: last },
  { id: 'below', label: 'Insert below', shortcut: 'B', icon: Icons.plus },
  { id: 'delete', label: 'Delete cell', shortcut: 'DD', icon: Icons.trash },
]

export const Cell = memo(function Cell({ notebookId, cell, running, queued, time, live, want, changedFrom, active, selected, editing, numbers, find, hideInput, hideOutput, first, last, drop, actions }: {
  notebookId: string
  cell: NbCell
  /** An agent changed this cell's code: what it was before. The cell shows the change until Keep or Undo. */
  changedFrom?: string
  running: boolean
  queued: boolean
  time: RunTime | undefined
  /** The card is at a zoom where editors mount. */
  live: boolean
  /** The card asks this cell's editor to take focus, with the cursor at its start or end. */
  want: 'start' | 'end' | null
  active: boolean
  selected: boolean
  /** The current cell is in edit mode. */
  editing: boolean
  numbers: boolean
  find: FindState | null
  hideInput: boolean
  hideOutput: boolean
  first: boolean
  last: boolean
  /** A dragged cell would land before or after this one. */
  drop: 'before' | 'after' | null
  actions: CellActions
}) {
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref)
  // the editor stays while it has focus, even when the cell scrolls away
  const [held, setHeld] = useState(false)
  const [install, setInstall] = useState<{ pkg: string; busy: boolean; error: string | null } | null>(null)
  const code = cell.cell_type === 'code'
  const editor = live && !hideInput && (!!want || held || (code && inView) || (!!find?.current && find.query !== ''))
  const keys: CellKeys = {
    run: () => actions.run(cell.id, 'stay'),
    runNext: () => actions.run(cell.id, 'next'),
    runInsert: () => actions.run(cell.id, 'insert'),
    leave: () => actions.command(cell.id),
    edge: (dir) => actions.edge(cell.id, dir),
    split: (at) => actions.split(cell.id, at),
    change: (source) => actions.edit(cell.id, source),
    focus: setHeld,
    complete: actions.complete,
    inspect: actions.inspect,
  }
  const onInstall = async (pkg: string) => {
    setInstall({ pkg, busy: true, error: null })
    const r = await actions.install(cell.id, pkg)
    setInstall(r.ok ? null : { pkg, busy: false, error: r.error ?? 'The install failed' })
  }
  const count = running || queued ? '*' : cell.execution_count ?? ' '
  const outputs = code ? cell.outputs ?? [] : []

  return (
    <div ref={ref} className="nb-cell" data-cell={cell.id} data-kind={cell.cell_type} data-editing={held || undefined}
      data-active={active || undefined} data-selected={selected || undefined} data-mode={active ? (editing ? 'edit' : 'command') : undefined}
      data-running={running || undefined} data-queued={queued || undefined} data-drop={drop ?? undefined}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('.cm-editor, button, a, .nb-cell-tools, .nb-outputs, .nb-gutter')) return
        actions.select(cell.id, e.shiftKey)
      }}>
      <div className="nb-gutter" title="Drag to move the cell" onPointerDown={(e) => { if (e.button === 0) actions.drag(cell.id, e) }}
        aria-label={code ? (running ? 'Running' : queued ? 'Waiting to run' : cell.execution_count ? 'Run ' + cell.execution_count : 'Not run') : undefined}>
        {code && <span className="nb-count">{'[' + count + ']'}</span>}
        {code && running && <span className="nb-spin" aria-hidden="true" />}
        {code && time && <Elapsed time={time} />}
      </div>
      <div className="nb-body">
        <div className="nb-part">
          <button type="button" className="nb-collapser" tabIndex={-1} aria-label={hideInput ? 'Show input' : 'Hide input'} onClick={() => actions.toggle(cell.id, 'input')} />
          {changedFrom !== undefined
            ? <ChangeView before={changedFrom} after={cell.source} onKeep={() => actions.keep(cell.id)} onUndo={() => actions.undo(cell.id)} />
            : hideInput
            ? <button type="button" className="nb-hidden" onClick={() => actions.toggle(cell.id, 'input')}>{Icons.more}</button>
            : (
              <div className="nb-input" onPointerDown={editor ? undefined : (e) => { if (!e.shiftKey) actions.focus(cell.id) }}>
                {editor
                  ? <CellEditor editorKey={notebookId + '\u0000' + cell.id} kind={cell.cell_type} source={cell.source} keys={keys} autoFocus={!!want}
                      cursorAt={want ?? 'end'} numbers={numbers} find={find} onFocused={() => { setHeld(true); actions.focused(cell.id) }} />
                  : code
                    ? <StaticCode source={cell.source} kind="code" />
                    : <div className="nb-md">{cell.source.trim() ? <Markdown text={cell.source} /> : <p className="nb-md-empty">Empty text cell</p>}</div>}
              </div>
            )}
        </div>
        {outputs.length > 0 && (
          <div className="nb-part">
            <button type="button" className="nb-collapser" tabIndex={-1} aria-label={hideOutput ? 'Show output' : 'Hide output'} onClick={() => actions.toggle(cell.id, 'output')} />
            {hideOutput
              ? <button type="button" className="nb-hidden" onClick={() => actions.toggle(cell.id, 'output')}>Output hidden</button>
              : <Outputs cellId={cell.id} outputs={outputs} install={install} onInstall={onInstall} />}
          </div>
        )}
      </div>
      <MorphTooltip className="nb-cell-tools" side="bottom" aria-label="Cell" tools={tools(code, first, last)}
        onValueChange={(id) => {
          if (id === 'run') actions.run(cell.id, 'stay')
          else if (id === 'up') actions.move(cell.id, -1)
          else if (id === 'down') actions.move(cell.id, 1)
          else if (id === 'below') actions.insertBelow(cell.id)
          else actions.remove(cell.id)
        }} />
    </div>
  )
})

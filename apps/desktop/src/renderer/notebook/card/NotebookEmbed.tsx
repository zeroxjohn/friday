// The live notebook card in the embed layer (spec §2): a header, then the cells stacked, each with its outputs. The card
// is laid out in board units and zoomed to the render zoom, so it looks the same as the canvas at every board zoom. While
// the board has it focused (editor.focusEmbed), it takes the pointer, the wheel and every key, so no key reaches the
// board's shortcuts. A press on its header, off the header's buttons, still moves the card.
//
// Keys follow Jupyter's two modes (JupyterLab 4's default shortcuts; the table is in captain drive
// handoffs/notebook-dx-audit.md). Edit mode: a cell's editor has the keys (Code.tsx). Command mode: the card itself has
// focus, one cell is current (and Shift+J/K grows a selection from it), and single keys act on cells (commands.ts). Esc
// goes from edit to command mode, Enter back; Esc in command mode gives the board back, where Jupyter does nothing.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { NOTEBOOK_ZOOM_LIVE, NOTEBOOK_ZOOM_STATIC, type CellType } from '../../../shared/notebook'
import type { Editor } from '../../canvas/editor'
import { wheelInScroller } from '../../canvas/innerScroll'
import type { NotebookElement } from '../../canvas/types'
import { Icons } from '../../ui/icons'
import { Cell, type CellActions, type RunThen } from './Cell'
import { forgetEditor, type FindState } from './Code'
import { CHORD_MS, commandKey, findMatches, headingSource, mergeSources, selectedIds, splitSource, type NbCommand } from './commands'
import { EnvPanel, FilePanel, Header, type CellTarget, type CellTool } from './Header'
import { TerminalPanel } from './Terminal'
import {
  addCell, clearOutputs, complete, currentDoc, deleteCell, editCell, errorText, inspect, installPackages, interruptKernel, keepChange, moveCell, renameNotebook,
  resolveConflict, restartKernel, revealNotebook, runAll, runCell, saveNotebooks, setCellType, undoChange, useBoardKernel, useNotebook,
} from './store'
import { askAbout, readNotebookAsk, selectionEnd } from './askScope'
import { NOTEBOOK_ASK_EVENT } from '../../agent/notebookAsk'
import { NOTEBOOK_FOCUS_EVENT, takeNotebookFocus } from '../output/events'
import '../../styles/notebook.css'

/** Notebooks whose terminal panel is open: it stays open while the card unmounts and mounts again (zoom, scroll). */
const terminals = new Set<string>()

/** The last press anywhere: the board focuses a card on a double-click, and the cell under it takes the focus. */
const press = { x: 0, y: 0, t: -1e9 }
let tracking = false
const trackPresses = () => {
  if (tracking) return
  tracking = true
  window.addEventListener('pointerdown', (e) => { press.x = e.clientX; press.y = e.clientY; press.t = performance.now() }, true)
}

/** Cells copied or cut with C or X, for V in any notebook. Outputs are not carried (the add patch has none). */
let clipboard: { cell_type: CellType; source: string }[] = []

const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

type Hidden = { input: ReadonlySet<string>; output: ReadonlySet<string> }
const toggled = (s: ReadonlySet<string>, ids: readonly string[], on?: boolean) => {
  const next = new Set(s), all = on ?? !ids.every((x) => s.has(x))
  for (const x of ids) if (all) next.add(x); else next.delete(x)
  return next
}

const MENU = [
  { id: 'above', label: 'Run all above' },
  { id: 'below', label: 'Run selected and below' },
  { id: 'restartRun', label: 'Restart and run all' },
  { id: 'clearCell', label: 'Clear cell output' },
  { id: 'clearAll', label: 'Clear all outputs' },
  { id: 'numbers', label: 'Line numbers' },
] as const

type EmbedProps = { el: NotebookElement; editor: Editor; rz: number; focused: boolean }

export function NotebookEmbed(p: EmbedProps) {
  return p.el.notInCopy ? <NotInCopy el={p.el} rz={p.rz} /> : <LiveNotebook {...p} />
}

/** A notebook of a board opened from an offline link whose file stayed on the owner's Mac: its title and one sentence. */
function NotInCopy({ el, rz }: { el: NotebookElement; rz: number }) {
  const k = el.scale ?? 1
  return (
    <div className="nb-card" data-not-in-copy="" style={{ width: el.width / k, height: el.height / k, zoom: rz * k } as CSSProperties}>
      <header className="nb-head"><div className="nb-head-row"><span className="nb-title">{el.title || 'Notebook'}</span></div></header>
      <p className="nb-note">This notebook was not in the copy.</p>
    </div>
  )
}

function LiveNotebook({ el, editor, rz, focused }: EmbedProps) {
  const id = el.notebookId
  const card = useNotebook(id, { boardId: editor.boardId?.(), path: el.path })
  const { doc, error, running, queued, changed, times } = card
  const board = useBoardKernel(doc?.boardId ?? null)
  const [want, setWant] = useState<{ id: string; at: 'start' | 'end' } | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [numbers, setNumbers] = useState(false)
  const [hidden, setHidden] = useState<Hidden>({ input: new Set(), output: new Set() })
  const [find, setFind] = useState<{ query: string; at: number } | null>(null)
  const [panel, setPanel] = useState<'env' | 'file' | 'menu' | null>(null)
  const [drop, setDrop] = useState<{ id: string; side: 'before' | 'after' } | null>(null)
  const [termOpen, setTermOpenState] = useState(() => terminals.has(id))
  const setTermOpen = (on: boolean) => {
    if (on) terminals.add(id)
    else terminals.delete(id)
    setTermOpenState(on)
    if (!on) root.current?.focus({ preventScroll: true })
  }
  const [renaming, setRenaming] = useState(false)
  const titlePress = useRef(0)
  const root = useRef<HTMLDivElement>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const undo = useRef<(() => void)[]>([])
  const chord = useRef<{ key: string; t: number } | null>(null)
  const now = useRef({ active, anchor })
  now.current = { active, anchor }
  // a corner drag scales the card's content (el.scale): it is laid out at width / scale and zoomed by the board's zoom times scale
  const k = el.scale ?? 1
  const z = rz * k
  const [live, setLive] = useState(z >= NOTEBOOK_ZOOM_LIVE)
  const nextLive = live ? z >= NOTEBOOK_ZOOM_STATIC : z >= NOTEBOOK_ZOOM_LIVE
  if (nextLive !== live) setLive(nextLive)
  useEffect(trackPresses, [])
  // the element keeps the file's title and path (the static card draws them; a lost index finds the file by them)
  useEffect(() => { if (doc) editor.setEmbedMeta(el.id, { title: doc.title, path: doc.path }) }, [editor, el.id, doc?.title, doc?.path])
  // F2 on the selected card (the board has the keys): edit the title. The card listens, not the board, so the board's
  // code (the page's first load) stays as small as it was
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      const sel = editor.selected()
      const t = e.target as HTMLElement | null
      if (e.key !== 'F2' || sel.length !== 1 || sel[0].id !== el.id || sel[0].locked || t?.closest?.('input, textarea, [contenteditable]')) return
      e.preventDefault()
      setPanel(null)
      setRenaming(true)
      editor.focusEmbed(el.id)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [editor, el.id])

  /** The rename, and a toast with Undo (a rename is a file operation, so the board's ⌘Z leaves it alone). */
  const rename = async (title: string | null): Promise<string | null> => {
    const before = currentDoc(id)?.title
    if (title === null || !before) { setRenaming(false); return null }
    try {
      const next = await renameNotebook(id, title)
      setRenaming(false)
      editor.notify?.('Renamed to “' + next.path.split('/').pop() + '”', {
        label: 'Undo',
        run: () => void renameNotebook(id, before).catch((err) => editor.notify?.(errorText(err))),
      })
      return null
    } catch (err) {
      return errorText(err)
    }
  }

  const ids = useMemo(() => doc?.cells.map((c) => c.id) ?? [], [doc?.cells])
  const current = active && ids.includes(active) ? active : ids[0] ?? null
  const selected = useMemo(() => new Set(selectedIds(ids, anchor, current)), [ids, anchor, current])

  // the cell to show the find bar's current match in, and every match in notebook order
  const matches = useMemo(() => (find?.query ? (doc?.cells ?? []).flatMap((c) => findMatches(c.source, find.query).map((m) => ({ cell: c.id, m }))) : []), [find?.query, doc?.cells])
  const hit = find && matches.length ? matches[((find.at % matches.length) + matches.length) % matches.length] : null

  // the card and its helpers, read when a key or a press fires so the actions below can stay one object
  const edit = (cellId: string, at: 'start' | 'end' = 'end') => { setActive(cellId); setAnchor(null); setWant({ id: cellId, at }) }
  const commandMode = () => root.current?.focus({ preventScroll: true })
  const reveal = (cellId: string) => requestAnimationFrame(() => root.current?.querySelector(`[data-cell="${cellId}"]`)?.scrollIntoView({ block: 'nearest' }))
  const select = (cellId: string, extend = false) => {
    if (extend) setAnchor((a) => a ?? now.current.active)
    else setAnchor(null)
    setActive(cellId)
    commandMode()
    reveal(cellId)
  }

  /** Delete cells; the returned function puts them back where they were (Z). */
  const removeCells = (gone: readonly string[]) => {
    const d = currentDoc(id)
    if (!d || !gone.length) return () => {}
    const before = d.cells.map((c) => ({ id: c.id, cell_type: c.cell_type, source: c.source }))
    const out = new Set(gone)
    const last = Math.max(...gone.map((g) => before.findIndex((c) => c.id === g)))
    const after = before.slice(last + 1).find((c) => !out.has(c.id))?.id ?? [...before].reverse().find((c) => !out.has(c.id))?.id ?? null
    for (const g of gone) { deleteCell(id, g); forgetEditor(id + '\u0000' + g) }
    if (after) select(after)
    else select(addCell(id, null))
    return () => {
      let prev: string | null = null
      let first: string | null = null
      for (const c of before) {
        if (out.has(c.id)) { prev = addCell(id, prev, c.cell_type, c.source); first ??= prev }
        else if (currentDoc(id)?.cells.some((x) => x.id === c.id)) prev = c.id
      }
      if (first) select(first)
    }
  }

  const runThen = (cells: readonly string[], then: RunThen) => {
    const d = currentDoc(id)
    if (!d || !cells.length) return
    const code = cells.filter((c) => d.cells.find((x) => x.id === c)?.cell_type === 'code')
    if (code.length === 1) void runCell(id, code[0])
    else if (code.length) void runAll(id, code)
    const last = cells.at(-1)!
    const next = d.cells[d.cells.findIndex((c) => c.id === last) + 1]?.id
    if (then === 'stay') { setActive(last); commandMode() }
    else if (then === 'next' && next) select(next)
    else edit(addCell(id, last))
  }

  const merge = (cells: readonly string[]) => {
    const d = currentDoc(id)
    const list = cells.map((c) => d?.cells.find((x) => x.id === c)).filter((c) => !!c)
    if (list.length < 2) return
    const [head, ...rest] = list
    editCell(id, head.id, mergeSources(list.map((c) => c.source)))
    if (head.cell_type === 'code') clearOutputs(id, head.id)
    const back = removeCells(rest.map((c) => c.id))
    select(head.id)
    undo.current.push(() => { editCell(id, head.id, head.source); back() })
  }

  const moveBlock = (cells: readonly string[], dir: -1 | 1) => {
    const order = currentDoc(id)?.cells.map((c) => c.id) ?? []
    const at = cells.map((c) => order.indexOf(c)).filter((i) => i >= 0)
    if (!at.length) return
    const lo = Math.min(...at), hi = Math.max(...at)
    if (dir < 0 && lo > 0) moveCell(id, order[lo - 1], order[hi])
    if (dir > 0 && hi < order.length - 1) moveCell(id, order[hi + 1], lo > 0 ? order[lo - 1] : null)
    reveal(cells[0])
  }

  const paste = (where: 'above' | 'below', sel: readonly string[]) => {
    if (!clipboard.length) return
    const order = currentDoc(id)?.cells.map((c) => c.id) ?? []
    let after = where === 'below' ? sel.at(-1) ?? null : order[order.indexOf(sel[0]) - 1] ?? null
    const made: string[] = []
    for (const c of clipboard) { after = addCell(id, after, c.cell_type, c.source); made.push(after) }
    setAnchor(made.length > 1 ? made[0] : null)
    setActive(made.at(-1)!)
    reveal(made.at(-1)!)
    undo.current.push(() => { removeCells(made) })
  }

  const exec = (command: NbCommand) => {
    const d = currentDoc(id)
    if (!d) return
    const order = d.cells.map((c) => c.id)
    const cur = now.current.active && order.includes(now.current.active) ? now.current.active : order[0] ?? null
    const sel = selectedIds(order, now.current.anchor, cur)
    const i = cur ? order.indexOf(cur) : -1
    const go = (j: number, extend = false) => { if (j >= 0 && j < order.length) select(order[j], extend) }
    switch (command) {
      case 'edit': if (cur) edit(cur); return
      case 'leave': return
      case 'run': return runThen(sel, 'stay')
      case 'runNext': return runThen(sel, 'next')
      case 'runInsert': return runThen(sel, 'insert')
      case 'up': return go(i - 1)
      case 'down': return go(i + 1)
      case 'extendUp': return go(i - 1, true)
      case 'extendDown': return go(i + 1, true)
      case 'extendTop': return go(0, true)
      case 'extendBottom': return go(order.length - 1, true)
      case 'selectAll': if (order.length) { setAnchor(order[0]); setActive(order.at(-1)!) } return
      case 'insertAbove': return select(addCell(id, i > 0 ? order[i - 1] : null))
      case 'insertBelow': return select(addCell(id, cur))
      case 'delete': undo.current.push(removeCells(sel)); return
      case 'undo': undo.current.pop()?.(); return
      case 'toMarkdown': for (const c of sel) setCellType(id, c, 'markdown'); return
      case 'toCode': for (const c of sel) setCellType(id, c, 'code'); return
      case 'copy': clipboard = sel.map((c) => d.cells.find((x) => x.id === c)!).map((c) => ({ cell_type: c.cell_type, source: c.source })); return
      case 'cut': exec('copy'); undo.current.push(removeCells(sel)); return
      case 'paste': return paste('below', sel)
      case 'pasteAbove': return paste('above', sel)
      case 'merge': return merge(sel.length > 1 ? sel : [cur!, order[i + 1]].filter(Boolean))
      case 'mergeAbove': return merge(i > 0 ? [order[i - 1], cur!] : [])
      case 'mergeBelow': return merge([cur!, order[i + 1]].filter(Boolean))
      case 'moveUp': return moveBlock(sel, -1)
      case 'moveDown': return moveBlock(sel, 1)
      case 'interrupt': void interruptKernel(d.boardId); return
      case 'restart': void restartKernel(d.boardId); return
      case 'lineNumbers': setNumbers((n) => !n); return
      case 'toggleOutput': setHidden((h) => ({ ...h, output: toggled(h.output, sel) })); return
      case 'find': setFind((f) => f ?? { query: '', at: 0 }); requestAnimationFrame(() => findInput.current?.select()); return
    }
    const level = /^heading(\d)$/.exec(command)?.[1]
    if (level) for (const c of sel) {
      const cell = d.cells.find((x) => x.id === c)!
      setCellType(id, c, 'markdown')
      editCell(id, c, headingSource(cell.source, Number(level)))
    }
  }

  const actions: CellActions = {
    run: (cellId, then) => runThen([cellId], then),
    command: (cellId) => { setActive(cellId); setAnchor(null); commandMode() },
    select,
    edge(cellId, dir) {
      const order = currentDoc(id)?.cells.map((c) => c.id) ?? []
      const next = order[order.indexOf(cellId) + dir]
      if (!next || hidden.input.has(next)) return false
      edit(next, dir < 0 ? 'end' : 'start')
      return true
    },
    split(cellId, at) {
      const cell = currentDoc(id)?.cells.find((c) => c.id === cellId)
      if (!cell) return null
      const [head, ...rest] = splitSource(cell.source, at)
      if (!rest.length) return null
      editCell(id, cellId, head)
      let after = cellId
      const made: string[] = []
      for (const part of rest) { after = addCell(id, after, cell.cell_type, part); made.push(after) }
      edit(made[0], 'start')
      undo.current.push(() => { editCell(id, cellId, cell.source); removeCells(made); select(cellId) })
      return head
    },
    edit: (cellId, source) => editCell(id, cellId, source),
    toggle: (cellId, part) => setHidden((h) => ({ ...h, [part]: toggled(h[part], [cellId]) })),
    drag(cellId, e: ReactPointerEvent) {
      e.preventDefault()
      e.stopPropagation()
      const list = root.current?.querySelector<HTMLElement>('.nb-scroll')
      if (!list) return
      const y0 = e.clientY
      let moved = false
      let target: { id: string; side: 'before' | 'after' } | null = null
      const move = (ev: PointerEvent) => {
        if (!moved && Math.abs(ev.clientY - y0) < 4) return
        moved = true
        const cells = [...list.querySelectorAll<HTMLElement>('[data-cell]')]
        const over = cells.find((c) => { const r = c.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2 })
        target = over ? { id: over.dataset.cell!, side: 'before' } : cells.length ? { id: cells.at(-1)!.dataset.cell!, side: 'after' } : null
        setDrop(target)
        const r = list.getBoundingClientRect()
        if (ev.clientY < r.top + 24) list.scrollBy(0, -12)
        else if (ev.clientY > r.bottom - 24) list.scrollBy(0, 12)
      }
      const up = () => {
        window.removeEventListener('pointermove', move, true)
        window.removeEventListener('pointerup', up, true)
        setDrop(null)
        if (!moved || !target) return select(cellId)
        const order = currentDoc(id)?.cells.map((c) => c.id) ?? []
        const sel = selectedIds(order, now.current.anchor, now.current.active)
        const moving = sel.includes(cellId) ? sel : [cellId]
        if (moving.includes(target.id)) return
        let after = target.side === 'after' ? target.id : order.slice(0, order.indexOf(target.id)).filter((c) => !moving.includes(c)).at(-1) ?? null
        for (const m of moving) { moveCell(id, m, after); after = m }
        setActive(cellId)
        commandMode()
      }
      window.addEventListener('pointermove', move, true)
      window.addEventListener('pointerup', up, true)
    },
    focus: (cellId) => edit(cellId),
    focused: (cellId) => setWant((w) => (w?.id === cellId ? null : w)),
    complete: (code, cursor) => {
      const d = currentDoc(id)
      return d ? complete(d.boardId, code, cursor) : Promise.resolve(null)
    },
    inspect: (code, cursor) => {
      const d = currentDoc(id)
      return d ? inspect(d.boardId, code, cursor) : Promise.resolve(null)
    },
    async install(cellId, pkg) {
      const d = currentDoc(id)
      if (!d) return { ok: false, error: 'The notebook is not open' }
      const r = await installPackages(d.boardId, [pkg])
      if (r.ok) void runCell(id, cellId)
      return r
    },
    keep: (cellId) => keepChange(id, cellId),
    undo: (cellId) => void undoChange(id, cellId),
  }
  // the cells are memoized on this object, so it keeps its identity; each field reads the latest render's helpers
  const latest = useRef(actions)
  latest.current = actions
  const stable = useMemo(() => Object.fromEntries(Object.keys(latest.current).map((key) =>
    [key, (...a: unknown[]) => (latest.current[key as keyof CellActions] as (...x: unknown[]) => unknown)(...a)])) as unknown as CellActions, [])

  // the Notebook tool asks a new card to focus its first cell; the card may mount, or load its doc, after the ask
  const firstCell = doc?.cells[0]?.id ?? null
  useEffect(() => {
    if (!firstCell) return
    const take = () => { if (takeNotebookFocus(id)) edit(firstCell) }
    take()
    window.addEventListener(NOTEBOOK_FOCUS_EVENT, take)
    return () => window.removeEventListener(NOTEBOOK_FOCUS_EVENT, take)
  }, [id, firstCell])

  // focused by the board: the cell under the double-click is edited, or the only cell of a new notebook; else the card
  // takes the keys in command mode, so no key falls through to the board
  useEffect(() => {
    const node = root.current, d = currentDoc(id)
    if (!focused) { setEditing(false); return }
    if (!live || !node || !d || node.contains(document.activeElement)) return
    let target: string | null = null
    if (performance.now() - press.t < 800) {
      const hit = document.elementsFromPoint(press.x, press.y).find((n) => node.contains(n) && n.closest('[data-cell]'))
      target = hit?.closest<HTMLElement>('[data-cell]')?.dataset.cell ?? null
    }
    // a double-click on the title of a card the board had not focused renames it
    if (performance.now() - press.t < 800 && document.elementsFromPoint(press.x, press.y).some((n) => node.contains(n) && n.closest('.nb-title'))) return setRenaming(true)
    if (!target && d.cells.length === 1 && !d.cells[0].source) target = d.cells[0].id
    if (!target && !d.cells.length) target = addCell(id, null)
    if (target) edit(target)
    else commandMode()
  }, [focused, live, id, !!doc])

  // a focused card scrolls its cells on a wheel anywhere inside it (outputs, gaps, the header) and never pans the board; a
  // box inside that can scroll on the wheel's axis (a long or wide output) scrolls first and stops at its ends. A pinch
  // still zooms the board. The wheel is moved by hand: an output's overscroll-behavior stops the browser chaining it.
  useEffect(() => {
    const node = root.current, list = node?.querySelector<HTMLElement>('.nb-scroll')
    if (!focused || !node || !list) return
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey) return
      e.stopPropagation()
      // the terminal scrolls its own scrollback
      if ((e.target as Element).closest?.('.nb-term-body')) return
      if (wheelInScroller(e, list.contains(e.target as Node) ? list : node)) return
      e.preventDefault()
      const line = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? list.clientHeight : 1
      const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY]
      list.scrollBy(dx * line, dy * line)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [focused, !!doc])

  // the find bar's current match: its cell scrolls into view
  useEffect(() => { if (hit) reveal(hit.cell) }, [hit?.cell, hit?.m[0]])

  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement
    // ⌘E asks friday about what is picked in the card (the cell with the cursor, its selected lines, or selected output
    // text); with nothing picked it goes on to the board, which asks about the card as a whole
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === 'KeyE') {
      const scope = e.type === 'keydown' ? readNotebookAsk() : null
      if (e.type === 'keydown' && !scope) return
      e.preventDefault()
      e.stopPropagation()
      if (scope) askAbout(el.id, scope)
      return
    }
    const typing = !!t.closest('.cm-editor, input, textarea')
    // Ctrl+` shows and hides the terminal, as in VS Code, in either mode
    if (e.ctrlKey && !e.metaKey && e.code === 'Backquote') {
      e.stopPropagation()
      if (e.type === 'keydown') { e.preventDefault(); setTermOpen(!termOpen) }
      return
    }
    if (e.key === 'Escape' && panel) {
      e.stopPropagation()
      if (e.type === 'keydown') { setPanel(null); commandMode() }
      return
    }
    if (typing || e.defaultPrevented || e.type !== 'keydown') {
      // ⌘F in a cell opens the notebook's find, as JupyterLab's
      if (e.type === 'keydown' && typing && (MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === 'KeyF' && t.closest('.cm-editor')) {
        e.preventDefault()
        exec('find')
      }
      e.stopPropagation()
      return
    }
    const held = chord.current && performance.now() - chord.current.t < CHORD_MS ? chord.current.key : null
    const r = commandKey(e, held, MAC)
    chord.current = r.chord ? { key: r.chord, t: performance.now() } : null
    // Esc in command mode is the board's: it takes its keys back
    if (r.command === 'leave') return
    e.stopPropagation()
    if (!r.command) { if (r.chord) e.preventDefault(); return }
    e.preventDefault()
    exec(r.command)
  }

  const findKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); setFind((f) => f && { ...f, at: f.at + (e.shiftKey ? -1 : 1) }) }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setFind(null)
      if (hit) select(hit.cell)
      else commandMode()
    }
  }

  const restart = () => { if (doc) void restartKernel(doc.boardId) }
  const menu = async (item: (typeof MENU)[number]['id']) => {
    setPanel(null)
    commandMode()
    const d = currentDoc(id)
    if (!d) return
    const order = d.cells.map((c) => c.id)
    const i = current ? order.indexOf(current) : 0
    if (item === 'above') void runAll(id, order.slice(0, i))
    else if (item === 'below') void runAll(id, order.slice(i))
    else if (item === 'restartRun') { if (await restartKernel(d.boardId)) void runAll(id) }
    else if (item === 'clearCell') for (const c of selected) clearOutputs(id, c)
    else if (item === 'clearAll') clearOutputs(id, null)
    else setNumbers((n) => !n)
  }

  // the header's cell toolbar acts on the current cell and the selection, as Jupyter's; nothing is current while the card is not focused
  const at = [...selected].map((c) => ids.indexOf(c))
  const target: CellTarget | null = focused && current ? { up: Math.min(...at) > 0, down: Math.max(...at) < ids.length - 1, many: selected.size > 1 } : null
  const cellTool = (tool: CellTool) => {
    if (tool === 'run') return exec('runNext')
    if (tool === 'below') return current && edit(addCell(id, current))
    exec(tool === 'up' ? 'moveUp' : tool === 'down' ? 'moveDown' : 'delete')
    commandMode()
  }

  const findFor = (cellId: string): FindState | null => (find?.query ? { query: find.query, current: hit?.cell === cellId ? hit.m : null } : null)
  const addAfter = current ?? doc?.cells.at(-1)?.id ?? null
  return (
    <div ref={root} className="nb-card" data-notebook={id} data-focused={focused || undefined} data-mode={focused ? (editing ? 'edit' : 'command') : undefined}
      tabIndex={-1} style={{ width: el.width / k, height: el.height / k, zoom: z } as CSSProperties} onKeyDown={onKey} onKeyUp={onKey}
      onFocus={(e) => {
        const cell = (e.target as HTMLElement).closest('.cm-editor') ? (e.target as HTMLElement).closest<HTMLElement>('[data-cell]')?.dataset.cell : null
        setEditing(!!cell)
        if (cell && cell !== now.current.active) { setActive(cell); setAnchor(null) }
      }}
      onBlur={(e) => { if (!root.current?.contains(e.relatedTarget as Node)) setEditing(false) }}
      onPointerDown={(e) => {
        const t = e.target as HTMLElement
        if (panel && !t.closest('.nb-env, .nb-menu, .nb-tools')) setPanel(null)
        // a second press on the title within a double-click's time renames (the first one went to the board, as a drag)
        if (e.button === 0 && t.closest('.nb-title')) {
          const now = performance.now(), last = titlePress.current
          titlePress.current = now
          if (now - last < 500) {
            e.preventDefault()
            e.stopPropagation()
            titlePress.current = 0
            setPanel(null)
            return setRenaming(true)
          }
        }
        // a press on the header, off its buttons and the title field, is the board's, as on a web page's or an answer card's header: it moves the card
        if (focused && e.button === 0 && t.closest('.nb-head') && !t.closest('button, input, .nb-tools, .nb-cellbar')) {
          e.preventDefault()
          e.stopPropagation()
          document.querySelector('.canvas-overlay')?.dispatchEvent(new PointerEvent('pointerdown', e.nativeEvent))
          return
        }
        // a press off the editors and fields keeps the keys in the card (command mode)
        if (focused && !t.closest('.cm-editor, input, textarea, .nb-input, .nb-outputs, .nb-term')) requestAnimationFrame(() => { if (!root.current?.contains(document.activeElement) || document.activeElement === document.body) commandMode() })
      }}>
      <Header title={doc?.title || el.title || 'Notebook'} path={doc?.path} board={board} save={card}
        renaming={renaming && !!doc} onRename={rename}
        onRunAll={() => void runAll(id)} onInterrupt={() => { if (doc) void interruptKernel(doc.boardId) }} onRestart={restart}
        onEnv={() => setPanel((p) => (p === 'env' ? null : 'env'))} onFile={() => setPanel((p) => (p === 'file' ? null : 'file'))}
        onMenu={() => setPanel((p) => (p === 'menu' ? null : 'menu'))}
        terminal={termOpen} onTerminal={() => setTermOpen(!termOpen)} cell={target} onCell={cellTool} />
      {panel === 'env' && doc && <EnvPanel boardId={doc.boardId} board={board} onRestart={restart} />}
      {panel === 'file' && doc && (
        <FilePanel path={doc.path} save={card} onReveal={() => void revealNotebook(id)}
          onRename={() => { setPanel(null); setRenaming(true) }} onSave={() => void saveNotebooks()} />
      )}
      {panel === 'menu' && doc && (
        <div className="nb-menu" role="menu" aria-label="Run and outputs">
          {MENU.map((m) => (
            <button key={m.id} type="button" role={m.id === 'numbers' ? 'menuitemcheckbox' : 'menuitem'} aria-checked={m.id === 'numbers' ? numbers : undefined}
              onClick={() => void menu(m.id)}>
              <span>{m.label}</span>{m.id === 'numbers' && numbers && Icons.check}
            </button>
          ))}
        </div>
      )}
      {card.save === 'changed' && (
        <div className="nb-conflict" role="alert">
          <span>This file changed on disk, and this notebook has changes that are not saved.</span>
          <button type="button" className="nb-btn" onClick={() => void resolveConflict(id, 'disk')}>Reload</button>
          <button type="button" className="nb-btn" onClick={() => void resolveConflict(id, 'mine')}>Keep mine</button>
        </div>
      )}
      {find && (
        <div className="nb-find-bar" role="search">
          <span className="nb-find-icon">{Icons.search}</span>
          <input ref={findInput} value={find.query} autoFocus placeholder="Find in notebook" aria-label="Find in notebook" spellCheck={false}
            onChange={(e) => setFind({ query: e.target.value, at: 0 })} onKeyDown={findKey} />
          <span className="nb-find-count" aria-live="polite">{find.query ? (matches.length ? (((find.at % matches.length) + matches.length) % matches.length) + 1 + ' of ' + matches.length : 'No results') : ''}</span>
          <button type="button" className="nb-find-btn" aria-label="Previous match" disabled={!matches.length} onClick={() => setFind((f) => f && { ...f, at: f.at - 1 })}>{Icons.chevronLeft}</button>
          <button type="button" className="nb-find-btn" aria-label="Next match" disabled={!matches.length} onClick={() => setFind((f) => f && { ...f, at: f.at + 1 })}>{Icons.chevronRight}</button>
          <button type="button" className="nb-find-btn" aria-label="Close find" onClick={() => { setFind(null); commandMode() }}>{Icons.close}</button>
        </div>
      )}
      <div className="nb-scroll">
        {error && <p className="nb-note" role="alert" data-error="">{error}</p>}
        {!doc && !error && <p className="nb-note">Opening…</p>}
        {doc?.cells.map((c) => (
          <Cell key={c.id} notebookId={id} cell={c} running={running.has(c.id)} queued={queued.has(c.id)} time={times.get(c.id)} live={live} changedFrom={changed.get(c.id)}
            want={want?.id === c.id ? want.at : null} active={c.id === current} selected={selected.size > 1 && selected.has(c.id)}
            editing={editing} numbers={numbers} find={findFor(c.id)} hideInput={hidden.input.has(c.id)} hideOutput={hidden.output.has(c.id)}
            drop={drop?.id === c.id ? drop.side : null} actions={stable} />
        ))}
        {doc && (
          <div className="nb-add">
            <button type="button" onClick={() => edit(addCell(id, addAfter))}>{Icons.plus}Code</button>
            <button type="button" onClick={() => edit(addCell(id, addAfter, 'markdown'))}>{Icons.plus}Text</button>
          </div>
        )}
      </div>
      {termOpen && doc && <TerminalPanel notebookId={id} zoom={z} onHide={() => setTermOpen(false)} />}
      {focused && <SelectionAsk card={root} elementId={el.id} />}
    </div>
  )
}

const ASK_BTN = 28

/** The Ask button by a selection in the card: right of the selection's end, on its last line; it opens the ask box about it. */
function SelectionAsk({ card, elementId }: { card: RefObject<HTMLDivElement | null>; elementId: string }) {
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const node = card.current, list = node?.querySelector('.nb-scroll')
    if (!node) return
    const place = () => {
      const b = btn.current
      if (!b) return
      const at = selectionEnd(node)
      if (!at) { delete b.dataset.visible; return }
      b.style.left = Math.min(window.innerWidth - ASK_BTN - 8, at.x + 8) + 'px'
      b.style.top = Math.max(8, at.y - ASK_BTN / 2) + 'px'
      b.dataset.visible = ''
    }
    // the ask box takes the typing: the button goes until the selection changes again
    const hide = () => { if (btn.current) delete btn.current.dataset.visible }
    document.addEventListener('selectionchange', place)
    window.addEventListener(NOTEBOOK_ASK_EVENT, hide)
    list?.addEventListener('scroll', place, { passive: true })
    place()
    return () => { document.removeEventListener('selectionchange', place); window.removeEventListener(NOTEBOOK_ASK_EVENT, hide); list?.removeEventListener('scroll', place) }
  }, [card])
  return createPortal(
    <button ref={btn} type="button" className="ask-btn nb-ask-btn" aria-label="Ask friday about the selection" title="Ask friday  ⌘E"
      onPointerDown={(e) => { e.preventDefault(); e.stopPropagation() }}
      onClick={() => { const scope = readNotebookAsk(); if (scope) askAbout(elementId, scope) }}>{Icons.sparkle}</button>,
    document.body)
}

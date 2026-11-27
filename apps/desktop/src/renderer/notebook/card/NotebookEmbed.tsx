// The live notebook card in the embed layer (spec §2): a header, then the cells stacked, each with its outputs. The card
// is laid out in board units and zoomed to the render zoom, so it looks the same as the canvas at every board zoom. While
// the board has it focused (editor.focusEmbed), it takes the pointer, the wheel and every key, so typing in a cell never
// reaches the canvas shortcuts; Esc leaves the cell, and a second Esc gives the board back. A press on its header, off the
// header's buttons, still moves the card.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { NOTEBOOK_ZOOM_LIVE, NOTEBOOK_ZOOM_STATIC } from '../../../shared/notebook'
import type { Editor } from '../../canvas/editor'
import { wheelInScroller } from '../../canvas/innerScroll'
import type { NotebookElement } from '../../canvas/types'
import { Icons } from '../../ui/icons'
import { Cell, type CellActions } from './Cell'
import { forgetEditor } from './Code'
import { EnvPanel, FilePanel, Header } from './Header'
import { TerminalPanel } from './Terminal'
import {
  addCell, complete, currentDoc, deleteCell, editCell, errorText, installPackages, interruptKernel, keepChange, renameNotebook, resolveConflict, restartKernel,
  revealNotebook, runAll, runCell, saveNotebooks, undoChange, useBoardKernel, useNotebook,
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

export function NotebookEmbed({ el, editor, rz, focused }: { el: NotebookElement; editor: Editor; rz: number; focused: boolean }) {
  const id = el.notebookId
  const card = useNotebook(id, { boardId: editor.boardId?.(), path: el.path })
  const { doc, error, running, queued, changed } = card
  const board = useBoardKernel(doc?.boardId ?? null)
  const [want, setWant] = useState<string | null>(null)
  const [envOpen, setEnvOpen] = useState(false)
  const [termOpen, setTermOpenState] = useState(() => terminals.has(id))
  const setTermOpen = (on: boolean) => {
    if (on) terminals.add(id)
    else terminals.delete(id)
    setTermOpenState(on)
    if (!on) root.current?.querySelector<HTMLElement>('.cm-content')?.focus()
  }
  const [fileOpen, setFileOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const titlePress = useRef(0)
  const root = useRef<HTMLDivElement>(null)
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
      setFileOpen(false)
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
  // the Notebook tool asks a new card to focus its first cell; the card may mount, or load its doc, after the ask
  const firstCell = doc?.cells[0]?.id ?? null
  useEffect(() => {
    if (!firstCell) return
    const take = () => { if (takeNotebookFocus(id)) setWant(firstCell) }
    take()
    window.addEventListener(NOTEBOOK_FOCUS_EVENT, take)
    return () => window.removeEventListener(NOTEBOOK_FOCUS_EVENT, take)
  }, [id, firstCell])

  const actions = useMemo<CellActions>(() => ({
    run(cellId, advance) {
      const d = currentDoc(id)
      const i = d?.cells.findIndex((c) => c.id === cellId) ?? -1
      if (!d || i < 0) return
      if (d.cells[i].cell_type === 'code') void runCell(id, cellId)
      if (advance) setWant(d.cells[i + 1]?.id ?? addCell(id, cellId))
    },
    leave: () => (document.activeElement as HTMLElement | null)?.blur(),
    edit: (cellId, source) => editCell(id, cellId, source),
    remove(cellId) {
      deleteCell(id, cellId)
      forgetEditor(id + '\u0000' + cellId)
    },
    focus: setWant,
    focused: (cellId) => setWant((w) => (w === cellId ? null : w)),
    complete: (code, cursor) => {
      const d = currentDoc(id)
      return d ? complete(d.boardId, code, cursor) : Promise.resolve(null)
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
  }), [id])

  // focused by the board: the cell under the double-click takes the keys, or the only cell of a new notebook
  useEffect(() => {
    const node = root.current, d = currentDoc(id)
    if (!focused || !live || !node || !d || node.contains(document.activeElement)) return
    let target: string | null = null
    if (performance.now() - press.t < 800) {
      const hit = document.elementsFromPoint(press.x, press.y).find((n) => node.contains(n) && n.closest('[data-cell]'))
      target = hit?.closest<HTMLElement>('[data-cell]')?.dataset.cell ?? null
    }
    // a double-click on the title of a card the board had not focused renames it
    if (performance.now() - press.t < 800 && document.elementsFromPoint(press.x, press.y).some((n) => node.contains(n) && n.closest('.nb-title'))) return setRenaming(true)
    if (!target && d.cells.length === 1 && !d.cells[0].source) target = d.cells[0].id
    if (!target && !d.cells.length) target = addCell(id, null)
    if (target) setWant(target)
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

  const onKey = (e: KeyboardEvent) => {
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
    const typing = !!(e.target as HTMLElement).closest('.cm-editor, input, textarea')
    // Ctrl+` shows and hides the terminal, as in VS Code
    if (e.ctrlKey && !e.metaKey && e.code === 'Backquote') { if (e.type === 'keydown') { e.preventDefault(); setTermOpen(!termOpen) } }
    else if (e.key === 'Escape' && (envOpen || fileOpen)) { if (e.type === 'keydown') { setEnvOpen(false); setFileOpen(false) } }
    else if (e.key === 'Escape' && !typing) return
    e.stopPropagation()
  }
  const restart = () => { if (doc) void restartKernel(doc.boardId) }

  const last = doc?.cells.at(-1)?.id ?? null
  return (
    <div ref={root} className="nb-card" data-notebook={id} data-focused={focused || undefined}
      style={{ width: el.width / k, height: el.height / k, zoom: z } as CSSProperties} onKeyDown={onKey} onKeyUp={onKey}
      onPointerDown={(e) => {
        const t = e.target as HTMLElement
        if (envOpen && !t.closest('.nb-env, .nb-tools')) setEnvOpen(false)
        if (fileOpen && !t.closest('.nb-env, .nb-tools')) setFileOpen(false)
        // a second press on the title within a double-click's time renames (the first one went to the board, as a drag)
        if (e.button === 0 && t.closest('.nb-title')) {
          const now = performance.now(), last = titlePress.current
          titlePress.current = now
          if (now - last < 500) {
            e.preventDefault()
            e.stopPropagation()
            titlePress.current = 0
            setFileOpen(false)
            return setRenaming(true)
          }
        }
        // a press on the header, off its buttons and the title field, is the board's, as on a web page's or an answer card's header: it moves the card
        if (focused && e.button === 0 && t.closest('.nb-head') && !t.closest('button, input, .nb-tools')) {
          e.preventDefault()
          e.stopPropagation()
          document.querySelector('.canvas-overlay')?.dispatchEvent(new PointerEvent('pointerdown', e.nativeEvent))
        }
      }}>
      <Header title={doc?.title || el.title || 'Notebook'} path={doc?.path} board={board} save={card}
        renaming={renaming && !!doc} onRename={rename}
        onRunAll={() => void runAll(id)} onInterrupt={() => { if (doc) void interruptKernel(doc.boardId) }} onRestart={restart}
        onEnv={() => { setFileOpen(false); setEnvOpen((o) => !o) }} onFile={() => { setEnvOpen(false); setFileOpen((o) => !o) }}
        terminal={termOpen} onTerminal={() => setTermOpen(!termOpen)} />
      {envOpen && doc && <EnvPanel boardId={doc.boardId} board={board} onRestart={restart} />}
      {fileOpen && doc && (
        <FilePanel path={doc.path} save={card} onReveal={() => void revealNotebook(id)}
          onRename={() => { setFileOpen(false); setRenaming(true) }} onSave={() => void saveNotebooks()} />
      )}
      {card.save === 'changed' && (
        <div className="nb-conflict" role="alert">
          <span>This file changed on disk, and this notebook has changes that are not saved.</span>
          <button type="button" className="nb-btn" onClick={() => void resolveConflict(id, 'disk')}>Reload</button>
          <button type="button" className="nb-btn" onClick={() => void resolveConflict(id, 'mine')}>Keep mine</button>
        </div>
      )}
      <div className="nb-scroll">
        {error && <p className="nb-note" role="alert" data-error="">{error}</p>}
        {!doc && !error && <p className="nb-note">Opening…</p>}
        {doc?.cells.map((c) => (
          <Cell key={c.id} notebookId={id} cell={c} running={running.has(c.id)} queued={queued.has(c.id)} live={live} wantFocus={want === c.id} changedFrom={changed.get(c.id)} actions={actions} />
        ))}
        {doc && (
          <div className="nb-add">
            <button type="button" onClick={() => setWant(addCell(id, last))}>{Icons.plus}Code</button>
            <button type="button" onClick={() => setWant(addCell(id, last, 'markdown'))}>{Icons.plus}Text</button>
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

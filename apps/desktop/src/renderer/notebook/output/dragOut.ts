// Dragging an output out of a notebook card (captain drive handoffs/notebook-spec.md §1.4): a press on a cell's outputs
// ([data-drag-output="<cellId>"]) that moves a few pixels lifts a copy that follows the pointer; let go on the board,
// outside the card, and the board gets a notebook-output element there, the size the output had on screen.
import type { Editor } from '../../canvas/editor'
import { hitTest } from '../../canvas/geometry'
import { DRAG_OUTPUT_ATTR } from './events'
import './output.css'

/** How far the pointer moves before a press on an output becomes a drag, in screen px. */
const SLOP = 4

/** Listen on the canvas host for drags out of notebook cards; returns the cleanup. */
export function attachDragOut(editor: Editor, host: HTMLElement): () => void {
  let stop: (() => void) | null = null
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || stop) return
    const src = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[' + DRAG_OUTPUT_ATTR + ']')
    const notebookId = src?.closest<HTMLElement>('[data-notebook]')?.dataset.notebook
    const embedId = src?.closest<HTMLElement>('[data-embed]')?.dataset.embed
    const cellId = src?.getAttribute(DRAG_OUTPUT_ATTR) || src?.closest<HTMLElement>('[data-cell]')?.dataset.cell
    if (!src || !notebookId || !embedId || !cellId) return
    const sx = e.clientX, sy = e.clientY
    const rect = src.getBoundingClientRect()
    let ghost: HTMLElement | null = null
    const move = (m: PointerEvent) => {
      if (!ghost) {
        if (Math.hypot(m.clientX - sx, m.clientY - sy) < SLOP) return
        ghost = document.createElement('div')
        ghost.className = 'notebook-drag-ghost'
        ghost.dataset.start = ''
        Object.assign(ghost.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' })
        const copy = src.cloneNode(true) as HTMLElement
        copy.removeAttribute(DRAG_OUTPUT_ATTR)
        ghost.append(copy)
        document.body.append(ghost)
        document.body.dataset.draggingOutput = ''
        window.getSelection()?.removeAllRanges()
        requestAnimationFrame(() => ghost?.removeAttribute('data-start'))
      }
      m.preventDefault()
      ghost.style.translate = (m.clientX - sx) + 'px ' + (m.clientY - sy) + 'px'
    }
    const up = (u: PointerEvent) => {
      const lifted = !!ghost
      end()
      if (!lifted || u.type !== 'pointerup') return
      const h = host.getBoundingClientRect()
      if (u.clientX < h.left || u.clientX > h.right || u.clientY < h.top || u.clientY > h.bottom) return
      const [px, py] = editor.screenToWorld(u.clientX - h.left, u.clientY - h.top)
      const source = editor.scene.get(embedId)
      if (source && hitTest(source, px, py, 0)) return
      const z = editor.viewport.zoom
      const at = editor.screenToWorld(rect.left + u.clientX - sx - h.left, rect.top + u.clientY - sy - h.top)
      editor.placeNotebookOutput(notebookId, cellId, at, { w: rect.width / z, h: rect.height / z })
    }
    const key = (k: KeyboardEvent) => { if (k.key === 'Escape' && ghost) { k.preventDefault(); end() } }
    const end = () => {
      ghost?.remove()
      ghost = null
      delete document.body.dataset.draggingOutput
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      window.removeEventListener('keydown', key, true)
      stop = null
    }
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    window.addEventListener('keydown', key, true)
    stop = end
  }
  host.addEventListener('pointerdown', down, true)
  return () => { host.removeEventListener('pointerdown', down, true); stop?.() }
}

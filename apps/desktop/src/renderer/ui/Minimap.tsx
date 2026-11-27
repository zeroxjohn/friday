import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Editor } from '../canvas/editor'
import { Minimap } from '../canvas/minimap'
import type { NewWork } from '../canvas/newWork'
import { Icons } from './icons'

/**
 * The minimap at the bottom right of the canvas. Open, it is a panel with a "−" at its top right (shown on hover) that
 * collapses it. Collapsed, it is a round map button in the same corner that opens it again. Both stay mounted, so one
 * can shrink into the other.
 */
export function MinimapPanel({ editor, open, onToggle, work, onMark }: { editor: Editor; open: boolean; onToggle: () => void; work: NewWork; onMark: (runId: string) => void }) {
  const onMarkRef = useRef(onMark)
  onMarkRef.current = onMark
  const ref = useRef<HTMLDivElement>(null)
  const map = useRef<Minimap | null>(null)
  const collapseRef = useRef<HTMLButtonElement>(null)
  const openRef = useRef<HTMLButtonElement>(null)
  const moveFocus = useRef(false)
  useLayoutEffect(() => {
    const m = new Minimap(editor, ref.current!, work, (runId) => onMarkRef.current(runId))
    map.current = m
    if (new URLSearchParams(location.search).has('e2e')) Object.assign(window, { __fridayMinimap: m, __fridayNewWork: work })
    return () => { m.destroy(); map.current = null }
  }, [editor, work])
  useEffect(() => {
    map.current?.setVisible(open)
    // a keyboard user who pressed one button lands on the other, not on a hidden one
    if (moveFocus.current) (open ? collapseRef : openRef).current?.focus()
    moveFocus.current = false
  }, [open])
  const toggle = (e: React.MouseEvent) => { moveFocus.current = e.detail === 0; onToggle() }
  return (
    <>
      <div ref={ref} className="minimap panel" data-open={open || undefined} aria-hidden={!open} inert={!open} role="group" aria-label="Minimap">
        <button ref={collapseRef} className="minimap-collapse" aria-label="Collapse minimap" title="Collapse minimap  ⇧M" onClick={toggle}>{Icons.minus}</button>
      </div>
      <button ref={openRef} className="chip-btn minimap-open" data-open={!open || undefined} aria-hidden={open} inert={open}
        aria-label="Show minimap" title="Show minimap  ⇧M" onClick={toggle}>{Icons.map}</button>
    </>
  )
}

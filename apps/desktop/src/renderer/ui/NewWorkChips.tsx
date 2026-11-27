import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '../canvas/editor'
import { viewBounds } from '../canvas/minimap'
import { markBounds, shareInside, type NewWork } from '../canvas/newWork'
import { Icons } from './icons'

/** The chips keep clear of the toolbar above and the zoom controls and minimap below, in CSS px. */
const INSET = { x: 16, top: 64, bottom: 64 }
const GAP = 6
/** The corner controls a chip must not cover; a chip that would is lifted above them. */
const AVOID = '.minimap[data-open], .minimap-open[data-open], .bottom-left'

/**
 * "New: <run title>" chips at the canvas edge, one per run whose new work is off screen, each placed where a line from
 * the centre of the canvas to the work leaves it, its arrow pointing that way. A press flies there; × dismisses the mark.
 * They are placed on every editor frame by writing transforms, so a pan does not re-render React.
 */
export function NewWorkChips({ editor, work, onFly }: { editor: Editor; work: NewWork; onFly: (runId: string) => void }) {
  const [marks, setMarks] = useState<{ runId: string; title: string }[]>([])
  const refs = useRef(new Map<string, HTMLDivElement>())
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => work.onChange(() => setMarks((prev) => {
    const next = work.marks.filter((m) => m.fadeAt === null).map((m) => ({ runId: m.runId, title: m.title }))
    return next.length === prev.length && next.every((m, i) => m.runId === prev[i].runId && m.title === prev[i].title) ? prev : next
  })), [work])
  useLayoutEffect(() => {
    const place = () => {
      const { w, h } = editor.viewSize()
      if (!w) return
      const v = viewBounds(editor.viewport, w, h), z = editor.viewport.zoom
      const origin = box.current!.getBoundingClientRect()
      let avoid: { x0: number; y0: number; x1: number; y1: number }[] | null = null
      const placed: { x0: number; y0: number; x1: number; y1: number }[] = []
      for (const m of work.marks) {
        const el = refs.current.get(m.runId)
        if (!el) continue
        const b = m.fadeAt === null ? markBounds(editor, m) : null
        const shown = !!b && shareInside(b, v) === 0
        el.toggleAttribute('data-shown', shown)
        if (!shown) continue
        // the work's centre on screen, and where the ray to it from the canvas centre crosses the inset box
        const tx = ((b!.minX + b!.maxX) / 2 - v.minX) * z, ty = ((b!.minY + b!.maxY) / 2 - v.minY) * z
        const cx = w / 2, cy = h / 2, dx = tx - cx, dy = ty - cy
        const cw = el.offsetWidth, ch = el.offsetHeight
        const hx = w / 2 - INSET.x - cw / 2, top = cy - INSET.top - ch / 2, bottom = h - INSET.bottom - ch / 2 - cy
        const t = Math.min(dx ? hx / Math.abs(dx) : Infinity, dy < 0 ? top / -dy : dy > 0 ? bottom / dy : Infinity)
        let x = cx + dx * t - cw / 2, y = cy + dy * t - ch / 2
        const along = Math.abs(dx) * (h / w) > Math.abs(dy) ? 'y' : 'x'
        for (let i = 0; i < 8 && placed.some((p) => x < p.x1 + GAP && x + cw + GAP > p.x0 && y < p.y1 + GAP && y + ch + GAP > p.y0); i++) {
          if (along === 'y') y += (dy < 0 ? 1 : -1) * (ch + GAP)
          else x += (dx < 0 ? 1 : -1) * (cw + GAP)
        }
        avoid ??= [...document.querySelectorAll(AVOID)].map((n) => { const r = n.getBoundingClientRect(); return { x0: r.left - origin.left, y0: r.top - origin.top, x1: r.right - origin.left, y1: r.bottom - origin.top } })
        for (const o of avoid) if (x < o.x1 + GAP && x + cw + GAP > o.x0 && y + ch + GAP > o.y0) y = Math.min(y, o.y0 - GAP - ch)
        placed.push({ x0: x, y0: y, x1: x + cw, y1: y + ch })
        el.style.transform = 'translate(' + Math.round(x) + 'px, ' + Math.round(y) + 'px)'
        el.style.setProperty('--nw-angle', Math.atan2(dx, -dy) + 'rad')
      }
    }
    place()
    const offFrame = editor.onFrame(place), offWork = work.onChange(place)
    return () => { offFrame(); offWork() }
  }, [editor, work, marks])
  return (
    <div ref={box} className="nw-chips">
      {marks.map((m) => (
        <div key={m.runId} className="nw-chip-pos" data-run={m.runId} ref={(el) => { if (el) refs.current.set(m.runId, el); else refs.current.delete(m.runId) }}>
          <div className="nw-chip">
            <button className="nw-chip-go" title={'New: ' + (m.title || 'Agent run')} onClick={() => onFly(m.runId)}>
              <span className="nw-chip-label">New: {m.title || 'Agent run'}</span>
              <span className="nw-chip-arrow" aria-hidden="true">{Icons.arrowUp}</span>
            </button>
            <button className="nw-chip-x" aria-label={'Dismiss new work: ' + (m.title || 'Agent run')} title="Dismiss" onClick={() => work.dismiss(m.runId)}>{Icons.close}</button>
          </div>
        </div>
      ))}
    </div>
  )
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '../canvas/editor'
import { unionBounds } from '../canvas/geometry'
import { Icons } from '../ui/icons'
import { useOnFrame } from './AskPopover'

/** How long a finished edit's caption stays before it fades out, unless the pointer is on it. */
const STAY = 3000
const GAP = 20

export interface EditDone { key: number; ids: string[]; text: string; cardId: string | null }

/**
 * The one-line caption under an agent's edit: "Editing the board" while its board tool runs (under the shapes it was
 * asked about), then "Added Dead-letter queue" under what changed, with Reply. It fades out after 3 s unless hovered;
 * Reply is a follow-up in the turn's card about the changed shapes.
 */
export function EditCaption({ editor, working, done, onReply, onGone }: {
  editor: Editor
  /** The shapes the editing turn was asked about, while it edits; null otherwise. */
  working: string[] | null
  done: EditDone | null
  onReply: (cardId: string | null, ids: string[]) => void
  onGone: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const ids = done?.ids ?? working ?? []
  const place = () => {
    const el = ref.current
    if (!el) return
    const b = unionBounds(ids.map((id) => editor.scene.get(id)).filter((e) => !!e))
    if (!b) { el.style.visibility = 'hidden'; return }
    const [x, y] = editor.worldToScreen((b.minX + b.maxX) / 2, b.maxY)
    el.style.visibility = ''
    el.style.transform = 'translate(' + (x - el.offsetWidth / 2).toFixed(2) + 'px,' + (y + GAP * editor.viewport.zoom).toFixed(2) + 'px)'
  }
  useOnFrame(editor, place)
  useLayoutEffect(place)

  // ---------- out after STAY, held while hovered ----------
  const [out, setOut] = useState(false)
  const timer = useRef(0)
  const gone = useRef(onGone)
  gone.current = onGone
  // out after STAY, then gone once the fade (--fd-duration-slow) is over
  const arm = () => { clearTimeout(timer.current); timer.current = window.setTimeout(() => { setOut(true); timer.current = window.setTimeout(() => gone.current(), 300) }, STAY) }
  useEffect(() => { setOut(false); if (done) arm(); return () => clearTimeout(timer.current) }, [done?.key])
  if (!done && !working) return null
  return (
    <div ref={ref} className="an-caption" role="status" data-out={out || undefined}
      onPointerEnter={() => { clearTimeout(timer.current); setOut(false) }} onPointerLeave={() => { if (done) arm() }}>
      <span className="an-cap-msg">
        <span data-on={!done || undefined} aria-hidden={!!done}><i className="an-spin" />Editing the board</span>
        <span data-on={done ? '' : undefined} aria-hidden={!done} className="an-ok">{Icons.check}{done?.text}</span>
      </span>
      {done && (
        <button type="button" className="an-cap-reply" onClick={() => onReply(done.cardId, done.ids)}>{Icons.reply}Reply</button>
      )}
    </div>
  )
}

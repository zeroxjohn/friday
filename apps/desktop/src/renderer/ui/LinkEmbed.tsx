// The Embed button next to a link (docs/embeds.md): a pasted address stays plain text, and when one link text is the
// selection this button turns it into a live YouTube video or web page in place (Editor.toggleEmbed). A web element's
// header has the reverse, Show as link. Placed on every canvas frame, never by React, so it follows a pan or a drag.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { Editor } from '../canvas/editor'
import { elementBounds } from '../canvas/geometry'
import { Icons } from './icons'
import '../styles/links.css'

export function LinkEmbed({ editor }: { editor: Editor }) {
  const ui = useSyncExternalStore(editor.subscribe, editor.getUI)
  const el = ui.selectionCount === 1 && ui.selectionTypes.length === 1 && ui.selectionTypes[0] === 'text' && !ui.editingText ? editor.selected()[0] : undefined
  const link = el && !el.locked ? editor.linkOf(el) : null
  const node = useRef<HTMLButtonElement>(null)
  const id = link ? el!.id : undefined
  const place = useCallback(() => {
    const n = node.current
    const cur = id ? editor.scene.get(id) : null
    if (!n || !cur) return
    const b = elementBounds(cur)
    // beside the link, or under it when that would leave the window
    const [x, y] = editor.worldToScreen(b.maxX, (b.minY + b.maxY) / 2)
    const [lx, by] = editor.worldToScreen(b.minX, b.maxY)
    const beside = x + 14 + n.offsetWidth < editor.viewSize().w - 12
    // the place is the translate property, not transform: :active's scale would scale a translate inside transform too,
    // and the pressed button would jump away from the pointer
    n.style.translate = beside ? `${Math.round(x + 14)}px calc(${Math.round(y)}px - 50%)` : `${Math.round(Math.max(12, lx))}px ${Math.round(by + 10)}px`
  }, [editor, id])
  useEffect(() => editor.onFrame(place), [editor, place])
  useEffect(() => place(), [place, ui.sceneVersion])
  if (!link) return null
  return (
    <button ref={node} className="link-embed" data-link-embed={id} onClick={() => editor.toggleEmbed(id!)}
      onPointerDown={(e) => e.stopPropagation()}>
      {Icons.embed}
      <span>{link.kind === 'youtube' ? 'Embed video' : 'Embed page'}</span>
    </button>
  )
}

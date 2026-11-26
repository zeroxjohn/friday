// The page strip of a focused file card (docs/files.md): when one card is the selection, its page images sit in a row
// under it, so a deck or a report can be skimmed without opening it. Placed on every canvas frame, never by React, so it
// follows a pan or a drag at once.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { Editor } from '../canvas/editor'
import { elementBounds } from '../canvas/geometry'
import type { FileElement } from '../canvas/types'
import { fileUrl } from '../canvas/images'
import { stripCaption } from '../canvas/fileCard'
import '../styles/files.css'

export function FileStrip({ editor }: { editor: Editor }) {
  const ui = useSyncExternalStore(editor.subscribe, editor.getUI)
  const one = ui.selectionCount === 1 && ui.selectionTypes[0] === 'file' ? (editor.selected()[0] as FileElement | undefined) : undefined
  const el = one?.rendered ? one : null
  const node = useRef<HTMLDivElement>(null)
  const id = el?.id
  const place = useCallback(() => {
    const n = node.current
    const cur = id ? editor.scene.get(id) : null
    if (!n || !cur) return
    const b = elementBounds(cur)
    const [x, y] = editor.worldToScreen(b.minX, b.maxY)
    n.style.transform = `translate(${Math.round(x)}px, ${Math.round(y + 10)}px)`
  }, [editor, id])
  useEffect(() => editor.onFrame(place), [editor, place])
  useEffect(() => place(), [place, ui.sceneVersion])
  if (!el) return null
  return (
    <div ref={node} className="file-strip" role="group" aria-label={`Pages of ${el.name}`} data-file-strip={el.id}>
      <div className="file-strip-pages">
        {Array.from({ length: el.rendered ?? 0 }, (_, i) => (
          <figure key={i} className="file-strip-page">
            <img src={fileUrl(el.fileId, `p${i + 1}`)} alt={`${el.kind === 'pptx' ? 'Slide' : 'Page'} ${i + 1}`} draggable={false} />
            <figcaption>{i + 1}</figcaption>
          </figure>
        ))}
      </div>
      <div className="file-strip-caption">{stripCaption(el)}</div>
    </div>
  )
}

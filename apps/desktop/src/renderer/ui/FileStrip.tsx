// The page strip of a focused file card (docs/files.md): when one card is the selection, its page images sit in a row
// under it, so a deck or a report can be skimmed without opening it. A click on a page shows it on the card; Read (or
// Enter) opens every page in the reader, loaded on first use. An Office document also gets Open original, and, while
// it has only Quick Look's page 1, Open preview (the Quick Look panel) and where to get LibreOffice. Placed on every
// canvas frame, never by React, so it follows a pan or a drag at once.
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import type { Editor } from '../canvas/editor'
import { elementBounds } from '../canvas/geometry'
import type { FileElement } from '../canvas/types'
import { fileUrl } from '../canvas/images'
import { cardPage, stripCaption } from '../canvas/fileCard'
import { converting, hasConverter } from '../canvas/filePreviews'
import { converts, DOC_SHAPE } from '../../shared/docs'
import '../styles/files.css'

const FileReader = lazy(() => import('./FileReader').then((m) => ({ default: m.FileReader })))

/** LibreOffice's own download page: friday links to it and installs nothing. */
export const LIBREOFFICE_URL = 'https://www.libreoffice.org/download/download-libreoffice/'

export function FileStrip({ editor }: { editor: Editor }) {
  const ui = useSyncExternalStore(editor.subscribe, editor.getUI)
  const one = ui.selectionCount === 1 && ui.selectionTypes[0] === 'file' ? (editor.selected()[0] as FileElement | undefined) : undefined
  const el = one && (one.rendered || converts(one.kind)) ? one : null
  const node = useRef<HTMLDivElement>(null)
  const [reading, setReading] = useState<string | null>(null)
  const id = el?.id
  const page = el ? cardPage(el) : 1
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
  useEffect(() => {
    editor.onReadFile = setReading
    return () => { editor.onReadFile = null }
  }, [editor])
  useEffect(() => {
    node.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [id, page])
  const readEl = reading ? editor.scene.get(reading) : undefined
  const reader = readEl?.type === 'file' && (
    <Suspense>
      <FileReader el={readEl} onClose={(p) => { editor.setFilePage(readEl.id, p); setReading(null) }} />
    </Suspense>
  )
  if (!el) return reader || null
  const unit = DOC_SHAPE[el.kind] === 'slides' ? 'Slide' : 'Page'
  const total = el.pages ?? el.rendered ?? 1
  const waiting = converting(el.fileId)
  const office = converts(el.kind)
  const quickLook = office && !waiting && el.via !== 'converted'
  const act = (run: (args: { id: string; name: string }) => Promise<{ error: string | null }>) => () => {
    void run({ id: el.fileId, name: el.name }).then((r) => r.error && editor.notify?.(r.error), () => editor.notify?.('friday could not open this file.'))
  }
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'PageDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'PageUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    e.stopPropagation()
    const next = Math.max(1, Math.min(el.rendered ?? 1, page + step))
    editor.setFilePage(el.id, next)
    node.current?.querySelector<HTMLElement>(`[data-page="${next}"]`)?.focus()
  }
  return (
    <>
      <div ref={node} className="file-strip" role="group" aria-label={`Pages of ${el.name}`} data-file-strip={el.id}>
        {(el.rendered ?? 0) > 0 && <div className="file-strip-pages" onKeyDown={onKey}>
          {Array.from({ length: el.rendered ?? 0 }, (_, i) => (
            <button key={i} type="button" className="file-strip-page" data-page={i + 1} aria-current={i + 1 === page ? 'page' : undefined}
              tabIndex={i + 1 === page ? 0 : -1} aria-label={`${unit} ${i + 1}`} onClick={() => editor.setFilePage(el.id, i + 1)}>
              <img src={fileUrl(el.fileId, `p${i + 1}`)} alt="" draggable={false} />
              <span className="file-strip-num">{i + 1}</span>
            </button>
          ))}
        </div>}
        <div className="file-strip-foot">
          {waiting ? <span className="file-strip-caption" data-file-page>Converting to PDF…</span> : <>
            <span className="file-strip-caption" data-file-page>{total > 1 ? `${unit} ${page} of ${total}` : stripCaption(el)}</span>
            {(el.rendered ?? 0) < total && !quickLook && <span className="file-strip-caption">{stripCaption(el)}</span>}
          </>}
          <span className="file-strip-actions">
            {total > 1 && (el.rendered ?? 0) > 0 && <button type="button" className="btn" data-quiet="" title="Read every page  ↩" onClick={() => setReading(el.id)}>Read</button>}
            {quickLook && editor.files && <button type="button" className="btn" data-quiet="" data-file-action="preview" onClick={act(editor.files.quickLook)}>Open preview</button>}
            {office && editor.files && <button type="button" className="btn" data-quiet="" data-file-action="original" title="Open in its own app" onClick={act(editor.files.open)}>Open original</button>}
          </span>
        </div>
        {quickLook && (
          <div className="file-strip-note" data-file-note>
            {hasConverter() ? 'LibreOffice could not convert this file. Quick Look shows page 1.' : <><a href={LIBREOFFICE_URL} target="_blank" rel="noreferrer">Install LibreOffice</a> for page previews</>}
          </div>
        )}
      </div>
      {reader}
    </>
  )
}

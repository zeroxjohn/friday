// The page strip of a focused file card (docs/files.md): when one card is the selection, its page images sit in a row
// under it, so a deck or a report can be skimmed without opening it. A click on a page shows it on the card; Read (or
// Enter) opens every page in the reader, loaded on first use. An Office document also gets Open original, and, while
// it has only Quick Look's page 1, Open preview (the Quick Look panel) and where to get LibreOffice. Placed on every
// canvas frame, never by React, so it follows a pan or a drag at once.
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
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

/** Thumbnail height in px, the gap between slots, and how many slots either side of the view hold an image. */
const THUMB_H = 88
const GAP = 8
const NEAR = 4

/**
 * Every page of a document as a slot, and an image only in the slots near the view: a 300-page PDF costs what 20 do. A
 * thumbnail past the pages made at import is rendered when first shown (friday-file://<id>/p<N>, FileStore.read). The
 * slots share one width, so a slot's place is known before any image has loaded and the card's page can be scrolled to.
 */
function Pages({ el, count, unit, page, onPick, onKey }: { el: FileElement; count: number; unit: string; page: number; onPick: (page: number) => void; onKey: (e: KeyboardEvent) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(DOC_SHAPE[el.kind] === 'slides' ? 16 / 9 : 8.5 / 11)
  const [win, setWin] = useState<[number, number]>([0, -1])
  const tw = Math.min(160, Math.max(40, Math.round(THUMB_H * ratio)))
  const slot = tw + 2 * 4 + GAP
  useEffect(() => {
    const img = new Image()
    img.src = fileUrl(el.fileId, 'p1')
    img.decode().then(() => setRatio(img.naturalWidth / img.naturalHeight), () => {})
  }, [el.fileId])
  const sync = useCallback(() => {
    const b = box.current
    if (!b) return
    const lo = Math.max(0, Math.floor(b.scrollLeft / slot) - NEAR), hi = Math.min(count - 1, Math.ceil((b.scrollLeft + b.clientWidth) / slot) + NEAR)
    setWin((w) => (w[0] === lo && w[1] === hi ? w : [lo, hi]))
  }, [count, slot])
  useLayoutEffect(() => {
    const b = box.current
    if (!b) return
    const x = (page - 1) * slot
    if (x < b.scrollLeft || x + slot - GAP > b.scrollLeft + b.clientWidth) b.scrollLeft = x - (b.clientWidth - slot + GAP) / 2
    sync()
  }, [page, slot, sync])
  return (
    <div ref={box} className="file-strip-pages" onKeyDown={onKey} onScroll={sync}>
      {Array.from({ length: count }, (_, i) => (
        <button key={i} type="button" className="file-strip-page" data-page={i + 1} aria-current={i + 1 === page ? 'page' : undefined}
          tabIndex={i + 1 === page ? 0 : -1} aria-label={`${unit} ${i + 1}`} style={{ width: tw + 8 }} onClick={() => onPick(i + 1)}>
          <span className="file-strip-thumb" style={{ width: tw }}>
            {i >= win[0] && i <= win[1] && <img src={fileUrl(el.fileId, `p${i + 1}`)} alt="" draggable={false} decoding="async" />}
          </span>
          <span className="file-strip-num">{i + 1}</span>
        </button>
      ))}
    </div>
  )
}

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
  const readEl = reading ? editor.scene.get(reading) : undefined
  const reader = readEl?.type === 'file' && (
    <Suspense>
      <FileReader el={readEl} onClose={(p) => { editor.setFilePage(readEl.id, p); setReading(null) }} />
    </Suspense>
  )
  if (!el) return reader || null
  const unit = DOC_SHAPE[el.kind] === 'slides' ? 'Slide' : 'Page'
  const total = el.pages ?? el.rendered ?? 1
  const count = el.kind === 'pdf' || el.via === 'converted' ? total : (el.rendered ?? 0)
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
    const next = Math.max(1, Math.min(count, page + step))
    editor.setFilePage(el.id, next)
    node.current?.querySelector<HTMLElement>(`[data-page="${next}"]`)?.focus()
  }
  return (
    <>
      <div ref={node} className="file-strip" role="group" aria-label={`Pages of ${el.name}`} data-file-strip={el.id}>
        {(el.rendered ?? 0) > 0 && <Pages key={el.fileId} el={el} count={count} unit={unit} page={page} onPick={(n) => editor.setFilePage(el.id, n)} onKey={onKey} />}
        <div className="file-strip-foot">
          {waiting ? <span className="file-strip-caption" data-file-page>Converting to PDF…</span> : <>
            <span className="file-strip-caption" data-file-page>{total > 1 ? `${unit} ${page} of ${total}` : stripCaption(el)}</span>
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

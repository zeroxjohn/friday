// The reader (docs/files.md): every page of a document in one column over the window, opened from a card's page strip or
// with Enter. Only the pages near the one in view hold an image, so a 300-page PDF costs what 7 pages cost. Pages past
// the ones made at import are rendered when first shown (friday-file://<id>/p<N>, FileStore.read). Esc closes it, and the
// card then shows the page the reader was on. Loaded on first use, outside the cold entry.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { FileElement } from '../canvas/types'
import { fileUrl } from '../canvas/images'
import { cardPage } from '../canvas/fileCard'
import { DOC_SHAPE } from '../../shared/docs'
import { Icons } from './icons'
import '../styles/reader.css'

/** Pages either side of the one in view that hold an image. */
const NEAR = 3
const GAP = 16

export function FileReader({ el, onClose }: { el: FileElement; onClose: (page: number) => void }) {
  const total = Math.max(1, el.pages ?? el.rendered ?? 1)
  const unit = DOC_SHAPE[el.kind] === 'slides' ? 'Slide' : 'Page'
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState<number | null>(null)
  const [page, setPage] = useState(() => cardPage(el))
  const pageRef = useRef(page)
  pageRef.current = page

  useEffect(() => {
    const img = new Image()
    img.src = fileUrl(el.fileId, 'p1')
    img.decode().then(() => setRatio(img.naturalWidth / img.naturalHeight), () => setRatio(8.5 / 11))
  }, [el.fileId])

  const slot = () => {
    const first = scroller.current?.querySelector<HTMLElement>('.file-reader-page')
    return first ? first.offsetHeight + GAP : 1
  }
  const go = useCallback((n: number, smooth = true) => {
    const s = scroller.current
    if (!s) return
    const p = Math.max(1, Math.min(total, n))
    s.scrollTo({ top: (p - 1) * slot(), behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' })
  }, [total])

  useLayoutEffect(() => {
    if (ratio === null) return
    go(pageRef.current, false)
    root.current?.focus()
  }, [ratio, go])

  const onScroll = () => {
    const s = scroller.current
    if (!s) return
    const p = Math.max(1, Math.min(total, Math.floor((s.scrollTop + s.clientHeight / 3) / slot()) + 1))
    if (p !== pageRef.current) setPage(p)
  }

  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); return onClose(page) }
    const to = e.key === 'ArrowRight' || e.key === 'PageDown' ? page + 1
      : e.key === 'ArrowLeft' || e.key === 'PageUp' ? page - 1 : e.key === 'Home' ? 1 : e.key === 'End' ? total : 0
    if (!to) return
    e.preventDefault()
    go(to)
  }

  return (
    <div ref={root} className="file-reader" role="dialog" aria-modal="true" aria-label={el.name} tabIndex={-1} onKeyDown={onKey} data-file-reader={el.id}>
      <header className="file-reader-bar">
        <span className="file-reader-name" title={el.name}>{el.name}</span>
        <span className="file-reader-count" aria-live="polite" data-reader-page={page}>{unit} {page} of {total}</span>
        <button type="button" className="chip-btn" aria-label="Close reader" title="Close  esc" onClick={() => onClose(page)}>{Icons.close}</button>
      </header>
      <div ref={scroller} className="file-reader-scroll" onScroll={onScroll}>
        <div className="file-reader-col" style={{ gap: GAP }}>
          {ratio !== null && Array.from({ length: total }, (_, i) => (
            <div key={i} className="file-reader-page" data-page={i + 1} style={{ aspectRatio: String(ratio) }} aria-label={`${unit} ${i + 1}`}>
              {Math.abs(i + 1 - page) <= NEAR && <img src={fileUrl(el.fileId, `p${i + 1}`)} alt="" draggable={false} decoding="async" />}
              <span className="file-reader-num">{i + 1}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

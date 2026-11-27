// A cell's outputs: text and streams, tracebacks with their ANSI colours as token colours, images, sanitized HTML (tables
// on tokens) and LaTeX through KaTeX. A ModuleNotFoundError offers to install the missing package and run the cell again.
// Each cell's outputs carry the drag handle the drag-out feature (renderer/notebook/output) looks for; this file only places it.
import { lazy, memo, Suspense, useLayoutEffect, useRef, useState } from 'react'
import type { NbOutput } from '../../../shared/notebook'
import { ansiClass, outputView, type AnsiSpan } from './outputView'

// KaTeX loads with the first LaTeX output
const Tex = lazy(() => import('../../math/tex').then((m) => ({ default: m.Tex })))

/** A box this many lines tall scrolls; Expand shows it whole (Notebook 7's "Enable scrolling for outputs", per output). */
const SCROLL_LINES = 18

/**
 * stdout or stderr as a terminal shows it: progress bars overwrite their line, colours are token colours. A long stream
 * scrolls in a box that follows new lines while it is scrolled to the end, and Expand and Collapse switch the box off and
 * on. Past STREAM_LINES, only the tail is drawn until Show all.
 */
function Stream({ output, spans, lines, hidden, stderr }: { output: NbOutput; spans: AnsiSpan[]; lines: number; hidden: number; stderr: boolean }) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const box = useRef<HTMLPreElement>(null)
  const pinned = useRef(true)
  const view = all && hidden ? outputView(output, true) : null
  const shown = view?.kind === 'stream' ? view.spans : spans
  useLayoutEffect(() => {
    const el = box.current
    if (el && pinned.current && !open) el.scrollTop = el.scrollHeight
  })
  const long = lines > SCROLL_LINES
  return (
    <div className="nb-stream" data-stderr={stderr || undefined}>
      {hidden > 0 && !all && (
        <button type="button" className="nb-out-more" onClick={() => setAll(true)}>{hidden.toLocaleString()} earlier lines · Show all</button>
      )}
      <pre ref={box} className="nb-out-text" data-stderr={stderr || undefined} data-open={open || undefined}
        onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4 }}>
        {shown.map((s, j) => { const c = ansiClass(s); return c ? <span key={j} className={c}>{s.text}</span> : s.text })}
      </pre>
      {long && (
        <button type="button" className="nb-out-more" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? 'Collapse' : 'Expand ' + lines.toLocaleString() + ' lines'}
        </button>
      )}
    </div>
  )
}

export const Outputs = memo(function Outputs({ cellId, outputs, install, onInstall }: {
  cellId: string
  outputs: readonly NbOutput[]
  install: { pkg: string; busy: boolean; error: string | null } | null
  onInstall: (pkg: string) => void
}) {
  if (!outputs.length) return null
  return (
    <div className="nb-outputs">
      <i className="nb-out-grip" data-drag-output={cellId} />
      {outputs.map((o, i) => {
        const v = outputView(o)
        switch (v.kind) {
          case 'text': return <pre key={i} className="nb-out-text" data-stderr={v.stderr || undefined}>{v.text}</pre>
          case 'stream': return <Stream key={i} output={o} spans={v.spans} lines={v.lines} hidden={v.hidden} stderr={v.stderr} />
          case 'image': return <img key={i} className="nb-out-img" src={v.src} alt="Cell output" draggable={false} />
          case 'html': return <div key={i} className="nb-out-html" dangerouslySetInnerHTML={{ __html: v.html }} />
          case 'latex': return <div key={i} className="nb-out-latex"><Suspense fallback={<pre className="nb-out-text">{v.tex}</pre>}><Tex tex={v.tex} display /></Suspense></div>
          case 'empty': return null
          case 'error': {
            const mine = install?.pkg === v.install ? install : null
            return (
              <div key={i} className="nb-out-error">
                <pre className="nb-out-text">{v.traceback.map((s, j) => <span key={j} className={ansiClass(s) || undefined}>{s.text}</span>)}</pre>
                {v.install && (
                  <div className="nb-install">
                    <button type="button" className="nb-install-btn" disabled={mine?.busy} onClick={() => onInstall(v.install!)}>
                      {mine?.busy ? 'Installing ' + v.install + '…' : 'Install ' + v.install}
                    </button>
                    {mine?.error && <span className="nb-install-error" role="alert">{mine.error}</span>}
                  </div>
                )}
              </div>
            )
          }
        }
      })}
    </div>
  )
})

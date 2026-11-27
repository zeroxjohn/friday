// A cell's outputs: text and streams, tracebacks with their ANSI colours as token colours, images, sanitized HTML (tables
// on tokens) and LaTeX through KaTeX. A ModuleNotFoundError offers to install the missing package and run the cell again.
// Each cell's outputs carry the drag handle the drag-out feature (renderer/notebook/output) looks for; this file only places it.
import { lazy, memo, Suspense } from 'react'
import type { NbOutput } from '../../../shared/notebook'
import { ansiClass, outputView } from './outputView'

// KaTeX loads with the first LaTeX output
const Tex = lazy(() => import('../../math/tex').then((m) => ({ default: m.Tex })))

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

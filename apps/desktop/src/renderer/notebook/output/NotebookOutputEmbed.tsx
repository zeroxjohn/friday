// A notebook cell's outputs dragged onto the board, drawn live: it follows the cell through main's events, so it changes
// on every run. The renderer here is the minimal v1 one (text, PNG and JPEG, sanitized HTML); the card's richer renderer
// can replace it, which is why it lives in this one file.
import { useEffect, useSyncExternalStore, type CSSProperties } from 'react'
import type { Editor } from '../../canvas/editor'
import type { NotebookOutputElement } from '../../canvas/types'
import type { NbOutput } from '../../../shared/notebook'
import { notebookDoc, onNotebooks } from './docs'
import { termText } from '../../../shared/streamText'
import { outputImage, outputText, stripAnsi } from './staticCard'
import './output.css'

export function NotebookOutputEmbed({ el, rz }: { el: NotebookOutputElement; editor: Editor; rz: number }) {
  const cell = useSyncExternalStore(onNotebooks, () => notebookDoc(el.notebookId)?.cells.find((c) => c.id === el.cellId) ?? null)
  useEffect(() => { notebookDoc(el.notebookId) }, [el.notebookId])
  const outputs = cell?.outputs ?? []
  return (
    <div className="notebook-output" data-cell={el.cellId} style={{ '--gz': rz } as CSSProperties}>
      {outputs.length ? outputs.map((o, i) => <Output key={i} o={o} />) : <div className="nbo-empty">{cell ? 'No output yet' : 'Loading…'}</div>}
    </div>
  )
}

function Output({ o }: { o: NbOutput }) {
  if (o.output_type === 'stream') return <pre className="nbo-text" data-stderr={o.name === 'stderr' ? '' : undefined}>{stripAnsi(termText(o.text))}</pre>
  if (o.output_type === 'error') return <pre className="nbo-text nbo-error">{[outputText(o), ...o.traceback.slice(0, -1).map(stripAnsi)].join('\n')}</pre>
  const img = outputImage(o)
  if (img) return <img className="nbo-image" src={img} alt="" draggable={false} />
  const html = o.data['text/html']
  if (html) return <div className="nbo-html" dangerouslySetInnerHTML={{ __html: sanitizeHtml(Array.isArray(html) ? html.join('') : String(html)) }} />
  return <pre className="nbo-text">{outputText(o)}</pre>
}

const DROP = new Set(['script', 'style', 'iframe', 'frame', 'object', 'embed', 'link', 'meta', 'base', 'form', 'input', 'button', 'textarea', 'select', 'svg', 'math', 'template', 'noscript'])
const KEEP = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col', 'div', 'span', 'p', 'br', 'b', 'i', 'em', 'strong', 'code', 'pre', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'sub', 'sup', 'hr', 'img', 'small', 'blockquote'])
const ATTRS = new Set(['colspan', 'rowspan', 'align', 'title', 'alt', 'width', 'height'])

/** HTML output with no scripts, handlers, links, frames or styles: an allowlist of tags and attributes, other tags unwrapped. */
export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html')
  const walk = (node: Element) => {
    for (const child of [...node.children]) {
      const tag = child.tagName.toLowerCase()
      if (DROP.has(tag)) { child.remove(); continue }
      walk(child)
      if (!KEEP.has(tag)) { child.replaceWith(...child.childNodes); continue }
      for (const a of [...child.attributes]) {
        const ok = ATTRS.has(a.name) || (tag === 'img' && a.name === 'src' && /^data:image\/(png|jpeg|gif|webp);/i.test(a.value))
        if (!ok) child.removeAttribute(a.name)
      }
    }
  }
  walk(doc.body)
  return doc.body.innerHTML
}

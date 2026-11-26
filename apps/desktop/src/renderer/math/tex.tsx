// Maths in friday's text, drawn with KaTeX (MIT). trust stays off, so \href, \url, \htmlClass and the like are refused and
// the HTML KaTeX returns holds no link or script; a TeX error shows the source in the danger colour instead of throwing.
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { splitMath } from './split'

const cache = new Map<string, string>()

/** KaTeX's HTML for tex, inline or as a display block. */
export function texHtml(tex: string, display = false): string {
  const key = (display ? 'D' : 'I') + tex
  let html = cache.get(key)
  if (html === undefined) {
    html = katex.renderToString(tex, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', output: 'html', maxSize: 20, maxExpand: 200, errorColor: 'var(--fd-danger)' })
    if (cache.size > 2000) cache.clear()
    cache.set(key, html)
  }
  return html
}

export function Tex({ tex, display = false, className }: { tex: string; display?: boolean; className?: string }) {
  return <span className={'tex' + (className ? ' ' + className : '')} dangerouslySetInnerHTML={{ __html: texHtml(tex, display) }} />
}

/** Text with its $…$ and $$…$$ drawn as maths. */
export function MathText({ text }: { text: string }) {
  return <>{splitMath(text).map((p, i) => (p.kind === 'text' ? p.text : <Tex key={i} tex={p.tex} display={p.display} />))}</>
}

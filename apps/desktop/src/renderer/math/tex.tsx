// Maths in friday's text, drawn with KaTeX (MIT). trust stays off, so \\href, \\url, \\htmlClass and the like are refused and
// the HTML KaTeX returns holds no link or script; a TeX error shows the source in the danger colour instead of throwing.
import katex from 'katex'
import 'katex/dist/katex.min.css'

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

export type MathPart = { kind: 'text'; text: string } | { kind: 'math'; tex: string; display: boolean }

/**
 * Split text into plain runs and maths: $$…$$ is display maths, $…$ inline. A $ needs a closing $ on the same paragraph,
 * and \\$ is a plain dollar sign, so "it costs $5 and $10" stays text (a $ followed by a space or a digit before a
 * space never opens maths, as in pandoc).
 */
export function splitMath(text: string): MathPart[] {
  const out: MathPart[] = []
  let buf = ''
  let i = 0
  const flush = () => { if (buf) out.push({ kind: 'text', text: buf.replace(/\\\$/g, '$') }); buf = '' }
  while (i < text.length) {
    if (text[i] === '\\' && text[i + 1] === '$') { buf += '\\$'; i += 2; continue }
    if (text.startsWith('$$', i)) {
      const end = text.indexOf('$$', i + 2)
      if (end > i + 2) { flush(); out.push({ kind: 'math', tex: text.slice(i + 2, end).trim(), display: true }); i = end + 2; continue }
    } else if (text[i] === '$' && text[i + 1] && !/\s/.test(text[i + 1])) {
      let end = i + 1
      while (end < text.length && !(text[end] === '$' && text[end - 1] !== '\\') && text[end] !== '\n') end++
      const body = text.slice(i + 1, end)
      if (text[end] === '$' && !/\s$/.test(body) && !/^\d[\d.,]*$/.test(body) && !/\d/.test(text[end + 1] ?? '')) {
        flush(); out.push({ kind: 'math', tex: body, display: false }); i = end + 1; continue
      }
    }
    buf += text[i]
    i++
  }
  flush()
  return out
}

/** Text with its $…$ and $$…$$ drawn as maths. */
export function MathText({ text }: { text: string }) {
  return <>{splitMath(text).map((p, i) => (p.kind === 'text' ? p.text : <Tex key={i} tex={p.tex} display={p.display} />))}</>
}

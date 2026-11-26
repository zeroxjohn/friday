import { compiler, RuleType } from 'markdown-to-jsx'
import { isValidElement, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ThemedToken } from 'shiki/core'
import { closeOpenMarks } from './answers'
import { grammarOf, highlight } from './highlight'
import { splitMath } from '../math/split'

// KaTeX loads with the first answer that has maths in it
const Tex = lazy(() => import('../math/tex').then((m) => ({ default: m.Tex })))

/**
 * An answer's markdown: bold, italics, inline code, code blocks (monospace, highlighted), lists, links, quotes, tables
 * and headings scaled down to the card's text. markdown-to-jsx builds React elements, never HTML strings, and raw HTML
 * in the answer shows as text (disableParsingRawHTML); its sanitizer drops javascript: and similar links. Links open in
 * the browser (window.ts sends http(s) out and denies the rest); images show as their words, so an answer loads nothing.
 * Maths, $…$ inline and $$…$$ display, is drawn with KaTeX; a $ in code stays a $.
 */
export function Markdown({ text }: { text: string }) {
  return useMemo(() => {
    const src = closeOpenMarks(text)
    const { marked, math } = protectMath(src)
    if (!math.length) return compiler(src, OPTIONS)
    return compiler(marked, {
      ...OPTIONS,
      renderRule: (next, node) => (node.type === RuleType.text && node.text.includes(OPEN) ? withMath(node.text, math) : next()),
    })
  }, [text])
}

const OPEN = '\uE000', CLOSE = '\uE001'

/**
 * The text with each maths span outside code replaced by a placeholder markdown leaves alone (U+E000 n U+E001), and the
 * spans. markdown would read the _ and * in TeX as emphasis; the placeholders go back in as KaTeX after it has parsed.
 */
export function protectMath(src: string): { marked: string; math: { tex: string; display: boolean }[] } {
  if (!src.includes('$')) return { marked: src, math: [] }
  const math: { tex: string; display: boolean }[] = []
  const marked = src.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => {
    if (i % 2 === 1) return part
    return splitMath(part).map((p) => {
      if (p.kind === 'text') return p.text
      math.push({ tex: p.tex, display: p.display })
      return OPEN + (math.length - 1) + CLOSE
    }).join('')
  }).join('')
  return { marked, math }
}

function withMath(text: string, math: { tex: string; display: boolean }[]): ReactNode {
  return text.split(new RegExp(OPEN + '(\\d+)' + CLOSE)).map((part, i) => {
    if (i % 2 === 0) return part
    const m = math[Number(part)]
    return m && <Suspense key={i} fallback={<code>{m.tex}</code>}><Tex tex={m.tex} display={m.display} /></Suspense>
  })
}

const Link = ({ href, title, children }: { href?: string; title?: string; children?: ReactNode }) =>
  href ? <a href={href} title={title ?? href} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span>

const Image = ({ alt }: { alt?: string }) => (alt ? <span className="an-md-img">{alt}</span> : null)

/** A code block: the code as plain text, then its colours once shiki has them (a streaming block keeps the colours it had). */
function Pre({ children }: { children?: ReactNode }) {
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : { children }
  const text = String(code.children ?? '').replace(/\n$/, '')
  const lang = /(?:^|\s)lang(?:uage)?-(\S+)/.exec(code.className ?? '')?.[1] ?? ''
  const [lit, setLit] = useState<{ text: string; lines: ThemedToken[][] } | null>(null)
  useEffect(() => {
    if (!grammarOf(lang)) return
    let dead = false
    void highlight(text, lang).then((lines) => { if (!dead && lines) setLit({ text, lines }) }, () => {})
    return () => { dead = true }
  }, [text, lang])
  const done = lit && text.startsWith(lit.text) ? lit : null
  return (
    <pre className="an-code" data-lang={lang || undefined}>
      <code>
        {done
          ? <>{done.lines.map((line, i) => (
              <span key={i}>{i > 0 && '\n'}{line.map((t, j) => <span key={j} style={{ color: t.color }}>{t.content}</span>)}</span>
            ))}{text.slice(done.text.length)}</>
          : text}
      </code>
    </pre>
  )
}

const OPTIONS = {
  forceBlock: true,
  wrapper: null,
  disableParsingRawHTML: true,
  overrides: { a: { component: Link }, img: { component: Image }, pre: { component: Pre } },
}

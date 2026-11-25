import { compiler } from 'markdown-to-jsx'
import { isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ThemedToken } from 'shiki/core'
import { closeOpenMarks } from './answers'
import { grammarOf, highlight } from './highlight'

/**
 * An answer's markdown: bold, italics, inline code, code blocks (monospace, highlighted), lists, links, quotes, tables
 * and headings scaled down to the card's text. markdown-to-jsx builds React elements, never HTML strings, and raw HTML
 * in the answer shows as text (disableParsingRawHTML); its sanitizer drops javascript: and similar links. Links open in
 * the browser (window.ts sends http(s) out and denies the rest); images show as their words, so an answer loads nothing.
 */
export function Markdown({ text }: { text: string }) {
  return useMemo(() => compiler(closeOpenMarks(text), OPTIONS), [text])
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

// Where the maths is in a text: $…$ inline and $$…$$ display, the way pandoc and most chat apps read them. This file has
// no KaTeX in it, so the page can ask "is there maths here?" before it loads KaTeX (math/tex.tsx).
export type MathPart = { kind: 'text'; text: string } | { kind: 'math'; tex: string; display: boolean }

/**
 * Split text into plain runs and maths: $$…$$ is display maths, $…$ inline. A $ needs a closing $ on the same paragraph,
 * and \$ is a plain dollar sign, so "it costs $5 and $10" stays text (a $ followed by a space or a digit before a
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

/** Whether text has maths in it, with a cheap test first. */
export const hasMath = (text: string) => text.includes('$') && splitMath(text).some((p) => p.kind === 'math')

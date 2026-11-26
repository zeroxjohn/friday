import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { createElement } from 'react'
import { hasMath, splitMath } from '../src/renderer/math/split'
import { Markdown, protectMath } from '../src/renderer/agent/Markdown'

describe('maths in text', () => {
  it('finds inline and display maths', () => {
    expect(splitMath('slope $e^x$ at $$x = 1$$.')).toEqual([
      { kind: 'text', text: 'slope ' }, { kind: 'math', tex: 'e^x', display: false }, { kind: 'text', text: ' at ' },
      { kind: 'math', tex: 'x = 1', display: true }, { kind: 'text', text: '.' },
    ])
  })

  it('leaves prices, a lone $ and an escaped $ as text', () => {
    for (const t of ['it costs $5 and $10', 'a $ sign', 'pay $ 3 or $4', 'a \\$x$ literal', 'two lines $a\nb$']) expect(hasMath(t), t).toBe(false)
    expect(splitMath('a \\$5')).toEqual([{ kind: 'text', text: 'a $5' }])
  })

  it('keeps a $ in code as code, and TeX underscores away from markdown', () => {
    const { marked, math } = protectMath('Use `$PATH` and $x_1 * y_2$ here:\n\n```sh\necho $HOME\n```')
    expect(math).toEqual([{ tex: 'x_1 * y_2', display: false }])
    expect(marked).toContain('`$PATH`')
    expect(marked).toContain('echo $HOME')
    expect(marked).not.toContain('x_1')
  })

  it('renders an answer with maths, its TeX intact (KaTeX loads lazily, so the server shows the source)', () => {
    const html = renderToString(createElement(Markdown, { text: 'The **gradient** is $\\nabla_w L = x_1 * y_2$.' }))
    expect(html).toContain('<strong>gradient</strong>')
    expect(html).toContain('\\nabla_w L = x_1 * y_2')
    expect(html).not.toContain('<em>')
  })
})

// A board text with maths in it ($…$, $$…$$), drawn with KaTeX at the place, font, size, colour and line breaks the
// canvas would draw it with (render.ts drawElement), so it reads as the same text. An agent writes these: "the slope is
// $f'(x) = e^x$". The canvas leaves the text out while this layer is loaded; the text editor edits the source as usual.
import { memo } from 'react'
import { boundLines } from '../canvas/boundText'
import { fontString } from '../canvas/shapes'
import type { TextElement } from '../canvas/types'
import { MathText } from '../math/tex'

export const TextMathView = memo(function TextMathView({ el, rz }: { el: TextElement; rz: number }) {
  const lines = el.containerId ? boundLines(el) : el.text.split('\n')
  const lh = el.fontSize * el.lineHeight * rz
  return (
    <div className="text-math" style={{ font: fontString({ fontSize: el.fontSize * rz, fontFamily: el.fontFamily }), color: el.strokeColor, textAlign: el.textAlign }}>
      {lines.map((line, i) => <div key={i} className="text-math-line" style={{ height: lh, justifyContent: el.textAlign === 'center' ? 'center' : el.textAlign === 'right' ? 'flex-end' : 'flex-start' }}><span><MathText text={line} /></span></div>)}
    </div>
  )
})

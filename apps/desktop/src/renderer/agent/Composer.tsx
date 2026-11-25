import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Editor } from '../canvas/editor'
import type { Element } from '../canvas/types'
import { Icons } from '../ui/icons'
import { chipLabel, foldChips } from './ask'

export interface Chip { id: string; type: string; label: string }

const TYPE_ICONS: Record<string, ReactNode> = {
  rectangle: Icons.rectangle, diamond: Icons.diamond, ellipse: Icons.ellipse, arrow: Icons.arrow, line: Icons.line, freedraw: Icons.freedraw, text: Icons.text,
}

/** The chips for element ids on the canvas now. A shape's chip reads its label; ids no longer on the board drop out. */
export function chipsFor(editor: Editor, ids: string[]): Chip[] {
  const out: Chip[] = []
  for (const id of ids) {
    const el = editor.scene.get(id) as Element | undefined
    if (!el) continue
    out.push({ id, type: el.type, label: chipLabel(el, editor.labelOf(id)?.text) })
  }
  return out
}

/** Selected shapes as chips: type icon and words, truncated; past max, "+N". onRemove adds an × to each. */
export function Chips({ chips, max = 4, onRemove }: { chips: Chip[]; max?: number; onRemove?: (id: string) => void }) {
  const { shown, more } = foldChips(chips, max)
  return (
    <ul className="ap-chips" aria-label="Context">
      {shown.map((c) => (
        <li key={c.id} className="ap-chip" title={c.label}>
          <span className="ap-chip-icon">{TYPE_ICONS[c.type] ?? Icons.rectangle}</span>
          <span className="ap-chip-text">{c.label}</span>
          {onRemove && (
            <button type="button" className="ap-chip-x" aria-label={'Remove ' + c.label + ' from the context'} onClick={() => onRemove(c.id)}>{Icons.close}</button>
          )}
        </li>
      ))}
      {more > 0 && <li className="ap-chip ap-chip-more" title={chips.slice(shown.length).map((c) => c.label).join(', ')}>+{more}</li>}
    </ul>
  )
}

export const PLACEHOLDER = 'Ask about the board, or describe what to add, change or draw'

/**
 * The input both surfaces share: the context (chips, or "the whole board"), one textarea and a send button.
 * Enter sends, Shift+Enter is a new line, Escape calls onEscape.
 */
export function Composer({ chips, onRemove, onSend, onEscape, autoFocus, maxChips, className }: {
  chips: Chip[]
  onRemove?: (id: string) => void
  onSend: (text: string) => Promise<boolean> | boolean
  onEscape?: () => void
  autoFocus?: boolean
  maxChips?: number
  className?: string
}) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const sending = useRef(false)
  useLayoutEffect(() => { if (autoFocus) ref.current?.focus() }, [autoFocus])
  // grows with its text up to the CSS max-height, then scrolls
  useLayoutEffect(() => {
    const t = ref.current
    if (!t) return
    t.style.height = '0px'
    t.style.height = t.scrollHeight + 'px'
  }, [text])
  const send = async () => {
    if (!text.trim() || sending.current) return
    sending.current = true
    try {
      if (await onSend(text.trim())) setText('')
    } finally {
      sending.current = false
    }
  }
  return (
    <div className={'ap-composer' + (className ? ' ' + className : '')}>
      <div className="ap-context">
        {chips.length ? <Chips chips={chips} max={maxChips} onRemove={onRemove} />
          : <span className="ap-whole"><span className="sq" />Context: the whole board</span>}
      </div>
      <textarea ref={ref} className="ap-input" rows={1} value={text} placeholder={PLACEHOLDER} aria-label="Message friday"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
          else if (e.key === 'Escape' && onEscape) { e.preventDefault(); e.stopPropagation(); onEscape() }
        }} />
      <div className="ap-composer-foot">
        <span className="ap-keys"><kbd>↵</kbd> send <kbd>⇧↵</kbd> new line</span>
        <button type="button" className="ap-send" aria-label="Send" disabled={!text.trim()} onClick={() => void send()}>{Icons.arrowUp}</button>
      </div>
    </div>
  )
}

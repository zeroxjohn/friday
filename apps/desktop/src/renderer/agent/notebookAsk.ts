// The ask box scoped to part of a notebook: what a notebook card sends with NOTEBOOK_ASK_EVENT, and where the box goes.
// The card reads the selection (notebook/card/askScope.ts); this side only shows it, so the board's bundle does not
// load the notebook code.
import type { NotebookAskScope } from '../../shared/notebook'
import type { Rect } from './ask'

export const NOTEBOOK_ASK_EVENT = 'friday:notebook-ask'

export interface NotebookAsk {
  /** New for each ask, so a second ask about another selection opens a fresh box. */
  key: string
  scope: NotebookAskScope
  /** "Cell 3, lines 2–4" */
  label: string
  /** Quick actions: each sends its text as it is. */
  actions: { id: string; label: string; text: string }[]
}

/** The picked cells' box on the canvas (CSS px from the canvas host's corner), or null when the card is not mounted. */
export function notebookRect(scope: NotebookAskScope): Rect | null {
  const host = document.querySelector('.canvas-host')?.getBoundingClientRect()
  const card = document.querySelector('.nb-card[data-notebook="' + CSS.escape(scope.notebookId) + '"]')
  if (!host || !card) return null
  const boxes = scope.cellIds.map((id) => card.querySelector('[data-cell="' + CSS.escape(id) + '"]')?.getBoundingClientRect()).filter((b) => !!b)
  const cardBox = card.getBoundingClientRect()
  // a cell scrolled out of the card is clamped to the card's own box
  const clip = (b: DOMRect) => ({ x0: Math.max(b.left, cardBox.left), y0: Math.max(b.top, cardBox.top), x1: Math.min(b.right, cardBox.right), y1: Math.min(b.bottom, cardBox.bottom) })
  const cs = (boxes.length ? boxes : [cardBox]).map(clip)
  const x0 = Math.min(...cs.map((c) => c.x0)), y0 = Math.min(...cs.map((c) => c.y0)), x1 = Math.max(...cs.map((c) => c.x1)), y1 = Math.max(...cs.map((c) => c.y1))
  return { x: x0 - host.left, y: y0 - host.top, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) }
}

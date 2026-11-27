// The page-side signals between the board and a notebook card (captain drive handoffs/notebook-spec.md). The board
// makes a card and asks it to focus its first cell; the card may mount after the event fires (it waits for React and for
// its doc), so the request also stays pending until the card takes it.

/** window CustomEvent<{ notebookId: string }>: focus this notebook's first cell. */
export const NOTEBOOK_FOCUS_EVENT = 'friday:notebook-focus'

/** The attribute on a cell's outputs that starts a drag out of the card. Its value is the cell id. */
export const DRAG_OUTPUT_ATTR = 'data-drag-output'

const pending = new Set<string>()

/** Ask a notebook card to focus its first cell: the event now and on the next two frames, and a pending flag for a card that mounts later. */
export function requestNotebookFocus(notebookId: string) {
  pending.add(notebookId)
  if (typeof window === 'undefined') return
  const fire = () => { if (pending.has(notebookId)) window.dispatchEvent(new CustomEvent(NOTEBOOK_FOCUS_EVENT, { detail: { notebookId } })) }
  fire()
  requestAnimationFrame(() => requestAnimationFrame(fire))
}

/** For a card once it can focus: true once if the board asked it to, and the request is then done. */
export function takeNotebookFocus(notebookId: string): boolean {
  return pending.delete(notebookId)
}

// Asking friday about part of a notebook (⌘E, or the Ask button by a selection): what the person picked in a card, read
// from the focused cell editor or from the page's text selection, and how the ask box names it. Main reads the cells
// themselves (coordinator notebookAskText), so the scope holds only ids, the picked text and its lines.
import { EditorView } from '@codemirror/view'
import type { NbOutput, NotebookAskScope, NotebookDoc } from '../../../shared/notebook'
import { NOTEBOOK_ASK_EVENT, type NotebookAsk } from '../../agent/notebookAsk'
import { currentDoc, flushCell } from './store'

const elementOf = (n: Node | null) => (n && n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n?.parentElement ?? null)

/** The 1-based first and last line of text inside source, when it is there once or more (its first place); else null. */
export function linesOf(source: string, text: string): [number, number] | null {
  const t = text.replace(/\n$/, '')
  const at = t ? source.indexOf(t) : -1
  if (at < 0) return null
  const first = source.slice(0, at).split('\n').length
  return [first, first + t.split('\n').length - 1]
}

/**
 * What the person picked in a notebook card, or null. A focused cell editor gives its selection (lines from the editor),
 * or the whole cell when nothing is selected. Otherwise the page's text selection inside a focused card: in one cell's
 * output, in one cell's code, or across several cells.
 */
export function readNotebookAsk(doc: (notebookId: string) => NotebookDoc | null = currentDoc): NotebookAskScope | null {
  const cm = document.activeElement?.closest?.('.nb-card[data-focused] .cm-editor') as HTMLElement | null | undefined
  const view = cm && EditorView.findFromDOM(cm)
  if (cm && view) {
    const notebookId = cm.closest<HTMLElement>('[data-notebook]')?.dataset.notebook, cellId = cm.closest<HTMLElement>('[data-cell]')?.dataset.cell
    if (!notebookId || !cellId) return null
    const r = view.state.selection.main, d = view.state.doc
    if (r.empty) return { notebookId, cellIds: [cellId], part: 'source', text: '', lines: null }
    // a selection that ends at the start of a line does not take that line
    const end = r.to > r.from && d.lineAt(r.to).from === r.to ? r.to - 1 : r.to
    return { notebookId, cellIds: [cellId], part: 'source', text: d.sliceString(r.from, r.to), lines: [d.lineAt(r.from).number, d.lineAt(end).number] }
  }
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  const card = elementOf(range.commonAncestorContainer)?.closest<HTMLElement>('.nb-card[data-focused]')
  const text = sel.toString()
  if (!card?.dataset.notebook || !text.trim()) return null
  const notebookId = card.dataset.notebook
  const cells = [...card.querySelectorAll<HTMLElement>('[data-cell]')].filter((c) => range.intersectsNode(c)).map((c) => c.dataset.cell!)
  if (!cells.length) return null
  const inOutput = cells.length === 1 && !!elementOf(range.startContainer)?.closest('.nb-outputs') && !!elementOf(range.endContainer)?.closest('.nb-outputs')
  const source = cells.length === 1 && !inOutput ? doc(notebookId)?.cells.find((c) => c.id === cells[0])?.source : undefined
  return { notebookId, cellIds: cells, part: inOutput ? 'output' : 'source', text, lines: source === undefined ? null : linesOf(source, text) }
}

/** The ask box's line for a scope: "Cell 3, lines 2–4", "Cell 3 output", "Cells 2–4". */
export function scopeLabel(scope: NotebookAskScope, doc: NotebookDoc | null): string {
  const at = scope.cellIds.map((id) => (doc?.cells.findIndex((c) => c.id === id) ?? -1) + 1).filter((n) => n > 0)
  if (!at.length) return 'Notebook'
  if (at.length > 1) return 'Cells ' + Math.min(...at) + '–' + Math.max(...at)
  const cell = 'Cell ' + at[0]
  if (scope.part === 'output') return cell + ' output'
  if (!scope.lines) return cell
  const [a, b] = scope.lines
  return cell + (a === b ? ', line ' + a : ', lines ' + a + '–' + b)
}

/** The latest outputs of a scope's cells end in an error: the ask box offers "Fix this error". */
export const scopeHasError = (scope: NotebookAskScope, doc: NotebookDoc | null) =>
  scope.cellIds.some((id) => (doc?.cells.find((c) => c.id === id)?.outputs ?? []).some((o: NbOutput) => o.output_type === 'error'))

/** The quick actions for a scope, each a whole request: it sends as it is. */
export function quickActions(scope: NotebookAskScope, doc: NotebookDoc | null): { id: string; label: string; text: string }[] {
  const what = scope.part === 'output' ? 'this output' : scope.lines ? (scope.lines[0] === scope.lines[1] ? 'this line' : 'these lines') : scope.cellIds.length > 1 ? 'these cells' : 'this cell'
  const out = [{ id: 'explain', label: 'Explain', text: 'Explain ' + what }]
  if (scopeHasError(scope, doc)) out.push({ id: 'fix', label: 'Fix this error', text: 'Fix this error, then run the cell to check the fix' })
  if (scope.part === 'source') out.push({ id: 'optimize', label: 'Optimize', text: 'Optimize ' + what + ' and keep what it does, then run the cell to check it' })
  return out
}

/**
 * Open the ask box about a scope in the notebook card elementId (App listens for NOTEBOOK_ASK_EVENT). The picked cells'
 * unsent typing goes to main first, so the agent reads the code the person sees.
 */
export function askAbout(elementId: string, scope: NotebookAskScope) {
  const doc = currentDoc(scope.notebookId)
  for (const id of scope.cellIds) void flushCell(scope.notebookId, id)
  const detail: NotebookAsk & { elementId: string } = { elementId, key: crypto.randomUUID(), scope, label: scopeLabel(scope, doc), actions: quickActions(scope, doc) }
  window.dispatchEvent(new CustomEvent(NOTEBOOK_ASK_EVENT, { detail }))
}

/** Where a selection inside this card ends on screen (window px: its right edge, the middle of its last line), for the Ask button; null with nothing picked. */
export function selectionEnd(card: HTMLElement): { x: number; y: number } | null {
  const cm = document.activeElement?.closest?.('.cm-editor') as HTMLElement | null | undefined
  if (cm && card.contains(cm)) {
    const view = EditorView.findFromDOM(cm), r = view?.state.selection.main
    if (!view || !r || r.empty) return null
    const head = view.coordsAtPos(r.head) ?? view.coordsAtPos(r.to)
    return head && { x: head.right, y: (head.top + head.bottom) / 2 }
  }
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) return null
  const range = sel.getRangeAt(0)
  if (!card.contains(range.commonAncestorContainer)) return null
  const rects = [...range.getClientRects()].filter((b) => b.width > 0)
  const last = rects.at(-1)
  return last ? { x: last.right, y: (last.top + last.bottom) / 2 } : null
}

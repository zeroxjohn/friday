// Who a key, a clipboard event or an Edit menu command belongs to: the board, or what the person is typing in or using.
// A field (input, textarea, contenteditable, which covers a notebook cell's CodeMirror) keeps its keys. A focused embed
// (a notebook in edit or command mode, a graph, a web page; BoardEmbeds marks its wrapper data-focused) keeps every key,
// so ⌘X, Delete or ⌘A in a notebook never act on its card. Esc and a press outside unfocus the embed
// (editor.focusEmbed(null)), which drops the mark and the DOM focus, so the board has its keys again.

/** The parts of a DOM element the rule reads, so it runs without a DOM in the unit tests. */
export interface KeyTarget {
  tagName?: string
  isContentEditable?: boolean
  closest?(selector: string): unknown
}

/** A focused embed's wrapper in the embed layer (BoardEmbeds). */
export const FOCUSED_EMBED = '.embed[data-focused]'

/** True when the event's target (or the focused element, for a menu command) is not the board's to act on. */
export function keepsKeys(target: EventTarget | KeyTarget | null | undefined): boolean {
  const t = target as KeyTarget | null | undefined
  if (!t || typeof t !== 'object') return false
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return true
  return typeof t.closest === 'function' && !!t.closest(FOCUSED_EMBED)
}

/**
 * The same rule for an event: its target, or the focused element. A handler that runs before the board can take the
 * target out of the page (CodeMirror deletes the text a ⌘X or a Backspace was aimed at), and a detached node is neither
 * editable nor inside an embed, so the focused element decides then.
 */
export function eventKeepsKeys(e: { target: EventTarget | null }, active: EventTarget | KeyTarget | null | undefined = globalThis.document?.activeElement): boolean {
  return keepsKeys(e.target) || keepsKeys(active)
}

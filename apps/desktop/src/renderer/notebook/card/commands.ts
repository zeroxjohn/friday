// The notebook's keyboard model, as Jupyter's (JupyterLab 4's default shortcuts, packages/notebook-extension/schema/tracker.json):
// which command a key in command mode means, with the two-key chords (D D, I I, 0 0), and the pure cell-list steps the
// card's commands use (selection ranges, merge and split). The card (NotebookEmbed) applies them to the store.

export type NbCommand =
  | 'edit' | 'leave' | 'run' | 'runNext' | 'runInsert'
  | 'up' | 'down' | 'extendUp' | 'extendDown' | 'extendTop' | 'extendBottom' | 'selectAll'
  | 'insertAbove' | 'insertBelow' | 'delete' | 'undo'
  | 'toMarkdown' | 'toCode' | `heading${1 | 2 | 3 | 4 | 5 | 6}`
  | 'copy' | 'cut' | 'paste' | 'pasteAbove'
  | 'merge' | 'mergeAbove' | 'mergeBelow' | 'moveUp' | 'moveDown'
  | 'interrupt' | 'restart' | 'lineNumbers' | 'toggleOutput' | 'find'

export interface KeyLike { key: string; code: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }

/** How long the first key of a chord (D, I, 0) waits for its second, in ms. */
export const CHORD_MS = 1000

const CHORDS: Record<string, NbCommand> = { d: 'delete', i: 'interrupt', '0': 'restart' }

/**
 * The command a key means in command mode. chord is the first key of a chord pressed less than CHORD_MS ago, or null;
 * the result's chord is the one to hold for the next key. mac: ⌘ is the accelerator, else Ctrl.
 */
export function commandKey(e: KeyLike, chord: string | null, mac: boolean): { command: NbCommand | null; chord: string | null } {
  const accel = mac ? e.metaKey : e.ctrlKey
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const hit = (command: NbCommand | null) => ({ command, chord: null })
  if (e.key === 'Enter') {
    if (e.shiftKey && !accel && !e.altKey) return hit('runNext')
    if (accel && !e.shiftKey && !e.altKey) return hit('run')
    if (e.altKey && !accel && !e.shiftKey) return hit('runInsert')
    return hit(e.shiftKey || accel || e.altKey || e.ctrlKey ? null : 'edit')
  }
  if (e.key === 'Escape') return hit('leave')
  if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
    if (e.key === 'ArrowUp') return hit('moveUp')
    if (e.key === 'ArrowDown') return hit('moveDown')
    if (k === 'm') return hit('mergeBelow')
  }
  if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key === 'Backspace') return hit('mergeAbove')
  if (accel && !e.shiftKey && !e.altKey && k === 'a') return hit('selectAll')
  if (accel && !e.shiftKey && !e.altKey && k === 'f') return hit('find')
  if (e.metaKey || e.ctrlKey || e.altKey) return hit(null)
  if (e.shiftKey) {
    switch (k) {
      case 'ArrowUp': case 'k': return hit('extendUp')
      case 'ArrowDown': case 'j': return hit('extendDown')
      case 'Home': return hit('extendTop')
      case 'End': return hit('extendBottom')
      case 'm': return hit('merge')
      case 'v': return hit('pasteAbove')
      case 'l': return hit('lineNumbers')
    }
    return hit(null)
  }
  if (chord && CHORDS[chord] && k === chord) return hit(CHORDS[chord])
  if (CHORDS[k]) return { command: null, chord: k }
  switch (k) {
    case 'ArrowUp': case 'k': return hit('up')
    case 'ArrowDown': case 'j': return hit('down')
    case 'a': return hit('insertAbove')
    case 'b': return hit('insertBelow')
    case 'z': return hit('undo')
    case 'm': return hit('toMarkdown')
    case 'y': return hit('toCode')
    case 'c': return hit('copy')
    case 'x': return hit('cut')
    case 'v': return hit('paste')
    case 'l': return hit('lineNumbers')
    case 'o': return hit('toggleOutput')
    case '1': case '2': case '3': case '4': case '5': case '6': return hit(('heading' + k) as NbCommand)
  }
  return hit(null)
}

/** The ids from the anchor to the active cell, in notebook order (just the active cell when the anchor is gone). */
export function selectedIds(ids: readonly string[], anchor: string | null, active: string | null): string[] {
  const b = active ? ids.indexOf(active) : -1
  if (b < 0) return []
  const a = anchor ? ids.indexOf(anchor) : -1
  if (a < 0) return [ids[b]]
  return ids.slice(Math.min(a, b), Math.max(a, b) + 1)
}

/** Merged cells' source, as JupyterLab joins them: a blank line between each. */
export const mergeSources = (sources: readonly string[]) => sources.join('\n\n')

/** A cell's source split at the cursors (UTF-16 offsets), as JupyterLab's split: each part loses the newlines at the cut. */
export function splitSource(source: string, at: readonly number[]): string[] {
  const cuts = [...new Set(at.map((n) => Math.max(0, Math.min(source.length, n))))].sort((x, y) => x - y)
  const edges = [0, ...cuts, source.length]
  return edges.slice(1).map((end, i) => source.slice(edges[i], end).replace(/^\n+/, '').replace(/\n+$/, ''))
}

/** A markdown cell's source as a heading of this level: an existing heading's #s are replaced. */
export const headingSource = (source: string, level: number) => '#'.repeat(level) + ' ' + source.replace(/^#+\s*/, '')

/** Where a query occurs in a text, case-insensitively, as [from, to] in UTF-16 offsets. */
export function findMatches(text: string, query: string): [number, number][] {
  if (!query) return []
  const hay = text.toLowerCase(), needle = query.toLowerCase(), out: [number, number][] = []
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push([i, i + needle.length])
  return out
}

/** A run's elapsed time as Jupyter's execute-time shows it: 12ms, 3.4s, 1m 05s. */
export function elapsed(ms: number): string {
  if (ms < 1000) return Math.max(0, Math.round(ms)) + 'ms'
  if (ms < 60_000) return (ms / 1000).toFixed(1) + 's'
  const s = Math.floor(ms / 1000)
  return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'
}

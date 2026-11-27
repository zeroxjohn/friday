// The page's copy of each notebook on the board, for what draws a notebook without its live card: the canvas's static
// card, and a dragged-out output element. Docs load once through the bridge and follow main's events, so an output
// element and the canvas update on every run. The live card (renderer/notebook/card) keeps its own state.
import type { NbOutput, NotebookDoc, NotebookEvent } from '../../../shared/notebook'

const docs = new Map<string, NotebookDoc>()
const asked = new Set<string>()
const listeners = new Set<() => void>()
let off: (() => void) | null = null

const bridge = () => {
  const d = typeof window === 'undefined' ? undefined : window.fridayDesktop
  return d?.features.includes('notebook') ? d.notebook : null
}

/** Called when any notebook doc changes or loads, and when one of their images decodes. */
export function onNotebooks(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export const notebooksChanged = () => listeners.forEach((f) => f())

function listen() {
  const b = bridge()
  if (off || !b) return
  off = b.onEvent((e) => {
    const doc = e.type === 'doc' ? docs.get(e.doc.notebookId) : e.type === 'output' || e.type === 'cell' ? docs.get(e.notebookId) : undefined
    const next = e.type === 'doc' && !doc ? e.doc : doc ? applyEvent(doc, e) : null
    if (!next || next === doc) return
    docs.set(next.notebookId, next)
    notebooksChanged()
  })
}

/** The doc as the page last saw it, loading it the first time it is asked for; null until it is there. */
export function notebookDoc(notebookId: string): NotebookDoc | null {
  const doc = docs.get(notebookId)
  if (doc || asked.has(notebookId)) return doc ?? null
  const b = bridge()
  if (!b) return null
  asked.add(notebookId)
  listen()
  b.open(notebookId).then((d) => {
    const had = docs.get(notebookId)
    if (had && had.rev > d.rev) return
    docs.set(notebookId, d)
    notebooksChanged()
  }, () => {})
  return null
}

/** A doc the page already has (a notebook it just made), so it draws at once with no second load. */
export function seedNotebook(doc: NotebookDoc) {
  asked.add(doc.notebookId)
  docs.set(doc.notebookId, doc)
  listen()
  notebooksChanged()
}

/**
 * A doc with one of main's events applied, or the same doc when the event does not change it. A run clears its cell's
 * outputs when it starts and sets the count when it ends; outputs append, a stream joining the stream before it as
 * Jupyter shows them.
 */
export function applyEvent(doc: NotebookDoc, e: NotebookEvent): NotebookDoc {
  if (e.type === 'doc') return e.doc.notebookId === doc.notebookId && e.doc.rev >= doc.rev ? e.doc : doc
  if ((e.type !== 'output' && e.type !== 'cell') || e.notebookId !== doc.notebookId) return doc
  const i = doc.cells.findIndex((c) => c.id === e.cellId)
  if (i < 0) return doc
  const cell = doc.cells[i]
  let next = cell
  if (e.type === 'cell') {
    if (e.running && !e.queued) next = { ...cell, outputs: [] }
    else if (!e.running) next = { ...cell, execution_count: e.executionCount }
    else return doc
  } else {
    next = { ...cell, outputs: appendOutput(e.clear ? [] : cell.outputs ?? [], e.output) }
  }
  const cells = doc.cells.slice()
  cells[i] = next
  return { ...doc, cells }
}

function appendOutput(list: NbOutput[], o: NbOutput): NbOutput[] {
  const last = list[list.length - 1]
  if (o.output_type === 'stream' && last?.output_type === 'stream' && last.name === o.name) return [...list.slice(0, -1), { ...last, text: last.text + o.text }]
  return [...list, o]
}

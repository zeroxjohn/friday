// A cell's code: a CodeMirror 6 editor while the cell is on screen, highlighted static text otherwise (spec §2: only cells
// in view pay for an editor). The EditorState, undo history included, outlives its view, so a cell that scrolls away and
// back keeps its undo, and cell undo never mixes with the board's. The keys are JupyterLab's edit mode: Shift/⌘/Alt+Enter
// run, Esc or Ctrl+M go to command mode, Ctrl+Shift+- splits, Tab completes, Shift+Tab shows the kernel's help, ↑/↓ at the
// first/last line go to the cell above/below, ⌘/ comments, ⌘D adds the next occurrence, ⌘-click or Alt-drag add cursors.
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completionKeymap, completionStatus, startCompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands'
import { python, pythonLanguage } from '@codemirror/lang-python'
import { bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { Compartment, EditorSelection, EditorState, Prec, RangeSetBuilder, StateEffect, StateField, Transaction, type Extension } from '@codemirror/state'
import { crosshairCursor, Decoration, drawSelection, EditorView, keymap, lineNumbers, rectangularSelection, showTooltip, tooltips, type DecorationSet, type Tooltip } from '@codemirror/view'
import { classHighlighter, highlightCode } from '@lezer/highlight'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { findMatches } from './commands'
import { stripAnsi } from './outputView'

export interface CellKeys {
  /** Cmd+Enter: run and stay. */
  run(): void
  /** Shift+Enter: run and go to the next cell. */
  runNext(): void
  /** Alt+Enter: run and insert a cell below. */
  runInsert(): void
  /** Esc or Ctrl+M: command mode on this cell. */
  leave(): void
  /** ↑ at the first line (-1) or ↓ at the last (1): edit the cell above or below; false when there is none. */
  edge(dir: -1 | 1): boolean
  /** Ctrl+Shift+-: split the cell at these offsets; the text this cell keeps, or null when nothing splits. */
  split(at: number[]): string | null
  change(source: string): void
  focus(on: boolean): void
  complete(code: string, cursor: number): Promise<{ from: number; to: number; options: string[] } | null>
  /** Shift+Tab: the kernel's help at the cursor, or null. */
  inspect(code: string, cursor: number): Promise<string | null>
}

/** What the notebook's find bar looks for, and the match it is on in this cell (from, to), if any. */
export interface FindState { query: string; current: [number, number] | null }

const states = new Map<string, { state: EditorState; keys: { current: CellKeys } }>()

/** Forget a deleted cell's editor state. */
export const forgetEditor = (key: string) => { states.delete(key) }

const gutter = new Compartment()

const setHelp = StateEffect.define<Tooltip | null>()
/** The kernel's help under the cursor, until the text or the cursor moves or Esc. */
const help = StateField.define<Tooltip | null>({
  create: () => null,
  update(tip, tr) {
    for (const e of tr.effects) if (e.is(setHelp)) return e.value
    return tr.docChanged || tr.selection ? null : tip
  },
  provide: (f) => showTooltip.from(f),
})

const setFind = StateEffect.define<FindState | null>()
const findMark = Decoration.mark({ class: 'nb-find' })
const findHere = Decoration.mark({ class: 'nb-find nb-find-current' })
/** Every match of the find bar's query in this cell, the current one marked apart. */
const finds = StateField.define<{ find: FindState | null; marks: DecorationSet }>({
  create: () => ({ find: null, marks: Decoration.none }),
  update(v, tr) {
    let find = v.find
    for (const e of tr.effects) if (e.is(setFind)) find = e.value
    if (find === v.find && !tr.docChanged) return v
    const b = new RangeSetBuilder<Decoration>()
    for (const [from, to] of findMatches(tr.state.doc.toString(), find?.query ?? '')) {
      b.add(from, to, find?.current?.[0] === from && find.current[1] === to ? findHere : findMark)
    }
    return { find, marks: b.finish() }
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.marks),
})


/** ⌘D: add the next occurrence of the selected word (the word at the cursor first), as VS Code and JupyterLab do. */
function selectNext(v: EditorView) {
  const { state } = v
  const main = state.selection.main
  if (main.empty) {
    const w = state.wordAt(main.head)
    if (!w) return false
    v.dispatch({ selection: state.selection.replaceRange(EditorSelection.range(w.from, w.to)) })
    return true
  }
  const word = state.sliceDoc(main.from, main.to), doc = state.doc.toString()
  const last = state.selection.ranges.reduce((m, r) => Math.max(m, r.to), 0)
  let at = doc.indexOf(word, last)
  if (at < 0) at = doc.indexOf(word)
  if (at < 0 || state.selection.ranges.some((r) => r.from === at)) return true
  v.dispatch({ selection: state.selection.addRange(EditorSelection.range(at, at + word.length)), scrollIntoView: true })
  return true
}

const theme = EditorView.theme({
  '&': { color: 'var(--fd-ink)', backgroundColor: 'transparent', fontSize: 'var(--fd-text-sm)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--fd-font-mono)', lineHeight: 'var(--fd-leading-body)', overflowX: 'auto' },
  '.cm-content': { padding: '0', caretColor: 'var(--fd-ink)' },
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--fd-ink)', marginLeft: '0' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'var(--fd-selection)' },
  '&:not(.cm-focused) .cm-selectionLayer': { display: 'none' },
  '.cm-matchingBracket, .cm-nonmatchingBracket': { backgroundColor: 'transparent', outline: 'none' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--fd-fill-2)' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--fd-muted)' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 var(--fd-space-2) 0 0', minWidth: '2ch', fontVariantNumeric: 'var(--fd-numeric)' },
  '.cm-tooltip': {
    border: 'none', borderRadius: 'var(--fd-radius-sm)', backgroundColor: 'var(--fd-surface)', color: 'var(--fd-ink)', boxShadow: 'var(--fd-shadow-2)',
    overflow: 'hidden', fontFamily: 'var(--fd-font-mono)', fontSize: 'var(--fd-text-xs)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--fd-font-mono)', maxHeight: '220px', padding: 'var(--fd-space-1)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '2px var(--fd-space-2)', borderRadius: 'var(--fd-radius-xs)', lineHeight: 'var(--fd-leading-ui)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--fd-blue)', color: 'var(--fd-on-blue)' },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: 'var(--fd-weight-semibold)' },
})

function extensions(kind: 'code' | 'markdown', keys: { current: CellKeys }, numbers: boolean): Extension[] {
  const tab = (v: EditorView) => {
    if (acceptCompletion(v)) return true
    const { main } = v.state.selection
    const before = v.state.sliceDoc(main.from - 1, main.from)
    if (kind === 'code' && main.empty && /[\w.]/.test(before)) return startCompletion(v)
    return indentMore(v)
  }
  // Shift+Tab: dedent a selection, else the kernel's help for the name at the cursor
  const shiftTab = (v: EditorView) => {
    if (kind !== 'code' || v.state.selection.ranges.some((r) => !r.empty)) return indentLess(v)
    const pos = v.state.selection.main.head, doc = v.state.doc.toString()
    void keys.current.inspect(doc, pos).then((text) => {
      if (!text || v.state.selection.main.head !== pos || v.state.doc.toString() !== doc) return
      closeCompletion(v)
      v.dispatch({ effects: setHelp.of({ pos, above: true, create: () => {
        const dom = document.createElement('pre')
        dom.className = 'nb-help'
        dom.textContent = stripAnsi(text).trim()
        return { dom }
      } }) })
    })
    return true
  }
  const escape = (v: EditorView) => {
    if (v.state.field(help)) { v.dispatch({ effects: setHelp.of(null) }); return true }
    keys.current.leave()
    return true
  }
  const edge = (dir: -1 | 1) => (v: EditorView) => {
    const { state } = v
    if (state.selection.ranges.length > 1 || !state.selection.main.empty || completionStatus(state)) return false
    const line = state.doc.lineAt(state.selection.main.head).number
    if (dir < 0 ? line !== 1 : line !== state.doc.lines) return false
    return keys.current.edge(dir)
  }
  // the editor has focus, so it shows the part it keeps itself (the source effect leaves a focused editor alone)
  const split = (v: EditorView) => {
    const head = keys.current.split(v.state.selection.ranges.flatMap((r) => (r.empty ? [r.head] : [r.from, r.to])))
    if (head !== null) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: head }, selection: { anchor: head.length } })
    return true
  }
  const complete = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/[\w.]*/)
    if (!ctx.explicit && (!word || !/(\w{2}|\.)$/.test(word.text))) return null
    const r = await keys.current.complete(ctx.state.doc.toString(), ctx.pos)
    if (!r || ctx.aborted || !r.options.length) return null
    return { from: r.from, to: r.to, options: r.options.map((label) => ({ label })), validFor: /^\w*$/ }
  }
  return [
    history(),
    drawSelection(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    indentUnit.of('    '),
    EditorState.tabSize.of(4),
    theme,
    syntaxHighlighting(classHighlighter),
    tooltips({ parent: document.body }),
    gutter.of(numbers ? lineNumbers() : []),
    help,
    finds,
    Prec.highest(keymap.of([
      { key: 'Shift-Enter', run: () => (keys.current.runNext(), true) },
      { key: 'Mod-Enter', run: () => (keys.current.run(), true) },
      { key: 'Alt-Enter', run: () => (keys.current.runInsert(), true) },
      { key: 'Ctrl-Shift--', run: split },
      { key: 'Ctrl-m', run: () => (keys.current.leave(), true) },
    ])),
    ...(kind === 'code'
      ? [python(), indentOnInput(), bracketMatching(), closeBrackets(), autocompletion({ override: [complete], icons: false, activateOnTypingDelay: 150 })]
      : [EditorView.lineWrapping, EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on' })]),
    keymap.of([
      ...closeBracketsKeymap,
      ...completionKeymap,
      { key: 'Tab', run: tab, shift: shiftTab },
      { key: 'Escape', run: escape },
      { key: 'ArrowUp', run: edge(-1) },
      { key: 'ArrowDown', run: edge(1) },
      { key: 'Mod-d', run: selectNext, preventDefault: true },
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) keys.current.change(u.state.doc.toString())
      if (u.focusChanged) keys.current.focus(u.view.hasFocus)
      if (u.focusChanged && !u.view.hasFocus) u.view.scrollDOM.scrollLeft = 0
    }),
  ]
}

/** One cell's live editor. key names the cell (notebook + cell id); keys are read when they fire, so they may change. */
export function CellEditor({ editorKey, kind, source, keys, autoFocus, cursorAt = 'end', numbers, find, onFocused }: {
  editorKey: string
  kind: 'code' | 'markdown'
  source: string
  keys: CellKeys
  autoFocus: boolean
  /** Where the cursor goes when the cell takes focus: the end (default, and ↑ from the cell below) or the start (↓). */
  cursorAt?: 'start' | 'end'
  /** Line numbers in the gutter (L in command mode). */
  numbers: boolean
  find: FindState | null
  onFocused: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const saved = states.get(editorKey)
  if (saved) saved.keys.current = keys

  useLayoutEffect(() => {
    let entry = states.get(editorKey)
    if (!entry) {
      const ref = { current: keys }
      entry = { state: EditorState.create({ doc: source, extensions: extensions(kind, ref, numbers) }), keys: ref }
      states.set(editorKey, entry)
    }
    let state = entry.state
    if (state.doc.toString() !== source) {
      state = state.update({ changes: { from: 0, to: state.doc.length, insert: source }, annotations: Transaction.addToHistory.of(false) }).state
    }
    const v = new EditorView({ state, parent: host.current! })
    view.current = v
    const e = entry
    return () => {
      e.state = v.state
      v.destroy()
      view.current = null
    }
  }, [editorKey, kind])

  // another writer (the agent, a reload) changed the source: show it, unless the person is typing here
  useEffect(() => {
    const v = view.current
    if (!v || v.hasFocus || v.state.doc.toString() === source) return
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: source }, annotations: Transaction.addToHistory.of(false) })
  }, [source])

  useEffect(() => { view.current?.dispatch({ effects: gutter.reconfigure(numbers ? lineNumbers() : []) }) }, [numbers, editorKey, kind])
  useEffect(() => { view.current?.dispatch({ effects: setFind.of(find) }) }, [find?.query, find?.current?.[0], find?.current?.[1], editorKey, kind])

  useEffect(() => {
    const v = view.current
    if (!autoFocus || !v) return
    v.focus()
    v.dispatch({ selection: { anchor: cursorAt === 'start' ? 0 : v.state.doc.length } })
    host.current?.scrollIntoView({ block: 'nearest' })
    onFocused()
  }, [autoFocus])

  return <div ref={host} className="nb-editor" />
}

function tokens(code: string): ReactNode[] {
  const out: ReactNode[] = []
  highlightCode(code, pythonLanguage.parser.parse(code), classHighlighter,
    (text, classes) => out.push(classes ? <span key={out.length} className={classes}>{text}</span> : text),
    () => out.push('\n'))
  return out
}

/** A cell's code as highlighted text, with the editor's metrics, for cells off screen and cards at a far zoom. */
export const StaticCode = memo(function StaticCode({ source, kind }: { source: string; kind: 'code' | 'markdown' }) {
  const parts = useMemo(() => (kind === 'code' ? tokens(source) : [source]), [source, kind])
  return <pre className="nb-static" data-kind={kind}>{parts}{source.endsWith('\n') || !source ? '\u200b' : ''}</pre>
})

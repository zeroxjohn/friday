// A cell's code: a CodeMirror 6 editor while the cell is on screen, highlighted static text otherwise (spec §2: only cells
// in view pay for an editor). The EditorState, undo history included, outlives its view, so a cell that scrolls away and
// back keeps its undo, and cell undo never mixes with the board's.
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands'
import { python, pythonLanguage } from '@codemirror/lang-python'
import { bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { EditorState, Prec, Transaction, type Extension } from '@codemirror/state'
import { drawSelection, EditorView, keymap, tooltips } from '@codemirror/view'
import { classHighlighter, highlightCode } from '@lezer/highlight'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'

export interface CellKeys {
  /** Cmd+Enter: run and stay. */
  run(): void
  /** Shift+Enter: run and go to the next cell. */
  runNext(): void
  /** Esc: leave the cell. */
  leave(): void
  change(source: string): void
  focus(on: boolean): void
  complete(code: string, cursor: number): Promise<{ from: number; to: number; options: string[] } | null>
}

const states = new Map<string, { state: EditorState; keys: { current: CellKeys } }>()

/** Forget a deleted cell's editor state. */
export const forgetEditor = (key: string) => { states.delete(key) }

const theme = EditorView.theme({
  '&': { color: 'var(--fd-ink)', backgroundColor: 'transparent', fontSize: 'var(--fd-text-sm)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--fd-font-mono)', lineHeight: 'var(--fd-leading-body)', overflowX: 'auto' },
  '.cm-content': { padding: '0', caretColor: 'var(--fd-ink)' },
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--fd-ink)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'var(--fd-selection)' },
  '&:not(.cm-focused) .cm-selectionLayer': { display: 'none' },
  '.cm-matchingBracket, .cm-nonmatchingBracket': { backgroundColor: 'transparent', outline: 'none' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--fd-fill-2)' },
  '.cm-tooltip': {
    border: 'none', borderRadius: 'var(--fd-radius-sm)', backgroundColor: 'var(--fd-surface)', color: 'var(--fd-ink)', boxShadow: 'var(--fd-shadow-2)',
    overflow: 'hidden', fontFamily: 'var(--fd-font-mono)', fontSize: 'var(--fd-text-xs)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--fd-font-mono)', maxHeight: '220px', padding: 'var(--fd-space-1)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '2px var(--fd-space-2)', borderRadius: 'var(--fd-radius-xs)', lineHeight: 'var(--fd-leading-ui)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--fd-blue)', color: 'var(--fd-on-blue)' },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: 'var(--fd-weight-semibold)' },
})

function extensions(kind: 'code' | 'markdown', keys: { current: CellKeys }): Extension[] {
  const tab = (v: EditorView) => {
    if (acceptCompletion(v)) return true
    const { main } = v.state.selection
    const before = v.state.sliceDoc(main.from - 1, main.from)
    if (kind === 'code' && main.empty && /[\w.]/.test(before)) return startCompletion(v)
    return indentMore(v)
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
    indentUnit.of('    '),
    EditorState.tabSize.of(4),
    theme,
    syntaxHighlighting(classHighlighter),
    tooltips({ parent: document.body }),
    Prec.highest(keymap.of([
      { key: 'Shift-Enter', run: () => (keys.current.runNext(), true) },
      { key: 'Mod-Enter', run: () => (keys.current.run(), true) },
    ])),
    ...(kind === 'code'
      ? [python(), indentOnInput(), bracketMatching(), closeBrackets(), autocompletion({ override: [complete], icons: false, activateOnTypingDelay: 150 })]
      : [EditorView.lineWrapping]),
    keymap.of([
      ...closeBracketsKeymap,
      ...completionKeymap,
      { key: 'Tab', run: tab, shift: indentLess },
      { key: 'Escape', run: () => (keys.current.leave(), true) },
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
export function CellEditor({ editorKey, kind, source, keys, autoFocus, onFocused }: {
  editorKey: string
  kind: 'code' | 'markdown'
  source: string
  keys: CellKeys
  autoFocus: boolean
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
      entry = { state: EditorState.create({ doc: source, extensions: extensions(kind, ref) }), keys: ref }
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

  useEffect(() => {
    const v = view.current
    if (!autoFocus || !v) return
    v.focus()
    v.dispatch({ selection: { anchor: v.state.doc.length } })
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

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Editor } from './canvas/editor'
import { fromExcalidraw, parseFile, serialize } from './canvas/io'
import { Icons } from './ui/icons'
import { Properties } from './ui/Properties'
import { Toolbar } from './ui/Toolbar'

// launch does not need these, so they load on first use
const Help = lazy(() => import('./ui/Help').then((m) => ({ default: m.Help })))
const desktop = window.fridayDesktop

const AUTOSAVE_KEY = 'friday:board'
const params = new URLSearchParams(location.search)
const isPerf = params.get('perf') === '1'
const breakUi = params.has('breakui')

interface Doc { path: string | null; name: string; savedVersion: number }

export function App() {
  const editor = useMemo(() => new Editor(), [])
  const hostRef = useRef<HTMLDivElement>(null)
  const ui = useSyncExternalStore(editor.subscribe, editor.getUI)
  const [doc, setDoc] = useState<Doc>({ path: null, name: 'Untitled', savedVersion: -1 })
  const [help, setHelp] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => desktop?.window.onFullscreen(setFullscreen), [])
  const toastTimer = useRef(0)

  const say = useCallback((msg: string) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 3200)
  }, [])

  useLayoutEffect(() => {
    const host = hostRef.current!
    editor.importer = (data) => fromExcalidraw((data as { elements: unknown[] }).elements)
    editor.theme = (document.documentElement.dataset.theme as 'light' | 'dark') ?? 'light'
    editor.attach(host)
    if (new URLSearchParams(location.search).has('e2e')) Object.assign(window, { __friday: editor })
    editor.centerOrigin()
    Promise.all(['20px Virgil', '20px "Inter Variable"', '20px "Geist Mono"'].map((f) => document.fonts.load(f))).then(() => editor.invalidate())
    if (isPerf) {
      void import('./perf').then((m) => m.runPerf(editor))
      return () => editor.detach()
    }
    try {
      const saved = localStorage.getItem(AUTOSAVE_KEY)
      if (saved) {
        const { file, path, name } = JSON.parse(saved)
        const loaded = parseFile(file)
        editor.load(loaded.elements, loaded.viewport)
        setDoc({ path, name, savedVersion: -1 })
      }
    } catch {
      /* a broken autosave never blocks the app */
    }
    return () => editor.detach()
  }, [editor])

  // theme: editor owns it (Alt+Shift+D works on the canvas), the page and the window follow
  useEffect(() => {
    document.documentElement.dataset.theme = ui.theme
    localStorage.setItem('friday:theme', ui.theme)
    desktop?.theme.set(ui.theme)
  }, [ui.theme])

  const dirty = doc.savedVersion !== ui.sceneVersion && !(doc.savedVersion === -1 && ui.elementCount === 0)

  useEffect(() => {
    desktop?.doc.setState({ path: doc.path, name: doc.name, dirty })
  }, [doc, dirty])

  // autosave to local storage so a crash or quit never loses the board
  useEffect(() => {
    if (isPerf) return
    const t = setTimeout(() => {
      try {
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ file: serialize(editor.scene.elements, editor.viewport), path: doc.path, name: doc.name }))
      } catch { /* quota: ignore */ }
    }, 400)
    return () => clearTimeout(t)
  }, [ui.sceneVersion, doc, editor])

  const confirmReplace = useCallback(() => !dirty || editor.scene.elements.length === 0 || confirm('Replace this board? Unsaved changes will be lost.'), [dirty, editor])

  const openText = useCallback((text: string, name: string, path: string | null) => {
    try {
      const loaded = parseFile(text)
      editor.load(loaded.elements, loaded.viewport)
      const isFriday = loaded.format === 'friday'
      setDoc({ path: isFriday ? path : null, name: isFriday ? name.replace(/\.friday$/, '') : name.replace(/\.(excalidraw|json)$/, ''), savedVersion: isFriday ? editor.scene.version : -1 })
      const skipped = Object.entries(loaded.skipped).map(([t, n]) => `${n} ${t}`).join(', ')
      if (!isFriday) say(`Imported ${loaded.elements.length} elements from ${name}` + (skipped ? `. Not supported yet: ${skipped}.` : '.'))
    } catch (err) {
      say((err as Error).message)
    }
  }, [editor, say])

  const save = useCallback(async (as: boolean) => {
    if (!desktop) return
    const r = await desktop.file.save({ path: as ? null : doc.path, text: serialize(editor.scene.elements, editor.viewport), suggestedName: doc.name })
    if (r) {
      setDoc({ path: r.path, name: r.name.replace(/\.friday$/, ''), savedVersion: editor.scene.version })
      say(`Saved ${r.name}`)
    }
  }, [doc, editor, say])

  const open = useCallback(async () => {
    if (!confirmReplace()) return
    const f = await desktop?.file.open()
    if (f) openText(f.text, f.name, f.path)
  }, [confirmReplace, openText])

  const newBoard = useCallback(() => {
    if (!confirmReplace()) return
    editor.load([])
    editor.centerOrigin()
    setDoc({ path: null, name: 'Untitled', savedVersion: -1 })
  }, [confirmReplace, editor])

  useEffect(() => {
    if (!desktop) return
    const offMenu = desktop.menu.onCommand((id) => {
      const editing = document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT'
      switch (id) {
        case 'new': return newBoard()
        case 'open': return open()
        case 'save': return save(false)
        case 'saveAs': return save(true)
        case 'undo': return editing ? document.execCommand('undo') : editor.undo()
        case 'redo': return editing ? document.execCommand('redo') : editor.redo()
        case 'duplicate': return editor.duplicateSelection(10, true)
        case 'delete': return editing ? undefined : editor.deleteSelection()
        case 'selectAll': return editing ? (document.activeElement as HTMLTextAreaElement).select() : editor.selectAll()
        case 'zoomIn': return editor.zoomStep(1)
        case 'zoomOut': return editor.zoomStep(-1)
        case 'zoomReset': return editor.resetZoom()
        case 'zoomFit': return editor.zoomToFit()
        case 'theme': return editor.setTheme(editor.theme === 'dark' ? 'light' : 'dark')
        case 'help': return setHelp((h) => !h)
      }
    })
    const offOpen = desktop.file.onOpened((f) => confirmReplace() && openText(f.text, f.name, f.path))
    void desktop.file.pending().then((f) => f && openText(f.text, f.name, f.path))
    return () => { offMenu(); offOpen() }
  }, [editor, newBoard, open, save, confirmReplace, openText])

  // '?' opens the shortcut sheet; the canvas ignores it
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') return
      if (e.key === '?') { e.preventDefault(); setHelp((h) => !h) }
      else if (e.key === 'Escape' && help) setHelp(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [help])

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    const file = e.dataTransfer.files[0]
    if (!file || !confirmReplace()) return
    openText(await file.text(), file.name, null)
  }

  const empty = ui.elementCount === 0 && !ui.editingText

  return (
    <div className="app" data-fullscreen={fullscreen || undefined} data-desktop={desktop ? '' : undefined} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <div ref={hostRef} className="canvas-host" data-tool={ui.tool} />
      <header className="titlebar">
        <div className="doc-name" title={doc.path ?? doc.name}>
          <span className="doc-title">{doc.name}</span>
          {dirty && doc.path && <span className="doc-dot" aria-label="Edited" />}
        </div>
      </header>
      <Toolbar editor={editor} ui={ui} />
      <div className="top-right">
        <button className="chip-btn" aria-label="Keyboard shortcuts (?)" title="Keyboard shortcuts  ?" onClick={() => setHelp(true)}>{Icons.keyboard}</button>
        <button className="chip-btn" aria-label={ui.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title="Toggle dark mode  ⌥⇧D" onClick={() => editor.setTheme(ui.theme === 'dark' ? 'light' : 'dark')}>
          {ui.theme === 'dark' ? Icons.sun : Icons.moon}
        </button>
      </div>
      <Properties editor={editor} ui={ui} />
      <footer className="bottom-left">
        <div className="pill-group" role="group" aria-label="Zoom">
          <button className="chip-btn" aria-label="Zoom out" title="Zoom out  ⌘−" onClick={() => editor.zoomStep(-1)}>{Icons.minus}</button>
          <button className="zoom-value" title="Reset zoom  ⌘0" onClick={() => editor.resetZoom()}>{Math.round(ui.zoom * 100)}%</button>
          <button className="chip-btn" aria-label="Zoom in" title="Zoom in  ⌘=" onClick={() => editor.zoomStep(1)}>{Icons.plus}</button>
        </div>
        <div className="pill-group" role="group" aria-label="History">
          <button className="chip-btn" aria-label="Undo" title="Undo  ⌘Z" disabled={!ui.canUndo} onClick={() => editor.undo()}>{Icons.undo}</button>
          <button className="chip-btn" aria-label="Redo" title="Redo  ⌘⇧Z" disabled={!ui.canRedo} onClick={() => editor.redo()}>{Icons.redo}</button>
        </div>
      </footer>
      {empty && (
        <div className="welcome" aria-hidden="true">
          <p className="welcome-label"><span className="sq" />FRIDAY</p>
          <h1>Sketch the idea first.</h1>
          <p>Pick a tool above, or press <kbd>R</kbd> and drag. Drop an <code>.excalidraw</code> file here to open it.</p>
          <p className="welcome-keys"><kbd>⌘O</kbd> open · <kbd>⌘S</kbd> save · <kbd>?</kbd> shortcuts</p>
        </div>
      )}
      {help && <Suspense><Help onClose={() => setHelp(false)} /></Suspense>}
      {breakUi && (
        <div className="dev-toggle" role="group" aria-label="break-ui data">
          {(['demo', 'worst', 'empty'] as const).map((k) => (
            <button key={k} onClick={async () => {
              const f = await import('./dev/fixtures')
              const els = k === 'demo' ? f.demoBoard() : k === 'worst' ? f.worstBoard() : []
              editor.load(els)
              editor.setSelection(els.map((e) => e.id))
              setDoc({ path: '/tmp/x.friday', name: k === 'worst' ? f.WORST_NAME : k === 'demo' ? f.DEMO_NAME : 'Untitled', savedVersion: -2 })
            }}>{k === 'demo' ? 'Demo data' : k === 'worst' ? 'Worst case' : 'Empty'}</button>
          ))}
        </div>
      )}
      <div className="toast" data-open={!!toast || undefined} role="status" aria-live="polite">{toast}</div>
    </div>
  )
}

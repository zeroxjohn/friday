// The notebook card's header: its title (double-click or F2 renames it, and its .ipynb), whether the file is saved, the
// board kernel's state as a dot and one line (uv's log while Python is being prepared), and the tools: Run all,
// Interrupt, Restart, the Terminal, the Environment panel (packages, and a scratch board's own environment) and the File
// panel (the file's path, Reveal in Finder, Rename, Save). Under them, Jupyter's one cell toolbar: Run, Move up, Move
// down, Insert below and Delete act on the current cell (or the selection), and are disabled while no cell is current.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { EnvInfo, KernelState, SaveState } from '../../../shared/notebook'
import { termText } from '../../../shared/streamText'
import { MorphTooltip, type MorphTool } from '../../components/MorphTooltip'
import { Icons } from '../../ui/icons'
import { NbIcons } from './icons'
import { ansiClass, lastLines, parseAnsi, stripAnsi } from './outputView'
import { cancelInstall, envInfo, errorText, installPackages, setOwnEnv, type BoardState } from './store'

const STATUS: Record<KernelState, string> = {
  off: 'Starts on first run', preparing: 'Preparing Python…', starting: 'Starting Python…', idle: 'Ready', busy: 'Running…', restarting: 'Restarting…', dead: 'Python stopped',
}
const KIND: Record<EnvInfo['kind'], string> = { project: "The project's .venv", default: 'Shared scratch environment', own: "This board's own environment" }

/** The last line uv shows now (a progress bar's current frame), as plain text. */
export function logLine(log: string): string {
  const lines = stripAnsi(termText(lastLines(log, 12).text)).split('\n').map((l) => l.trim()).filter(Boolean)
  return lines.at(-1) ?? ''
}

/** The header's status line: uv's latest line while it works, else the kernel's state. */
export function kernelLine(b: BoardState): { text: string; log: boolean } {
  const state = b.kernel?.state ?? 'off'
  const last = b.log ? logLine(b.log) : ''
  if ((state === 'preparing' || b.installing) && last) return { text: last, log: true }
  if (state === 'dead' && b.kernel?.detail) return { text: b.kernel.detail, log: false }
  return { text: STATUS[state], log: false }
}

const SAVE: Record<SaveState, string> = { saved: 'Saved', saving: 'Saving…', changed: 'Changed on disk', error: 'Not saved' }

/** The header's save word: Saving… while the page or main holds a change, else the file's state. */
export function saveLine(s: { save: SaveState; saveError: string | null; unsent: boolean }): { text: string; state: SaveState; detail: string | null } {
  const state = s.unsent && s.save === 'saved' ? 'saving' : s.save
  return { text: SAVE[state], state, detail: state === 'error' ? s.saveError : state === 'changed' ? 'Another program changed this file. Pick Reload or Keep mine.' : null }
}

/**
 * The title as a text field: Enter renames, Esc cancels, and leaving the field renames too (as Jupyter's rename). A name
 * that is taken keeps the field open with the reason under it. onDone(null) cancels; it answers an error or null.
 */
function TitleField({ title, onDone }: { title: string; onDone: (next: string | null) => Promise<string | null> }) {
  const [value, setValue] = useState(title)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const finish = async (next: string | null) => {
    if (done.current) return
    const t = next?.trim()
    if (!t || t === title) next = null
    done.current = true
    const err = await onDone(next)
    if (!err) return
    done.current = false
    setError(err)
    ref.current?.focus()
  }
  return (
    <>
      <input ref={ref} className="nb-title-input" value={value} aria-label="Notebook name" aria-invalid={error ? true : undefined}
        spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={200}
        onChange={(e) => { setValue(e.target.value); setError(null) }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); void finish(value) }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void finish(null) }
        }}
        onBlur={() => { if (!error) void finish(value) }} />
      {error && <span className="nb-title-error" role="alert" title={error}>{error}</span>}
    </>
  )
}

/** The current cell for the cell toolbar: whether its selection can move up or down, and whether it is more than one cell. */
export type CellTarget = { up: boolean; down: boolean; many: boolean }
export type CellTool = 'run' | 'up' | 'down' | 'below' | 'delete'

/** The cell toolbar's tools: every one is disabled while no cell is current (the card is not focused, or has no cells). */
export function cellTools(t: CellTarget | null): (MorphTool & { id: CellTool })[] {
  return [
    { id: 'run', label: 'Run', shortcut: '⇧↩', icon: NbIcons.play, disabled: !t },
    { id: 'up', label: 'Move up', shortcut: '⌃⇧↑', icon: NbIcons.up, disabled: !t?.up },
    { id: 'down', label: 'Move down', shortcut: '⌃⇧↓', icon: NbIcons.down, disabled: !t?.down },
    { id: 'below', label: 'Insert below', shortcut: 'B', icon: Icons.plus, disabled: !t },
    { id: 'delete', label: t?.many ? 'Delete cells' : 'Delete cell', shortcut: 'D D', icon: Icons.trash, disabled: !t },
  ]
}

export function Header({ title, path, board, save, renaming, terminal, cell, onRename, onRunAll, onInterrupt, onRestart, onEnv, onTerminal, onFile, onMenu, onCell }: {
  title: string
  path: string | undefined
  board: BoardState
  save: { save: SaveState; saveError: string | null; unsent: boolean }
  renaming: boolean
  /** null: cancelled. Answers the reason when the rename failed (the field stays open), else null. */
  onRename: (title: string | null) => Promise<string | null>
  onRunAll: () => void
  onInterrupt: () => void
  onRestart: () => void
  onEnv: () => void
  /** The terminal panel is open. */
  terminal: boolean
  onTerminal: () => void
  onFile: () => void
  /** Run above/below, restart and run all, clear outputs, line numbers. */
  onMenu: () => void
  /** The current cell, or null while none is. */
  cell: CellTarget | null
  onCell: (tool: CellTool) => void
}) {
  const state = board.kernel?.state ?? 'off'
  const line = kernelLine(board)
  const saved = saveLine(save)
  return (
    <header className="nb-head">
      <div className="nb-head-row">
      <span className="nb-dot" data-state={state} aria-hidden="true" />
      {renaming
        ? <TitleField title={title} onDone={onRename} />
        : <span className="nb-title" title={path ? path + '\nDouble-click to rename' : undefined}>{title}</span>}
      {!renaming && <span className="nb-saved" data-state={saved.state} role="status" title={saved.detail ?? undefined}>{saved.text}</span>}
      <span className="nb-status" data-log={line.log || undefined} role="status" title={line.text}>{line.text}</span>
      <MorphTooltip className="nb-tools" side="bottom" aria-label="Notebook"
        tools={[
          { id: 'runAll', label: 'Run all', icon: NbIcons.runAll },
          { id: 'interrupt', label: 'Interrupt', shortcut: 'I I', icon: Icons.stop, disabled: state !== 'busy' },
          { id: 'restart', label: 'Restart', shortcut: '0 0', icon: Icons.refresh, disabled: state === 'off' || state === 'preparing' },
          { id: 'terminal', label: terminal ? 'Hide terminal' : 'Terminal', shortcut: '⌃`', icon: NbIcons.terminal },
          { id: 'menu', label: 'Run and outputs', icon: Icons.more },
          { id: 'env', label: 'Environment', icon: NbIcons.box },
          { id: 'file', label: 'File', icon: Icons.folder },
        ]}
        onValueChange={(id) => (id === 'runAll' ? onRunAll() : id === 'interrupt' ? onInterrupt() : id === 'restart' ? onRestart() : id === 'terminal' ? onTerminal() : id === 'env' ? onEnv() : id === 'menu' ? onMenu() : onFile())} />
      </div>
      <MorphTooltip className="nb-cellbar" side="bottom" aria-label="Cell" tools={cellTools(cell)}
        onValueChange={(id) => { if (cell) onCell(id as CellTool) }} />
    </header>
  )
}

const fileName = (p: string) => p.split(/[\\/]/).pop() || p

/** Whole seconds since a performance.now() time, ticking once a second while on. */
function useElapsed(since: number, on: boolean) {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!on) return
    setNow(performance.now())
    const t = setInterval(() => setNow(performance.now()), 1000)
    return () => clearInterval(t)
  }, [on, since])
  return Math.max(0, Math.floor((now - since) / 1000))
}

/**
 * uv's output for the latest install, live: its progress bars update in place and keep their colours. While it runs it
 * shows the time so far and Cancel; after, whether it worked. It follows the newest line unless scrolled up.
 */
function InstallLog({ board, error, onCancel }: { board: BoardState; error: string | null; onCancel: () => void }) {
  const box = useRef<HTMLPreElement>(null)
  const pinned = useRef(true)
  const secs = useElapsed(board.since, board.installing)
  const spans = parseAnsi(termText(lastLines(board.log, 200).text).replace(/\n$/, ''))
  useLayoutEffect(() => { if (box.current && pinned.current) box.current.scrollTop = box.current.scrollHeight })
  const state = board.installing ? 'running' : error || board.ok === false ? 'failed' : 'done'
  return (
    <div className="nb-env-run" data-state={state}>
      <div className="nb-env-run-head" role="status">
        <span className="nb-dot" data-state={board.installing ? 'busy' : board.ok === false ? 'dead' : 'idle'} aria-hidden="true" />
        <span className="nb-env-run-label">{board.installing ? 'Installing… ' + secs + ' s' : state === 'failed' ? 'Install failed' : 'Install finished'}</span>
        {board.installing && <button type="button" className="nb-btn" onClick={onCancel}>{Icons.stop}Cancel</button>}
      </div>
      {board.log && (
        <pre ref={box} className="nb-env-log" aria-label="Install log"
          onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4 }}>
          {spans.map((s, j) => { const c = ansiClass(s); return c ? <span key={j} className={c}>{s.text}</span> : s.text })}
        </pre>
      )}
      {error && !board.installing && <p className="nb-env-note" data-error="" role="alert">{error}</p>}
    </div>
  )
}

/** The notebook's file: where it is, Reveal in Finder, Rename and Save. */
export function FilePanel({ path, save, onReveal, onRename, onSave }: {
  path: string
  save: { save: SaveState; saveError: string | null; unsent: boolean }
  onReveal: () => void
  onRename: () => void
  onSave: () => void
}) {
  const saved = saveLine(save)
  return (
    <div className="nb-env nb-file" role="dialog" aria-label="Notebook file">
      <div className="nb-env-head">
        <span className="nb-env-title" title={fileName(path)}>{fileName(path)}</span>
        <span className="nb-env-kind">{saved.text}</span>
      </div>
      <p className="nb-env-path nb-file-path" title={path}>{'\u200e' + path}</p>
      {saved.detail && <p className="nb-env-note" data-error={saved.state === 'error' ? '' : undefined}>{saved.detail}</p>}
      <footer className="nb-file-actions">
        <button type="button" className="nb-btn" onClick={onReveal}>{Icons.folder}Reveal in Finder</button>
        <button type="button" className="nb-btn" onClick={onRename}>Rename<kbd>F2</kbd></button>
        <button type="button" className="nb-btn" onClick={onSave}>Save<kbd>⌘S</kbd></button>
      </footer>
    </div>
  )
}

/** The board's Python: its version, where it lives, its packages, Add package, Restart, and the own-environment switch. */
export function EnvPanel({ boardId, board, onRestart }: { boardId: string; board: BoardState; onRestart: () => void }) {
  const [env, setEnv] = useState<EnvInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pkg, setPkg] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => envInfo(boardId).then(setEnv, (err) => setError(errorText(err)))
  // read again once an install or a preparation finishes
  useEffect(() => { if (!board.installing) void load() }, [boardId, board.installing])

  const add = async (e: FormEvent) => {
    e.preventDefault()
    const packages = pkg.split(/[\s,]+/).filter(Boolean)
    if (!packages.length) return
    setBusy(true)
    setError(null)
    const r = await installPackages(boardId, packages)
    setBusy(false)
    if (r.ok) setPkg('')
    else setError(r.error ?? 'The install failed')
    void load()
  }
  const own = env?.kind === 'own'
  const toggleOwn = async () => {
    setBusy(true)
    setError(null)
    try { setEnv(await setOwnEnv(boardId, !own)) } catch (err) { setError(errorText(err)) }
    setBusy(false)
  }
  const working = busy || board.installing

  return (
    <div className="nb-env" role="dialog" aria-label="Python environment">
      <div className="nb-env-head">
        <span className="nb-env-title">{env?.python ? 'Python ' + env.python : 'Python'}</span>
        <span className="nb-env-kind">{env ? KIND[env.kind] : 'Loading…'}</span>
      </div>
      {env && <p className="nb-env-path" title={env.dir}>{'\u200e' + env.dir}</p>}
      <form className="nb-env-add" onSubmit={add}>
        <input value={pkg} onChange={(e) => setPkg(e.target.value)} placeholder="Add a package, like scikit-learn" aria-label="Package to add"
          spellCheck={false} autoCapitalize="off" autoCorrect="off" disabled={working} />
        <button type="submit" className="nb-env-submit" disabled={!pkg.trim() || working}>Add</button>
      </form>
      {env && <p className="nb-env-note">Installs are saved to {fileName(env.manifest)}</p>}
      {(board.log || error) && <InstallLog board={board} error={error} onCancel={() => void cancelInstall(boardId)} />}
      {env && (env.packages.length
        ? <ul className="nb-env-pkgs">{env.packages.map((p) => <li key={p.name}><span>{p.name}</span><span>{p.version}</span></li>)}</ul>
        : <p className="nb-env-note">{env.ready ? 'No packages yet' : 'Made on the first run'}</p>)}
      <footer className="nb-env-foot">
        {env && env.kind !== 'project' && (
          <label className="nb-switch">
            <input type="checkbox" role="switch" checked={own} disabled={working} onChange={() => void toggleOwn()} />
            Use own environment
          </label>
        )}
        <button type="button" className="nb-btn" onClick={onRestart}>{Icons.refresh}Restart</button>
      </footer>
    </div>
  )
}

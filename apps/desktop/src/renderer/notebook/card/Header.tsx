// The notebook card's header: its title, the board kernel's state as a dot and one line (uv's log while Python is being
// prepared), and the kernel's tools: Run all, Interrupt, Restart and the Environment panel, where packages are added and
// a scratch board can opt into an environment of its own.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { EnvInfo, KernelState } from '../../../shared/notebook'
import { termText } from '../../../shared/streamText'
import { MorphTooltip } from '../../components/MorphTooltip'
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

export function Header({ title, path, board, terminal, onRunAll, onInterrupt, onRestart, onEnv, onTerminal }: {
  title: string
  path: string | undefined
  board: BoardState
  onRunAll: () => void
  onInterrupt: () => void
  onRestart: () => void
  onEnv: () => void
  /** The terminal panel is open. */
  terminal: boolean
  onTerminal: () => void
}) {
  const state = board.kernel?.state ?? 'off'
  const line = kernelLine(board)
  return (
    <header className="nb-head">
      <span className="nb-dot" data-state={state} aria-hidden="true" />
      <span className="nb-title" title={path}>{title}</span>
      <span className="nb-status" data-log={line.log || undefined} role="status" title={line.text}>{line.text}</span>
      <MorphTooltip className="nb-tools" side="bottom" aria-label="Notebook"
        tools={[
          { id: 'runAll', label: 'Run all', icon: NbIcons.runAll },
          { id: 'interrupt', label: 'Interrupt', icon: Icons.stop, disabled: state !== 'busy' },
          { id: 'restart', label: 'Restart', icon: Icons.refresh, disabled: state === 'off' || state === 'preparing' },
          { id: 'terminal', label: terminal ? 'Hide terminal' : 'Terminal', shortcut: '⌃`', icon: NbIcons.terminal },
          { id: 'env', label: 'Environment', icon: NbIcons.box },
        ]}
        onValueChange={(id) => (id === 'runAll' ? onRunAll() : id === 'interrupt' ? onInterrupt() : id === 'restart' ? onRestart() : id === 'terminal' ? onTerminal() : onEnv())} />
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

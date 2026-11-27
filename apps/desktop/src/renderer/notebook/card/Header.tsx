// The notebook card's header: its title, the board kernel's state as a dot and one line (uv's log while Python is being
// prepared), and the kernel's tools: Run all, Interrupt, Restart and the Environment panel, where packages are added and
// a scratch board can opt into an environment of its own.
import { useEffect, useState, type FormEvent } from 'react'
import type { EnvInfo, KernelState } from '../../../shared/notebook'
import { MorphTooltip } from '../../components/MorphTooltip'
import { Icons } from '../../ui/icons'
import { NbIcons } from './icons'
import { envInfo, errorText, installPackages, setOwnEnv, type BoardState } from './store'

const STATUS: Record<KernelState, string> = {
  off: 'Starts on first run', preparing: 'Preparing Python…', starting: 'Starting Python…', idle: 'Ready', busy: 'Running…', restarting: 'Restarting…', dead: 'Python stopped',
}
const KIND: Record<EnvInfo['kind'], string> = { project: "The project's .venv", default: 'Shared scratch environment', own: "This board's own environment" }

/** The header's status line: uv's latest line while it works, else the kernel's state. */
export function kernelLine(b: BoardState): { text: string; log: boolean } {
  const state = b.kernel?.state ?? 'off'
  if ((state === 'preparing' || b.installing) && b.log.length) return { text: b.log.at(-1)!, log: true }
  if (state === 'dead' && b.kernel?.detail) return { text: b.kernel.detail, log: false }
  return { text: STATUS[state], log: false }
}

export function Header({ title, path, board, onRunAll, onInterrupt, onRestart, onEnv }: {
  title: string
  path: string | undefined
  board: BoardState
  onRunAll: () => void
  onInterrupt: () => void
  onRestart: () => void
  onEnv: () => void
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
          { id: 'env', label: 'Environment', icon: NbIcons.box },
        ]}
        onValueChange={(id) => (id === 'runAll' ? onRunAll() : id === 'interrupt' ? onInterrupt() : id === 'restart' ? onRestart() : onEnv())} />
    </header>
  )
}

const fileName = (p: string) => p.split(/[\\/]/).pop() || p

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
      {(board.installing || error) && <pre className="nb-env-log" data-error={error ? '' : undefined}>{error ?? board.log.slice(-6).join('\n')}</pre>}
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

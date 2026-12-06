import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { DryRun, LandResult, ProjectSummary, WorktreeStorage, WorktreeSummary } from '../../bridge/types'
import '../styles/changes.css'

const desktop = window.fridayDesktop
const ipcError = (err: unknown) => String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const num = new Intl.NumberFormat()
const files = (n: number) => num.format(n) + (n === 1 ? ' file' : ' files')
const STATUS: Record<WorktreeSummary['status'], string> = {
  creating: 'Setting up', ready: 'Open', merged: 'Merged', discarded: 'Discarded', removed: 'Removed', missing: 'Folder missing',
}
const PR: Record<NonNullable<WorktreeSummary['prState']>, string> = { open: 'PR open', merged: 'PR merged', closed: 'PR closed' }

function bytes(n: number) {
  if (n < 1024 ** 2) return num.format(Math.max(0, Math.round(n / 1024))) + ' KB'
  if (n < 1024 ** 3) return num.format(Math.round(n / 1024 ** 2)) + ' MB'
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(n / 1024 ** 3) + ' GB'
}

/** What the last action on a card said: a refusal in a sentence, or a pull request's address. */
type Note = { ok: boolean; text: string; url?: string; files?: string[] }
type Land = 'merge' | 'openPr' | 'discard' | 'undoMerge'

/**
 * A project's open changes: one card per worktree, with the merge dry run, Merge into <branch>, Open PR and Discard.
 * Anchored to the group's change count. Not a modal: it closes on Escape and on a press outside it.
 */
export function Changes({ project, x, y, onClose }: { project: ProjectSummary; x: number; y: number; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [items, setItems] = useState<WorktreeSummary[] | null>(null)
  const [dry, setDry] = useState<Record<string, DryRun | 'checking'>>({})
  const [notes, setNotes] = useState<Record<string, Note>>({})
  const [landed, setLanded] = useState<WorktreeSummary[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [storage, setStorage] = useState<WorktreeStorage | null>(null)
  const [cleaning, setCleaning] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect()
    setPos({ left: Math.max(8, Math.min(x, innerWidth - r.width - 8)), top: y + r.height > innerHeight - 8 ? Math.max(8, innerHeight - r.height - 8) : y })
  }, [x, y, items, landed.length])
  useEffect(() => ref.current?.focus(), [])

  const close = useCallback(onClose, [onClose])
  useEffect(() => {
    const down = (e: Event) => { if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.proj-badge')) close() }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [close])

  const load = useCallback(async () => {
    if (!desktop) return
    try {
      const [list, st] = await Promise.all([desktop.projects.worktrees({ projectId: project.id }), desktop.projects.storage()])
      setItems(list)
      setStorage(st)
      setError(null)
      const check = list.filter((w) => w.status === 'ready' && w.onDisk)
      setDry(Object.fromEntries(check.map((w) => [w.id, 'checking' as const])))
      await Promise.all(check.map(async (w) => {
        const r = await desktop.projects.dryRun(w.id).catch((err): DryRun => ({ clean: false, files: [], target: null, message: ipcError(err) }))
        setDry((d) => ({ ...d, [w.id]: r }))
      }))
    } catch (err) {
      setError(ipcError(err))
    }
  }, [project.id])
  useEffect(() => { void load() }, [load, project.openWorktrees, project.updatedAt])

  const land = async (w: WorktreeSummary, kind: Land) => {
    if (!desktop) return
    setBusy(w.id)
    setConfirm(null)
    let r: LandResult
    try { r = await desktop.projects[kind](w.id) } catch (err) { r = { ok: false, reason: 'error', message: ipcError(err) } }
    setBusy(null)
    setNotes((n) => {
      const next = { ...n }
      delete next[w.id]
      if (!r.ok) next[w.id] = { ok: false, text: r.message, files: r.files }
      else if (r.url) next[w.id] = { ok: true, text: 'Pull request', url: r.url }
      return next
    })
    if (r.ok && kind === 'merge') setLanded((l) => [r.worktree, ...l.filter((x) => x.id !== w.id)])
    if (r.ok && kind === 'undoMerge') setLanded((l) => l.filter((x) => x.id !== w.id))
    await load()
  }

  const cleanUp = async () => {
    if (!desktop) return
    setCleaning('…')
    try {
      const { removed } = await desktop.projects.cleanUp()
      setCleaning(removed ? 'Removed ' + num.format(removed) + (removed === 1 ? ' folder' : ' folders') : 'Nothing to clean up')
    } catch (err) {
      setCleaning(ipcError(err))
    }
    setStorage(await desktop.projects.storage().catch(() => null))
  }

  // Escape works wherever the focus is: a disabled or removed button (Clean up, Undo merge) drops it to the page
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (confirm) setConfirm(null)
      else close()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [confirm, close])
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => e.stopPropagation()

  const open = items ?? []
  return createPortal(
    <div ref={ref} className="changes" role="dialog" aria-label={'Changes in ' + project.title} tabIndex={-1} onKeyDown={onKey}
      style={{ left: pos.left, top: pos.top, transformOrigin: `${x - pos.left}px ${y - pos.top}px` }} onContextMenu={(e) => e.preventDefault()}>
      <div className="changes-head">
        <h2>Changes</h2>
        <span className="changes-project" dir="auto" title={project.rootPath}>{project.title}</span>
      </div>
      <div className="changes-list">
        {landed.map((w) => (
          <div key={w.id} className="wt-landed" data-id={w.id}>
            <p className="wt-landed-text"><span className="wt-ok">Merged</span> <span dir="auto">{w.title || w.branch}</span></p>
            {w.undoable && <button className="btn" data-quiet="" disabled={busy === w.id} onClick={() => void land(w, 'undoMerge')}>Undo merge</button>}
            {notes[w.id] && !notes[w.id].ok && <p className="wt-note" role="alert">{notes[w.id].text}</p>}
          </div>
        ))}
        {open.map((w) => {
          const d = dry[w.id]
          const note = notes[w.id]
          const done = d && d !== 'checking' ? d : null
          const target = done?.target ?? w.targetBranch ?? 'the checkout'
          const conflict = done && !done.clean ? (done.files.length ? done.files : null) : !done ? w.conflictFiles : null
          const working = busy === w.id
          return (
            <section key={w.id} className="wt-card" data-id={w.id} data-status={w.status} aria-busy={working || undefined} aria-labelledby={'wt-' + w.id}>
              <h3 id={'wt-' + w.id} className="wt-title" dir="auto">{w.title || w.branch}</h3>
              <div className="wt-meta">
                <code className="wt-branch" title={w.branch}>{w.branch}</code>
                <span className="wt-chip" data-status={w.status}>{STATUS[w.status]}</span>
                {w.prState && <span className="wt-chip" data-pr={w.prState}>{PR[w.prState]}</span>}
              </div>
              <p className="wt-stat">
                {w.files === 0 ? 'No changes yet' : <><span className="wt-add">+{num.format(w.additions)}</span> <span className="wt-del">−{num.format(w.deletions)}</span> in {files(w.files)}</>}
              </p>
              <p className="wt-check" data-state={d === 'checking' ? 'checking' : done?.clean ? 'clean' : conflict ? 'conflict' : undefined}>
                {d === 'checking' ? 'Checking the merge…'
                  : done?.clean ? 'Clean'
                  : conflict ? <>Conflict in <span className="wt-files">{conflict.join(', ')}</span></>
                  : done ? done.message
                  : w.onDisk ? '' : 'The folder is gone. The branch keeps the work.'}
              </p>
              {w.prUrl && !note?.url && <p className="wt-url"><code title="Select to copy">{w.prUrl}</code></p>}
              {note && (note.ok
                ? <p className="wt-url">{note.text}: <code title="Select to copy">{note.url}</code></p>
                : <p className="wt-note" role="alert">{note.text}{note.files?.length ? <> <span className="wt-files">{note.files.join(', ')}</span></> : null}</p>)}
              {confirm === w.id ? (
                <div className="wt-confirm" role="group" aria-label="Discard this change?">
                  <p>Discard <span dir="auto">“{w.title || w.branch}”</span>? friday removes the worktree and its branch, and keeps uncommitted files in a snapshot.</p>
                  <div className="wt-actions">
                    <button className="btn" autoFocus onClick={() => setConfirm(null)}>Cancel</button>
                    <button className="btn wt-discard-confirm" data-danger="" onClick={() => void land(w, 'discard')}>Discard</button>
                  </div>
                </div>
              ) : (
                <div className="wt-actions">
                  <button className="btn wt-merge" data-primary="" disabled={working || !done?.clean} title={'Merge ' + w.branch + ' into ' + target}
                    onClick={() => void land(w, 'merge')}>Merge into {target}</button>
                  <button className="btn wt-pr" disabled={working || w.prState === 'open'} onClick={() => void land(w, 'openPr')}>Open PR</button>
                  <button className="btn wt-discard" data-danger="" disabled={working} onClick={() => setConfirm(w.id)}>Discard</button>
                </div>
              )}
            </section>
          )
        })}
        {items && open.length === 0 && landed.length === 0 && !error && <p className="changes-empty">No open changes</p>}
        {!items && !error && <p className="changes-empty">Loading…</p>}
        {error && <p className="wt-note" role="alert">{error}</p>}
      </div>
      <div className="changes-foot" data-over={storage?.over || undefined}>
        <span className="changes-storage" title={storage?.over ? 'Worktrees use more than ' + bytes(storage.maxBytes) + ' on disk' : undefined}>
          {cleaning && cleaning !== '…' ? cleaning : storage ? num.format(storage.count) + (storage.count === 1 ? ' worktree, ' : ' worktrees, ') + bytes(storage.bytes) : ''}
        </span>
        <button className="btn changes-clean" data-quiet="" disabled={cleaning === '…'} onClick={() => void cleanUp()}>Clean up landed</button>
      </div>
    </div>,
    document.body,
  )
}

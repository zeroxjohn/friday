import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Snapshot } from '@friday/sync'
import type { AuthStatus, ShareResult } from '../../bridge/types'
import { readSpring, springTo, type SpringState } from '../agent/spring'
import { liveParts } from '../canvas/live'
import type { Element } from '../canvas/types'
import { Icons } from './icons'
import '../styles/share.css'

const desktop = window.fridayDesktop
const api = () => (desktop?.features.includes('share') ? desktop.share : null)
const DAY = 86_400_000
const EXPIRY = [['never', 'Never'], ['1', 'In 1 day'], ['7', 'In 7 days'], ['30', 'In 30 days']] as const
type Expiry = (typeof EXPIRY)[number][0]

const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const date = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const when = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? 'today at ' + time(at) : date(at) + ' at ' + time(at))
const expiresAt = (e: Expiry) => (e === 'never' ? null : Date.now() + Number(e) * DAY)

/**
 * The Share dialog (docs/share.md, design FRID-148): a card under the Share toggle at the top right, in the agent card's
 * place and style, that scales and fades in from the toggle's corner. Two tabs: Snapshot link, a frozen copy anyone
 * with the link can view in a browser, and Live board, which is not built yet and says Soon. One link per board here:
 * Create makes it, Update link freezes the board again behind the same link, Revoke stops it at once.
 */
export function ShareDialog({ open, boardId, title, elements, onClosed, onClose }: {
  open: boolean
  boardId: string | null
  title: string
  elements: readonly Element[]
  onClosed: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLElement>(null)
  const shown = useRef<SpringState>({ x: 0, v: 0, raf: 0 })
  useLayoutEffect(() => {
    const apply = (x: number) => {
      const el = ref.current
      if (!el) return
      const t = Math.max(0, Math.min(1, x))
      el.style.opacity = t.toFixed(3)
      el.style.transform = t >= 1 ? '' : 'scale(' + (0.96 + 0.04 * t).toFixed(4) + ')'
    }
    apply(shown.current.x)
    springTo(shown.current, open ? 1 : 0, apply, { pair: readSpring('--fd-spring-fade', [420, 32]), eps: 0.002, onRest: open ? undefined : onClosed })
  }, [open])
  useEffect(() => () => cancelAnimationFrame(shown.current.raf), [])

  // Esc and a press outside close it, as the ask box does
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    const down = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest?.('.share-card, .ap-toggles')) onClose() }
    addEventListener('keydown', key)
    addEventListener('pointerdown', down, true)
    return () => { removeEventListener('keydown', key); removeEventListener('pointerdown', down, true) }
  }, [open, onClose])

  const [auth, setAuth] = useState<AuthStatus | null>(null)
  useEffect(() => {
    if (!desktop?.features.includes('auth')) return
    void desktop.auth.status().then(setAuth)
    return desktop.auth.onChanged(setAuth)
  }, [])
  const signedIn = auth?.state === 'signed-in'

  const [link, setLink] = useState<Snapshot | null>(null)
  const [boardRev, setBoardRev] = useState<number | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<null | 'create' | 'update' | 'save' | 'revoke'>(null)
  const [error, setError] = useState<string | null>(null)
  const [expiry, setExpiry] = useState<Expiry>('never')
  const [allowImport, setAllowImport] = useState(true)
  const [copied, setCopied] = useState(false)
  const [armed, setArmed] = useState(false)

  // the board's link, read each time the dialog opens, so "changed since" is current
  useEffect(() => {
    const s = api()
    if (!open || !boardId || !s || !signedIn) return
    let live = true
    setLoaded(false)
    void s.list(boardId).then((r) => {
      if (!live) return
      setLoaded(true)
      if (!r.ok) return setError(r.error)
      setError(null)
      setLink(r.value.snapshots[0] ?? null)
      setBoardRev(r.value.boardRev)
    })
    return () => { live = false }
  }, [open, boardId, signedIn])
  useEffect(() => { setLink(null); setError(null); setArmed(false) }, [boardId])
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])

  const run = async <T,>(what: 'create' | 'update' | 'save' | 'revoke', call: () => Promise<ShareResult<T>>, done: (v: T) => void) => {
    setBusy(what)
    setError(null)
    const r = await call()
    setBusy(null)
    if (r.ok) done(r.value)
    else setError(r.error)
  }
  const s = api()
  const create = () => s && boardId && run('create', () => s.create({ boardId, expiresAt: expiresAt(expiry), allowImport }), (v) => { setLink(v); setBoardRev(v.rev) })
  const patch = (p: { expiresAt?: number | null; allowImport?: boolean; refreeze?: true }) =>
    s && link && run(p.refreeze ? 'update' : 'save', () => s.update({ id: link.id, ...p }), (v) => { setLink(v); if (p.refreeze) setBoardRev(v.rev) })
  const revoke = () => {
    if (!armed) return setArmed(true)
    if (s && link) void run('revoke', () => s.revoke(link.id), () => { setLink(null); setArmed(false) })
  }
  const copy = async () => {
    if (!link) return
    await navigator.clipboard.writeText(link.url)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const live = liveParts(elements)
  const changed = !!link && boardRev !== null && boardRev > link.rev
  const linkExpiry = link?.expiresAt ?? null

  return (
    <section ref={ref} className="share-card panel" role="dialog" aria-label={`Share “${title}”`} data-open={open || undefined}>
      <h2 className="share-title">Share “{title}”</h2>
      <div className="share-tabs" role="tablist">
        <button className="share-tab" role="tab" aria-selected="true">
          {Icons.link}<span><b>Snapshot link</b><small>Frozen copy, view only</small></span>
        </button>
        <button className="share-tab" role="tab" aria-selected="false" aria-disabled="true" title="Live boards are coming soon">
          {Icons.users}<span><b>Live board <span className="share-soon">Soon</span></b><small>Edit together, live</small></span>
        </button>
      </div>

      {!signedIn ? (
        <>
          <p className="share-lede">Sign in to friday to freeze this board into a link that opens in any browser.</p>
          <button className="btn share-wide" data-primary onClick={() => void desktop?.auth.signIn()} disabled={auth?.state === 'signing-in'}>
            {auth?.state === 'signing-in' ? 'Finish signing in in your browser…' : 'Sign in'}
          </button>
        </>
      ) : !link ? (
        <>
          <p className="share-lede">Freeze this board into a link. People open it in any browser, no friday needed. Later edits stay private until you update the link.</p>
          <button className="btn share-wide" data-primary onClick={create} disabled={!loaded || !!busy || !boardId}>
            {Icons.frozen}{busy === 'create' ? 'Freezing…' : 'Create snapshot link'}
          </button>
          <Settings expiry={<select aria-label="Expires" value={expiry} onChange={(e) => setExpiry(e.target.value as Expiry)}>{EXPIRY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
            expiryNote="The link stops working after this" allowImport={allowImport} onImport={setAllowImport} />
        </>
      ) : (
        <>
          <div className="share-link">
            <span className="share-url" title={link.url}><span className="share-host">{link.url.replace(/[^/]+$/, '').replace(/^https?:\/\//, '')}</span>{link.id}</span>
            <button className="btn" data-primary onClick={() => void copy()}>{copied ? Icons.check : Icons.copy}{copied ? 'Copied' : 'Copy link'}</button>
          </div>
          <p className="share-meta"><span className="share-dot" />Anyone with the link can view · frozen {when(link.frozenAt)}</p>
          {changed && (
            <div className="share-changed">
              <span><b>The board changed since {time(link.frozenAt)}</b>The link still shows the old version.</span>
              <button className="btn" onClick={() => patch({ refreeze: true })} disabled={!!busy}>{Icons.refresh}{busy === 'update' ? 'Updating…' : 'Update link'}</button>
            </div>
          )}
          <Settings
            expiry={<select aria-label="Expires" value={linkExpiry === null ? 'never' : 'at'} disabled={!!busy}
              onChange={(e) => patch({ expiresAt: expiresAt(e.target.value as Expiry) })}>
              {linkExpiry !== null && <option value="at" hidden>{date(linkExpiry).replace(/, \d{4}$/, '')}</option>}
              {EXPIRY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>}
            expiryNote={linkExpiry === null ? 'The link stops working after this' : date(linkExpiry)}
            allowImport={link.allowImport} onImport={(v) => patch({ allowImport: v })} />
        </>
      )}

      {error && <p className="share-error" role="alert">{error}</p>}
      {(live || link) && (
        <div className="share-foot">
          <span className="share-note">{live && <>{Icons.frozen}{live} show as still images.</>}</span>
          {link && <button className="btn" data-quiet data-danger data-armed={armed || undefined} onClick={revoke} disabled={!!busy}>{busy === 'revoke' ? 'Revoking…' : armed ? 'Revoke link?' : 'Revoke'}</button>}
        </div>
      )}
    </section>
  )
}

function Settings({ expiry, expiryNote, allowImport, onImport }: { expiry: React.ReactNode; expiryNote: string; allowImport: boolean; onImport: (v: boolean) => void }) {
  return (
    <div className="share-rows">
      <label className="share-row">
        <span className="share-ic">{Icons.clock}</span>
        <span className="share-tx"><b>Expires</b><span>{expiryNote}</span></span>
        {expiry}
      </label>
      <label className="share-row">
        <span className="share-ic">{Icons.importFile}</span>
        <span className="share-tx"><b>Allow “Import a copy”</b><span>friday users can save their own copy</span></span>
        <input type="checkbox" role="switch" className="share-switch" checked={allowImport} onChange={(e) => onImport(e.target.checked)} />
      </label>
    </div>
  )
}

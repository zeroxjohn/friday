import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { BoardPeople, ShareLink } from '@friday/sync'
import type { AuthStatus, ShareResult } from '../../bridge/types'
import { readSpring, springTo, type SpringState } from '../agent/spring'
import { Avatar, nameOf, type AvatarPerson } from './Avatar'
import { Icons } from './icons'
import { fakeShare, shareApi } from './shareBridge'
import '../styles/share.css'

const desktop = window.fridayDesktop
type Busy = null | 'people' | 'invite' | 'remove' | 'switch' | 'copy' | 'leave'

/**
 * The Share card (docs/share-v2.md, plans/sharing-v2.md): under the Share toggle at the top right, in the agent card's
 * place and style, scaled and faded from the toggle's corner. Three flows and no descriptions (John, 2026-12-02, layout 3
 * "Access"): invite by email, with the people below; "Anyone with the link" as the last person, View / Edit for the owner
 * (joinByLink); then the online and offline links as two copy buttons. Someone who is not the owner sees the people,
 * "Anyone with the link" with its value as text, the online link and Leave board.
 */
export function ShareDialog({ open, boardId, title, here, onLeave, onClosed, onClose }: {
  open: boolean
  boardId: string | null
  title: string
  /** The user ids on the board now (sync.presence). */
  here: ReadonlySet<string>
  /** Leave board: the page takes the board off this device after share.leave. */
  onLeave: (boardId: string) => Promise<ShareResult<null>>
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

  const [auth, setAuth] = useState<AuthStatus | null>(() => (fakeShare() ? { state: 'signed-in', user: fakeShare()!.me, persisted: true } : null))
  useEffect(() => {
    if (fakeShare() || !desktop?.features.includes('auth')) return
    void desktop.auth.status().then(setAuth)
    return desktop.auth.onChanged(setAuth)
  }, [])
  const signedIn = auth?.state === 'signed-in'

  const [people, setPeople] = useState<BoardPeople | null>(null)
  const [link, setLink] = useState<ShareLink | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [copied, setCopied] = useState<null | 'online' | 'offline'>(null)
  const [armed, setArmed] = useState<null | 'leave'>(null)

  // who is on the board and its offline link, read each time the card opens
  useEffect(() => {
    const s = shareApi()
    if (!open || !boardId || !s || !signedIn) return
    let live = true
    setBusy('people')
    void Promise.all([s.people(boardId), s.link(boardId)]).then(([p, l]) => {
      if (!live) return
      setBusy(null)
      if (!p.ok) return setError(p.error)
      setError(null)
      setPeople(p.value)
      // a member cannot read the link; the card has no Offline copy row for a member
      setLink(l.ok ? l.value : null)
    })
    return () => { live = false }
  }, [open, boardId, signedIn])
  useEffect(() => { setPeople(null); setLink(null); setError(null); setArmed(null); setEmail('') }, [boardId])
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(null), 3000)
    return () => clearTimeout(t)
  }, [armed])
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(null), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const run = async <T,>(what: Busy, call: () => Promise<ShareResult<T>>, done: (v: T) => void) => {
    setBusy(what)
    setError(null)
    const r = await call()
    setBusy(null)
    if (r.ok) done(r.value)
    else setError(r.error)
  }
  const s = shareApi()
  const owner = people?.role === 'owner'
  // the owner's online link carries the board's key, so whoever opens it gets on the board (to view, or with the switch
  // on to edit); anyone else copies the plain board link, which works for the people already on it
  const boardUrl = (owner && people.joinUrl) || people?.url || null

  const invite = (e: FormEvent) => {
    e.preventDefault()
    const to = email.trim()
    if (!s || !boardId || !to) return
    void run('invite', () => s.invite({ boardId, email: to }), (v) => { setPeople(v); setEmail('') })
  }
  const remove = (who: string) => s && boardId && void run('remove', () => s.remove({ boardId, email: who }), (v) => setPeople(v))
  const setSwitch = (on: boolean) => s && boardId && void run('switch', () => s.setJoinByLink({ boardId, on }), (v) => setPeople(v))
  const copyBoard = async () => {
    if (!boardUrl) return
    await navigator.clipboard.writeText(boardUrl)
    setCopied('online')
  }
  const copyOffline = () => s && boardId && void run('copy', () => s.makeLink(boardId), async (v: ShareLink) => {
    setLink(v)
    await navigator.clipboard.writeText(v.url)
    setCopied('offline')
  })
  const leave = () => {
    if (armed !== 'leave') return setArmed('leave')
    if (boardId) void run('leave', () => onLeave(boardId), () => { setArmed(null); onClose() })
  }

  return (
    <section ref={ref} className="share-card panel" role="dialog" aria-label={'Share “' + title + '”'} data-open={open || undefined}>
      <h2 className="share-title" dir="auto">Share “{title}”</h2>
      <ShareBody auth={auth?.state ?? null} me={auth?.user?.id ?? null} people={people} link={link} here={here} busy={busy} armed={armed} copied={copied} error={error}
        email={email} onEmail={setEmail} onInvite={invite} onRemove={remove} onSwitch={setSwitch} onCopyOnline={() => void copyBoard()}
        onCopyOffline={copyOffline} onLeave={leave} />
    </section>
  )
}

export interface ShareView {
  /** null: not read yet. */
  auth: AuthStatus['state'] | null
  me: string | null
  /** null: not read yet. */
  people: BoardPeople | null
  link: ShareLink | null
  here: ReadonlySet<string>
  busy: Busy
  armed: null | 'leave'
  copied: null | 'online' | 'offline'
  error: string | null
  email: string
  onEmail(v: string): void
  onInvite(e: FormEvent): void
  onRemove(email: string): void
  onSwitch(on: boolean): void
  onCopyOnline(): void
  onCopyOffline(): void
  onLeave(): void
}

/** What the card shows for a state, without the reads and the spring: the e2e drives the whole card, vitest this. */
export function ShareBody(v: ShareView) {
  const { people, busy, armed, copied } = v
  if (v.auth !== 'signed-in') {
    return (
      <>
        <p className="share-lede">Sign in to friday to share this board.</p>
        <button className="btn share-wide" data-primary onClick={() => void desktop?.auth.signIn()} disabled={v.auth === 'signing-in'}>
          {v.auth === 'signing-in' ? 'Finish signing in in your browser…' : 'Sign in'}
        </button>
      </>
    )
  }
  const owner = people?.role === 'owner'
  const rows: { key: string; p: AvatarPerson; name: string; owner?: true; state?: string; removeAs?: string }[] = people ? [
    { key: people.owner.id, p: people.owner, name: nameOf(people.owner), owner: true },
    ...people.members.map((m) => ({ key: m.id, p: m as AvatarPerson, name: nameOf(m), removeAs: owner ? m.email : undefined })),
    ...people.invites.map((i) => ({ key: 'invite:' + i.email, p: { email: i.email } as AvatarPerson, name: i.email, state: 'Invited', removeAs: owner ? i.email : undefined })),
  ] : []
  const copyLabel = (what: 'online' | 'offline', name: string) => (
    <>{copied === what ? Icons.check : Icons.copy}<span aria-live="polite">{busy === 'copy' && what === 'offline' ? 'Copying…' : copied === what ? 'Copied' : name}</span></>
  )
  return (
    <>
      {(!people || owner) && (
        <form className="share-invite" onSubmit={v.onInvite}>
          <input type="email" className="share-email" placeholder="Add people by email" aria-label="Email to invite" value={v.email} spellCheck={false} autoComplete="off"
            maxLength={254} onChange={(e) => v.onEmail(e.target.value)} disabled={!people || busy === 'invite'} />
          <button className="btn" data-primary type="submit" disabled={!people || !v.email.trim() || !!busy}>{busy === 'invite' ? 'Inviting…' : 'Invite'}</button>
        </form>
      )}

      {people && (
        <ul className="share-people" aria-label="People on this board">
          {rows.map((r) => {
            const isHere = !!r.p.id && v.here.has(r.p.id)
            return (
              <li key={r.key} className="share-person" data-invite={r.p.id === undefined || undefined}>
                <Avatar p={r.p} size={28} here={isHere} />
                <span className="share-tx">
                  <b dir="auto" title={r.name}>{r.name}{r.p.id && r.p.id === v.me ? <span className="share-you"> (you)</span> : null}</b>
                </span>
                {r.owner && <span className="share-role">Owner</span>}
                {r.state && <span className="share-role share-state">{r.state}</span>}
                {r.removeAs && <button className="btn share-remove" data-quiet onClick={() => v.onRemove(r.removeAs!)} disabled={!!busy} aria-label={'Remove ' + r.name}>Remove</button>}
              </li>
            )
          })}
        </ul>
      )}
      {people && (
        <ul className="share-people share-access" aria-label="Anyone with the link">
          <li className="share-person share-anyone">
            <span className="share-anyone-ic">{Icons.globe}</span>
            <span className="share-tx"><b>Anyone with the link</b></span>
            {owner ? (
              <span className="share-seg" role="radiogroup" aria-label="Anyone with the link can" data-on={people.joinByLink ? 'edit' : 'view'} aria-disabled={busy === 'switch' || undefined}>
                <span className="share-seg-thumb" aria-hidden />
                {([['view', false], ['edit', true]] as const).map(([k, on]) => (
                  <button key={k} type="button" role="radio" aria-checked={people.joinByLink === on} disabled={busy === 'switch'}
                    onClick={() => { if (people.joinByLink !== on) v.onSwitch(on) }}>{k === 'view' ? 'View' : 'Edit'}</button>
                ))}
              </span>
            ) : <span className="share-role">{people.joinByLink ? 'Can edit' : 'Can view'}</span>}
          </li>
        </ul>
      )}

      {people && (
        <div className="share-links" data-one={!owner || undefined}>
          <button className="btn" data-primary data-copied={copied === 'online' || undefined} aria-label="Copy online link" onClick={v.onCopyOnline}>{copyLabel('online', 'Online link')}</button>
          {owner && (
            <button className="btn" data-copied={copied === 'offline' || undefined} aria-label="Copy offline link" disabled={!!busy} onClick={v.onCopyOffline}>{copyLabel('offline', 'Offline link')}</button>
          )}
        </div>
      )}

      {people && !owner && (
        <div className="share-foot">
          <span />
          <button className="btn" data-quiet data-danger data-armed={armed === 'leave' || undefined} onClick={v.onLeave} disabled={!!busy}>{busy === 'leave' ? 'Leaving…' : armed === 'leave' ? 'Leave board?' : 'Leave board'}</button>
        </div>
      )}

      {v.error && <p className="share-error" role="alert">{v.error}</p>}
    </>
  )
}

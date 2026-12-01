import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { BoardPeople, ShareLink } from '@friday/sync'
import type { AuthStatus, ShareResult } from '../../bridge/types'
import { readSpring, springTo, type SpringState } from '../agent/spring'
import { Avatar, nameOf, type AvatarPerson } from './Avatar'
import { Icons } from './icons'
import { fakeShare, shareApi } from './shareBridge'
import '../styles/share.css'

const desktop = window.fridayDesktop
type Busy = null | 'people' | 'invite' | 'remove' | 'switch' | 'reset' | 'copy' | 'stop' | 'leave'

/**
 * The Share card (docs/share-v2.md, plans/sharing-v2.md): under the Share toggle at the top right, in the agent card's
 * place and style, scaled and faded from the toggle's corner. One card, no tabs, no settings. Top to bottom: the email
 * field and Invite; the people on the board; Copy board link and "Anyone with the link can join"; a hairline; the
 * Offline copy row with Copy link and Stop link. A member sees the people and Copy board link, and Leave board.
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
  const [copied, setCopied] = useState<null | 'board' | 'offline'>(null)
  const [armed, setArmed] = useState<null | 'stop' | 'leave' | 'reset'>(null)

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
  // the owner copies the join link while the switch is on; everyone else, and the owner with it off, the board link
  const boardUrl = (owner && people.joinByLink && people.joinUrl) || people?.url || null

  const invite = (e: FormEvent) => {
    e.preventDefault()
    const to = email.trim()
    if (!s || !boardId || !to) return
    void run('invite', () => s.invite({ boardId, email: to }), (v) => { setPeople(v); setEmail('') })
  }
  const remove = (who: string) => s && boardId && void run('remove', () => s.remove({ boardId, email: who }), (v) => setPeople(v))
  const setSwitch = (on: boolean) => s && boardId && void run('switch', () => s.setJoinByLink({ boardId, on }), (v) => setPeople(v))
  const reset = () => {
    if (armed !== 'reset') return setArmed('reset')
    if (s && boardId) void run('reset', () => s.resetBoardLink(boardId), (v) => { setPeople(v); setArmed(null) })
  }
  const copyBoard = async () => {
    if (!boardUrl) return
    await navigator.clipboard.writeText(boardUrl)
    setCopied('board')
  }
  const copyOffline = () => s && boardId && void run('copy', () => s.makeLink(boardId), async (v: ShareLink) => {
    setLink(v)
    await navigator.clipboard.writeText(v.url)
    setCopied('offline')
  })
  const stop = () => {
    if (armed !== 'stop') return setArmed('stop')
    if (s && boardId) void run('stop', () => s.stopLink(boardId), () => { setLink(null); setArmed(null) })
  }
  const leave = () => {
    if (armed !== 'leave') return setArmed('leave')
    if (boardId) void run('leave', () => onLeave(boardId), () => { setArmed(null); onClose() })
  }

  return (
    <section ref={ref} className="share-card panel" role="dialog" aria-label={'Share “' + title + '”'} data-open={open || undefined}>
      <h2 className="share-title" dir="auto">Share “{title}”</h2>
      <ShareBody auth={auth?.state ?? null} me={auth?.user?.id ?? null} people={people} link={link} here={here} busy={busy} armed={armed} copied={copied} error={error}
        email={email} onEmail={setEmail} onInvite={invite} onRemove={remove} onSwitch={setSwitch} onReset={reset} onCopyBoard={() => void copyBoard()}
        onCopyLink={copyOffline} onStop={stop} onLeave={leave} />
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
  armed: null | 'stop' | 'leave' | 'reset'
  copied: null | 'board' | 'offline'
  error: string | null
  email: string
  onEmail(v: string): void
  onInvite(e: FormEvent): void
  onRemove(email: string): void
  onSwitch(on: boolean): void
  onReset(): void
  onCopyBoard(): void
  onCopyLink(): void
  onStop(): void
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
  const alone = !!people && people.members.length === 0 && people.invites.length === 0
  const rows: { key: string; p: AvatarPerson; name: string; owner?: true; state?: string; removeAs?: string }[] = people ? [
    { key: people.owner.id, p: people.owner, name: nameOf(people.owner), owner: true },
    ...people.members.map((m) => ({ key: m.id, p: m as AvatarPerson, name: nameOf(m), removeAs: owner ? m.email : undefined })),
    ...people.invites.map((i) => ({ key: 'invite:' + i.email, p: { email: i.email } as AvatarPerson, name: i.email, state: 'Invited · not joined yet', removeAs: owner ? i.email : undefined })),
  ] : []
  const live = v.link?.kind === 'live'
  return (
    <>
      {(!people || owner) && (
        <form className="share-invite" onSubmit={v.onInvite}>
          <input type="email" className="share-email" placeholder="Email" aria-label="Email to invite" value={v.email} spellCheck={false} autoComplete="off"
            maxLength={254} onChange={(e) => v.onEmail(e.target.value)} disabled={!people || busy === 'invite'} />
          <button className="btn" data-primary type="submit" disabled={!people || !v.email.trim() || !!busy}>{busy === 'invite' ? 'Inviting…' : 'Invite'}</button>
        </form>
      )}
      {owner && alone && <p className="share-lede">Work on this board together. Everyone you invite can edit it and sees the agent chat.</p>}

      {people && !alone && (
        <>
          <ul className="share-people" aria-label="People on this board">
            {rows.map((r) => {
              const isHere = !!r.p.id && v.here.has(r.p.id)
              const state = isHere && r.p.id !== v.me ? 'On the board now' : r.state
              return (
                <li key={r.key} className="share-person" data-invite={r.p.id === undefined || undefined}>
                  <Avatar p={r.p} size={28} here={isHere} />
                  <span className="share-tx">
                    <b dir="auto" title={r.name}>{r.name}{r.p.id && r.p.id === v.me ? <span className="share-you"> (you)</span> : null}</b>
                    {state && <span>{state}</span>}
                  </span>
                  {r.owner && <span className="share-role">Owner</span>}
                  {r.removeAs && <button className="btn share-remove" data-quiet onClick={() => v.onRemove(r.removeAs!)} disabled={!!busy} aria-label={'Remove ' + r.name}>Remove</button>}
                </li>
              )
            })}
          </ul>
          <p className="share-note">Everyone here can edit. Each person’s agent runs on their own Mac.</p>
        </>
      )}

      {people && (
        <div className="share-board-link">
          <div className="share-actions">
            <button className="btn" onClick={v.onCopyBoard}>{copied === 'board' ? Icons.check : Icons.link}{copied === 'board' ? 'Copied' : 'Copy board link'}</button>
            {owner && people.joinByLink && (
              <button className="btn" data-quiet data-armed={armed === 'reset' || undefined} onClick={v.onReset} disabled={!!busy}
                title="Old join links stop working. Nobody is removed.">{busy === 'reset' ? 'Resetting…' : armed === 'reset' ? 'Reset link?' : 'Reset link'}</button>
            )}
          </div>
          <label className="share-row">
            <span className="share-tx"><b>Anyone with the link can join</b>{!owner && <span>Only the owner can change this</span>}</span>
            <input type="checkbox" role="switch" className="share-switch" checked={people.joinByLink} disabled={!owner || busy === 'switch'}
              onChange={(e) => v.onSwitch(e.target.checked)} />
          </label>
        </div>
      )}

      {owner && (
        <div className="share-offline">
          <span className="share-tx">
            <b>Offline copy{live && <span className="share-on"><span className="share-dot" />On</span>}</b>
            <span>Anyone with this link gets the board as it is when they open it.</span>
          </span>
          <span className="share-actions">
            {v.link && <button className="btn" data-quiet data-danger data-armed={armed === 'stop' || undefined} onClick={v.onStop} disabled={!!busy}>{busy === 'stop' ? 'Stopping…' : armed === 'stop' ? 'Stop link?' : 'Stop link'}</button>}
            <button className="btn" onClick={v.onCopyLink} disabled={!!busy}>{copied === 'offline' ? Icons.check : Icons.copy}{busy === 'copy' ? 'Copying…' : copied === 'offline' ? 'Copied' : 'Copy link'}</button>
          </span>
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

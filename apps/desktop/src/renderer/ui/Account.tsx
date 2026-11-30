import { useEffect, useState } from 'react'
import type { AuthDevice, AuthStatus, SyncProblem, SyncState, SyncStatus } from '../../bridge/types'
import { inlineTitle } from '../boards/syncPage'

const api = () => (window.fridayDesktop?.features.includes('auth') ? window.fridayDesktop.auth : null)
const PLATFORM: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
/** An IPC failure as a sentence. Chromium's own network errors (net::ERR_...) are not shown raw. */
const ipcError = (err: unknown) => {
  const msg = String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  return msg.includes('net::ERR_') ? 'Offline. Try again when you are connected.' : msg
}

/** "now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(t: number, now = Date.now()) {
  const m = Math.floor((now - t) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return m + ' min ago'
  const h = Math.floor(m / 60)
  if (h < 24) return h + ' h ago'
  const d = Math.floor(h / 24)
  return d + (d === 1 ? ' day ago' : ' days ago')
}

const count = (n = 1) => n.toLocaleString()
/** One line per kind of sync problem (main/sync/engine.ts BoardProblem), by board title and count. */
const PROBLEMS: Record<string, (title: string, n: number | undefined) => string> = {
  'too-large': (t, n) => n === 1 ? `1 shape on ${t} is too large to sync and stays on this device` : `${count(n)} shapes on ${t} are too large to sync and stay on this device`,
  rejected: (t) => `${t}: the server refused the last change`,
  'file-too-large': (t, n) => n === 1 ? `1 file on ${t} is over 200 MB and stays on this device` : `${count(n)} files on ${t} are over 200 MB and stay on this device`,
  quota: () => 'Your 5 GB of storage is full, so new files stay on this device',
  cut: (t, n) => n === 1 ? `1 chat item on ${t} was cut to sync; this device keeps it whole` : `${count(n)} chat items on ${t} were cut to sync; this device keeps them whole`,
}
const problemLine = (p: SyncProblem, title: string) => (PROBLEMS[p.problem] ?? ((t) => `${t} does not sync in full`))(title, p.count)
const at = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

function syncLine(s: Exclude<SyncState, { state: 'off' }>, now: number) {
  switch (s.state) {
    case 'idle': {
      const when = ago(s.at, now)
      return when === 'now' ? 'Synced just now' : 'Synced ' + when
    }
    case 'syncing': return 'Syncing…'
    case 'offline': return 'Offline. Trying again at ' + at.format(s.retryAt)
    case 'blocked': return s.reason === 'other-account' ? 'This library belongs to another account, so it does not sync' : 'Update friday to keep syncing'
  }
}

/** Settings → Account, under the account: what sync is doing, then one line per board that syncs only in part. None while sync is off. */
function SyncRow() {
  const [s, setS] = useState<SyncStatus | null>(null)
  const [titles, setTitles] = useState<Map<string, string>>(new Map())
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const sync = window.fridayDesktop?.sync
    if (!sync) return
    let dead = false
    void sync.status().then((v) => { if (!dead) setS(v) })
    const off = sync.onChanged((v) => { setS(v); setNow(Date.now()) })
    return () => { dead = true; off() }
  }, [])
  const boards = s?.problems.map((p) => p.boardId).join() ?? ''
  useEffect(() => {
    if (!boards) return
    let dead = false
    void window.fridayDesktop!.boards.list().then((l) => { if (!dead) setTitles(new Map([...l.boards, ...l.trash].map((b) => [b.id, b.title]))) })
    return () => { dead = true }
  }, [boards])
  // "Synced 5 min ago" moves on while Settings stays open
  const idle = s?.engine.state === 'idle'
  useEffect(() => {
    if (!idle) return
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [idle])

  if (!s || s.engine.state === 'off') return null
  return (
    <li className="acct-row acct-sync" data-state={s.engine.state}>
      <div className="prov-account">
        <span className="prov-who">Sync</span>
        <span className="prov-status acct-sync-state">{syncLine(s.engine, now)}</span>
        {s.problems.length > 0 && (
          <ul className="acct-problems">
            {s.problems.map((p) => {
              const title = titles.get(p.boardId) ?? 'Untitled'
              return <li key={p.boardId + '/' + p.problem} title={problemLine(p, title)}>{problemLine(p, inlineTitle(title, 60))}</li>
            })}
          </ul>
        )}
      </div>
    </li>
  )
}

/** Settings → Account: the optional friday account. Signed out, it is one row and one button; friday works as before. */
export function Account() {
  const [s, setS] = useState<AuthStatus | null>(null)
  const [devices, setDevices] = useState<AuthDevice[] | null>(null)
  // the device list could not be loaded; asked again when sync is back
  const [offline, setOffline] = useState(false)
  const [again, setAgain] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const a = api()
    if (!a) return
    let dead = false
    void a.status().then((v) => { if (!dead) setS(v) })
    const off = a.onChanged((v) => setS(v))
    return () => { dead = true; off() }
  }, [])

  const signedIn = s?.state === 'signed-in'
  useEffect(() => {
    if (!signedIn) { setDevices(null); setOffline(false); return }
    let dead = false
    void api()!.devices().then((d) => { if (!dead) { setDevices(d); setOffline(d === null) } }, (err) => { if (!dead) setError(ipcError(err)) })
    return () => { dead = true }
  }, [signedIn, s?.user?.id, again])
  useEffect(() => {
    if (!offline) return
    return window.fridayDesktop?.sync?.onChanged((v) => { if (v.engine.state === 'idle') setAgain((n) => n + 1) })
  }, [offline])

  if (!s) return null
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try { await fn() } catch (err) { setError(ipcError(err)) } finally { setBusy(false) }
  }
  const a = api()!
  const others = devices?.filter((d) => !d.current) ?? []

  return (
    <section className="prov-card acct" aria-labelledby="acct-head" data-state={s.state}>
      <div className="prov-card-head" id="acct-head">Account</div>
      <ul className="prov-list">
        <li className="acct-row">
          {s.state === 'signed-in' ? (
            <>
              <div className="prov-account">
                <span className="prov-who" title={s.user?.email}>{s.user?.email}</span>
                <span className="prov-status">{s.persisted ? 'Signed in on this device' : 'Signed in until friday quits: this computer has no keychain'}</span>
              </div>
              <button type="button" className="btn" data-danger disabled={busy} onClick={() => void run(async () => setS(await a.signOut()))}>Sign out</button>
            </>
          ) : s.state === 'signing-in' ? (
            <>
              <div className="prov-account">
                <span className="prov-who">Waiting for the browser…</span>
                <span className="prov-status">Finish signing in on the page friday opened.</span>
              </div>
              <div className="acct-actions">
                <button type="button" className="btn" data-quiet onClick={() => void run(async () => setS(await a.cancel()))}>Cancel</button>
                <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => setS(await a.signIn()))}>Open again</button>
              </div>
            </>
          ) : (
            <>
              <div className="prov-account">
                <span className="prov-who">Local only</span>
                <span className="prov-status">Sign in to sync your boards across devices. Optional.</span>
              </div>
              <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => setS(await a.signIn()))}>Sign in</button>
            </>
          )}
        </li>
        {signedIn && <SyncRow />}
        {signedIn && offline && (
          <li className="acct-devices acct-devices-offline">
            <span className="acct-label">Offline. Can’t load devices</span>
          </li>
        )}
        {signedIn && devices && (
          <li className="acct-devices">
            <span className="acct-label">{devices.length === 1 ? '1 device' : devices.length + ' devices'}</span>
            <ul className="prov-list">
              {[...devices.filter((d) => d.current), ...others].map((d) => (
                <li key={d.id} className="acct-row acct-device">
                  <div className="prov-account">
                    <span className="prov-who" title={d.name}>{d.name}{d.current && <span className="acct-tag">This device</span>}</span>
                    <span className="prov-status">{(PLATFORM[d.platform] ?? d.platform) + ' · active ' + ago(d.lastSeenAt)}</span>
                  </div>
                  {!d.current && (
                    <button type="button" className="btn" data-quiet data-danger disabled={busy} aria-label={'Sign out ' + d.name}
                      onClick={() => void run(async () => setDevices(await a.revoke(d.id)))}>Sign out</button>
                  )}
                </li>
              ))}
            </ul>
          </li>
        )}
      </ul>
      {(error || s.error) && <p className="prov-roles-error acct-error" role="alert">{error ?? s.error}</p>}
    </section>
  )
}

import { useEffect, useState } from 'react'
import type { AuthDevice, AuthStatus } from '../../bridge/types'

const api = () => (window.fridayDesktop?.features.includes('auth') ? window.fridayDesktop.auth : null)
const PLATFORM: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
const ipcError = (err: unknown) => String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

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

/** Settings → Account: the optional friday account. Signed out, it is one row and one button; friday works as before. */
export function Account() {
  const [s, setS] = useState<AuthStatus | null>(null)
  const [devices, setDevices] = useState<AuthDevice[] | null>(null)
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
    if (!signedIn) { setDevices(null); return }
    let dead = false
    void api()!.devices().then((d) => { if (!dead) setDevices(d) }, (err) => { if (!dead) setError(ipcError(err)) })
    return () => { dead = true }
  }, [signedIn, s?.user?.id])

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

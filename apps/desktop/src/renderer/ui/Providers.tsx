import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import type { ProviderId, ProviderStatus, UsageWindow } from '../../bridge/types'
import { Icons } from './icons'
import { MorphTooltip } from '../components/MorphTooltip'
import { Menu, type MenuState } from './Sidebar'
import { untilReset, when, windowMeter } from './planUsage'
import '@xterm/xterm/css/xterm.css'
import '../styles/providers.css'

const desktop = window.fridayDesktop

/** The sign-in terminal under a row. starting: waiting for main; external: running in Terminal.app instead. */
interface Term { n: number; id: ProviderId; terminalId: string | null; command: string; phase: 'starting' | 'running' | 'external' | 'exited'; code: number | null; error?: string }

/** "/Users/jo/.local/bin/claude" → "~/.local/bin/claude". */
const shortPath = (p: string) => p.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, '~')

const breakUi = __DEV_TOOLS__ && new URLSearchParams(location.search).has('breakui')

/** The sign-out each CLI runs, the command a person types in their own terminal, and the product it signs out. */
const SIGN_OUT: Record<ProviderId, { command: string; cli: string; product: string }> = {
  claude: { command: 'claude auth logout', cli: 'claude', product: 'Claude Code' },
  codex: { command: 'codex logout', cli: 'codex', product: 'Codex' },
  antigravity: { command: 'agy acp --logout', cli: 'agy', product: 'Antigravity' },
}

/** An error from ipcRenderer.invoke, without Electron's "Error invoking remote method …" prefix. */
const ipcError = (err: unknown) => String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type State = 'checking' | 'missing' | 'ok' | 'out' | 'error'

/** The row's state, and its two account lines: who (the email, else the product) and what (the product and plan, or the state in words). */
function describe(s: ProviderStatus): { state: State; who: string; what: string } {
  if (s.checking && !s.checkedAt) return { state: 'checking', who: s.name, what: 'Checking…' }
  if (!s.installed) return { state: 'missing', who: s.name, what: s.checkedAt ? 'Not installed' : 'Not checked yet' }
  if (s.auth === 'signed-out') return { state: 'out', who: s.name, what: 'Signed out' }
  if (s.auth !== 'signed-in') return { state: 'error', who: s.name, what: 'Sign-in unknown' }
  const a = s.account
  if (a?.email) return { state: 'ok', who: a.email, what: [s.name, a.plan].filter(Boolean).join(' · ') }
  return { state: 'ok', who: s.name, what: a?.method === 'API key' ? 'Signed in with an API key' : 'Signed in' }
}

const SEGMENTS = 8
/** "▮▮▮▮▮▮▯▯ 76%": what is left of a plan window, as eight segments and a number. Low gets the warning hue, empty the danger hue. */
function Meter({ label, short, w, pending }: { label: string; short: string; w: UsageWindow | null; pending: boolean }) {
  const key = <span className="prov-key">{short} </span>
  if (!w) return <span className="prov-meter" data-empty="" data-pending={pending || undefined} title={pending ? 'Reading usage…' : 'No usage reported'}>
    {key}<span className="prov-segs" aria-hidden="true">{Array.from({ length: SEGMENTS }, (_, i) => <i key={i} />)}</span>
    <span className="prov-pct">{pending ? '' : '—'}</span>
  </span>
  const { left, level, text, title } = windowMeter(label, w)
  const on = Math.round((left / 100) * SEGMENTS)
  return (
    <span className="prov-meter" role="meter" aria-label={label + ' left'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} data-level={level} title={title}>
      {key}<span className="prov-segs" aria-hidden="true">{Array.from({ length: SEGMENTS }, (_, i) => <i key={i} data-on={i < on || undefined} />)}</span>
      <span className="prov-pct">{text}</span>
    </span>
  )
}

/** The product's own mark on a tile, in the ink colour. Codex has no mark here: OpenAI's is not in an open icon set. */
const MARK: Partial<Record<ProviderId, JSX.Element>> = {
  // Claude, from Simple Icons (CC0), simpleicons.org/?q=claude
  claude: <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" /></svg>,
  antigravity: <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 2c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10Z" /></svg>,
}

/**
 * Settings → General, Providers: the person's own Claude Code (and Codex with FRIDAY_ENABLE_CODEX=1) as a table. Each row has the
 * account, what is left of the plan's 5-hour and 7-day windows, when the 5-hour window resets, then Re-check, a … menu
 * (Sign out) and a chevron that opens the details (version, plan, path). A signed-out row has Sign in where the
 * meters go.
 */
export function Providers() {
  const [live, setLive] = useState<ProviderStatus[]>([])
  const [fixture, setFixture] = useState<ProviderStatus[] | null>(null)
  const [term, setTerm] = useState<Term | null>(null)
  /** The row whose Sign out waits for a yes, and the sign-out that is running or failed. */
  const [confirm, setConfirm] = useState<ProviderStatus | null>(null)
  const [out, setOut] = useState<{ bindingId: string; error: string | null } | null>(null)
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [pathEdit, setPathEdit] = useState<{ id: ProviderId; value: string; saving: boolean; error: string | null } | null>(null)
  const ref = useRef<HTMLElement>(null)
  const termRef = useRef<Term | null>(null)
  termRef.current = term
  const shown = fixture ?? live
  const codex = shown.some((s) => s.id === 'codex')
  const antigravity = shown.some((s) => s.id === 'antigravity')
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])

  const merge = useCallback((next: ProviderStatus[]) => {
    setLive((cur) => {
      const byId = new Map(cur.map((s) => [s.id, s]))
      for (const s of next) byId.set(s.id, s)
      return [...byId.values()]
    })
  }, [])

  const check = useCallback(async (id: ProviderId | 'all') => {
    if (!desktop) return
    setOut((o) => (o?.error ? null : o))
    setLive((cur) => cur.map((s) => (id === 'all' || s.id === id ? { ...s, checking: true } : s)))
    try { merge(await desktop.providers.check(id)) } catch { setLive((cur) => cur.map((s) => ({ ...s, checking: false }))) }
  }, [merge])

  useEffect(() => {
    if (!desktop || fixture) return
    let dead = false
    void desktop.providers.list().then((l) => { if (!dead) { setLive(l); void check('all') } })
    const off = desktop.providers.onChanged(merge)
    return () => { dead = true; off() }
  }, [check, merge, fixture])

  // a sign-in that is still running stops with the panel
  useEffect(() => () => { const t = termRef.current; if (t?.terminalId && t.phase === 'running') void desktop?.providers.cancel(t.terminalId) }, [])

  const signOut = async (s: ProviderStatus) => {
    setConfirm(null)
    ref.current?.focus()
    if (fixture || !desktop) return
    setOut({ bindingId: s.bindingId, error: null })
    try {
      merge([await desktop.providers.logout(s.id)])
      setOut(null)
    } catch (err) {
      setOut({ bindingId: s.bindingId, error: ipcError(err) })
    }
  }

  const signIn = (id: ProviderId) => {
    setOut(null)
    if (term?.terminalId && term.phase === 'running') void desktop?.providers.cancel(term.terminalId)
    setTerm({ n: (term?.n ?? 0) + 1, id, terminalId: null, command: '', phase: 'starting', code: null })
  }

  const toggle = (bindingId: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(bindingId)) n.add(bindingId); return n })

  const openPath = (s: ProviderStatus) => setPathEdit({ id: s.id, value: s.customExecutable ?? s.executable ?? '', saving: false, error: null })
  const savePath = async (id: ProviderId, raw: string | null) => {
    if (fixture || !desktop) return
    setPathEdit((cur) => (cur ? { ...cur, saving: true, error: null } : cur))
    try {
      merge([await desktop.providers.setPath({ id, path: raw?.trim() ? raw.trim() : null })])
      setPathEdit(null)
    } catch (err) {
      setPathEdit((cur) => (cur ? { ...cur, saving: false, error: ipcError(err) } : cur))
    }
  }

  return (
    <>
      <p id="providers-intro" className="prov-intro">
        friday runs your own {antigravity ? (codex ? 'Claude Code, Antigravity and Codex' : 'Claude Code and Antigravity') : (codex ? 'Claude Code and Codex' : 'Claude Code and its sign-in')}. It stores no keys or tokens.
      </p>
      <section ref={ref} className="prov-card" aria-labelledby="prov-count" aria-describedby="providers-intro" tabIndex={-1}>
        <div className="prov-card-head" id="prov-count">{shown.length} {shown.length === 1 ? 'connection' : 'connections'}</div>
        {shown.some((s) => describe(s).state === 'ok') && (
          <div className="prov-cols" aria-hidden="true">
            <span /><span>Account</span><span>5h left</span><span>7d left</span><span>Resets</span><span />
          </div>
        )}
        <ul className="prov-list">
          {shown.map((s) => {
            const d = describe(s)
            const signedIn = d.state === 'ok'
            const signingOut = out?.bindingId === s.bindingId && !out.error
            const busy = s.checking || signingOut || (term?.id === s.id && (term.phase === 'starting' || term.phase === 'running'))
            const u = s.usage
            const pending = signedIn && s.usageChecking && !u
            const expanded = signedIn && open.has(s.bindingId)
            const recheck = (
              <MorphTooltip
                className={'prov-recheck' + (s.checking || s.usageChecking ? ' is-checking' : '')} aria-label={s.name}
                tools={[{ id: 'recheck', label: 'Re-check', ariaLabel: 'Re-check ' + s.name, icon: Icons.refresh, disabled: busy }]}
                onValueChange={() => void check(s.id)}
              />
            )
            const reset = untilReset(u?.fiveHour?.resetsAt ?? null, now)
            const detailsId = 'prov-details-' + s.bindingId
            return (
              <li key={s.bindingId} className="prov-row" data-provider={s.id} data-state={d.state} aria-busy={s.checking || undefined}>
                <span className="prov-mark" aria-hidden="true">{MARK[s.id]}</span>
                <div className="prov-account">
                  <span className="prov-who" title={d.who}>{d.who}</span>
                  <span className="prov-status" role="status" title={d.what}>{d.what}</span>
                </div>
                {signedIn ? (
                  <>
                    <div className="prov-usage">
                      <Meter label="5-hour window" short="5h" w={u?.fiveHour ?? null} pending={pending} />
                      <Meter label="7-day window" short="7d" w={u?.sevenDay ?? null} pending={pending} />
                      <span className="prov-reset" title={u?.fiveHour?.resetsAt ? '5-hour window resets ' + when(u.fiveHour.resetsAt) : undefined}>
                        <span className="prov-key">Resets </span>{reset ?? (pending ? '' : '—')}
                      </span>
                    </div>
                    <div className="prov-actions">
                      {recheck}
                      <button className="sb-icon prov-more" aria-label={'More for ' + s.name} aria-haspopup="menu" disabled={busy} onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect()
                        setMenu({
                          x: r.right - 196, y: r.bottom + 4, returnFocus: e.currentTarget,
                          items: [
                            { label: 'Set CLI path…', run: () => openPath(s) },
                            { label: signingOut ? 'Signing out…' : 'Sign out', danger: true, run: () => setConfirm(s) },
                          ],
                        })
                      }}>{Icons.more}</button>
                      <button className="sb-icon prov-expand" aria-label={'Details for ' + s.name} aria-expanded={expanded} aria-controls={detailsId} onClick={() => toggle(s.bindingId)}>{Icons.chevronDown}</button>
                    </div>
                  </>
                ) : (
                  // not signed in: no columns, just Re-check, Path (custom binary) and the one thing to do next
                  <div className="prov-actions" data-cta="">
                    {recheck}
                    <button className="btn" data-quiet="" disabled={busy} onClick={() => openPath(s)} aria-label={'Set CLI path for ' + s.name}>Path</button>
                    {s.installed && d.state !== 'checking' && (
                      <button className="btn" data-primary="" disabled={busy} onClick={() => signIn(s.id)} aria-label={'Sign in to ' + s.name}>Sign in</button>
                    )}
                    {d.state === 'missing' && s.checkedAt && <a className="btn" href={s.install.url} target="_blank" rel="noreferrer">Install guide</a>}
                  </div>
                )}
                {(s.problem || (out?.bindingId === s.bindingId && out.error) || u?.error || (d.state === 'missing' && s.checkedAt)) && (
                  <div className="prov-notes">
                    {s.problem && <p className="prov-problem">{s.problem}</p>}
                    {out?.bindingId === s.bindingId && out.error && <p className="prov-problem" role="alert">{out.error}</p>}
                    {signedIn && u?.error && <p className="prov-note">Usage unavailable: {u.error}</p>}
                    {d.state === 'missing' && s.checkedAt && <p className="prov-install"><code title={s.install.command}>{s.install.command}</code></p>}
                  </div>
                )}
                {expanded && (
                  <dl className="prov-details" id={detailsId}>
                    {s.version && <><dt>Version</dt><dd className="prov-version">{s.version}</dd></>}
                    {s.account?.plan && <><dt>Plan</dt><dd>{s.account.plan}</dd></>}
                    {s.account?.method && <><dt>Signed in with</dt><dd>{s.account.method}</dd></>}
                    {s.account?.org && <><dt>Organization</dt><dd>{s.account.org}</dd></>}
                    {u?.sevenDay?.resetsAt && <><dt>7-day resets</dt><dd>{when(u.sevenDay.resetsAt)}</dd></>}
                    {s.executable && <><dt>Path</dt><dd className="prov-path">{shortPath(s.executable)}{s.customExecutable ? ' (custom)' : ''}</dd></>}
                  </dl>
                )}
                {pathEdit?.id === s.id && (
                  <form className="prov-path-form" onSubmit={(e) => { e.preventDefault(); void savePath(s.id, pathEdit.value) }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setPathEdit(null) } }}>
                    <input type="text" className="prov-path-input" aria-label={s.name + ' CLI path'} placeholder="Auto-detect on PATH" value={pathEdit.value}
                      disabled={pathEdit.saving} autoFocus onChange={(e) => setPathEdit((c) => c && { ...c, value: e.target.value })} />
                    <button type="submit" className="btn" data-primary="" disabled={pathEdit.saving}>{pathEdit.saving ? 'Checking…' : 'Save'}</button>
                    {s.customExecutable && <button type="button" className="btn" data-quiet="" disabled={pathEdit.saving} onClick={() => void savePath(s.id, null)}>Auto</button>}
                    <button type="button" className="btn" data-quiet="" disabled={pathEdit.saving} onClick={() => setPathEdit(null)}>Cancel</button>
                    {pathEdit.error && <p className="prov-problem" role="alert">{pathEdit.error}</p>}
                  </form>
                )}
                {term?.id === s.id && <LoginTerminal key={term.n} term={term} setTerm={setTerm} status={s} />}
              </li>
            )
          })}
        </ul>
      </section>
      {menu && <Menu {...menu} onClose={() => { menu.returnFocus?.focus?.(); setMenu(null) }} />}
      {confirm && <SignOutConfirm s={confirm} onCancel={() => { setConfirm(null); ref.current?.focus() }} onConfirm={() => void signOut(confirm)} />}
      {breakUi && (
        <div className="dev-toggle" role="group" aria-label="break-ui data" style={{ zIndex: 11 }}>
          {(['live', 'demo', 'worst', 'fresh'] as const).map((k) => (
            <button key={k} onClick={async () => {
              const f = await import('../dev/fixtures')
              setFixture(k === 'live' ? null : k === 'demo' ? f.demoProviders() : k === 'worst' ? f.worstProviders() : f.freshProviders())
            }}>{k === 'live' ? 'Live' : k === 'demo' ? 'Demo data' : k === 'worst' ? 'Worst case' : 'Never checked'}</button>
          ))}
        </div>
      )}
    </>
  )
}

/**
 * "Sign out of Claude Code?" The CLI keeps one login for every app and terminal on this computer, so its sign-out
 * reaches all of them. The dialog says so before anything runs. Cancel has the focus; Escape and the scrim cancel.
 */
function SignOutConfirm({ s, onCancel, onConfirm }: { s: ProviderStatus; onCancel(): void; onConfirm(): void }) {
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => cancel.current?.focus(), [])
  const { command, cli, product } = SIGN_OUT[s.id]
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); onCancel() }
  }
  return (
    <div className="scrim prov-confirm-scrim" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="dialog prov-confirm" role="alertdialog" aria-modal="true" aria-labelledby="prov-confirm-title" aria-describedby="prov-confirm-body" onKeyDown={onKey}>
        <h2 id="prov-confirm-title">Sign out of {s.name}?</h2>
        <div id="prov-confirm-body">
          <p>This signs {product} out everywhere on this computer, not only in friday. When you use <code>{cli}</code> in a terminal, it is signed out too.</p>
          <p>{s.account?.email ? <>Account: <span className="prov-confirm-account">{s.account.email}</span>. </> : null}friday runs <code>{command}</code>. To use {product} again, sign in again.</p>
        </div>
        <div className="prov-confirm-actions">
          <button ref={cancel} className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn" data-danger="" onClick={onConfirm}>Sign out</button>
        </div>
      </div>
    </div>
  )
}

function LoginTerminal({ term, setTerm, status }: { term: Term; setTerm(fn: (t: Term | null) => Term | null): void; status: ProviderStatus }) {
  const host = useRef<HTMLDivElement>(null)
  const idRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (!desktop) return
    let dead = false
    const offs: (() => void)[] = []
    void (async () => {
      const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/addon-web-links')])
      if (dead || !host.current) return
      const css = getComputedStyle(host.current)
      const v = (n: string) => css.getPropertyValue(n).trim()
      const t = new Terminal({
        fontFamily: '"Geist Mono", ui-monospace, Menlo, monospace', fontSize: 12, lineHeight: 1.25, cursorBlink: true, convertEol: false,
        scrollback: 2000, allowProposedApi: false,
        theme: { background: v('--term-bg'), foreground: v('--fd-ink'), cursor: v('--fd-ink'), cursorAccent: v('--term-bg'), selectionBackground: v('--fd-selection') },
      })
      const fit = new FitAddon()
      t.loadAddon(fit)
      t.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank')))
      t.open(host.current)
      // measure with Geist Mono itself: a fit against the fallback font gives one column too many
      await document.fonts.load('12px "Geist Mono"').catch(() => {})
      if (dead) return t.dispose()
      fit.fit()
      t.focus()
      offs.push(() => t.dispose())
      offs.push(desktop.providers.onData((e) => { if (e.terminalId === idRef.current) t.write(e.data) }))
      offs.push(desktop.providers.onExit((e) => {
        if (e.terminalId !== idRef.current) return
        t.write('\r\n')
        setTerm((cur) => (cur && cur.terminalId === e.terminalId ? { ...cur, phase: 'exited', code: e.code } : cur))
      }))
      const sub = t.onData((data) => { if (idRef.current) desktop.providers.input({ terminalId: idRef.current, data }) })
      offs.push(() => sub.dispose())
      const ro = new ResizeObserver(() => {
        fit.fit()
        if (idRef.current) desktop.providers.resize({ terminalId: idRef.current, cols: t.cols, rows: t.rows })
      })
      ro.observe(host.current)
      offs.push(() => ro.disconnect())
      try {
        const r = await desktop.providers.login({ id: term.id, cols: t.cols, rows: t.rows })
        if (dead) { if (r.mode === 'terminal') void desktop.providers.cancel(r.terminalId); return }
        if (r.mode === 'terminal') idRef.current = r.terminalId
        setTerm((cur) => cur && { ...cur, command: r.command, terminalId: r.mode === 'terminal' ? r.terminalId : null, phase: r.mode === 'terminal' ? 'running' : 'external' })
      } catch (err) {
        setTerm((cur) => cur && { ...cur, phase: 'exited', error: ipcError(err) })
      }
    })()
    return () => { dead = true; offs.forEach((f) => f()) }
  }, [])

  // signed in: the terminal has done its job
  const signedIn = term.phase === 'exited' && status.auth === 'signed-in' && !status.checking
  useEffect(() => {
    if (!signedIn) return
    const t = setTimeout(() => setTerm(() => null), 900)
    return () => clearTimeout(t)
  }, [signedIn, setTerm])

  const cancel = () => { if (term.terminalId && term.phase === 'running') void desktop?.providers.cancel(term.terminalId); setTerm(() => null) }
  const note = term.phase === 'external' ? 'Sign-in opened in Terminal. Finish it there, then press Re-check.'
    : term.error ? term.error
    : term.phase === 'exited' ? (signedIn ? 'Signed in.' : status.checking ? 'Checking sign-in…' : term.code === null ? 'Sign-in stopped.' : `Sign-in ended (exit code ${term.code}). Not signed in.`)
    : null
  return (
    // Escape belongs to the CLI, so it never reaches Settings and closes it
    <div className="prov-term" data-phase={term.phase} onKeyDown={(e) => { if (e.key === 'Escape') e.stopPropagation() }}>
      <div className="prov-term-head">
        <code>$ {term.command || '…'}</code>
        <button className="btn" data-quiet="" onClick={cancel}>{term.phase === 'running' || term.phase === 'starting' ? 'Cancel' : 'Close'}</button>
      </div>
      <div className="prov-term-screen" ref={host} hidden={term.phase === 'external'} aria-label={'Terminal: ' + (term.command || 'sign-in')} />
      {note && <p className="prov-term-note" role="status">{note}</p>}
    </div>
  )
}

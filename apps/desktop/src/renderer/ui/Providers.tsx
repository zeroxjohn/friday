import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ProviderId, ProviderStatus } from '../../bridge/types'
import { Icons } from './icons'
import { MorphTooltip } from '../components/MorphTooltip'
import '@xterm/xterm/css/xterm.css'
import '../styles/providers.css'

const desktop = window.fridayDesktop

/** The sign-in terminal under a row. starting: waiting for main; external: running in Terminal.app instead. */
interface Term { n: number; id: ProviderId; terminalId: string | null; command: string; phase: 'starting' | 'running' | 'external' | 'exited'; code: number | null; error?: string }

/** "/Users/jo/.local/bin/claude" → "~/.local/bin/claude". */
export const shortPath = (p: string) => p.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, '~')

const breakUi = new URLSearchParams(location.search).has('breakui')

/** The sign-out each CLI runs, the command a person types in their own terminal, and the product it signs out. */
const SIGN_OUT: Record<ProviderId, { command: string; cli: string; product: string }> = {
  claude: { command: 'claude auth logout', cli: 'claude', product: 'Claude Code' },
  codex: { command: 'codex logout', cli: 'codex', product: 'Codex' },
}

/** An error from ipcRenderer.invoke, without Electron's "Error invoking remote method …" prefix. */
const ipcError = (err: unknown) => String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type State = 'checking' | 'missing' | 'ok' | 'out' | 'error'

/** The row's one status line, in words. The plan rides on the signed-in line instead of a chip of its own. */
function describe(s: ProviderStatus): { state: State; line: string; plan: string | null } {
  if (s.checking && !s.checkedAt) return { state: 'checking', line: 'Checking…', plan: null }
  if (!s.installed) return { state: 'missing', line: s.checkedAt ? 'Not installed' : 'Not checked yet', plan: null }
  if (s.auth === 'signed-out') return { state: 'out', line: 'Signed out', plan: null }
  if (s.auth !== 'signed-in') return { state: 'error', line: 'Sign-in unknown', plan: null }
  const a = s.account
  const line = a?.email ? 'Signed in as ' + a.email : a?.method === 'API key' ? 'Signed in with an API key' : 'Signed in'
  return { state: 'ok', line, plan: a?.plan ?? null }
}

/**
 * Settings → Providers: the person's own Claude Code (and Codex with FRIDAY_ENABLE_CODEX=1), its version, plan and
 * account, and its own sign-in and sign-out. One row per CLI: the name and version on the line the buttons sit on, one
 * status line under it. The binary's path is in the version's tooltip, not on screen.
 */
export function Providers({ onClose }: { onClose(): void }) {
  const [live, setLive] = useState<ProviderStatus[]>([])
  const [fixture, setFixture] = useState<ProviderStatus[] | null>(null)
  const [term, setTerm] = useState<Term | null>(null)
  /** The row whose Sign out waits for a yes, and the sign-out that is running or failed. */
  const [confirm, setConfirm] = useState<ProviderStatus | null>(null)
  const [out, setOut] = useState<{ bindingId: string; error: string | null } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const termRef = useRef<Term | null>(null)
  termRef.current = term
  const shown = fixture ?? live
  const codex = shown.some((s) => s.id === 'codex')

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
    ref.current?.focus()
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

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // keys typed into the terminal belong to the CLI; nothing else in friday reacts to them while settings are open
    e.stopPropagation()
    if (e.key === 'Escape' && !(e.target as HTMLElement).closest('.prov-term')) { e.preventDefault(); onClose() }
  }

  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="dialog providers" role="dialog" aria-modal="true" aria-labelledby="providers-title" aria-describedby="providers-intro" tabIndex={-1} onKeyDown={onKey}>
        <div className="prov-head">
          <h2 id="providers-title">Providers</h2>
          <button className="sb-icon prov-close" aria-label="Close" title="Close  esc" onClick={onClose}>{Icons.close}</button>
          <p id="providers-intro" className="prov-intro">
            friday runs your own {codex ? 'Claude Code and Codex' : 'Claude Code and its sign-in'}. It stores no keys or tokens.
          </p>
        </div>
        <ul className="prov-list">
          {shown.map((s) => {
            const d = describe(s)
            const signedIn = d.state === 'ok'
            const signingOut = out?.bindingId === s.bindingId && !out.error
            const busy = s.checking || signingOut || (term?.id === s.id && (term.phase === 'starting' || term.phase === 'running'))
            const where = s.executable ? shortPath(s.executable) : null
            return (
              <li key={s.bindingId} className="prov-row" data-provider={s.id} data-state={d.state} aria-busy={s.checking || undefined}>
                <div className="prov-title">
                  <span className="prov-name" title={s.name}>{s.name}</span>
                  {s.version && <span className="prov-version" title={['Version ' + s.version, where].filter(Boolean).join('\n')}>{s.version}</span>}
                </div>
                <div className="prov-actions">
                  <MorphTooltip
                    className={'prov-recheck' + (s.checking ? ' is-checking' : '')} aria-label={s.name}
                    tools={[{ id: 'recheck', label: 'Re-check', ariaLabel: 'Re-check ' + s.name, icon: Icons.refresh, disabled: busy }]}
                    onValueChange={() => void check(s.id)}
                  />
                  {s.installed && s.auth !== 'signed-in' && d.state !== 'checking' && (
                    <button className="btn" data-primary="" disabled={busy} onClick={() => signIn(s.id)} aria-label={'Sign in to ' + s.name}>Sign in</button>
                  )}
                  {signedIn && (
                    <button className="btn" disabled={busy} onClick={() => setConfirm(s)} aria-label={'Sign out of ' + s.name}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
                  )}
                </div>
                <p className="prov-status" role="status">
                  {d.line}
                  {d.plan && <span className="prov-plan"><span aria-hidden="true"> · </span>{d.plan}</span>}
                </p>
                {s.problem && <p className="prov-problem">{s.problem}</p>}
                {out?.bindingId === s.bindingId && out.error && <p className="prov-problem" role="alert">{out.error}</p>}
                {d.state === 'missing' && s.checkedAt && (
                  <p className="prov-install">
                    <code title={s.install.command}>{s.install.command}</code>
                    <a href={s.install.url} target="_blank" rel="noreferrer">Install guide</a>
                  </p>
                )}
                {term?.id === s.id && <LoginTerminal key={term.n} term={term} setTerm={setTerm} status={s} />}
              </li>
            )
          })}
        </ul>
      </div>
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
    </div>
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
    <div className="prov-term" data-phase={term.phase}>
      <div className="prov-term-head">
        <code>$ {term.command || '…'}</code>
        <button className="btn" data-quiet="" onClick={cancel}>{term.phase === 'running' || term.phase === 'starting' ? 'Cancel' : 'Close'}</button>
      </div>
      <div className="prov-term-screen" ref={host} hidden={term.phase === 'external'} aria-label={'Terminal: ' + (term.command || 'sign-in')} />
      {note && <p className="prov-term-note" role="status">{note}</p>}
    </div>
  )
}

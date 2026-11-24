import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ProviderId, ProviderStatus } from '../../bridge/types'
import { Icons } from './icons'
import '@xterm/xterm/css/xterm.css'
import '../styles/providers.css'

const desktop = window.fridayDesktop

/** The sign-in terminal under a row. starting: waiting for main; external: running in Terminal.app instead. */
interface Term { n: number; id: ProviderId; terminalId: string | null; command: string; phase: 'starting' | 'running' | 'external' | 'exited'; code: number | null; error?: string }

/** "/Users/jo/.local/bin/claude" → "~/.local/bin/claude"; a long path keeps its start and the binary name. */
export function shortPath(p: string) {
  const s = p.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, '~')
  return s.length <= 56 ? s : s.slice(0, 22) + '…' + s.slice(-31)
}

const breakUi = new URLSearchParams(location.search).has('breakui')

function stateOf(s: ProviderStatus): { dot: string; label: string } {
  if (s.checking && !s.checkedAt) return { dot: 'checking', label: 'Checking…' }
  if (!s.installed) return { dot: 'missing', label: s.checkedAt ? 'Not installed' : 'Not checked yet' }
  if (s.auth === 'signed-in') return { dot: 'ok', label: 'Signed in' }
  if (s.auth === 'signed-out') return { dot: 'out', label: 'Signed out' }
  return { dot: 'error', label: 'Sign-in unknown' }
}

/** "Signed in as jo@acme.com", "Signed in with an API key": a long email wraps after "as", never mid-separator. */
function signedInLine(s: ProviderStatus) {
  const a = s.account
  if (a?.email) return 'Signed in as ' + a.email
  if (a?.method === 'API key') return 'Signed in with an API key'
  return 'Signed in'
}

/** Settings → Providers: the person's own Claude Code and Codex, their versions and sign-in. */
export function Providers({ onClose }: { onClose(): void }) {
  const [live, setLive] = useState<ProviderStatus[]>([])
  const [fixture, setFixture] = useState<ProviderStatus[] | null>(null)
  const [term, setTerm] = useState<Term | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const termRef = useRef<Term | null>(null)
  termRef.current = term
  const shown = fixture ?? live

  const merge = useCallback((next: ProviderStatus[]) => {
    setLive((cur) => {
      const byId = new Map(cur.map((s) => [s.id, s]))
      for (const s of next) byId.set(s.id, s)
      return [...byId.values()]
    })
  }, [])

  const check = useCallback(async (id: ProviderId | 'all') => {
    if (!desktop) return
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

  const signIn = (id: ProviderId) => {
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
      <div ref={ref} className="dialog providers" role="dialog" aria-modal="true" aria-labelledby="providers-title" tabIndex={-1} onKeyDown={onKey}>
        <div className="dialog-head">
          <h2 id="providers-title">Providers</h2>
          <button className="chip-btn" aria-label="Close" onClick={onClose}>{Icons.close}</button>
        </div>
        <p className="prov-intro">friday runs your own Claude Code and Codex. Each one keeps its own sign-in. friday stores no keys or tokens.</p>
        <ul className="prov-list">
          {shown.map((s) => {
            const st = stateOf(s)
            const signedIn = s.installed && s.auth === 'signed-in'
            const plan = signedIn ? s.account?.plan ?? null : null
            const busy = s.checking || (term?.id === s.id && (term.phase === 'starting' || term.phase === 'running'))
            return (
              <li key={s.bindingId} className="prov-row" data-provider={s.id} data-state={st.dot}>
                <div className="prov-main">
                  <div className="prov-title">
                    <span className="prov-dot" data-state={st.dot} aria-hidden="true" />
                    <span className="prov-name" title={s.name}>{s.name}</span>
                    {s.version && <span className="prov-version" title={'Version ' + s.version}>{s.version}</span>}
                    {plan && <span className="prov-plan" title={[plan + ' plan', s.account?.method, s.account?.org].filter(Boolean).join(' · ')}>{plan}</span>}
                  </div>
                  <div className="prov-status" role="status">{signedIn ? signedInLine(s) : st.label}</div>
                  {s.problem && <p className="prov-problem">{s.problem}</p>}
                  {s.installed && s.executable && <div className="prov-path" title={s.executable}>{shortPath(s.executable)}</div>}
                  {!s.installed && s.checkedAt && (
                    <div className="prov-install">
                      <code title={s.install.command}>{s.install.command}</code>
                      <a href={s.install.url} target="_blank" rel="noreferrer">Install guide</a>
                    </div>
                  )}
                </div>
                <div className="prov-actions">
                  <button className="btn" disabled={busy} onClick={() => void check(s.id)} aria-label={'Re-check ' + s.name}>{s.checking ? 'Checking…' : 'Re-check'}</button>
                  {s.installed && s.auth !== 'signed-in' && !(s.checking && !s.checkedAt) && (
                    <button className="btn" data-primary="" disabled={busy} onClick={() => signIn(s.id)} aria-label={'Sign in to ' + s.name}>Sign in</button>
                  )}
                </div>
                {term?.id === s.id && <LoginTerminal key={term.n} term={term} setTerm={setTerm} status={s} />}
              </li>
            )
          })}
        </ul>
      </div>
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
        setTerm((cur) => cur && { ...cur, phase: 'exited', error: String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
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

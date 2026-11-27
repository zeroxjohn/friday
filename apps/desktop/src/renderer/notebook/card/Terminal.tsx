// The notebook's terminal, docked under the cells: the person's shell in the board's folder with the board's Python env
// active (main/notebook/terminal.ts), drawn with xterm.js. It is a panel of the card, not a board element of its own,
// because it belongs to that notebook's env and folder, and so it moves, scales and hides with the card.
//
// The card is drawn at the board's zoom with CSS zoom, which xterm cannot measure through (its mouse and selection maths
// assume 1 CSS px = 1 screen px). So the screen undoes the card's zoom and sets its font size to match: when the zoom
// settles, the terminal draws at true pixels, sharp, with exact selection. While a zoom moves, the old font is scaled.
//
// The shell outlives this view: zooming out or scrolling the card away unmounts it, and mounting again replays the
// screen. Ctrl+` (Terminal in the header) shows and hides the panel; Close ends the shell, Restart starts a new one.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { Terminal as XTerm } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import { MorphTooltip } from '../../components/MorphTooltip'
import { Icons } from '../../ui/icons'
import '@xterm/xterm/css/xterm.css'

/** The terminal's font size at zoom 1, in board units: the cells' code size. */
const FONT = 12
const SETTLE_MS = 160

type Phase = { kind: 'opening' } | { kind: 'running'; shell: string; cwd: string } | { kind: 'exited'; code: number | null } | { kind: 'error'; message: string }

const nb = () => window.fridayDesktop!.notebook

/** The ANSI palette on friday's tokens, read from the panel so it follows light and dark. */
function theme(el: HTMLElement) {
  const css = getComputedStyle(el)
  const v = (n: string) => css.getPropertyValue(n).trim()
  const ink = v('--fd-ink'), ink2 = v('--fd-ink-2'), muted = v('--fd-muted')
  const red = v('--fd-danger'), green = v('--fd-success'), yellow = v('--fd-warning'), blue = v('--fd-blue-text'), magenta = v('--fd-visited')
  return {
    background: v('--fd-sunken'), foreground: ink, cursor: ink, cursorAccent: v('--fd-sunken'), selectionBackground: v('--fd-selection'),
    black: muted, red, green, yellow, blue, magenta, cyan: blue, white: ink2,
    brightBlack: muted, brightRed: red, brightGreen: green, brightYellow: yellow, brightBlue: blue, brightMagenta: magenta, brightCyan: blue, brightWhite: ink,
  }
}

const home = (p: string) => p.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~')

export function TerminalPanel({ notebookId, zoom, onHide }: { notebookId: string; zoom: number; onHide: () => void }) {
  const wrap = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<{ t: XTerm; fit: FitAddon } | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'opening' })
  const [run, setRun] = useState(0)
  // the zoom the font is set for; it follows the card's zoom once that stops moving
  const [zs, setZs] = useState(zoom)
  const [box, setBox] = useState({ w: 0, h: 0 })
  useEffect(() => {
    if (Math.abs(zs - zoom) < 1e-3) return
    const t = setTimeout(() => setZs(zoom), SETTLE_MS)
    return () => clearTimeout(t)
  }, [zoom, zs])
  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const fit = () => {
    const x = term.current
    if (!x || !host.current?.clientWidth) return
    x.fit.fit()
    nb().termResize({ notebookId, cols: x.t.cols, rows: x.t.rows })
  }

  // the xterm view, made once per mount
  useEffect(() => {
    let dead = false
    const offs: (() => void)[] = []
    void (async () => {
      const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/addon-web-links')])
      if (dead || !host.current) return
      const t = new Terminal({
        fontFamily: '"Geist Mono", ui-monospace, Menlo, monospace', fontSize: FONT * zs, lineHeight: 1.2, cursorBlink: true,
        scrollback: 5000, macOptionIsMeta: true, allowProposedApi: false, theme: theme(host.current),
      })
      const f = new FitAddon()
      t.loadAddon(f)
      t.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank')))
      // ⌘K clears the screen and scrollback, as in Terminal.app; the shell's prompt line stays
      t.attachCustomKeyEventHandler((e) => {
        if (e.type === 'keydown' && e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); t.clear(); return false }
        return true
      })
      t.open(host.current)
      await document.fonts.load(FONT + 'px "Geist Mono"').catch(() => {})
      if (dead) return t.dispose()
      term.current = { t, fit: f }
      offs.push(() => { term.current = null; t.dispose() })
      const sub = t.onData((data) => nb().termInput({ notebookId, data }))
      offs.push(() => sub.dispose())
      // light and dark: the palette follows the page's theme
      const mo = new MutationObserver(() => { if (host.current) t.options.theme = theme(host.current) })
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
      offs.push(() => mo.disconnect())
      setRun((n) => n + 1)
    })()
    return () => { dead = true; offs.forEach((f) => f()) }
  }, [notebookId])

  // the shell: attach to the running one (its screen replayed) or start one; again on Restart
  useEffect(() => {
    const x = term.current
    if (!x) return
    let dead = false
    setPhase({ kind: 'opening' })
    const off = nb().onTerm((e) => {
      if (e.notebookId !== notebookId || dead) return
      if (e.type === 'data') x.t.write(e.data)
      else setPhase({ kind: 'exited', code: e.code })
    })
    x.fit.fit()
    nb().termOpen({ notebookId, cols: x.t.cols, rows: x.t.rows }).then((r) => {
      if (dead) return
      if (r.replay) { x.t.reset(); x.t.write(r.replay) }
      setPhase({ kind: 'running', shell: r.shell, cwd: r.cwd })
      x.t.focus()
    }, (err) => { if (!dead) setPhase({ kind: 'error', message: err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err) }) })
    return () => { dead = true; off() }
  }, [run, notebookId])

  // the font follows the settled zoom; the screen refits to the panel's size
  useEffect(() => {
    const x = term.current
    if (!x) return
    if (x.t.options.fontSize !== FONT * zs) x.t.options.fontSize = FONT * zs
    fit()
  }, [zs, box.w, box.h, run])

  const restart = async () => {
    await nb().termClose(notebookId).catch(() => false)
    term.current?.t.reset()
    setRun((n) => n + 1)
  }
  const close = () => { void nb().termClose(notebookId).catch(() => false); onHide() }

  const label = phase.kind === 'running' ? home(phase.cwd) : phase.kind === 'opening' ? 'Starting…' : phase.kind === 'exited' ? 'Exited' + (phase.code ? ' (code ' + phase.code + ')' : '') : 'Not started'
  return (
    <section className="nb-term" aria-label="Terminal" data-phase={phase.kind}>
      <header className="nb-term-head">
        <span className="nb-term-title">{phase.kind === 'running' ? phase.shell : 'Terminal'}</span>
        <span className="nb-term-cwd" title={phase.kind === 'running' ? phase.cwd : undefined}>{'\u200e' + label}</span>
        <MorphTooltip className="nb-tools nb-term-tools" side="bottom" aria-label="Terminal"
          tools={[
            { id: 'restart', label: 'Restart shell', icon: Icons.refresh },
            { id: 'hide', label: 'Hide', shortcut: '⌃`', icon: Icons.chevronDown },
            { id: 'close', label: 'End shell', icon: Icons.close },
          ]}
          onValueChange={(id) => (id === 'restart' ? void restart() : id === 'hide' ? onHide() : close())} />
      </header>
      <div ref={wrap} className="nb-term-body">
        <div ref={host} className="nb-term-screen" aria-label="Terminal screen"
          style={{ zoom: 1 / zs, width: box.w * zs, height: box.h * zs } as CSSProperties} />
        {(phase.kind === 'exited' || phase.kind === 'error') && (
          <div className="nb-term-over" role="status">
            <span>{phase.kind === 'error' ? phase.message : 'The shell ended.'}</span>
            <button type="button" className="nb-btn" onClick={() => void restart()}>{Icons.refresh}Restart</button>
          </div>
        )}
      </div>
    </section>
  )
}

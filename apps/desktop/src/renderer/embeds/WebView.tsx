// A web element's live view (docs/embeds.md): a header with the address and the page's buttons, and the page itself in
// a <webview>, a guest on its own session (main/web/guest.ts). The page is laid out at the element's size in board
// units and scaled with the board, so zooming never reflows it.
//
// The page takes the pointer only while it is focused (a press on its body, or ↩). Esc in the page, or a press on the
// board, gives the board back. While the board pans fast, or the page is too small on screen to use, the layer shows the
// last snapshot of the page instead (data-still, BoardEmbeds.place); the guest keeps running, so a video keeps playing.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import type { Editor } from '../canvas/editor'
import type { WebElement } from '../canvas/types'
import { MorphTooltip, type MorphTool } from '../components/MorphTooltip'
import { Icons } from '../ui/icons'
import { embedSrc, hostOf, isVideoNow, parseYouTube, WEB_HEADER, type VideoNow } from '../../shared/webEmbed'

export const WEB_PARTITION = 'persist:friday-web'
const SNAPSHOT_MS = 5000
const SNAP_MIN_MS = 300
const VIDEO_TIME_MS = 10_000
// null until the player has the video and has moved off 0: a player still loading must not overwrite the saved time
// a page's zoom steps, as a browser's; ⌘0 is 1
const PAGE_ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const ZOOM_PILL_MS = 1600
const VIDEO_TIME = '(() => { const v = document.querySelector("video"); return v && v.readyState > 0 && v.currentTime > 0 ? v.currentTime : null })()'
const VIDEO_NOW = '(() => { const v = document.querySelector("video"); return v && v.readyState > 0 ? { time: v.currentTime, duration: Number.isFinite(v.duration) ? v.duration : null, playing: !v.paused && !v.ended } : null })()'
// a player that does not answer in this time is left out of the ask: its saved time goes instead
const VIDEO_NOW_MS = 400

/** When the board last panned or zoomed (BoardEmbeds.place). */
let boardMovedAt = -1e9
export const noteBoardMove = () => { boardMovedAt = performance.now() }
const QUIET_MS = 400

/** The last picture of each page, by element id (a blob URL): shown while the page is still, and kept across a board switch. */
const stills = new Map<string, string>()

/** Replays the press that focused a page (BoardEmbeds), by element id. */
export type PressFn = (clientX: number, clientY: number) => void
/** Zooms a page (BoardEmbeds, for ⌘+ and ⌘- while the board has the keys), by element id: 1 in, -1 out, 0 actual size. */
export type ZoomFn = (step: 1 | -1 | 0) => void

/** The next zoom step from z: in, out, or back to 1. */
export function nextPageZoom(z: number, step: 1 | -1 | 0) {
  if (step === 0) return 1
  const i = PAGE_ZOOMS.findIndex((s) => s >= z - 0.001)
  const at = i < 0 ? PAGE_ZOOMS.length - 1 : i
  const on = Math.abs(PAGE_ZOOMS[at] - z) < 0.001
  return PAGE_ZOOMS[Math.max(0, Math.min(PAGE_ZOOMS.length - 1, step > 0 ? (on ? at + 1 : at) : at - 1))]
}

/** The address to open outside friday: a video at the time it is at. */
function outsideUrl(el: WebElement, at: string) {
  if (el.kind !== 'youtube') return at
  const yt = parseYouTube(new URL(el.url))
  if (!yt) return el.url
  const t = Math.floor(el.videoTime ?? yt.start ?? 0)
  return 'https://www.youtube.com/watch?v=' + yt.videoId + (t > 0 ? '&t=' + t + 's' : '')
}

export function WebView({ el, rz, focused, editor, presses, zooms }: { el: WebElement; rz: number; focused: boolean; editor: Editor; presses: Map<string, PressFn>; zooms: Map<string, ZoomFn> }) {
  const host = useRef<HTMLDivElement>(null)
  const still = useRef<HTMLImageElement>(null)
  const view = useRef<WebviewTag | null>(null)
  const ready = useRef(false)
  const [nav, setNav] = useState({ url: el.url, back: false, forward: false, loading: true, error: null as string | null })
  const latest = useRef(el)
  latest.current = el
  const id = el.id
  // the zoom % shows in the header for a moment after each change
  const [zoomShown, setZoomShown] = useState(false)
  const [pageZoom, setPageZoom] = useState(el.pageZoom ?? 1)
  const zoomTimer = useRef(0)

  // the guest is made once, by hand: React must never touch its src, or the page would reload on every render
  useLayoutEffect(() => {
    const v = document.createElement('webview') as WebviewTag
    let current = latest.current.pageZoom ?? 1
    v.setAttribute('partition', WEB_PARTITION)
    v.setAttribute('allowpopups', '')
    v.setAttribute('src', embedSrc(el.kind, el.url, el.videoTime))
    v.className = 'web-guest'
    view.current = v
    host.current!.appendChild(v)
    const sync = () => setNav((n) => ({ ...n, url: v.getURL() || n.url, back: v.canGoBack(), forward: v.canGoForward() }))
    const navigated = (e: Event & { url?: string; isMainFrame?: boolean }) => {
      if (e.isMainFrame === false) return
      sync()
      if (latest.current.kind === 'page' && e.url) editor.setEmbedMeta(id, { url: e.url })
    }
    const on: [string, (e: never) => void][] = [
      // the page's own zoom, after every load: a new page starts at the guest's default
      ['dom-ready', () => { ready.current = true; v.setZoomFactor(current); sync() }],
      ['did-navigate', navigated],
      ['did-navigate-in-page', navigated],
      ['page-title-updated', (e: { title: string }) => editor.setEmbedMeta(id, { title: e.title.slice(0, 300) })],
      ['did-start-loading', () => setNav((n) => ({ ...n, loading: true, error: null }))],
      ['did-stop-loading', () => { setNav((n) => ({ ...n, loading: false })); setTimeout(snap, 800) }],
      ['did-fail-load', (e: { errorCode: number; errorDescription: string; isMainFrame: boolean }) => {
        if (e.isMainFrame && e.errorCode !== -3) setNav((n) => ({ ...n, loading: false, error: e.errorDescription || 'The page did not load.' }))
      }],
    ]
    for (const [name, fn] of on) v.addEventListener(name, fn as EventListener)
    const snap = () => {
      const node = host.current?.closest<HTMLElement>('.embed')
      if (!ready.current || !node || node.style.visibility === 'hidden' || node.dataset.still !== undefined || node.dataset.fullscreen !== undefined) return
      window.fridayDesktop?.web.capture(v.getWebContentsId()).then((jpeg) => {
        if (!jpeg) return
        // a JPEG made in main, in a blob: a PNG data URL took the board's thread 20-30 ms to encode and as long to read
        const url = URL.createObjectURL(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }))
        const old = stills.get(id)
        stills.set(id, url)
        if (still.current) still.current.src = url
        if (old) URL.revokeObjectURL(old)
      }, () => {})
    }
    // the periodic picture waits for an idle moment after the board has been still, so it never lands in a pan or a zoom
    let idle = 0
    const timer = window.setInterval(() => {
      cancelIdleCallback(idle)
      idle = requestIdleCallback(() => { if (performance.now() - boardMovedAt > QUIET_MS) snap() }, { timeout: SNAPSHOT_MS })
    }, SNAPSHOT_MS)
    // BoardEmbeds asks for a fresh one while the board zooms toward the still line (at most every SNAP_MIN_MS)
    let lastSnap = 0
    const card = host.current!.closest('.embed')
    const soon = () => { const t = performance.now(); if (t - lastSnap > SNAP_MIN_MS) { lastSnap = t; snap() } }
    card?.addEventListener('web-snap', soon)
    // YouTube's fullscreen fills the window (main keeps the window as it is): the page stays focused and live, and its
    // own button or Esc (main/web/guest.ts) leaves it
    const fullscreen = (on: boolean) => () => {
      card?.toggleAttribute('data-fullscreen', on)
      if (on) editor.focusEmbed(id)
      editor.invalidate(false)
    }
    const enterFs = fullscreen(true), leaveFs = fullscreen(false)
    v.addEventListener('enter-html-full-screen', enterFs)
    v.addEventListener('leave-html-full-screen', leaveFs)
    if (stills.has(id) && still.current) still.current.src = stills.get(id)!
    const zoom: ZoomFn = (step) => {
      if (!ready.current) return
      current = nextPageZoom(current, step)
      v.setZoomFactor(current)
      setPageZoom(current)
      editor.setEmbedMeta(id, { pageZoom: current })
      setZoomShown(true)
      clearTimeout(zoomTimer.current)
      zoomTimer.current = window.setTimeout(() => setZoomShown(false), ZOOM_PILL_MS)
    }
    zooms.set(id, zoom)
    if (latest.current.kind === 'youtube') {
      editor.videoNow.set(id, () => !ready.current ? Promise.resolve(null) : Promise.race([
        v.executeJavaScript(VIDEO_NOW).then((r: unknown): VideoNow | null => (isVideoNow(r) ? r : null), () => null),
        new Promise<null>((done) => setTimeout(() => done(null), VIDEO_NOW_MS)),
      ]))
    }
    // keys and pinches in the guest never reach this document: main reports them, by the guest's id
    const offZoom = window.fridayDesktop?.web?.onZoom?.((e) => { if (ready.current && e.id === v.getWebContentsId()) zoom(e.step) })
    presses.set(id, (cx, cy) => {
      if (!ready.current) return
      const r = v.getBoundingClientRect()
      const k = r.width / latest.current.width || 1
      const x = Math.round((cx - r.left) / k), y = Math.round((cy - r.top) / k)
      v.focus()
      v.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      v.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    })
    return () => {
      clearInterval(timer)
      cancelIdleCallback(idle)
      card?.removeEventListener('web-snap', soon)
      card?.removeAttribute('data-fullscreen')
      v.removeEventListener('enter-html-full-screen', enterFs)
      v.removeEventListener('leave-html-full-screen', leaveFs)
      presses.delete(id)
      zooms.delete(id)
      editor.videoNow.delete(id)
      offZoom?.()
      clearTimeout(zoomTimer.current)
      for (const [name, fn] of on) v.removeEventListener(name, fn as EventListener)
      v.remove()
      view.current = null
      ready.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // a video's time, saved now and then and whenever the board takes the pointer back, so a relaunch resumes there
  useEffect(() => {
    if (el.kind !== 'youtube') return
    const save = () => {
      const v = view.current
      if (!ready.current || !v) return
      v.executeJavaScript(VIDEO_TIME).then((t: unknown) => {
        if (typeof t !== 'number' || !Number.isFinite(t)) return
        const was = latest.current.videoTime ?? 0
        if (Math.abs(t - was) >= 2) editor.setEmbedMeta(id, { videoTime: Math.floor(t) })
      }, () => {})
    }
    if (!focused) save()
    const timer = window.setInterval(save, VIDEO_TIME_MS)
    return () => clearInterval(timer)
  }, [el.kind, focused, editor, id])

  useEffect(() => { if (focused) view.current?.focus() }, [focused])

  const tools: MorphTool[] = el.kind === 'page'
    ? [
        { id: 'back', label: 'Back', icon: Icons.chevronLeft, disabled: !nav.back },
        { id: 'forward', label: 'Forward', icon: Icons.chevronRight, disabled: !nav.forward },
        { id: 'reload', label: 'Reload', icon: Icons.refresh },
        { id: 'link', label: 'Show as link', icon: Icons.unbindText },
        { id: 'open', label: 'Open in browser', icon: Icons.external },
      ]
    : [{ id: 'link', label: 'Show as link', icon: Icons.unbindText }, { id: 'open', label: 'Open on YouTube', icon: Icons.external }]
  const act = (t: string) => {
    const v = view.current
    if (t === 'open') return void window.open(outsideUrl(latest.current, nav.url), '_blank')
    if (t === 'link') return editor.toggleEmbed(id)
    if (!v || !ready.current) return
    if (t === 'back' && v.canGoBack()) v.goBack()
    if (t === 'forward' && v.canGoForward()) v.goForward()
    if (t === 'reload') v.reload()
  }
  const label = el.kind === 'youtube' ? el.title ?? 'YouTube' : nav.url.replace(/^https?:\/\/(www\.)?/, '')

  return (
    <div className="web-card" data-kind={el.kind} style={{ ['--gz' as string]: rz }}>
      <div className="web-head">
        {el.kind === 'page' && <MorphTooltip className="web-tools" side="top" aria-label="Page" tools={tools.slice(0, 3)} onValueChange={act} />}
        <span className="web-address" title={nav.url}>
          {el.kind === 'page' && <span className="web-host">{hostOf(nav.url)}</span>}
          <span className="web-path">{el.kind === 'page' ? label.slice(hostOf(nav.url).length) : label}</span>
        </span>
        <span className="web-zoom" data-shown={zoomShown ? '' : undefined} aria-hidden={!zoomShown}>
          <span className="web-zoom-value">{Math.round(pageZoom * 100)}%</span>
          <button type="button" className="web-zoom-reset" tabIndex={zoomShown ? 0 : -1} title="Actual size  ⌘0"
            onClick={() => { zooms.get(id)?.(0); view.current?.focus() }}>Reset</button>
        </span>
        {nav.loading && <span className="web-loading" aria-label="Loading" />}
        <MorphTooltip className="web-tools" side="top" aria-label="Open" tools={tools.slice(-2)} onValueChange={act} />
      </div>
      <div className="web-body" style={{ height: (el.height - WEB_HEADER) * rz }}>
        <div ref={host} className="web-frame" style={{ width: el.width, height: Math.max(0, el.height - WEB_HEADER), transform: 'scale(calc(' + rz + ' * var(--hold, 1)))' }} />
        <img ref={still} className="web-still" alt="" />
        {nav.error && (
          <div className="web-error">
            <p>{nav.error}</p>
            <p className="web-error-note">Some sites only open in a browser.</p>
          </div>
        )}
      </div>
    </div>
  )
}

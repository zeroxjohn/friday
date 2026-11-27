// The guests of web elements (docs/embeds.md): each <webview> on a board is a page from the open web, so it runs as an
// untrusted tab. It gets its own session (WEB_PARTITION, apart from the app's), a sandbox, no Node and no preload;
// popups and downloads go to the system browser, and every permission but fullscreen is refused.
import { app, session, shell, webContents, type WebContents } from 'electron'
import { CHANNELS } from '../../bridge/channels.mjs'
import { isWebUrl } from '../../shared/webEmbed'

export const WEB_PARTITION = 'persist:friday-web'
const ALLOWED = new Set(['fullscreen', 'clipboard-sanitized-write'])
// YouTube's embedded player refuses to play without a Referer (error 153); a top-level guest sends none, so the player
// is told which app embeds it, as YouTube asks of apps
const PLAYER = 'https://www.youtube-nocookie.com/embed/*'
const REFERRER = 'https://friday.app/'

const ZOOM_WORLD = 1077
const PINCH_LOG = 'friday:page-zoom:'
const PINCH = `(() => {
  if (window.__fridayPinch) return
  window.__fridayPinch = true
  let acc = 0
  addEventListener('wheel', (e) => {
    if (!e.ctrlKey || e.defaultPrevented) return
    acc += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY
    if (Math.abs(acc) < 24) return
    console.debug('${PINCH_LOG}' + (acc < 0 ? '1' : '-1'))
    acc = 0
  }, { passive: true })
})()`

const openOutside = (url: string) => { if (isWebUrl(url)) void shell.openExternal(url) }

/** Once, at app ready: the web session's permissions, downloads, user agent and the player's Referer. */
export function setUpWebSession() {
  const s = session.fromPartition(WEB_PARTITION)
  s.setPermissionRequestHandler((_wc, permission, done) => done(ALLOWED.has(permission)))
  s.setPermissionCheckHandler((_wc, permission) => ALLOWED.has(permission))
  s.setDevicePermissionHandler(() => false)
  s.on('will-download', (e, item) => { e.preventDefault(); openOutside(item.getURL()) })
  // sites see Chrome, not Electron or friday (some refuse to serve, or to sign in, an unknown browser)
  s.setUserAgent(app.userAgentFallback.replace(/ (Electron|friday)\/\S+/gi, ''))
  s.webRequest.onBeforeSendHeaders({ urls: [PLAYER] }, (d, done) => {
    done({ requestHeaders: d.resourceType === 'mainFrame' ? { ...d.requestHeaders, Referer: REFERRER } : d.requestHeaders })
  })
}

/** For the app window: let only web-element guests attach, locked down, and give the page back the board on Esc. */
export function guardWebviews(host: WebContents) {
  host.on('will-attach-webview', (e, prefs, params) => {
    if (params.partition !== WEB_PARTITION || !isWebUrl(params.src)) return e.preventDefault()
    delete prefs.preload
    prefs.sandbox = true
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.webSecurity = true
    prefs.allowRunningInsecureContent = false
    prefs.experimentalFeatures = false
    prefs.navigateOnDragDrop = false
    prefs.devTools = !app.isPackaged
    prefs.disableHtmlFullscreenWindowResize = true
  })
  host.on('did-attach-webview', (_e, guest) => {
    guest.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' } })
    guest.on('will-navigate', (e, url) => { if (!isWebUrl(url)) { e.preventDefault(); openOutside(url) } })
    guest.on('will-redirect', (e, url) => { if (!isWebUrl(url)) e.preventDefault() })
    // Esc leaves the page's fullscreen first (a video), and only then gives the board back
    let fullscreen = false
    guest.on('enter-html-full-screen', () => { fullscreen = true })
    guest.on('leave-html-full-screen', () => { fullscreen = false })
    // ⌘+, ⌘- and ⌘0 (and a pinch or ⌘-wheel the page leaves alone) zoom the page, never the board: the renderer sets the
    // page's zoom and saves it with the element (renderer/embeds/WebView.tsx)
    // each page keeps its own zoom: Chromium's default shares one zoom across every page of a site
    guest.setZoomMode('isolated')
    const zoom = (step: 1 | -1 | 0) => { if (!host.isDestroyed()) host.send(CHANNELS.web.zoom, { id: guest.id, step }) }
    // macOS sends a pinch, and ⌘-wheel, to the page as a ctrl-wheel and never zooms on it: a listener in a world of its
    // own turns the ones the page leaves alone into steps and logs them
    guest.on('dom-ready', () => void guest.executeJavaScriptInIsolatedWorld(ZOOM_WORLD, [{ code: PINCH }]).catch(() => {}))
    guest.on('console-message', (e) => {
      if (e.message.startsWith(PINCH_LOG) && e.frame === guest.mainFrame) zoom(e.message.endsWith('-1') ? -1 : 1)
    })
    guest.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && (input.meta || input.control) && !input.alt) {
        const step = input.key === '=' || input.key === '+' ? 1 : input.key === '-' || input.key === '_' ? -1 : input.key === '0' ? 0 : null
        if (step !== null) { e.preventDefault(); return zoom(step) }
        // ⌘E asks about the page, as it does on the board
        if (input.code === 'KeyE' && !input.shift) { e.preventDefault(); if (!host.isDestroyed()) host.send(CHANNELS.web.ask, guest.id); return }
      }
      if (input.type !== 'keyDown' || input.key !== 'Escape' || host.isDestroyed()) return
      if (fullscreen) return void guest.executeJavaScript('document.fullscreenElement && document.exitFullscreen()').catch(() => {})
      host.send(CHANNELS.web.escape, guest.id)
    })
  })
}

/**
 * A JPEG of a web element's guest page, for the board's still picture of it (renderer/embeds/WebView). Encoded here, so
 * the board's thread never encodes (a PNG data URL took it 20-30 ms) or parses a data URL.
 */
export async function captureGuest(id: number): Promise<Uint8Array | null> {
  const guest = webContents.fromId(id)
  if (!guest || guest.isDestroyed() || guest.getType() !== 'webview' || guest.session !== session.fromPartition(WEB_PARTITION)) return null
  const img = await guest.capturePage()
  return img.isEmpty() ? null : img.toJPEG(85)
}

// The guests of web elements (docs/embeds.md): each <webview> on a board is a page from the open web, so it runs as an
// untrusted tab. It gets its own session (WEB_PARTITION, apart from the app's), a sandbox, no Node and no preload;
// popups and downloads go to the system browser, and every permission but fullscreen is refused.
import { app, session, shell, type WebContents } from 'electron'
import { CHANNELS } from '../../bridge/channels.mjs'
import { isWebUrl } from '../../shared/webEmbed'

export const WEB_PARTITION = 'persist:friday-web'
const ALLOWED = new Set(['fullscreen', 'clipboard-sanitized-write'])
// YouTube's embedded player refuses to play without a Referer (error 153); a top-level guest sends none, so the player
// is told which app embeds it, as YouTube asks of apps
const PLAYER = 'https://www.youtube-nocookie.com/embed/*'
const REFERRER = 'https://friday.app/'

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
    guest.on('before-input-event', (_e, input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape' || host.isDestroyed()) return
      if (fullscreen) return void guest.executeJavaScript('document.fullscreenElement && document.exitFullscreen()').catch(() => {})
      host.send(CHANNELS.web.escape, guest.id)
    })
  })
}

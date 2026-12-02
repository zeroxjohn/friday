import { app, BrowserWindow, dialog, Menu, nativeTheme, screen, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CHANNELS } from '../bridge/channels.mjs'
import { editMenu } from './contextMenu'
import { jsonStore } from './state'
import { guardWebviews } from './web/guest'

export const BG = { light: '#FFFFFF', dark: '#181818' } as const

interface WinState { x?: number; y?: number; width: number; height: number; maximized: boolean }

export interface WindowOptions {
  query?: Record<string, string>
  perf: boolean
  log: (msg: string) => void
  theme: () => 'light' | 'dark'
}

export function rendererUrl() {
  return process.env.FRIDAY_DEV_URL ?? pathToFileURL(join(import.meta.dirname, 'renderer/index.html')).href
}

/** The page's own URL: the dev server origin, or a file under dist/renderer. */
export function isAppUrl(url: string) {
  const base = rendererUrl()
  if (base.startsWith('file:')) return url.startsWith(pathToFileURL(join(import.meta.dirname, 'renderer')).href)
  try { return new URL(url).origin === new URL(base).origin } catch { return false }
}

export function createWindow(o: WindowOptions) {
  const state = jsonStore<WinState>('window-state.json', { width: 1440, height: 900, maximized: false })
  const s = state.get()
  const onScreen = s.x !== undefined && s.y !== undefined && screen.getAllDisplays().some((d) => {
    const b = d.workArea
    return s.x! >= b.x - 50 && s.y! >= b.y - 50 && s.x! < b.x + b.width && s.y! < b.y + b.height
  })
  const win = new BrowserWindow({
    width: s.width,
    height: s.height,
    x: onScreen ? s.x : undefined,
    y: onScreen ? s.y : undefined,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'friday',
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: BG[o.theme()],
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: true,
      // a page's fullscreen (a video) fills the window and never turns the window into a fullscreen space of its own
      disableHtmlFullscreenWindowResize: true,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      devTools: !app.isPackaged,
      backgroundThrottling: false,
      spellcheck: true,
      partition: o.perf ? 'friday-perf' : 'persist:friday-app',
    },
  })
  if (s.maximized) win.maximize()

  const save = () => {
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return
    state.set({ ...win.getNormalBounds(), maximized: win.isMaximized() })
  }
  win.on('resize', save)
  win.on('move', save)

  win.once('ready-to-show', () => {
    o.log('window shown')
    win.show()
  })
  win.webContents.on('did-finish-load', () => {
    o.log('page loaded')
    void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {})
  })
  win.on('page-title-updated', (e) => e.preventDefault())
  win.on('enter-full-screen', () => win.webContents.send(CHANNELS.window.fullscreen, true))
  win.on('leave-full-screen', () => win.webContents.send(CHANNELS.window.fullscreen, false))

  guardWebviews(win.webContents)
  const wc = win.webContents
  wc.on('context-menu', (_e, p) => {
    const mac = process.platform === 'darwin'
    const items = editMenu(p, {
      replace: (w) => wc.replaceMisspelling(w),
      addToDictionary: (w) => wc.session.addWordToSpellCheckerDictionary(w),
      lookUp: mac ? () => wc.showDefinitionForSelection() : null,
    }, mac)
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win })
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (isAppUrl(url)) return
    e.preventDefault()
    if (/^https?:/.test(url)) void shell.openExternal(url)
  })

  win.on('unresponsive', async () => {
    const r = await dialog.showMessageBox(win, { type: 'warning', message: 'friday is not responding', detail: 'Your board is saved locally every few seconds.', buttons: ['Wait', 'Reload'], defaultId: 0 })
    if (r.response === 1) win.webContents.forcefullyCrashRenderer()
  })
  win.webContents.on('render-process-gone', (_e, d) => {
    o.log('renderer gone: ' + d.reason)
    if (d.reason !== 'clean-exit') win.reload()
  })

  const url = rendererUrl()
  const full = o.query ? url + (url.includes('?') ? '&' : '?') + new URLSearchParams(o.query) : url
  win.loadURL(full).catch((err) => o.log('load failed: ' + err.message))
  nativeTheme.on('updated', () => {
    if (!win.isDestroyed()) win.setBackgroundColor(BG[o.theme()])
  })
  return win
}

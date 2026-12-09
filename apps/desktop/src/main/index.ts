import { app, BrowserWindow, dialog, nativeTheme, safeStorage, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { CHANNELS } from '../bridge/channels.mjs'
import { AgentHost } from './agents/hostClient'
import { findDeepLink } from './auth/deepLink'
import { registerAuth } from './auth/ipc'
import { startLoopback } from './auth/loopback'
import { API_URL, apiFetch } from './api'
import { AuthService } from './auth/service'
import { TokenStore } from './auth/tokens'
import { registerBoards } from './boards/ipc'
import { registerFiles, registerFileScheme, stageBytes } from './files/ipc'
import { readFile } from 'node:fs/promises'
import { boardFileTool, boardImageTool, FileStore } from './files/store'
import { BoardStore } from './boards/store'
import { SyncEngine } from './sync/engine'
import { Live } from './sync/live'
import { ShareService } from './share'
import { any, bindSender, handle, isString, on } from './ipc'
import { buildMenu } from './menu'
import { registerNotebook } from './notebook/ipc'
import { registerNotebookFrames } from './notebook/frame'
import { notebooks, startNotebooks } from './notebook/service'
import { setNotebookApi } from './coordinator/boardTools'
import { resolveSessionCwd, resolveSessionPlace } from './coordinator/cwd'
import { CoordinatorService } from './coordinator/service'
import { CoordinatorStore } from './coordinator/store'
import { DISCOVERY_FILE_NAME } from './mcp/discovery'
import { startBoardMcp, type BoardMcp } from './mcp/server'
import { BOARD_SERVER, boardToolName, isCreateTool } from './mcp/tools'
import { runCreateTool } from './projects/createBoard'
import { registerProjects } from './projects/ipc'
import { Projects } from './projects/projects'
import { WorktreeManager } from './projects/worktrees'
import { registerProviders } from './providers/ipc'
import { registerCoordinator } from './coordinator/ipc'
import { findExecutable, searchPath } from './providers/locate'
import { ProviderRegistry } from './providers/registry'
import { jsonStore } from './state'
import { checkForUpdate, startUpdateChecks, type UpdateState } from './update'
import { migrateUserData } from './userdata'
import { BG, createWindow, isAppUrl } from './window'
import { captureGuest, setUpWebSession } from './web/guest'

// The packaged app keeps its data in appData/friday; dev runs use appData/friday-dev, so a dev build can never migrate
// friday.db ahead of the installed release. A new friday-dev folder starts as a copy of appData/friday (and of the
// older appData/@friday/desktop), once (src/main/userdata.ts).
// Test runs get their own profile: no shared autosave, theme or window state, and no clash with
// the single-instance lock of a friday the person already has open
// Perf runs keep a profile of their own (warm caches, no boards), so they never touch the person's data.
// An e2e run without a temp profile would write test boards into the person's library, so it does not start.
if (process.env.FRIDAY_E2E && !process.env.FRIDAY_USER_DATA) {
  console.error('[friday] FRIDAY_E2E needs FRIDAY_USER_DATA (a temp profile); refusing to touch the real library')
  process.exit(2)
}
app.setName('friday')
let migrated: string[] = []
if (process.env.FRIDAY_USER_DATA) app.setPath('userData', process.env.FRIDAY_USER_DATA)
else if (process.env.FRIDAY_PERF) app.setPath('userData', join(app.getPath('appData'), 'friday-perf'))
else {
  const appData = app.getPath('appData')
  const userData = join(appData, app.isPackaged ? 'friday' : 'friday-dev')
  app.setPath('userData', userData)
  try {
    if (!app.isPackaged) migrated = [join(appData, 'friday'), join(appData, '@friday', 'desktop')].flatMap((from) => migrateUserData(from, userData))
  } catch (err) {
    console.error('[friday] could not copy the dev data folder', err)
  }
}

// FRIDAY_PERF_T0 lets the perf script measure from process spawn; otherwise time from module load
const t0 = Number(process.env.FRIDAY_PERF_T0) || Date.now()
const perf = !!process.env.FRIDAY_PERF
const marks: Record<string, number> = {}
const log = (msg: string) => {
  marks[msg] = Date.now() - t0
  if (!app.isPackaged || perf) console.log(`[friday] ${msg} at ${marks[msg]} ms`)
}
log('main loaded')
if (migrated.length) console.log('[friday] copied into the dev data folder: ' + migrated.join(', '))

const prefs = jsonStore<{ theme: 'light' | 'dark' | 'system' }>('prefs.json', { theme: 'system' })
nativeTheme.themeSource = prefs.get().theme
const theme = () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')

// every board lives in one SQLite library in userData (docs/board-model.md). Perf runs get a throwaway one.
let store: BoardStore | null = null
const boards = () => {
  if (store) return store
  const dir = perf ? mkdtempSync(join(tmpdir(), 'friday-perf-')) : app.getPath('userData')
  store = new BoardStore(join(dir, 'friday.db'))
  store.purgeOldTrash()
  return store
}

// image files (docs/images.md): t3's attachment convention, userData/attachments/<sha256>.<ext>
registerFileScheme()
let fileStore: FileStore | null = null
const files = () => {
  if (fileStore) return fileStore
  fileStore = new FileStore(join(app.getPath('userData'), 'attachments'))
  // a document's pages (or its PDF from LibreOffice) are made: sync sends them on its next pass
  fileStore.onPreview = () => void syncEngine?.tick()
  return fileStore
}

let win: BrowserWindow | null = null
let quitting = false
let pendingOpen: string | null = null
/** A board copied from a snapshot link before the page could take it (Import a copy on a cold start). */
let pendingCopy: { text: string; name: string } | null = null

const FILTERS = [
  { name: 'Boards', extensions: ['friday', 'excalidraw', 'json'] },
  { name: 'friday', extensions: ['friday'] },
  { name: 'Excalidraw', extensions: ['excalidraw'] },
]

// file reads and writes load on first use, not at launch
const fs = () => import('node:fs/promises')

async function readBoard(path: string) {
  const text = await (await fs()).readFile(path, 'utf8')
  app.addRecentDocument(path)
  return { path, name: basename(path), text }
}

function show() {
  if (!win || win.isDestroyed()) return start()
  if (win.isMinimized()) win.restore()
  win.show()
}

function start() {
  win = createWindow({ perf, log, theme, query: perf ? { perf: '1', scene: process.env.FRIDAY_PERF_SCENE ?? 'startup' } : process.env.FRIDAY_E2E ? { e2e: '1', ...(process.env.FRIDAY_BREAKUI ? { breakui: '1' } : {}) } : undefined })
  bindSender(win.webContents, isAppUrl)
  win.on('focus', () => syncEngine?.focused())
  // closing hides the window; the next open is instant. Cmd+Q quits.
  win.on('close', (e) => {
    if (quitting || perf || process.platform !== 'darwin') return
    e.preventDefault()
    win?.hide()
  })
  win.on('closed', () => (win = null))
}

const isSaveArgs = (a: unknown): a is { path: string | null; text: string; suggestedName?: string } =>
  !!a && typeof a === 'object' && typeof (a as { text?: unknown }).text === 'string'
const isDoc = (a: unknown): a is { path: string | null; name: string; dirty: boolean } =>
  !!a && typeof a === 'object' && typeof (a as { name?: unknown }).name === 'string'
const isTheme = (a: unknown): a is 'light' | 'dark' => a === 'light' || a === 'dark'

handle(CHANNELS.web.capture, (a): a is number => Number.isInteger(a), captureGuest)
handle(CHANNELS.app.info, any, () => ({ version: app.getVersion(), electron: process.versions.electron, platform: process.platform, hostname: hostname() }))
let updateAvailable: UpdateState | null = null
const updated = (state: UpdateState, manual: boolean) => {
  if (state.status === 'available') updateAvailable = state
  win?.webContents.send(CHANNELS.app.updateChanged, { state, manual })
}
handle(CHANNELS.app.update, any, () => updateAvailable)
// scripts/build.mjs puts CHANGELOG.md beside this bundle
handle(CHANNELS.app.changelog, any, () => readFile(join(import.meta.dirname, 'CHANGELOG.md'), 'utf8'))

handle(CHANNELS.file.open, any, async () => {
  if (!win) return null
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: FILTERS })
  return r.canceled || !r.filePaths[0] ? null : readBoard(r.filePaths[0])
})

handle(CHANNELS.file.save, isSaveArgs, async (a) => {
  if (!win) return null
  let path = a.path
  if (!path || !path.endsWith('.friday')) {
    const r = await dialog.showSaveDialog(win, { defaultPath: (a.suggestedName || 'Untitled') + '.friday', filters: [{ name: 'friday', extensions: ['friday'] }] })
    if (r.canceled || !r.filePath) return null
    path = r.filePath
  }
  await (await fs()).writeFile(path, a.text, 'utf8')
  app.addRecentDocument(path)
  return { path, name: basename(path) }
})

handle(CHANNELS.file.pending, any, () => {
  const copy = pendingCopy
  pendingCopy = null
  if (copy) return copy
  const p = pendingOpen
  pendingOpen = null
  return p ? readBoard(p) : null
})

on(CHANNELS.doc.state, isDoc, (s) => {
  if (!win) return
  win.setRepresentedFilename(s.path ?? '')
  win.setDocumentEdited(s.dirty)
})

on(CHANNELS.theme.set, isTheme, (t) => {
  prefs.set({ theme: t })
  nativeTheme.themeSource = t
  win?.setBackgroundColor(BG[t])
})

// before quitting, the page writes its pending scene changes (it debounces them by a few hundred ms)
let flushed = false
let flushWait: (() => void) | null = null
registerBoards(boards, () => flushWait?.(), () => projects().summaries(), (id) => {
  syncEngine?.open(id)
  // after the open's answer, so the page has the board when the offer arrives
  setImmediate(() => offerConflicts(id))
})

// the person's own harness CLIs: found, checked and signed in here; their bindings live in the same library
let reg: ProviderRegistry | null = null
const toPage = (channel: string, payload: unknown) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload) }
const registry = () => (reg ??= new ProviderRegistry(() => boards().db, {
  changed: (s) => {
    for (const p of s) agentService?.clearModelCache(p.id)
    toPage(CHANNELS.providers.changed, s)
  },
  terminalData: (terminalId, data) => toPage(CHANNELS.providers.data, { terminalId, data }),
  terminalExit: (terminalId, code) => toPage(CHANNELS.providers.exit, { terminalId, code }),
  openExternal: async (path) => { const err = await shell.openPath(path); if (err) throw new Error(err) },
}))
registerProviders(registry, (id) => agent().models(id))

// project boards: a board's agents run in a code folder, and a writing subagent gets its own git worktree
// (docs/project-boards.md). Worktrees live in userData/worktrees, so a dev run with its own FRIDAY_USER_DATA never
// touches the person's.
let projectStore: Projects | null = null
const projects = () => (projectStore ??= new Projects(() => boards().db))
let projectsTimer: NodeJS.Timeout | null = null
const projectsChanged = () => {
  if (projectsTimer) return
  projectsTimer = setTimeout(() => {
    projectsTimer = null
    if (!store) return
    void projects().summaries().then((s) => toPage(CHANNELS.projects.changed, s), () => {})
  }, 50)
}
let worktreeManager: WorktreeManager | null = null
const worktrees = () => (worktreeManager ??= new WorktreeManager({
  db: () => boards().db, projects: projects(), root: join(app.getPath('userData'), 'worktrees'), changed: projectsChanged,
  gh: async () => process.env.FRIDAY_GH || findExecutable('gh', await searchPath()),
  resolveConflict: (w, a) => agent().resolveConflict(w, a),
}))
registerProjects({
  boards, projects, worktrees, changed: projectsChanged,
  pickFolder: async (o) => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, { title: o.title, buttonLabel: 'Choose', defaultPath: o.defaultPath, properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0] ?? null
  },
})
// the cleanup: at launch and every 30 minutes; it removes only what landed or was discarded (WorktreeManager.sweep)
const sweepWorktrees = () => { if (store) void worktrees().sweep().catch((err) => console.error('[friday] worktree cleanup failed', err)) }

// the board's coordinator chat: sessions, messages and runs in the same library; the harness runs in a utility process
let coordStore: CoordinatorStore | null = null
const coord = () => (coordStore ??= new CoordinatorStore(() => boards().db))
let agentService: CoordinatorService | null = null
const agentHost = new AgentHost({
  event: (sessionId, e) => agentService?.onHostEvent(sessionId, e),
  approval: (sessionId, r) => agentService?.onHostApproval(sessionId, r) ?? Promise.resolve('deny' as const),
  log: (message) => console.log('[friday] ' + message),
})
const agent = (): CoordinatorService => (agentService ??= new CoordinatorService({
  boards, coord, host: () => agentHost, registry, cwd: (boardId) => resolveSessionCwd({ id: boardId }, app.getPath('userData')),
  place: (boardId) => resolveSessionPlace({ id: boardId, projectId: boards().get(boardId)?.projectId ?? null }, app.getPath('userData'), projects()),
  projects, worktrees,
  emit: (e) => toPage(CHANNELS.coordinator.event, e),
  emitScene: (e) => toPage(CHANNELS.boards.external, e),
  // board_snapshot: the page draws the region with the canvas's renderer and fonts (renderer/boards/snapshot.ts)
  snapshot: async (r) => {
    if (!win || win.isDestroyed()) return null
    const png = await win.webContents.executeJavaScript(`window.__fridaySnapshot?.(${JSON.stringify(r)}) ?? null`)
    return typeof png === 'string' && png ? png : null
  },
  mcp: (sessionId) => (boardMcp ? { name: BOARD_SERVER, url: boardMcp.url, headers: boardMcp.headers(sessionId) } : null),
  // board_add_files: the page reads each file in with the import a drop uses (renderer/boards/agentImport.ts)
  importer: {
    projectDir: (boardId) => projects().forBoard(boardId)?.root_path ?? null,
    view: async (boardId) => {
      if (!win || win.isDestroyed()) return null
      const v = await win.webContents.executeJavaScript('window.__fridayView?.() ?? null').catch(() => null)
      return v && v.boardId === boardId && Array.isArray(v.center) ? [Number(v.center[0]), Number(v.center[1])] : null
    },
    read: async (file) => {
      if (!win || win.isDestroyed()) return { error: 'cannot be read in: friday has no window open' }
      const token = stageBytes(new Uint8Array(await readFile(file.path)))
      const r = await win.webContents.executeJavaScript(`window.__fridayImportFile?.(${JSON.stringify({ token, name: file.name, size: file.size })}) ?? null`).catch(() => null)
      return r && ('card' in r || 'error' in r) ? r : { error: 'could not be read in' }
    },
  },
}))
registerCoordinator(agent)

// the optional friday account (src/main/auth, captain drive handoffs/public/auth.md). Signed out is the default: until
// the person chooses Sign in, nothing here runs and nothing touches the Keychain.
const authFile = () => join(app.getPath('userData'), 'auth.bin')
const deviceId = () => {
  const path = join(app.getPath('userData'), 'device-id')
  try { return readFileSync(path, 'utf8').trim() } catch { /* first sign-in on this install */ }
  const id = randomUUID()
  writeFileSync(path, id)
  return id
}
let authService: AuthService | null = null
const auth = () => (authService ??= new AuthService({
  api: API_URL,
  fetch: apiFetch,
  store: new TokenStore(authFile(), safeStorage),
  device: () => ({ id: deviceId(), name: hostname().replace(/\.local$/, ''), platform: process.platform }),
  // e2e runs never open the person's browser; the test reads the URL and plays the browser itself
  openExternal: process.env.FRIDAY_E2E ? async (url) => { Object.assign(globalThis, { __fridayAuthOpened: url }) } : (url) => shell.openExternal(url),
  // a dev build comes back on a loopback port, since friday:// could open an installed copy instead
  loopback: app.isPackaged || process.env.FRIDAY_AUTH_REDIRECT === 'scheme' ? undefined : startLoopback,
  changed: (s) => {
    toPage(CHANNELS.auth.changed, s)
    if (s.state === 'signed-in') sync().start()
    else if (s.state === 'signed-out') {
      syncEngine?.stop()
      liveClient?.stop()
    }
  },
}))
registerAuth(auth)

// sharing (main/share.ts, docs/share-v2.md): the Share card's calls, and an offline link opened as a board of this account
let shareService: ShareService | null = null
const share = () => (shareService ??= new ShareService({
  api: API_URL,
  fetch: apiFetch,
  token: (fresh) => auth().getAccessToken(fresh),
  flush: async (boardId) => { await (boardId ? syncEngine?.publish(boardId) : syncEngine?.tick()) },
  // SyncEngine.left lands with unit 4 (FRID-153); until then a leave waits for the next library read
  left: async (id) => { await (syncEngine as { left?: (boardId: string) => Promise<void> } | null)?.left?.(id) },
  filesRoot: files().root,
  store: boards,
  notebooks: () => notebooks(),
  open: (f) => {
    show()
    if (win && !win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send(CHANNELS.file.opened, f)
    else pendingCopy = f
  },
  opened: (c) => {
    projectsChanged()
    show()
    toPage(CHANNELS.share.opened, c)
    void syncEngine?.tick()
  },
  failed: (message) => { show(); toPage(CHANNELS.share.failed, message) },
}))
const isShareCreate = (a: unknown): a is { boardId: string; expiresAt: number | null; allowImport: boolean } =>
  !!a && typeof a === 'object' && typeof (a as { boardId?: unknown }).boardId === 'string' && typeof (a as { allowImport?: unknown }).allowImport === 'boolean' &&
  ((a as { expiresAt?: unknown }).expiresAt === null || Number.isInteger((a as { expiresAt?: unknown }).expiresAt))
const isShareUpdate = (a: unknown): a is { id: string; expiresAt?: number | null; allowImport?: boolean; refreeze?: true } =>
  !!a && typeof a === 'object' && typeof (a as { id?: unknown }).id === 'string'
handle(CHANNELS.share.list, isString, (boardId) => share().list(boardId))
handle(CHANNELS.share.create, isShareCreate, (a) => share().create(a))
handle(CHANNELS.share.update, isShareUpdate, (a) => share().update(a))
handle(CHANNELS.share.revoke, isString, (id) => share().revoke(id))
const isBoardEmail = (a: unknown): a is { boardId: string; email: string } =>
  !!a && typeof a === 'object' && typeof (a as { boardId?: unknown }).boardId === 'string' && typeof (a as { email?: unknown }).email === 'string'
handle(CHANNELS.share.people, isString, (boardId) => share().people(boardId))
handle(CHANNELS.share.invite, isBoardEmail, (a) => share().invite(a))
handle(CHANNELS.share.remove, isBoardEmail, (a) => share().remove(a))
handle(CHANNELS.share.leave, isString, (boardId) => share().leave(boardId))
const isJoinByLink = (a: unknown): a is { boardId: string; on: boolean } =>
  !!a && typeof a === 'object' && typeof (a as { boardId?: unknown }).boardId === 'string' && typeof (a as { on?: unknown }).on === 'boolean'
handle(CHANNELS.share.setJoinByLink, isJoinByLink, (a) => share().setJoinByLink(a))
handle(CHANNELS.share.resetBoardLink, isString, (boardId) => share().resetBoardLink(boardId))
handle(CHANNELS.share.link, isString, (boardId) => share().link(boardId))
handle(CHANNELS.share.makeLink, isString, (boardId) => share().makeLink(boardId))
handle(CHANNELS.share.stopLink, isString, (boardId) => share().stopLink(boardId))

// board sync (docs/sync.md section 3): runs only while signed in, and friday.db stays the main copy either way. Built on
// the first sign-in; a scene change reaches the page the way an agent's does, for the board it has open.
// the live doorbell of the open shared board (main/sync/live.ts): a bell runs a sync pass and tells the page who is here
let liveClient: Live | null = null
const live = () => (liveClient ??= new Live({
  api: API_URL,
  token: (fresh) => auth().getAccessToken(fresh),
  rang: (boardId) => {
    toPage(CHANNELS.sync.presenceChanged, { boardId, here: live().here(boardId) })
    void syncEngine?.tick()
  },
  now: Date.now,
  later: (fn, ms) => {
    const t = setTimeout(fn, ms)
    return () => clearTimeout(t)
  },
}))
handle(CHANNELS.sync.presence, isString, (boardId) => liveClient?.here(boardId) ?? [])
let syncEngine: SyncEngine | null = null
const sync = () => (syncEngine ??= new SyncEngine({
  store: boards(),
  files: files(),
  api: API_URL,
  fetch: apiFetch,
  token: (fresh) => auth().getAccessToken(fresh),
  scene: (e) => { if (e.boardId === boards().getSetting('active_board')) toPage(CHANNELS.boards.external, e) },
  conflict: (boardId) => offerConflicts(boardId),
  // the page reloads its board list on projects.changed, as for a board an agent made through the board MCP server
  listed: projectsChanged,
  file: (fileId) => toPage(CHANNELS.sync.file, fileId),
  chat: (boardId, rows) => agent().synced(boardId, rows),
  changed: (s) => toPage(CHANNELS.sync.changed, s),
  removed: (b) => toPage(CHANNELS.sync.removed, b),
  live: live(),
  notebooks: { host: notebooks, device: hostname().replace(/\.local$/, '') },
  now: Date.now,
  later: (fn, ms) => {
    const t = setTimeout(fn, ms)
    return () => clearTimeout(t)
  },
}))
handle(CHANNELS.sync.status, any, () => syncEngine?.status() ?? { engine: { state: 'off' }, problems: [] })
// a conflict on the open board is offered at once; one on another board, or from before a restart, when it opens
function offerConflicts(boardId: string) {
  if (boardId !== boards().getSetting('active_board')) return
  for (const c of boards().takeConflicts(boardId)) toPage(CHANNELS.sync.conflict, { boardId, ...c })
}
const isRestore = (a: unknown): a is { boardId: string; seq: number } =>
  !!a && typeof a === 'object' && typeof (a as { boardId?: unknown }).boardId === 'string' && Number.isInteger((a as { seq?: unknown }).seq)
// Restore redraws the page the way an outside change does, and the next pass pushes the restored version
handle(CHANNELS.sync.restore, isRestore, ({ boardId, seq }) => {
  const t = boards().restoreConflict(boardId, seq)
  if (!t || !(t.put.length || t.del.length)) return false
  toPage(CHANNELS.boards.external, { boardId, rev: t.rev, put: t.put, del: t.del, runId: null, label: boards().get(boardId)?.activity ?? '' })
  void syncEngine?.tick()
  return true
})
// friday://board/<id> opens a board this account is on, after a library read when it is not here yet (docs/share-v2.md).
// active_board makes a page that is still loading open it; a loaded page hears boards.show.
async function openBoardLink(url: string): Promise<boolean> {
  const id = /^friday:\/\/board\/([0-9a-z]{1,40})\/?(?:[?#].*)?$/.exec(url)?.[1]
  if (!id) return false
  const here = () => { const b = boards().get(id); return !!b && b.deletedAt === null }
  if (!here()) await syncEngine?.refresh()
  if (!here()) {
    toPage(CHANNELS.share.failed, 'That board is not in your friday library. Sign in with the account it was shared with, or ask its owner to invite you.')
    return true
  }
  boards().setSetting('active_board', id)
  toPage(CHANNELS.boards.show, id)
  return true
}
// friday://board/<id> opens a board; friday://import?snapshot=… is Import a copy from a link's page; anything else is a sign-in callback
const openAuthLink = (url: string) => void app.whenReady().then(async () => { if (await openBoardLink(url) || await share().importLink(url) || await auth().handleUrl(url)) show() })
// macOS reads friday:// from Info.plist (electron-builder.yml); Windows and Linux register at run time, packaged only
if (app.isPackaged && process.platform !== 'darwin') app.setAsDefaultProtocolClient('friday')
app.on('open-url', (e, url) => {
  e.preventDefault()
  openAuthLink(url)
})

// notebook cards (captain drive handoffs/notebook-spec.md): .ipynb files, uv envs and one Python kernel per board.
// The board tools reach the same instance through notebooks() in notebook/service.ts.
const notebookService = startNotebooks({
  userData: app.getPath('userData'),
  projectDir: (boardId) => {
    const p = projects().forBoard(boardId)
    if (!p) return null
    if (!existsSync(p.root_path)) throw new Error('The project folder is missing: ' + p.root_path + '. Relink the project first.')
    return p.root_path
  },
})
registerNotebook(notebookService, () => (win && !win.isDestroyed() ? win : null))
setNotebookApi(notebookService)

// the board tools as one MCP server (docs/board-mcp.md): friday's own session and outside agents (Claude Code, Codex,
// Cursor) use the same tools on the same compare-and-set path; the page sees their edits on boards.external
let boardMcp: BoardMcp | null = null
const startBoardServer = () => startBoardMcp({
  discoveryFile: join(app.getPath('userData'), DISCOVERY_FILE_NAME),
  dispatch: async (c) => {
    const tool = boardToolName(c.name)
    // an image's picture comes straight from the file store: it needs no board and changes nothing
    if (tool === 'board_image') return boardImageTool(files(), c.args)
    if (tool === 'board_file') return boardFileTool(files(), c.args)
    if (c.sessionId) return agent().runBoardTool(c.sessionId, c.name, c.args, c.callId)
    if (tool && isCreateTool(tool)) {
      const r = await runCreateTool({ boards: boards(), projects: projects() }, tool, c.args)
      if (!r.isError) projectsChanged()
      return r
    }
    const asked = typeof c.args.boardId === 'string' && c.args.boardId ? c.args.boardId : null
    const boardId = asked ?? c.boardId ?? boards().getSetting('active_board')
    if (!boardId) return { text: 'friday: no board is open. Open one in friday, or name one with the X-Friday-Board header.', isError: true }
    return agent().runOutsideTool(boardId, c.name, c.args)
  },
}).then((m) => { boardMcp = m; log('board mcp ready') }, (err) => console.error('[friday] the board MCP server did not start', err))
// the real-Claude smoke check drives the service from the main process, as a future UI's bridge would
// projects-e2e makes worktrees from the main process too, as a subagent run would
if (process.env.FRIDAY_E2E) Object.assign(globalThis, { __fridayAgent: agent, __fridayProjects: projects, __fridayWorktrees: worktrees, __fridayAuth: () => auth(), __fridaySync: () => sync() })

on(CHANNELS.perf.mark, isString, (name) => log(name))
handle(CHANNELS.perf.report, any, (data) => {
  const metrics = app.getAppMetrics().map((m) => ({ type: m.type, workingSetKB: m.memory.workingSetSize, privateKB: m.memory.privateBytes }))
  process.stdout.write('FRIDAY_PERF ' + JSON.stringify({ marks, metrics, ...(data as object) }) + '\n')
  return true
})
on(CHANNELS.perf.quit, any, () => app.quit())

app.on('open-file', (e, path) => {
  e.preventDefault()
  if (win) void readBoard(path).then((f) => win?.webContents.send(CHANNELS.file.opened, f)).catch(() => {})
  else pendingOpen = path
})

if (!perf && !app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', (_e, argv) => {
  const link = findDeepLink(argv)
  if (link) openAuthLink(link)
  show()
})
app.on('activate', show)
app.on('before-quit', (e) => {
  quitting = true
  notebookService.flush()
  void notebookService.shutdownAll()
  if (flushed || perf || !win || win.isDestroyed() || !store) return
  e.preventDefault()
  const done = () => {
    if (flushed) return
    flushed = true
    app.quit()
  }
  flushWait = done
  setTimeout(done, 1000)
  win.webContents.send(CHANNELS.boards.flush)
})
app.on('will-quit', () => {
  syncEngine?.stop()
  liveClient?.stop()
  notebookService.flush()
  void agentService?.closeAll()
  void boardMcp?.close()
  agentHost.stop()
  reg?.terminals.killAll()
  try { store?.close() } catch { /* quitting anyway */ }
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || perf) app.quit()
})

app.whenReady().then(() => {
  log('app ready')
  // a turn that was running when friday last quit did not finish: say so rather than leaving it "running"
  try { agent().recover() } catch (err) { console.error('[friday] coordinator recovery failed', err) }
  // friday's page is bundled in the app, so there is no remote origin to preconnect to
  buildMenu(() => win, () => void checkForUpdate().then((s) => updated(s, true)))
  registerFiles(files, ['persist:friday-app', 'friday-perf'], () => win)
  registerNotebookFrames(['persist:friday-app', 'friday-perf'])
  setUpWebSession()
  if (!perf) setTimeout(() => files().sweepPartial(), 10_000).unref()
  start()
  void startBoardServer()
  if (!perf) startUpdateChecks((s) => updated(s, false))
  // a saved sign-in: refresh once, so a device revoked elsewhere shows as signed out, and start sync
  if (!perf && existsSync(authFile())) setTimeout(() => {
    void auth().getAccessToken().catch(() => {})
    void auth().status().then((s) => { if (s.state === 'signed-in') sync().start() })
  }, 3000).unref()
  if (!perf) {
    setTimeout(sweepWorktrees, 10_000).unref()
    setInterval(sweepWorktrees, 30 * 60_000).unref()
  }
})

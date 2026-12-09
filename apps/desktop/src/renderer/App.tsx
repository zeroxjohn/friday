import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import type { AuthStatus, BoardSummary, ProjectSummary, ShareResult, VideoNow } from '../bridge/types'
import { SEEDS } from '../shared/seeds'
import { BoardSync, type SyncUpdate } from './boards/sync'
import { Editor } from './canvas/editor'
import { fromExcalidraw, parseFile, serialize } from './canvas/io'
import { embedFiles, restoreFiles } from './canvas/imageImport'
import { imageReady } from './canvas/images'
import { measureText } from './canvas/shapes'
import { isEmbed } from './canvas/types'
import { markBounds, NewWork } from './canvas/newWork'
import { isMathText } from './embeds/load'
import { eventKeepsKeys, keepsKeys } from './canvas/keyTarget'
import { AnswerCards } from './agent/AnswerCards'
import { cardScale, editCaption, flyTarget, labelOnBoard, type Rect } from './agent/answers'
import { EditCaption, type EditDone } from './agent/EditCaption'
import { AskButton, AskPopover } from './agent/AskPopover'
import { useAgentChat } from './agent/useAgentChat'
import { NOTEBOOK_ASK_EVENT, type NotebookAsk } from './agent/notebookAsk'
import { MorphTooltip } from './components/MorphTooltip'
import { AvatarStack } from './ui/Avatar'
import { Icons } from './ui/icons'
import { fakeShare, shareApi } from './ui/shareBridge'
import { MinimapPanel } from './ui/Minimap'
import { NewWorkChips } from './ui/NewWorkChips'
import { Properties } from './ui/Properties'
import { LinkEmbed } from './ui/LinkEmbed'
import { Sidebar, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from './ui/Sidebar'
import { Toolbar } from './ui/Toolbar'
import { usePeek } from './ui/peek'
import { connectPreviews } from './canvas/filePreviews'
import { selectedShapes, type ShapeLike } from '../shared/shapes'

// launch does not need these, so they load on first use
// the page strip of a selected file card loads just after the first paint: no board needs it to draw
const AgentCard = lazy(() => import('./agent/AgentCard').then((m) => ({ default: m.AgentCard })))
const FileStrip = lazy(() => import('./ui/FileStrip').then((m) => ({ default: m.FileStrip })))
const Help = lazy(() => import('./ui/Help').then((m) => ({ default: m.Help })))
const ShareDialog = lazy(() => import('./ui/ShareDialog').then((m) => ({ default: m.ShareDialog })))
const Settings = lazy(() => import('./ui/Settings').then((m) => ({ default: m.Settings })))
// loads after the first frame: the notice only matters once a check (5 s after launch) finds a newer release
const UpdateNotice = lazy(() => import('./ui/UpdateNotice').then((m) => ({ default: m.UpdateNotice })))
const BoardEmbeds = lazy(() => import('./embeds/load').then((l) => l.loadEmbeds()).then((m) => ({ default: m.BoardEmbeds })))
const desktop = window.fridayDesktop

/** The "friday architecture" board's elements, from its seed builder (loaded on first use; the font first, so the text measures as it renders). */
async function architectureElements() {
  const [seed] = await Promise.all([import('./boards/seeds/architecture'), document.fonts.load('28px Virgil')])
  return seed.buildArchitecture(measureText)
}

/** A new "friday architecture" board, or one titled for a library that keeps an edited older copy. */
async function createArchitecture(title: string = SEEDS.architecture.title) {
  return desktop!.boards.create({ title, elements: await architectureElements(), source: 'seed:architecture', activity: 'friday, drawn by its own seed builder' })
}

/** friday v0 kept one board here. On the first run with boards it becomes a board in the library. */
const AUTOSAVE_KEY = 'friday:board'
const SIDEBAR_KEY = 'friday:sidebar'
const MINIMAP_KEY = 'friday:minimap'
const AGENT_KEY = 'friday:agent-panel'
const PROPS_KEY = 'friday:properties'
const params = new URLSearchParams(location.search)
const isPerf = __DEV_TOOLS__ && params.get('perf') === '1'
const isE2E = params.has('e2e')
const breakUi = __DEV_TOOLS__ && params.has('breakui')

interface Lib { boards: BoardSummary[]; trash: BoardSummary[]; projects: ProjectSummary[] }
interface Toast { msg: string; action?: { label: string; run: () => void } }

const byRecent = (a: BoardSummary, b: BoardSummary) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1)
const ipcError = (err: unknown) => String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const stem = (name: string) => name.replace(/\.(friday|excalidraw|json)$/i, '') || 'Untitled'

function readSidebar(): { w: number; open: boolean } {
  // perf runs measure the canvas at the same width as before the sidebar existed
  if (isPerf) return { w: SIDEBAR_DEFAULT, open: false }
  try {
    const s = JSON.parse(localStorage.getItem(SIDEBAR_KEY) ?? '{}')
    const w = Number(s.w)
    return { w: isFinite(w) && w ? Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, w)) : SIDEBAR_DEFAULT, open: s.open !== false }
  } catch {
    return { w: SIDEBAR_DEFAULT, open: true }
  }
}

/** The zoom label: it alone renders while the board zooms. */
function ZoomValue({ editor }: { editor: Editor }) {
  const zoom = useSyncExternalStore(editor.subscribe, () => Math.round(editor.viewport.zoom * 100))
  return <button className="zoom-value" title="Reset zoom  ⌘0" onClick={() => editor.resetZoom()}>{zoom}%</button>
}

export function App() {
  const editor = useMemo(() => new Editor(), [])
  const hostRef = useRef<HTMLDivElement>(null)
  const appRef = useRef<HTMLDivElement>(null)
  const ui = useSyncExternalStore(editor.subscribe, editor.getUI)
  const [lib, setLib] = useState<Lib>({ boards: [], trash: [], projects: [] })
  const [fixture, setFixture] = useState<Lib | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const activeRef = useRef<string | null>(null)
  const readyRef = useRef(false)
  const [help, setHelp] = useState(false)
  const [settings, setSettings] = useState<{ section?: string } | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [sidebar, setSidebar] = useState(readSidebar)
  // perf runs measure the canvas alone; everyone else gets the minimap until they hide it
  const [minimap, setMinimap] = useState(() => !isPerf && localStorage.getItem(MINIMAP_KEY) !== 'hidden')
  const [searchRequest, setSearchRequest] = useState(0)
  // the agent card (open, and mounted: it stays mounted while it springs out after a close) and the ask popover
  // (the element ids it opened with, null while closed)
  const [agentOpen, setAgentOpen] = useState(() => !isPerf && localStorage.getItem(AGENT_KEY) === 'open')
  const [agentMounted, setAgentMounted] = useState(agentOpen)
  const [ask, setAsk] = useState<{ ids: string[]; reply: { cardId: string; label: string } | null; notebook?: NotebookAsk } | null>(null)
  // the answer card last pressed: its leader turns blue and it lifts (a press on the canvas clears it)
  const [focusedCard, setFocusedCard] = useState<string | null>(null)
  // a thread row's click: which card to open, and which turn's Details to open and scroll to (null: none)
  const [reveal, setReveal] = useState<{ cardId: string; runId: string | null; n: number } | null>(null)
  const { peek, open: openPeek, end: endPeek, leave: leavePeek, enterEdge: enterLeftEdge } = usePeek('.sidebar, .menu, .sidebar-toggle')
  useEffect(() => desktop?.window.onFullscreen(setFullscreen), [])
  const toastTimer = useRef(0)

  const say = useCallback((msg: string, action?: Toast['action']) => {
    setToast({ msg, action })
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), action ? 6000 : 3200)
  }, [])
  // Import a copy from a snapshot link's page could not make the board
  useEffect(() => (desktop?.features.includes('share') ? desktop.share.onFailed((m) => say(m)) : undefined), [say])


  const onSyncUpdate = useCallback((u: SyncUpdate) => {
    setLib((l) => ({
      ...l,
      boards: l.boards.map((b) => (b.id !== u.id ? b : {
        ...b,
        ...(u.rev !== undefined ? { rev: u.rev } : {}),
        ...(u.updatedAt !== undefined ? { updatedAt: u.updatedAt } : {}),
        ...(u.elementCount !== undefined ? { elementCount: u.elementCount } : {}),
        ...(u.activity !== undefined ? { activity: u.activity } : {}),
        ...(u.thumbnail !== undefined ? { thumbnail: u.thumbnail } : {}),
      })).sort(byRecent),
    }))
  }, [])
  const sync = useMemo(() => new BoardSync(editor, onSyncUpdate), [editor, onSyncUpdate])

  // A board edit made outside the page (an agent on friday's board MCP server) arrives from the main process: show it at
  // once, as one undo step. It is already stored, so the page adopts it instead of writing it back.

  const refresh = useCallback(async () => {
    if (!desktop) return
    const l = await desktop.boards.list()
    setLib({ boards: l.boards, trash: l.trash, projects: l.projects })
  }, [])

  // a project changed in main (missing, relinked, a worktree merged or cleaned up): its board list may have too (detach)
  useEffect(() => desktop?.projects.onChanged(() => void refresh()), [refresh])

  useEffect(() => { editor.notify = say }, [editor, say])

  const openBoard = useCallback(async (id: string) => {
    if (id === activeRef.current) return
    await sync.open(id)
    activeRef.current = id
    setActiveId(id)
  }, [sync])

  // sharing (docs/share-v2.md): a copy from an offline link is a board of this account now; this account is no longer on a shared board
  useEffect(() => (desktop?.features.includes('share') && desktop.share.onOpened ? desktop.share.onOpened(async (c) => {
    say('Your own copy of ' + c.title + ', from ' + c.ownerName + '. Nothing syncs back.')
    await refresh()
    await openBoard(c.boardId)
  }) : undefined), [say, refresh, openBoard])
  useEffect(() => (desktop?.features.includes('sync') && desktop.sync.onRemoved ? desktop.sync.onRemoved(async (b) => {
    say(b.ownerName + ' removed you from ' + b.title + '.')
    const l = await desktop.boards.list()
    if (b.boardId === activeRef.current) await openBoard(l.boards.find((x) => x.id !== b.boardId)?.id ?? (await desktop.boards.create({})).id)
    await refresh()
  }) : undefined), [say, refresh, openBoard])

  useLayoutEffect(() => {
    const host = hostRef.current!
    editor.importer = (data) => fromExcalidraw((data as { elements: unknown[] }).elements)
    if (desktop) {
      editor.files = desktop.files
      connectPreviews(desktop.files, (id, p) => editor.applyFilePreview(id, p))
      editor.pickFiles = async () => (await desktop.files.pick()).map((f) => ({ name: f.name, size: f.size, read: async () => f.bytes ?? new Uint8Array() }))
      editor.openFile = (el) => void desktop.files.open({ id: el.fileId, name: el.name }).then((r) => r.error && editor.notify?.(r.error), () => editor.notify?.('friday could not open this file.'))
      if (desktop.features.includes('notebook')) {
        editor.notebooks = desktop.notebook
        editor.boardId = () => activeRef.current
      }
    }
    editor.theme = (document.documentElement.dataset.theme as 'light' | 'dark') ?? 'light'
    editor.attach(host)
    editor.centerOrigin()
    Promise.all(['20px Virgil', '20px "Inter Variable"', '20px "Geist Mono"'].map((f) => document.fonts.load(f))).then(() => editor.invalidate())
    if (isPerf) {
      void import('./perf').then((m) => m.runPerf(editor))
      return () => editor.detach()
    }
    return () => editor.detach()
  }, [editor])

  // open the library: import the v0 autosave once, then reopen the last board. Once per library, the architecture
  // board is added (or shown, when an earlier build already added it) and opened instead; once per new version of it,
  // an unedited copy is replaced in place, or the new one is added beside an edited copy, and opened.
  useEffect(() => {
    if (!desktop || isPerf) return
    const stop = sync.start()
    let dead = false
    void (async () => {
      const page = import('./boards/syncPage')
      const l = await desktop.boards.list()
      let openId = l.activeId && l.boards.some((b) => b.id === l.activeId) ? l.activeId : l.boards[0]?.id ?? null
      const saved = localStorage.getItem(AUTOSAVE_KEY)
      if (saved) {
        try {
          const { file, name } = JSON.parse(saved)
          const loaded = parseFile(file)
          const b = await desktop.boards.importAutosave({ title: stem(String(name || 'Untitled')), elements: loaded.elements, viewport: loaded.viewport })
          if (b) openId = b.id
          localStorage.setItem(AUTOSAVE_KEY + ':v0-backup', saved)
          localStorage.removeItem(AUTOSAVE_KEY)
        } catch {
          /* a broken autosave never blocks the app; it stays in local storage */
        }
      }
      const seed = await desktop.boards.seed('architecture')
      if (seed.due && seed.replace && seed.existing) {
        const done = await desktop.boards.reseed({ name: 'architecture', id: seed.existing, elements: await architectureElements() })
        openId = done?.id ?? openId
      } else if (seed.due) openId = seed.existing ?? (await createArchitecture(seed.title)).id
      if (!openId) openId = (await desktop.boards.create({})).id
      if (dead) return
      // sync's toasts listen before the first board opens, so an offer made on that open is not missed
      ;(await page).startSyncPage({ desktop, editor, sync, say, hush: () => setToast(null), open: openBoard })
      await openBoard(openId)
      await refresh()
      readyRef.current = true
      if (isE2E) Object.assign(window, { __friday: editor, __fridayImages: { ready: imageReady } })
    })()
    return () => { dead = true; stop() }
  }, [editor, sync, openBoard, refresh, say])

  // board_add_files puts files at the centre of the person's view when the board it adds to is the one open here
  useEffect(() => {
    window.__fridayView = () => (activeRef.current ? { boardId: activeRef.current, center: editor.viewCenter() } : null)
    return () => { delete window.__fridayView }
  }, [editor])

  if (isE2E) Object.assign(window, { __fridayBoards: { ready: () => readyRef.current, activeId: () => activeRef.current, flush: () => sync.flush(), refresh } })

  // ui/glass.ts, loaded after first paint, pauses the answer cards' blur while the view moves
  useEffect(() => editor.onFrame(() => void dispatchEvent(new CustomEvent('friday:view', { detail: editor.viewport }))), [editor])

  // theme: editor owns it (Alt+Shift+D works on the canvas), the page and the window follow
  useEffect(() => {
    document.documentElement.dataset.theme = ui.theme
    localStorage.setItem('friday:theme', ui.theme)
    desktop?.theme.set(ui.theme)
  }, [ui.theme])

  const shownLib = fixture ?? lib
  // with fixtures, a row press selects that row only: the fixtures are not boards in the library
  const [fixtureActive, setFixtureActive] = useState<string | null>(null)
  const shownActive = fixture ? (fixture.boards.some((b) => b.id === fixtureActive) ? fixtureActive : fixture.boards[0]?.id ?? null) : activeId
  const active = shownLib.boards.find((b) => b.id === shownActive) ?? null
  const viewOnly = active?.shared?.role === 'viewer'
  useEffect(() => editor.setViewOnly(viewOnly), [editor, viewOnly])
  const title = active?.title ?? 'Untitled'
  // opening a project board looks at its folder again, so a moved folder shows as missing before an agent needs it
  const activeProject = fixture ? null : active?.projectId ?? null
  const activeProjectName = shownLib.projects.find((p) => p.id === active?.projectId)?.title ?? null

  // the signed-in account, and who is on the open shared board now (sync.presence; empty until the live socket lands)
  const [me, setMe] = useState<string | null>(null)
  useEffect(() => {
    if (!desktop?.features.includes('auth')) return
    const set = (s: AuthStatus) => setMe(s.user?.id ?? null)
    void desktop.auth.status().then(set)
    return desktop.auth.onChanged(set)
  }, [])
  const shownMe = fixture ? fakeShare()?.me.id ?? me : me
  const [presence, setPresence] = useState<{ boardId: string | null; here: string[] }>({ boardId: null, here: [] })
  const sharedOpen = active?.shared ? active.id : null
  useEffect(() => {
    const fake = fixture ? fakeShare() : null
    if (fake) return setPresence({ boardId: sharedOpen, here: sharedOpen ? fake.presence[sharedOpen] ?? [] : [] })
    if (!sharedOpen || !desktop?.features.includes('sync') || !desktop.sync.presence) return setPresence({ boardId: null, here: [] })
    let live = true
    void desktop.sync.presence(sharedOpen).then((here) => { if (live) setPresence({ boardId: sharedOpen, here }) })
    const off = desktop.sync.onPresence((p) => { if (p.boardId === sharedOpen) setPresence(p) })
    return () => { live = false; off() }
  }, [sharedOpen, fixture])
  const here = useMemo(() => new Set(presence.boardId === sharedOpen ? presence.here : []), [presence, sharedOpen])
  useEffect(() => {
    if (activeProject) void desktop?.projects.check(activeProject).catch(() => {})
  }, [activeId, activeProject])
  useEffect(() => {
    desktop?.doc.setState({ path: null, name: title, dirty: false })
  }, [title])

  // ---------- board commands ----------
  const newBoard = useCallback(async () => {
    if (!desktop) return
    const b = await desktop.boards.create({})
    await openBoard(b.id)
    await refresh()
  }, [openBoard, refresh])

  const newProjectBoard = useCallback(async (path?: string) => {
    if (!desktop) return
    try {
      const at = path ?? (await desktop.projects.pickFolder())
      if (!at) return
      const { board } = await desktop.projects.createBoard({ path: at })
      await openBoard(board.id)
      await refresh()
    } catch (err) {
      say(ipcError(err))
    }
  }, [openBoard, refresh, say])
  const pickProjectBoard = useCallback(() => void newProjectBoard(), [newProjectBoard])
  const projectBoardAt = useCallback((path: string) => void newProjectBoard(path), [newProjectBoard])

  const detachBoard = useCallback(async (id: string) => {
    if (!desktop) return
    try {
      await desktop.projects.detach(id)
      await refresh()
    } catch (err) {
      say(ipcError(err))
    }
  }, [refresh, say])

  const addArchitecture = useCallback(async () => {
    if (!desktop) return
    const b = await createArchitecture()
    await openBoard(b.id)
    await refresh()
  }, [openBoard, refresh])

  const importText = useCallback(async (text: string, name: string, source: 'file' | 'drop') => {
    if (!desktop) return
    try {
      const loaded = parseFile(text)
      const restored = await restoreFiles(loaded.elements, loaded.files, desktop.files)
      const b = await desktop.boards.create({
        title: stem(name), elements: restored.elements, viewport: loaded.viewport ?? null,
        source: source === 'drop' ? 'drop' : loaded.format === 'friday' ? 'friday-file' : 'excalidraw-file', activity: 'Imported ' + name,
      })
      await openBoard(b.id)
      await refresh()
      const skipped = Object.entries(loaded.skipped).map(([t, n]) => `${n} ${t}`).join(', ')
      const missing = restored.failed ? ` ${restored.failed} image${restored.failed === 1 ? '' : 's'} could not be read.` : ''
      say(`Imported ${loaded.elements.length} elements from ${name}` + (skipped ? `. Not supported yet: ${skipped}.` : '.') + missing)
    } catch (err) {
      say((err as Error).message)
    }
  }, [openBoard, refresh, say])

  const importFile = useCallback(async () => {
    const f = await desktop?.file.open()
    if (f) await importText(f.text, f.name, 'file')
  }, [importText])

  const exportBoard = useCallback(async () => {
    if (!desktop) return
    await sync.flush()
    const r = await desktop.file.save({ path: null, text: serialize(editor.scene.elements, editor.viewport, await embedFiles(editor.scene.elements)), suggestedName: title })
    if (r) say(`Exported ${r.name}`)
  }, [editor, sync, title, say])

  const renameBoard = useCallback(async (id: string, t: string) => {
    if (!desktop) return
    await desktop.boards.rename({ id, title: t })
    await refresh()
  }, [refresh])

  const duplicateBoard = useCallback(async (id: string) => {
    if (!desktop) return
    if (id === activeRef.current) await sync.flush()
    const b = await desktop.boards.duplicate(id)
    await openBoard(b.id)
    await refresh()
  }, [sync, openBoard, refresh])

  const restoreBoard = useCallback(async (id: string) => {
    if (!desktop) return
    const b = await desktop.boards.restore(id)
    await refresh()
    if (b) await openBoard(b.id)
  }, [openBoard, refresh])

  const deleteBoard = useCallback(async (id: string) => {
    if (!desktop) return
    const b = lib.boards.find((x) => x.id === id)
    if (id === activeRef.current) {
      editor.commitText()
      await sync.flush()
      const next = lib.boards.find((x) => x.id !== id)?.id ?? (await desktop.boards.create({})).id
      await desktop.boards.trash(id)
      await openBoard(next)
    } else {
      await desktop.boards.trash(id)
    }
    await refresh()
    say(`Moved “${b?.title ?? 'board'}” to the trash`, { label: 'Undo', run: () => { setToast(null); void restoreBoard(id) } })
  }, [editor, lib.boards, sync, openBoard, refresh, restoreBoard, say])

  // Leave board, from a member's row menu or the Share card: off the board, then on to another board if it was open
  const leaveBoard = useCallback(async (id: string): Promise<ShareResult<null>> => {
    const s = shareApi()
    if (!s) return { ok: false, error: 'Sharing is not available in this build of friday.', code: 'refused' }
    const r = await s.leave(id)
    if (!r.ok) { say(r.error); return r }
    if (fixture) { setFixture((f) => f && { ...f, boards: f.boards.filter((b) => b.id !== id) }); return r }
    if (desktop && id === activeRef.current) await openBoard(lib.boards.find((x) => x.id !== id)?.id ?? (await desktop.boards.create({})).id)
    await refresh()
    return r
  }, [fixture, lib.boards, openBoard, refresh, say])

  const purgeBoard = useCallback(async (id: string) => {
    await desktop?.boards.purge(id)
    await refresh()
  }, [refresh])

  // ---------- sidebar: open, collapse (a spring when clicked, instant from the keyboard), resize ----------
  // the width lives in a CSS variable written here, never by React, so a render cannot jump an animation
  const sbX = useRef({ x: sidebar.open ? sidebar.w : 0, v: 0, raf: 0 })
  const setSbX = (x: number) => { appRef.current?.style.setProperty('--sb-w', Math.max(0, x) + 'px'); dispatchEvent(new Event('sb')) }
  useLayoutEffect(() => setSbX(sbX.current.x), [])
  const moveSidebar = useCallback((target: number, animate: boolean) => {
    const s = sbX.current
    cancelAnimationFrame(s.raf)
    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      s.x = target; s.v = 0; setSbX(target)
      return
    }
    // the soft spring's stiffness (tokens.css --fd-spring-soft), critically damped: the panel was not thrown, so
    // it must not overshoot ([apple] §4). Starts from the current width and speed, so a second click reverses it.
    const k = Number(getComputedStyle(document.documentElement).getPropertyValue('--fd-spring-soft').trim().split(/\s+/)[0]) || 260
    const c = 2 * Math.sqrt(k)
    let last = performance.now()
    const step = (t: number) => {
      const dt = Math.min(0.032, (t - last) / 1000)
      last = t
      for (let i = 0; i < 4; i++) {
        const h = dt / 4
        s.v += (-k * (s.x - target) - c * s.v) * h
        s.x += s.v * h
      }
      if (Math.abs(s.x - target) < 0.5 && Math.abs(s.v) < 4) { s.x = target; s.v = 0; setSbX(target); return }
      setSbX(s.x)
      s.raf = requestAnimationFrame(step)
    }
    s.raf = requestAnimationFrame(step)
  }, [])

  // side effects stay out of state updaters: React may run an updater twice
  const sidebarRef = useRef(sidebar)
  const applySidebar = useCallback((next: { w: number; open: boolean }, animate: boolean, persist = true) => {
    sidebarRef.current = next
    setSidebar(next)
    moveSidebar(next.open ? next.w : 0, animate)
    if (persist && !isPerf) localStorage.setItem(SIDEBAR_KEY, JSON.stringify(next))
  }, [moveSidebar])
  // peek: with the sidebar collapsed, the left edge shows it floating over the canvas until the pointer leaves it (usePeek)
  const toggleSidebar = useCallback((animate: boolean) => {
    endPeek(true)
    const s = sidebarRef.current
    if (s.open && appRef.current?.querySelector('.sidebar')?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
    applySidebar({ ...s, open: !s.open }, animate)
  }, [applySidebar, endPeek])
  const onWidth = useCallback((w: number, done: boolean) => applySidebar({ w, open: true }, false, done), [applySidebar])
  const showHelp = useCallback(() => setHelp(true), [])
  const toggleMinimap = useCallback(() => setMinimap((m) => !m), [])
  useEffect(() => { if (!isPerf) localStorage.setItem(MINIMAP_KEY, minimap ? 'shown' : 'hidden') }, [minimap])
  // the style panel shows for a tool or a selection until it is closed by hand (the × on it, the toolbar button, ⌥P); the choice is kept
  const [propsOpen, setPropsOpen] = useState(() => localStorage.getItem(PROPS_KEY) !== 'hidden')
  const toggleProps = useCallback(() => setPropsOpen((o) => !o), [])
  useEffect(() => { if (!isPerf) localStorage.setItem(PROPS_KEY, propsOpen ? 'shown' : 'hidden') }, [propsOpen])
  const showSettings = useCallback((section?: string) => setSettings({ section }), [])
  const toggleLock = useCallback(() => editor.setLocked(!ui.locked), [editor, ui.locked])
  const toggleTheme = useCallback(() => editor.setTheme(editor.theme === 'dark' ? 'light' : 'dark'), [editor])
  const findBoard = useCallback(() => {
    if (!sidebarRef.current.open) applySidebar({ ...sidebarRef.current, open: true }, false)
    // render now: keys typed right after Cmd+F must reach the field, not the canvas's tool shortcuts
    flushSync(() => setSearchRequest((n) => n + 1))
  }, [applySidebar])

  // ---------- AI step 1: the board's coordinator chat, the ask popover (⌘E) and the agent panel (⌘J) ----------
  const chat = useAgentChat(fixture ? null : activeId)
  // a viewer reads the board's agent threads and cannot ask, reply, stop or change a card
  const canAsk = chat.available && !viewOnly
  const noop = useCallback(() => {}, [])
  const agentOpenRef = useRef(agentOpen)
  // the Share dialog (docs/share.md) sits where the agent card does, so opening one closes the other
  const [shareOpen, setShareOpen] = useState(false)
  const [shareMounted, setShareMounted] = useState(false)
  const shareOpenRef = useRef(false)
  const toggleAgent = useCallback((open?: boolean) => {
    const next = open ?? !agentOpenRef.current
    agentOpenRef.current = next
    if (next) setAgentMounted(true)
    setAgentOpen(next)
    if (next && shareOpenRef.current) { shareOpenRef.current = false; setShareOpen(false) }
  }, [])
  const agentClosed = useCallback(() => setAgentMounted(false), [])
  const toggleShare = useCallback((open?: boolean) => {
    const next = open ?? !shareOpenRef.current
    shareOpenRef.current = next
    if (next) setShareMounted(true)
    setShareOpen(next)
    if (next && agentOpenRef.current) toggleAgent(false)
  }, [toggleAgent])
  const closeShare = useCallback(() => toggleShare(false), [toggleShare])
  const shareClosed = useCallback(() => setShareMounted(false), [])
  useEffect(() => { if (!isPerf) localStorage.setItem(AGENT_KEY, agentOpen ? 'open' : 'closed') }, [agentOpen])
  useEffect(() => { setAsk(null); setFocusedCard(null) }, [activeId])
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!(e.target as Element).closest?.('.acard, .ask-box, .agent-card')) setFocusedCard(null) }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [])
  const chatState = chat.latest
  const focusedRef = useRef(focusedCard)
  focusedRef.current = focusedCard
  const askRef = useRef(ask)
  askRef.current = ask
  // a follow-up: the ask box under the card, about the new selection if there is one, else the card's own shapes (or
  // the shapes an edit changed, from its caption's Reply)
  const openReply = useCallback((cardId: string, about?: string[]) => {
    const card = chatState.current.snapshot?.cards.find((c) => c.id === cardId)
    if (!card) return
    editor.commitText()
    const all = editor.scene.elements as readonly ShapeLike[]
    const picked = selectedShapes(editor.selection, all).map((s) => s.id)
    setFocusedCard(cardId)
    setAsk({ ids: about ?? (picked.length ? picked : card.anchor), reply: { cardId, label: labelOnBoard(card, all) } })
  }, [editor])

  // ---------- an agent's edit: applied as one undo step, then a pulse in the accent and a caption with Reply ----------
  const [edit, setEdit] = useState<EditDone | null>(null)
  const [agentShapes, setAgentShapes] = useState<readonly string[]>([])
  // where each run's new work is: a mark on the minimap, and a chip at the canvas edge while it is off screen
  const work = useMemo(() => new NewWork(editor), [editor])
  useEffect(() => () => work.destroy(), [work])
  useEffect(() => { setEdit(null); setAgentShapes([]); work.clear() }, [activeId, work])
  const flyToWork = useCallback((runId: string) => {
    const m = work.marks.find((x) => x.runId === runId), b = m && markBounds(editor, m)
    if (!b) return
    editor.flyTo((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2)
    const ids = m.ids, blue = getComputedStyle(document.documentElement).getPropertyValue('--fd-blue').trim() || '#004BFF'
    window.setTimeout(() => editor.pulse(ids, blue), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1000)
  }, [editor, work])
  useEffect(() => desktop?.boards.onExternalChange((e) => {
    const fresh = new Set(e.put.map((p) => p.id).filter((id) => !editor.scene.get(id)))
    sync.applyRemote(e)
    if (e.boardId !== activeRef.current || !e.runId) return
    const runs = chatState.current.snapshot?.runs ?? []
    const run = runs.find((x) => x.id === e.runId)
    const turn = run?.kind === 'subagent' ? runs.find((x) => x.id === run.parentRunId) : run
    const all = editor.scene.elements as readonly ShapeLike[]
    const added = selectedShapes([...fresh], all), changed = selectedShapes(e.put.map((p) => p.id).filter((id) => !fresh.has(id)), all)
    editor.pulse(e.put.map((p) => p.id), getComputedStyle(document.documentElement).getPropertyValue('--fd-blue').trim() || '#004BFF')
    setAgentShapes((s) => [...new Set([...s, ...e.put.map((p) => p.id)])].filter((id) => editor.scene.get(id)))
    work.add(e.runId, run?.title || turn?.title || '', e.put.map((p) => p.id), e.del)
    setEdit({ key: e.rev, ids: [...added, ...changed].map((s) => s.id), text: editCaption({ added, changed, removed: e.del.length }), cardId: turn?.cardId ?? null })
  }), [editor, sync, work])
  // while a turn's board tool writes: the shapes its card is about (the caption says "Editing the board" under them)
  const writing = useMemo(() => {
    const snap = chat.state.snapshot
    const call = snap?.toolCalls.find((t) => t.status === 'running' && (t.label === 'board.apply_patch' || t.label === 'board.add_note'))
    const run = call && snap!.runs.find((x) => x.id === call.runId)
    const turn = run?.kind === 'subagent' ? snap!.runs.find((x) => x.id === run.parentRunId) : run
    const card = turn && snap!.cards.find((c) => c.id === turn.cardId && !c.dismissed)
    return card?.anchor.length ? card.anchor : null
  }, [chat.state])
  const editReply = useCallback((cardId: string | null, ids: string[]) => {
    if (cardId && chatState.current.snapshot?.cards.some((c) => c.id === cardId && !c.dismissed)) return openReply(cardId, ids)
    editor.commitText()
    setAsk({ ids, reply: null })
  }, [editor, openReply])
  const editGone = useCallback(() => setEdit(null), [])
  // an agent row: fly the canvas so its turn's card lands left of the agent card. A
  // hidden card (×) is shown first, and the flight starts once it is on the board (the effect below).
  const flyAfterShow = useRef<string | null>(null)
  const flyToRun = useCallback((runId: string) => {
    const snap = chatState.current.snapshot
    const run = snap?.runs.find((x) => x.id === runId)
    const turn = run?.kind === 'subagent' ? snap!.runs.find((x) => x.id === run.parentRunId) : run
    const card = turn?.cardId ? snap!.cards.find((c) => c.id === turn.cardId) : undefined
    const host = hostRef.current
    flyAfterShow.current = null
    if (!card || !host) return
    if (card.dismissed) {
      flyAfterShow.current = runId
      return chat.showCard(card.id)
    }
    const h = host.getBoundingClientRect()
    const el = document.querySelector('.acard[data-card="' + card.id + '"]')
    if (!el) return
    const b = el.getBoundingClientRect()
    const rect: Rect = { x: b.left - h.left, y: b.top - h.top, w: b.width, h: b.height }
    const panel = document.querySelector('.agent-card')?.getBoundingClientRect()
    const [x, y] = flyTarget(rect, (panel ? panel.left : h.right) - h.left, { w: h.width, h: h.height }, editor.viewport.zoom, editor.screenToWorld(h.width / 2, h.height / 2))
    editor.flyTo(x, y)
    setFocusedCard(card.id)
  }, [editor, chat.showCard])
  useEffect(() => {
    const runId = flyAfterShow.current, snap = chat.state.snapshot
    if (!runId || !snap) return
    const run = snap.runs.find((x) => x.id === runId)
    const turn = run?.kind === 'subagent' ? snap.runs.find((x) => x.id === run.parentRunId) : run
    const card = snap.cards.find((c) => c.id === turn?.cardId)
    if (!card || card.dismissed || !document.querySelector('.acard[data-card="' + card.id + '"]')) return
    flyAfterShow.current = null
    // fly once the card has sprung in (its scale settled), so it lands where the flight aims
    let raf = 0, n = 0
    const settled = () => {
      const el = document.querySelector<HTMLElement>('.acard[data-card="' + card.id + '"]')
      if (!el) return
      if (n++ < 60 && Math.abs(el.getBoundingClientRect().width - el.offsetWidth * editor.viewport.zoom) > 0.5) { raf = requestAnimationFrame(settled); return }
      flyToRun(runId)
    }
    raf = requestAnimationFrame(settled)
    return () => cancelAnimationFrame(raf)
  }, [chat.state, flyToRun, editor])
  const openThread = useCallback((runId: string, details: boolean) => {
    const cardId = chatState.current.snapshot?.runs.find((x) => x.id === runId)?.cardId
    if (cardId) setReveal((r) => ({ cardId, runId: details ? runId : null, n: (r?.n ?? 0) + 1 }))
    flyToRun(runId)
  }, [flyToRun])
  const toggleAsk = useCallback(() => {
    if (!canAsk) return
    editor.commitText()
    if (askRef.current) return setAsk(null)
    const focused = focusedRef.current
    if (focused && document.querySelector('.acard[data-card="' + focused + '"]')) return openReply(focused)
    setAsk({ ids: selectedShapes(editor.selection, editor.scene.elements as readonly ShapeLike[]).map((s) => s.id), reply: null })
  }, [editor, canAsk, openReply])
  const closeAsk = useCallback(() => setAsk(null), [])
  // a send opens an answer card beside the shapes (a reply stacks in its card), where the answer streams; the ask box closes itself
  const replyTo = ask?.reply?.cardId
  // a selected video goes with where its player is now, not only the time saved every few seconds
  const askNotebook = ask?.notebook?.scope
  const askSend = useCallback(async (text: string, ids: string[]) => {
    const videos: Record<string, VideoNow> = {}
    await Promise.all(ids.map(async (id) => { const v = await editor.videoNow.get(id)?.(); if (v) videos[id] = v }))
    // a new card about shapes starts at about its 100% size on screen, whatever the zoom (answers.ts cardScale)
    return chat.send(text, ids, replyTo, videos, askNotebook, ids.length && !replyTo ? cardScale(editor.viewport.zoom) : undefined)
  }, [chat.send, replyTo, editor, askNotebook])
  // a notebook card asks about what is picked in it (⌘E in a cell, or the Ask button by a selection): the ask box opens
  // scoped to that, and its answer card goes beside the notebook
  useEffect(() => {
    const open = (e: Event) => {
      if (!canAsk) return
      const nb = (e as CustomEvent<NotebookAsk & { elementId: string }>).detail
      editor.commitText()
      setAsk({ ids: [nb.elementId], reply: null, notebook: nb })
    }
    window.addEventListener(NOTEBOOK_ASK_EVENT, open)
    return () => window.removeEventListener(NOTEBOOK_ASK_EVENT, open)
  }, [editor, canAsk])
  // ⌘E in a page that has control never reaches this document: main reports it, and the board takes the keys back
  // (the page stays selected) so the ask box can take the typing
  useEffect(() => desktop?.web?.onAsk?.(() => { editor.focusEmbed(null); toggleAsk() }), [editor, toggleAsk])

  useEffect(() => {
    if (!desktop) return
    const offMenu = desktop.menu.onCommand((id) => {
      // a field or a focused embed (a notebook's cell or command mode, a page) has the keys: Edit commands are its, not the board's
      const active = document.activeElement as HTMLElement | null
      const editing = keepsKeys(active)
      switch (id) {
        case 'new': return void newBoard()
        case 'open': return void importFile()
        case 'insertImage': return void editor.pickImages()
        case 'save': return void sync.flush().then(() => say('Saved'))
        case 'saveAs': return void exportBoard()
        case 'sidebar': return toggleSidebar(true)
        case 'findBoard': return findBoard()
        case 'undo': return editing ? document.execCommand('undo') : editor.undo()
        case 'redo': return editing ? document.execCommand('redo') : editor.redo()
        case 'duplicate': return editing ? undefined : editor.duplicateSelection(10, true)
        case 'delete': return editing ? undefined : editor.deleteSelection()
        case 'selectAll':
          if (!editing) return editor.selectAll()
          if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return active.select()
          return void (active?.isContentEditable && document.execCommand('selectAll'))
        case 'zoomIn': return editor.zoomStep(1)
        case 'zoomOut': return editor.zoomStep(-1)
        case 'zoomReset': return editor.resetZoom()
        case 'zoomFit': return editor.zoomToFit()
        case 'theme': return editor.setTheme(editor.theme === 'dark' ? 'light' : 'dark')
        case 'help': return setHelp((h) => !h)
        case 'settings': return setSettings((s) => (s ? null : {}))
      }
    })
    const whenReady = (fn: () => void) => {
      const go = () => (readyRef.current ? fn() : setTimeout(go, 50))
      go()
    }
    const offOpen = desktop.file.onOpened((f) => whenReady(() => void importText(f.text, f.name, 'file')))
    void desktop.file.pending().then((f) => f && whenReady(() => void importText(f.text, f.name, 'file')))
    // main asks before quitting: write what the debounce still holds
    const offFlush = desktop.boards.onFlush(() => {
      editor.commitText()
      void sync.flush().finally(() => desktop.boards.flushed())
    })
    return () => { offMenu(); offOpen(); offFlush() }
  }, [editor, sync, newBoard, importFile, exportBoard, importText, toggleSidebar, findBoard, say])

  // page keys: Cmd+? opens the shortcut sheet (a bare '?' never does); Cmd+B and Cmd+F act on the sidebar (the menu shows them, the page handles them)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyB') { e.preventDefault(); return toggleSidebar(false) }
      if (e.metaKey && !e.ctrlKey && !e.altKey && (e.key === '?' || e.code === 'Slash')) { e.preventDefault(); return setHelp((h) => !h) }
      if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyF') { e.preventDefault(); return findBoard() }
      if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyE') { e.preventDefault(); return toggleAsk() }
      if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyJ' && chat.available) { e.preventDefault(); return toggleAgent() }
      if (eventKeepsKeys(e)) return
      if (e.shiftKey && !mod && !e.altKey && e.code === 'KeyM') { e.preventDefault(); return toggleMinimap() }
      if (e.altKey && !mod && !e.shiftKey && e.code === 'KeyP') { e.preventDefault(); return toggleProps() }
      if (e.key === 'Escape' && help) setHelp(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [help, toggleSidebar, findBoard, toggleMinimap, toggleProps, toggleAsk, toggleAgent, chat.available])

  // flush when the window hides, so a crash after that loses nothing
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') void sync.flush() }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [sync])

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    const file = e.dataTransfer.files[0]
    if (file) await importText(await file.text(), file.name, 'drop')
  }

  const empty = ui.elementCount === 0 && !ui.editingText
  // the graphs' code loads with the first board that has one (embeds/load.ts)
  const hasEmbeds = useMemo(() => editor.scene.elements.some((e) => isEmbed(e) || isMathText(e)), [editor, ui.sceneVersion])

  return (
    <div ref={appRef} className="app" data-sidebar={sidebar.open ? 'open' : 'collapsed'} data-fullscreen={fullscreen || undefined} data-desktop={desktop ? '' : undefined}
      onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <main className="stage">
        <div ref={hostRef} className="canvas-host" data-tool={ui.tool}>
          {hasEmbeds && <Suspense><BoardEmbeds editor={editor} /></Suspense>}
        </div>
        <header className="titlebar">
          <div className="doc-name" title={title}>
            <span className="doc-title">{title}</span>
          </div>
        </header>
        {viewOnly ? <div className="toolbar-wrap"><span className="doc-view-only" role="status">View only</span></div> : <Toolbar editor={editor} ui={ui} />}
        {propsOpen && <Properties editor={editor} ui={ui} onClose={toggleProps} />}
        <Suspense><FileStrip editor={editor} /></Suspense>
        <LinkEmbed editor={editor} />
        <footer className="bottom-left">
          <div className="pill-group" role="group" aria-label="Zoom">
            <button className="chip-btn" aria-label="Zoom out" title="Zoom out  ⌘−" onClick={() => editor.zoomStep(-1)}>{Icons.minus}</button>
            <ZoomValue editor={editor} />
            <button className="chip-btn" aria-label="Zoom in" title="Zoom in  ⌘=" onClick={() => editor.zoomStep(1)}>{Icons.plus}</button>
          </div>
          <div className="pill-group" role="group" aria-label="History">
            <button className="chip-btn" aria-label="Undo" title="Undo  ⌘Z" disabled={!ui.canUndo} onClick={() => editor.undo()}>{Icons.undo}</button>
            <button className="chip-btn" aria-label="Redo" title="Redo  ⌘⇧Z" disabled={!ui.canRedo} onClick={() => editor.redo()}>{Icons.redo}</button>
          </div>
        </footer>
        <MinimapPanel editor={editor} open={minimap} onToggle={toggleMinimap} work={work} onMark={flyToWork} />
        <NewWorkChips editor={editor} work={work} onFly={flyToWork} />
        {chat.available && <AnswerCards editor={editor} state={chat.state} avoid={agentShapes} focused={focusedCard} replying={ask?.reply?.cardId ?? null} reveal={reveal}
          onFocus={setFocusedCard} onReply={viewOnly ? noop : openReply} onDismiss={viewOnly ? noop : chat.dismissCard} onMove={viewOnly ? noop : chat.moveCard} onResize={viewOnly ? noop : chat.resizeCard} />}
        {chat.available && <EditCaption editor={editor} working={edit ? null : writing} done={edit} onReply={viewOnly ? noop : editReply} onGone={editGone} />}
        {canAsk && <AskButton editor={editor} shown={ui.selectionCount > 0 && !ui.editingText && !ask && ui.tool === 'selection'}
          onAsk={toggleAsk} />}
        {ask && canAsk && <AskPopover key={ask.reply?.cardId ?? ask.notebook?.key ?? 'ask'} editor={editor} ids={ask.ids} reply={ask.reply} notebook={ask.notebook} error={chat.error} onClose={closeAsk} onSend={askSend} />}
        {empty && (
          <div className="welcome" aria-hidden="true">
            <p className="welcome-label"><span className="sq" />FRIDAY</p>
            <h1>Sketch the idea first.</h1>
            <p>Pick a tool above, or press <kbd>R</kbd> and drag. Drop an <code>.excalidraw</code> file here to import it.</p>
            <p className="welcome-keys"><kbd>⌘N</kbd> new board · <kbd>⌘O</kbd> import · <kbd>⌘?</kbd> shortcuts</p>
          </div>
        )}
        <div className="toast" data-open={!!toast || undefined} data-action={toast?.action ? '' : undefined} role="status" aria-live="polite">
          <span>{toast?.msg}</span>
          {toast?.action && <button onClick={toast.action.run}>{toast.action.label}</button>}
        </div>
        {desktop?.app.onUpdate && <Suspense><UpdateNotice say={say} /></Suspense>}
      </main>
      {/* after <main>: Electron applies -webkit-app-region rects in document order, so the titlebar's drag rect (full
          width while collapsed) has to come before the sidebar's buttons and the toggle, or it swallows their clicks */}
      <Sidebar {...shownLib} activeId={shownActive} width={sidebar.w} open={sidebar.open} searchRequest={searchRequest}
        locked={ui.locked} propsOpen={propsOpen} onToggleProps={toggleProps} theme={ui.theme} peek={sidebar.open ? null : peek}
        onOpen={fixture ? setFixtureActive : openBoard} onNew={newBoard} onNewProject={pickProjectBoard} onNewInProject={projectBoardAt} onDetach={detachBoard} onRename={renameBoard} onDuplicate={duplicateBoard} onDelete={deleteBoard} onLeave={leaveBoard} onRestore={restoreBoard} me={shownMe}
        onPurge={purgeBoard} onImport={importFile} onExport={exportBoard} onArchitecture={addArchitecture} onHelp={showHelp} onSettings={showSettings} onWidth={onWidth}
        onLock={toggleLock} onTheme={toggleTheme} onPeekStay={openPeek} onPeekLeave={leavePeek} />
      {!sidebar.open && <div className="sidebar-peek-zone" onPointerEnter={enterLeftEdge} />}
      <button className="sidebar-toggle sb-icon" aria-label={sidebar.open ? 'Hide sidebar' : 'Show sidebar'} aria-expanded={sidebar.open} title={(sidebar.open ? 'Hide' : 'Show') + ' sidebar  ⌘B'}
        onClick={(e) => toggleSidebar(e.detail > 0)}>{Icons.sidebar}</button>
      {chat.available && (
        <>
          {(agentOpen || agentMounted) && <Suspense><AgentCard state={chat.state} open={agentOpen} project={activeProjectName} onClosed={agentClosed} onStop={viewOnly ? undefined : chat.interrupt} onRow={openThread} onHideCard={viewOnly ? undefined : chat.dismissCard} onShowCard={viewOnly ? undefined : chat.showCard} onDeleteCard={viewOnly ? undefined : chat.deleteCard} /></Suspense>}
        </>
      )}
      {(shareOpen || shareMounted) && <Suspense><ShareDialog open={shareOpen} boardId={shownActive} title={active?.title ?? 'Untitled'} here={here}
        onLeave={leaveBoard} onClosed={shareClosed} onClose={closeShare} /></Suspense>}
      {active?.shared && (
        // left of the toggles: 12px from the edge, 30px a toggle with 2px between, then 8px
        <div className="top-people" style={{ right: chat.available ? 82 : 50 }}>
          <AvatarStack people={[active.shared.owner, ...active.shared.members]} max={4} size={22} here={here} />
        </div>
      )}
      <MorphTooltip className={'ap-toggles' + (agentOpen && chat.available ? ' is-open' : '') + (shareOpen ? ' share-open' : '')} side="bottom" aria-label="Share and agents"
        tools={[
          { id: 'share', label: 'Share', icon: Icons.share },
          ...(chat.available ? [{ id: 'panel', label: agentOpen ? 'Hide agents' : 'Show agents', shortcut: '⌘J', icon: Icons.panelRight }] : []),
        ]}
        onValueChange={(id) => (id === 'share' ? toggleShare() : toggleAgent())} />
      {help && <Suspense><Help onClose={() => setHelp(false)} /></Suspense>}
      {settings && <Suspense><Settings section={settings.section} onClose={() => setSettings(null)} /></Suspense>}
      {breakUi && (
        <div className="dev-toggle" role="group" aria-label="break-ui data">
          {(['demo', 'worst', 'empty', 'huge'] as const).map((k) => (
            <button key={k} onClick={async () => {
              const [f, sh] = await Promise.all([import('./dev/fixtures'), import('./dev/share')])
              sh.installFakeShare(k === 'demo' || k === 'worst' ? k : 'empty')
              const l = k === 'demo' ? f.demoBoards() : k === 'worst' ? f.worstBoards() : k === 'huge' ? f.hugeBoards(500) : { boards: [], trash: [], projects: [] }
              setFixture(k === 'demo' || k === 'worst' ? { ...l, boards: [...sh.sharedBoards(k, f.board), ...l.boards] } : l)
              if (k === 'huge') return
              const els = k === 'demo' ? f.demoBoard() : k === 'worst' ? f.worstBoard() : []
              editor.load(els)
              editor.setSelection(els.map((e) => e.id))
            }}>{k === 'demo' ? 'Demo data' : k === 'worst' ? 'Worst case' : k === 'empty' ? 'Empty' : '500 boards'}</button>
          ))}
        </div>
      )}
    </div>
  )
}

import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import type { BoardSummary, ProjectSummary, RelinkResult } from '../../bridge/types'
import { fullTime, relativeTime } from '../boards/time'
import { AvatarStack, type AvatarPerson } from './Avatar'
import { Icons } from './icons'

// opened from a project group's change count; launch does not need it
const Changes = lazy(() => import('./Changes').then((m) => ({ default: m.Changes })))
const UsagePopover = lazy(() => import('./Usage').then((m) => ({ default: m.UsagePopover })))
const desktop = window.fridayDesktop

export const SIDEBAR_MIN = 200
export const SIDEBAR_MAX = 420
export const SIDEBAR_DEFAULT = 260
const MAX_TITLE = 200
const COLLAPSED_KEY = 'friday:sidebar:collapsed'
/** The Shared section's key in the collapsed set; a project id is never this. */
const SHARED = '@shared'
/** The No project section's key in the collapsed set. */
const LOOSE = '@loose'

interface SidebarActions {
  onOpen(id: string): void
  onNew(): void
  /** The folder dialog, then a board in that folder's project. */
  onNewProject(): void
  /** A new board in a project folder that is already known. */
  onNewInProject(path: string): void
  /** The board stops using its project. */
  onDetach(id: string): void
  onRename(id: string, title: string): void
  onDuplicate(id: string): void
  onDelete(id: string): void
  /** A member's board: Leave board (share.leave). */
  onLeave(id: string): void
  onRestore(id: string): void
  onPurge(id: string): void
  onImport(): void
  onExport(): void
  onArchitecture(): void
  onHelp(): void
  /** Settings (⌘,), on a section when given. */
  onSettings(section?: string): void
  /** The style panel's toggle (⌥P), shown next to the lock when given. */
  propsOpen?: boolean
  onToggleProps?(): void
  onLock(): void
  onTheme(): void
  /** The pointer is back over the peeking sidebar, or has left it. */
  onPeekStay(): void
  onPeekLeave(): void
  onWidth(w: number, done: boolean): void
}

interface Props extends SidebarActions {
  boards: BoardSummary[]
  trash: BoardSummary[]
  projects: ProjectSummary[]
  activeId: string | null
  width: number
  open: boolean
  /** Bumped by Cmd+F: open the search field and focus it. */
  searchRequest: number
  locked: boolean
  theme: 'light' | 'dark'
  /** Collapsed, but shown floating over the canvas while the pointer is on it. */
  peek: 'open' | 'closing' | null
  /** The signed-in account's user id: the Shared section shows the other people. */
  me: string | null
}

export interface MenuItem { label: string; hint?: string; danger?: boolean; run: () => void }
export interface MenuState { x: number; y: number; items: MenuItem[]; returnFocus: HTMLElement | null }

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
const count = new Intl.NumberFormat()
const ipcError = (err: unknown) => String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
/** A relink that did not go through: the reason in a sentence, and for a folder without git, the folder to confirm. */
type RelinkNote = { message: string; confirmPath?: string }
interface Group { project: ProjectSummary; boards: BoardSummary[]; expanded: boolean }

function readCollapsed(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

/** The people of a shared board other than me: the owner, then the members. */
export const othersOn = (b: BoardSummary, me: string | null): AvatarPerson[] =>
  b.shared ? [b.shared.owner, ...b.shared.members].filter((x) => x.id !== me) : []

const preview = (b: BoardSummary) => b.activity || (b.elementCount ? `${count.format(b.elementCount)} ${b.elementCount === 1 ? 'shape' : 'shapes'}` : 'Empty board')

/** Memoised: the canvas re-renders App on every frame of a drag, and the sidebar has nothing to redraw then. */
export const Sidebar = memo(function Sidebar(p: Props) {
  const [query, setQuery] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [relink, setRelink] = useState<Record<string, RelinkNote>>({})
  /** The Usage popover: where it opens, above the Usage button. */
  const [usage, setUsage] = useState<{ x: number; y: number } | null>(null)
  const closeUsage = useCallback(() => setUsage(null), [])
  const [changes, setChanges] = useState<{ projectId: string; x: number; y: number; returnFocus: HTMLElement | null } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => setNow(Date.now()), [p.boards])

  // layout effects, so Cmd+F has the field focused before the next key arrives (App flushes the request)
  useLayoutEffect(() => {
    if (p.searchRequest) setQuery((q) => q ?? '')
  }, [p.searchRequest])
  // focus after the field has rendered: on Cmd+F, and when the search icon opens it
  const searching = query !== null
  useLayoutEffect(() => {
    if (searching) searchRef.current?.select()
  }, [p.searchRequest, searching])

  // boards without a project, then one group per project (by title). A search matches a board by its title, its
  // activity and its project's title; a group shows when one of its boards matches, or its title does.
  const { loose, looseOpen, groups, shared, sharedOpen, shown } = useMemo(() => {
    const terms = query?.trim() ? fold(query).split(/\s+/).filter(Boolean) : null
    const hit = (s: string) => { const hay = fold(s); return !terms || terms.every((t) => hay.includes(t)) }
    const known = new Map(p.projects.map((x) => [x.id, x]))
    const loose: BoardSummary[] = []
    const shared: BoardSummary[] = []
    const by = new Map<string, BoardSummary[]>()
    for (const b of p.boards) {
      if (b.shared) { if (hit(b.title + ' ' + b.activity)) shared.push(b); continue }
      const pr = b.projectId ? known.get(b.projectId) : undefined
      if (!pr) { if (hit(b.title + ' ' + b.activity)) loose.push(b); continue }
      if (!by.has(pr.id)) by.set(pr.id, [])
      if (hit(b.title + ' ' + b.activity + ' ' + pr.title)) by.get(pr.id)!.push(b)
    }
    const groups: Group[] = [...p.projects]
      .filter((pr) => terms ? by.get(pr.id)?.length || (!by.has(pr.id) && pr.openWorktrees > 0 && hit(pr.title)) : by.has(pr.id) || pr.openWorktrees > 0)
      .sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1))
      .map((pr) => ({ project: pr, boards: by.get(pr.id) ?? [], expanded: !!terms || !collapsed.has(pr.id) }))
    const sharedOpen = !!terms || !collapsed.has(SHARED)
    const looseOpen = !!terms || !collapsed.has(LOOSE)
    const shown = [...(sharedOpen ? shared : []), ...(looseOpen ? loose : []), ...groups.flatMap((g) => (g.expanded ? g.boards : []))]
    return { loose, looseOpen, groups, shared, sharedOpen, shown }
  }, [p.boards, p.projects, query, collapsed])

  const toggleGroup = (id: string) => setCollapsed((c) => {
    const n = new Set(c)
    if (!n.delete(id)) n.add(id)
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...n]))
    return n
  })

  // Locate…: the folder dialog, then relink. A folder without git needs a confirm, so the path is kept for the retry.
  const settleRelink = (id: string, r: RelinkResult | { ok: false; reason: 'error'; message: string }, path?: string) => setRelink((m) => {
    const n = { ...m }
    delete n[id]
    if (!r.ok && r.reason !== 'cancelled') n[id] = r.reason === 'needs-confirm' ? { message: r.message, confirmPath: path } : { message: r.message }
    return n
  })
  const locate = async (projectId: string, path?: string) => {
    if (!desktop) return
    try {
      const at = path ?? (await desktop.projects.pickFolder())
      if (!at) return
      settleRelink(projectId, await desktop.projects.relink({ projectId, path: at, confirm: path !== undefined }), at)
    } catch (err) {
      settleRelink(projectId, { ok: false, reason: 'error', message: ipcError(err) })
    }
  }
  const dismissRelink = (id: string) => settleRelink(id, { ok: false, reason: 'cancelled', message: '' })

  const openChanges = (projectId: string, at: DOMRect) => {
    setMenu(null)
    setChanges({ projectId, x: at.left, y: at.bottom + 4, returnFocus: document.activeElement as HTMLElement | null })
  }
  const changesProject = changes ? p.projects.find((x) => x.id === changes.projectId) ?? null : null

  const rows = () => [...(listRef.current?.querySelectorAll<HTMLElement>('.board-row[data-id]') ?? [])]
  const focusRow = (i: number) => {
    const r = rows()
    r[Math.max(0, Math.min(r.length - 1, i))]?.focus()
  }

  const closeSearch = () => {
    setQuery(null)
    ;(document.activeElement as HTMLElement | null)?.blur()
  }

  const boardMenu = (b: BoardSummary): MenuItem[] => b.deletedAt
    ? [
        { label: 'Restore', run: () => p.onRestore(b.id) },
        { label: 'Delete Forever', danger: true, run: () => p.onPurge(b.id) },
      ]
    : [
        { label: 'Rename', hint: 'F2', run: () => setRenaming(b.id) },
        { label: 'Duplicate', hint: '⌘D', run: () => p.onDuplicate(b.id) },
        ...(b.projectId ? [{ label: 'Detach from project', run: () => p.onDetach(b.id) }] : []),
        b.shared?.role === 'member'
          ? { label: 'Leave board', danger: true, run: () => p.onLeave(b.id) }
          : { label: 'Delete', hint: 'Delete', danger: true, run: () => p.onDelete(b.id) },
      ]

  const groupMenu = (pr: ProjectSummary, at: DOMRect): MenuItem[] => [
    { label: 'New board in this project', run: () => p.onNewInProject(pr.rootPath) },
    { label: 'Locate folder…', run: () => void locate(pr.id) },
    { label: 'Changes…', run: () => openChanges(pr.id, at) },
  ]

  const openMenu = (e: MouseEvent, items: MenuItem[], at?: DOMRect) => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: at ? at.right - 4 : e.clientX, y: at ? at.bottom + 4 : e.clientY, items, returnFocus: document.activeElement as HTMLElement | null })
  }

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.board-row[data-id]')
    if (!row || renaming) return
    const r = rows()
    const i = r.indexOf(row)
    const id = row.dataset.id!
    const trashed = row.dataset.trashed === ''
    const mod = e.metaKey || e.ctrlKey
    let handled = true
    if (e.key === 'ArrowDown') focusRow(i + 1)
    else if (e.key === 'ArrowUp') i === 0 && query !== null ? searchRef.current?.focus() : focusRow(i - 1)
    else if (e.key === 'Home') focusRow(0)
    else if (e.key === 'End') focusRow(r.length - 1)
    else if (e.key === 'Enter' || e.key === ' ') trashed ? p.onRestore(id) : p.onOpen(id)
    else if (e.key === 'F2' && !trashed) setRenaming(id)
    else if ((e.key === 'Backspace' || e.key === 'Delete') && !trashed && row.dataset.member === undefined) { p.onDelete(id); requestAnimationFrame(() => focusRow(i)) }
    else if (mod && e.key.toLowerCase() === 'd' && !trashed) p.onDuplicate(id)
    else if (e.key === 'Escape') row.blur()
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const b = [...p.boards, ...p.trash].find((x) => x.id === id)
      const rect = row.getBoundingClientRect()
      if (b) setMenu({ x: rect.left + 24, y: rect.bottom, items: boardMenu(b), returnFocus: row })
    } else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); closeSearch() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(0) }
    else if (e.key === 'Enter' && shown[0]) { e.preventDefault(); p.onOpen(shown[0].id); closeSearch() }
  }

  // ---------- resize: 1:1 with the pointer, from where it was grabbed ----------
  const drag = useRef<{ x: number; w: number } | null>(null)
  const onResizeDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, w: p.width }
    document.documentElement.dataset.resizing = ''
  }
  const widthAt = (x: number) => Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, drag.current!.w + x - drag.current!.x)))
  const onResizeMove = (e: PointerEvent<HTMLDivElement>) => { if (drag.current) p.onWidth(widthAt(e.clientX), false) }
  const onResizeUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    p.onWidth(widthAt(e.clientX), true)
    drag.current = null
    delete document.documentElement.dataset.resizing
  }

  const empty = loose.length === 0 && groups.length === 0 && shared.length === 0
  const focusId = p.activeId && shown.some((x) => x.id === p.activeId) ? p.activeId : shown[0]?.id
  const row = (b: BoardSummary) => (
    <BoardRow key={b.id} b={b} now={now} people={b.shared ? othersOn(b, p.me) : undefined} active={b.id === p.activeId} focusable={b.id === focusId}
      renaming={renaming === b.id} onOpen={p.onOpen}
      onRenameStart={setRenaming} onRenameEnd={(title) => { setRenaming(null); if (title !== null) p.onRename(b.id, title) }}
      onMenu={(e, at) => openMenu(e, boardMenu(b), at)} />
  )

  return (
    <aside className="sidebar" aria-label="Boards" inert={(!p.open && !p.peek) || undefined} data-peek={p.peek ?? undefined}
      style={{ '--peek-w': p.width + 'px' } as CSSProperties}
      onPointerEnter={p.peek ? p.onPeekStay : undefined}
      onPointerLeave={p.peek && !menu && !renaming && !changes ? p.onPeekLeave : undefined}>
      <div className="sidebar-inner" style={{ width: p.width }}>
        <div className="sb-top">
          <div className="sb-top-actions">
            <button className="sb-icon" aria-label="Search boards" title="Find board  ⌘F" aria-pressed={searching} onClick={() => (searching ? closeSearch() : setQuery(''))}>{Icons.search}</button>
            <button className="sb-icon" aria-label="New board" title="New board  ⌘N" aria-haspopup="menu" onClick={(e) => openMenu(e, [
              { label: 'New board', hint: '⌘N', run: p.onNew },
              { label: 'New project board…', run: p.onNewProject },
            ], e.currentTarget.getBoundingClientRect())}>{Icons.newBoard}</button>
          </div>
        </div>
        {searching && (
          <div className="sb-search">
            <span className="sb-search-icon">{Icons.search}</span>
            <input ref={searchRef} className="board-search" placeholder="Search boards" aria-label="Search boards" value={query} spellCheck={false}
              maxLength={200} onChange={(e) => setQuery(e.target.value)} onKeyDown={onSearchKey} />
            {query && <button className="sb-icon sb-clear" aria-label="Clear search" onClick={() => { setQuery(''); searchRef.current?.focus() }}>{Icons.close}</button>}
          </div>
        )}
        <div className="sb-head">
          <h2>Boards</h2>
          <div className="sb-head-actions">
            <button className="sb-icon" aria-label="More board actions" title="More" onClick={(e) => openMenu(e, [
              { label: 'New project board…', run: p.onNewProject },
              { label: 'Import…', hint: '⌘O', run: p.onImport },
              { label: 'Export as .friday…', hint: '⇧⌘S', run: p.onExport },
              { label: 'Add friday architecture board', run: p.onArchitecture },
            ], e.currentTarget.getBoundingClientRect())}>{Icons.more}</button>
          </div>
        </div>
        <div className="sb-list" ref={listRef} role="listbox" aria-label="Boards" onKeyDown={onListKey}>
          {shared.length > 0 && (
            <Section id="shared" title="Shared" icon={Icons.users} open={sharedOpen} onToggle={() => toggleGroup(SHARED)}
              folded={<AvatarStack people={sharedPeople(shared, p.me)} max={4} size={18} />}>{sharedOpen && shared.map(row)}</Section>
          )}
          {loose.length > 0 && (
            <Section id="loose" title="No project" icon={Icons.rectangle} open={looseOpen} onToggle={() => toggleGroup(LOOSE)}
              folded={<span className="sb-count">{countLabel(loose.length)}</span>}>{looseOpen && loose.map(row)}</Section>
          )}
          {groups.map((g) => (
            <ProjectGroup key={g.project.id} g={g} note={relink[g.project.id]} changesOpen={changes?.projectId === g.project.id}
              onToggle={() => toggleGroup(g.project.id)} onLocate={(path) => void locate(g.project.id, path)} onDismiss={() => dismissRelink(g.project.id)}
              onChanges={(at) => openChanges(g.project.id, at)}
              onMenu={(e, at) => openMenu(e, groupMenu(g.project, at ?? (e.currentTarget as HTMLElement).getBoundingClientRect()), at)}>
              {g.expanded && g.boards.map(row)}
            </ProjectGroup>
          ))}
          {empty && (
            <div className="sidebar-empty" role="status">
              {query?.trim()
                ? <><p>No boards match “{query.trim()}”.</p><button className="sb-text-btn" onClick={() => { setQuery(''); searchRef.current?.focus() }}>Clear search</button></>
                : <><p>No boards yet.</p><button className="sb-text-btn" onClick={p.onNew}>New board</button></>}
            </div>
          )}
          {!searching && p.trash.length > 0 && (
            <div className="sb-trash">
              <button className="trash-toggle" aria-expanded={trashOpen} onClick={() => setTrashOpen((o) => !o)}>
                <span>Trash</span><span className="sb-count">{p.trash.length}</span>
              </button>
              {trashOpen && p.trash.map((b) => (
                <BoardRow key={b.id} b={b} now={now} active={false} focusable={false} renaming={false} trashed
                  onOpen={p.onRestore} onRenameStart={() => {}} onRenameEnd={() => {}}
                  onMenu={(e, at) => openMenu(e, boardMenu(b), at)} />
              ))}
            </div>
          )}
        </div>
        {/* Settings alone on the left; the canvas controls on the right */}
        <div className="sb-bottom">
          <button className="sb-icon settings-btn" aria-label="Settings" title="Settings  ⌘," onClick={() => p.onSettings()}>{Icons.settings}</button>
          <div className="sb-bottom-actions">
            <button className="sb-icon lock-btn" aria-pressed={p.locked}
              aria-label={p.locked ? 'Keep tool selected after drawing: on (Q)' : 'Keep tool selected after drawing: off (Q)'}
              title={p.locked ? 'Tool stays on after drawing  Q' : 'Keep tool on after drawing  Q'} onClick={p.onLock}>{p.locked ? Icons.lock : Icons.unlock}</button>
            {p.onToggleProps && <button className="sb-icon props-btn" aria-pressed={!!p.propsOpen} aria-label="Style panel" title="Style panel  ⌥P" onClick={p.onToggleProps}>{Icons.sliders}</button>}
            <button className="sb-icon" aria-label="Keyboard shortcuts" title="Keyboard shortcuts  ?" onClick={p.onHelp}>{Icons.keyboard}</button>
            <button className="sb-icon usage-btn" aria-label="Usage" title="Usage" aria-haspopup="dialog" aria-expanded={!!usage}
              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setUsage((u) => (u ? null : { x: r.left, y: r.top - 8 })) }}>{Icons.usage}</button>
            <button className="sb-icon" aria-label={p.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title="Toggle dark mode  ⌥⇧D" onClick={p.onTheme}>
              {p.theme === 'dark' ? Icons.sun : Icons.moon}
            </button>
          </div>
        </div>
      </div>
      <div className="sidebar-resize" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" aria-valuemin={SIDEBAR_MIN} aria-valuemax={SIDEBAR_MAX} aria-valuenow={p.width}
        onPointerDown={onResizeDown} onPointerMove={onResizeMove} onPointerUp={onResizeUp} onPointerCancel={onResizeUp}
        onDoubleClick={() => p.onWidth(SIDEBAR_DEFAULT, true)} />
      {menu && <Menu {...menu} onClose={() => { menu.returnFocus?.focus?.(); setMenu(null) }} />}
      {usage && <Suspense><UsagePopover x={usage.x} y={usage.y} onClose={closeUsage} /></Suspense>}
      {changes && changesProject && (
        <Suspense>
          <Changes project={changesProject} x={changes.x} y={changes.y} onClose={() => { changes.returnFocus?.focus?.(); setChanges(null) }} />
        </Suspense>
      )}
    </aside>
  )
})

const countLabel = (n: number) => (n > 99 ? '99+' : count.format(n))

interface GroupProps {
  g: Group
  note: RelinkNote | undefined
  changesOpen: boolean
  children: ReactNode
  onToggle(): void
  /** Locate…: no path opens the folder dialog; a path confirms that folder. */
  onLocate(path?: string): void
  onDismiss(): void
  onChanges(at: DOMRect): void
  onMenu(e: MouseEvent, at?: DOMRect): void
}

/**
 * A project's header row (disclosure, folder glyph, title, branch, the open change count and a … menu), then its boards.
 * A missing folder turns the header to the warning state with Locate…; a relink that did not go through says why below it.
 */
function ProjectGroup({ g, note, changesOpen, children, onToggle, onLocate, onDismiss, onChanges, onMenu }: GroupProps) {
  const pr = g.project
  const listId = 'proj-boards-' + pr.id
  return (
    <div className="proj-group" role="group" aria-label={'Project ' + pr.title} data-project={pr.id} data-missing={pr.missing || undefined}>
      <div className="proj-head" onContextMenu={(e) => onMenu(e)}>
        <button className="proj-toggle" aria-expanded={g.expanded} aria-controls={listId} title={pr.rootPath} onClick={onToggle}>
          <span className="proj-chevron" aria-hidden="true">{Icons.chevronDown}</span>
          <span className="proj-glyph" aria-hidden="true">{pr.missing ? Icons.alert : Icons.folder}</span>
          <span className="proj-title" dir="auto">{pr.title}</span>
          {pr.branch && <span className="proj-branch" dir="ltr">{pr.branch}</span>}
        </button>
        <button className="sb-icon proj-more" aria-label={'Actions for project ' + pr.title} aria-haspopup="menu"
          onClick={(e) => onMenu(e, e.currentTarget.getBoundingClientRect())}>{Icons.more}</button>
        {pr.openWorktrees > 0 && (
          <button className="proj-badge" aria-haspopup="dialog" aria-expanded={changesOpen}
            aria-label={count.format(pr.openWorktrees) + (pr.openWorktrees === 1 ? ' open change in ' : ' open changes in ') + pr.title}
            title={count.format(pr.openWorktrees) + (pr.openWorktrees === 1 ? ' open change' : ' open changes')}
            onClick={(e) => onChanges(e.currentTarget.getBoundingClientRect())}>{countLabel(pr.openWorktrees)}</button>
        )}
      </div>
      {pr.missing && (
        <div className="proj-alert" role="status">
          <span className="proj-alert-text">Folder not found</span>
          <button className="sb-text-btn proj-locate" onClick={() => onLocate()}>Locate…</button>
          <span className="proj-alert-path" dir="ltr" title={pr.rootPath}>{pr.rootPath}</span>
        </div>
      )}
      {note && (
        <div className="proj-note" role="alert" data-confirm={note.confirmPath ? '' : undefined}>
          <p dir="auto">{note.message}</p>
          {note.confirmPath
            ? <span className="proj-note-actions">
                <button className="sb-text-btn" onClick={onDismiss}>Cancel</button>
                <button className="sb-text-btn" data-primary="" onClick={() => onLocate(note.confirmPath)}>Use it anyway</button>
              </span>
            : <button className="sb-icon proj-note-close" aria-label="Dismiss" onClick={onDismiss}>{Icons.close}</button>}
        </div>
      )}
      <div id={listId} className="proj-boards">{children}</div>
    </div>
  )
}

interface RowProps {
  b: BoardSummary
  /** A shared board's people other than me, small and low-key under the time. */
  people?: AvatarPerson[]
  now: number
  active: boolean
  focusable: boolean
  renaming: boolean
  trashed?: boolean
  onOpen(id: string): void
  onRenameStart(id: string): void
  onRenameEnd(title: string | null): void
  onMenu(e: MouseEvent, at?: DOMRect): void
}

const BoardRow = memo(function BoardRow({ b, people, now, active, focusable, renaming, trashed, onOpen, onRenameStart, onRenameEnd, onMenu }: RowProps) {
  const time = relativeTime(trashed ? b.deletedAt ?? b.updatedAt : b.updatedAt, now)
  return (
    <div className="board-row" role="option" aria-selected={active} aria-current={active ? 'page' : undefined} tabIndex={focusable ? 0 : -1}
      data-id={trashed ? undefined : b.id} data-trash-id={trashed ? b.id : undefined} data-trashed={trashed ? '' : undefined}
      data-member={b.shared?.role === 'member' ? '' : undefined}
      title={b.title.length > 28 ? b.title : undefined}
      onClick={(e) => {
        if (renaming || trashed) return
        onOpen(b.id)
        // a mouse click hands the keyboard back to the canvas
        if (e.detail > 0) (e.currentTarget as HTMLElement).blur()
      }}
      onDoubleClick={() => trashed && onOpen(b.id)}
      onContextMenu={(e) => onMenu(e)}>
      <span className="board-thumb" aria-hidden="true">{b.thumbnail ? <img src={b.thumbnail} alt="" draggable={false} /> : <span className="board-thumb-empty" />}</span>
      <span className="board-text">
        <span className="board-line">
          {renaming
            ? <RenameField title={b.title} onDone={onRenameEnd} />
            : <span className="board-title" dir="auto" onDoubleClick={(e) => { if (!trashed) { e.stopPropagation(); onRenameStart(b.id) } }}>{b.title}</span>}
          <time className="board-time" dateTime={new Date(b.updatedAt).toISOString()} title={(trashed ? 'Deleted ' : 'Edited ') + fullTime(trashed ? b.deletedAt ?? b.updatedAt : b.updatedAt)}>{time}</time>
          <button className="board-more sb-icon" tabIndex={-1} aria-label={'Actions for ' + b.title} onClick={(e) => onMenu(e, e.currentTarget.getBoundingClientRect())}>{Icons.more}</button>
        </span>
        <span className="board-line">
          <span className="board-preview" dir="auto">{trashed ? 'In the trash' : preview(b)}</span>
          {people && <AvatarStack people={people} max={3} size={14} />}
          {/* reserved for the coordinator's state (running, needs you); empty until the AI layer lands */}
          <span className="board-status" data-status="idle" aria-hidden="true" />
        </span>
      </span>
    </div>
  )
})

/** The people you share with across the shared boards, once each. */
const sharedPeople = (boards: BoardSummary[], me: string | null) => {
  const seen = new Map<string, AvatarPerson>()
  for (const b of boards) for (const x of othersOn(b, me)) if (x.id && !seen.has(x.id)) seen.set(x.id, x)
  return [...seen.values()]
}

/**
 * A section of boards under one header that folds like a project's: Shared (every shared board, owned or joined) on
 * top, then No project. Folded, the header shows what it holds: the people you share with, or the board count.
 */
function Section({ id, title, icon, open, folded, onToggle, children }: { id: string; title: string; icon: ReactNode; open: boolean; folded: ReactNode; onToggle(): void; children: ReactNode }) {
  return (
    <div className="sb-section" role="group" aria-label={title} data-section={id}>
      <div className="proj-head">
        <button className="sb-section-toggle" aria-expanded={open} aria-controls={'sb-' + id + '-boards'} onClick={onToggle}>
          <span className="proj-chevron" aria-hidden="true">{Icons.chevronDown}</span>
          <span className="proj-glyph" aria-hidden="true">{icon}</span>
          <span className="proj-title">{title}</span>
          {!open && <span className="sb-folded">{folded}</span>}
        </button>
      </div>
      <div id={'sb-' + id + '-boards'} className="proj-boards">{children}</div>
    </div>
  )
}

function RenameField({ title, onDone }: { title: string; onDone(t: string | null): void }) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useLayoutEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const finish = (t: string | null) => {
    if (done.current) return
    done.current = true
    onDone(t)
  }
  return (
    <input ref={ref} className="board-rename" defaultValue={title} maxLength={MAX_TITLE} spellCheck={false} aria-label="Board name"
      onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') { e.preventDefault(); finish(e.currentTarget.value.trim() ? e.currentTarget.value : null) }
        else if (e.key === 'Escape') { e.preventDefault(); finish(null) }
      }}
      onBlur={(e) => finish(e.currentTarget.value.trim() ? e.currentTarget.value : null)} />
  )
}

/** The … and context menu. Settings → Providers uses it for a row's … menu. */
export function Menu({ x, y, items, onClose }: MenuState & { onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const el = ref.current!
    const r = el.getBoundingClientRect()
    setPos({ left: Math.min(x, innerWidth - r.width - 8), top: y + r.height > innerHeight - 8 ? Math.max(8, y - r.height) : y })
    el.querySelector<HTMLElement>('[role=menuitem]')?.focus()
  }, [x, y])
  const close = useCallback(onClose, [onClose])
  useEffect(() => {
    const down = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close() }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('blur', close)
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('blur', close) }
  }, [close])
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    const els = [...ref.current!.querySelectorAll<HTMLElement>('[role=menuitem]')]
    const i = els.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); els[(i + 1) % els.length].focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); els[(i - 1 + els.length) % els.length].focus() }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close() }
  }
  return (
    <div ref={ref} className="menu" role="menu" style={{ left: pos.left, top: pos.top, transformOrigin: `${x - pos.left}px ${y - pos.top}px` }} onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it) => (
        <button key={it.label} role="menuitem" className="menu-item" data-danger={it.danger || undefined} tabIndex={-1}
          onClick={() => { onClose(); it.run() }}>
          <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
        </button>
      ))}
    </div>
  )
}

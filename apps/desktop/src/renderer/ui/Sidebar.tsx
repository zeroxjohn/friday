import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import type { BoardSummary } from '../../bridge/types'
import { fullTime, relativeTime } from '../boards/time'
import { Icons } from './icons'

export const SIDEBAR_MIN = 200
export const SIDEBAR_MAX = 420
export const SIDEBAR_DEFAULT = 260
const MAX_TITLE = 200

export interface SidebarActions {
  onOpen(id: string): void
  onNew(): void
  onRename(id: string, title: string): void
  onDuplicate(id: string): void
  onDelete(id: string): void
  onRestore(id: string): void
  onPurge(id: string): void
  onImport(): void
  onExport(): void
  onArchitecture(): void
  onHelp(): void
  /** Settings → Providers (⌘,). */
  onSettings(): void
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
  activeId: string | null
  width: number
  open: boolean
  /** Bumped by Cmd+F: open the search field and focus it. */
  searchRequest: number
  locked: boolean
  theme: 'light' | 'dark'
  /** Collapsed, but shown floating over the canvas while the pointer is on it. */
  peek: 'open' | 'closing' | null
}

interface MenuItem { label: string; hint?: string; danger?: boolean; run: () => void }
interface MenuState { x: number; y: number; items: MenuItem[]; returnFocus: HTMLElement | null }

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
const count = new Intl.NumberFormat()
/** The coordinator's last message when the board has a chat, else what the last save did. */
const preview = (b: BoardSummary) => b.chat?.text ?? (b.activity || (b.elementCount ? `${count.format(b.elementCount)} ${b.elementCount === 1 ? 'shape' : 'shapes'}` : 'Empty board'))

/** Memoised: the canvas re-renders App on every frame of a drag, and the sidebar has nothing to redraw then. */
export const Sidebar = memo(function Sidebar(p: Props) {
  const [query, setQuery] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [trashOpen, setTrashOpen] = useState(false)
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

  const shown = useMemo(() => {
    if (!query?.trim()) return p.boards
    const terms = fold(query).split(/\s+/).filter(Boolean)
    return p.boards.filter((b) => {
      const hay = fold(b.title + ' ' + b.activity)
      return terms.every((t) => hay.includes(t))
    })
  }, [p.boards, query])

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
        { label: 'Delete', hint: 'Delete', danger: true, run: () => p.onDelete(b.id) },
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
    else if ((e.key === 'Backspace' || e.key === 'Delete') && !trashed) { p.onDelete(id); requestAnimationFrame(() => focusRow(i)) }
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

  const empty = shown.length === 0

  return (
    <aside className="sidebar" aria-label="Boards" inert={(!p.open && !p.peek) || undefined} data-peek={p.peek ?? undefined}
      style={{ '--peek-w': p.width + 'px' } as CSSProperties}
      onPointerEnter={p.peek ? p.onPeekStay : undefined}
      onPointerLeave={p.peek && !menu && !renaming ? p.onPeekLeave : undefined}>
      <div className="sidebar-inner" style={{ width: p.width }}>
        <div className="sb-top">
          <div className="sb-top-actions">
            <button className="sb-icon" aria-label="Search boards" title="Find board  ⌘F" aria-pressed={searching} onClick={() => (searching ? closeSearch() : setQuery(''))}>{Icons.search}</button>
            <button className="sb-icon" aria-label="New board" title="New board  ⌘N" onClick={p.onNew}>{Icons.newBoard}</button>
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
              { label: 'Import…', hint: '⌘O', run: p.onImport },
              { label: 'Export as .friday…', hint: '⇧⌘S', run: p.onExport },
              { label: 'Add friday architecture board', run: p.onArchitecture },
            ], e.currentTarget.getBoundingClientRect())}>{Icons.more}</button>
          </div>
        </div>
        <div className="sb-list" ref={listRef} role="listbox" aria-label="Boards" onKeyDown={onListKey}>
          {shown.map((b) => (
            <BoardRow key={b.id} b={b} now={now} active={b.id === p.activeId} focusable={b.id === (p.activeId && shown.some((x) => x.id === p.activeId) ? p.activeId : shown[0].id)}
              renaming={renaming === b.id} onOpen={p.onOpen}
              onRenameStart={setRenaming} onRenameEnd={(title) => { setRenaming(null); if (title !== null) p.onRename(b.id, title) }}
              onMenu={(e, at) => openMenu(e, boardMenu(b), at)} />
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
        {/* the left side is kept for the profile; the canvas controls sit on the right */}
        <div className="sb-bottom">
          <div className="sb-bottom-actions">
            <button className="sb-icon lock-btn" aria-pressed={p.locked}
              aria-label={p.locked ? 'Keep tool selected after drawing: on (Q)' : 'Keep tool selected after drawing: off (Q)'}
              title={p.locked ? 'Tool stays on after drawing  Q' : 'Keep tool on after drawing  Q'} onClick={p.onLock}>{p.locked ? Icons.lock : Icons.unlock}</button>
            <button className="sb-icon" aria-label="Keyboard shortcuts" title="Keyboard shortcuts  ?" onClick={p.onHelp}>{Icons.keyboard}</button>
            <button className="sb-icon providers-btn" aria-label="Providers" title="Providers  ⌘," onClick={p.onSettings}>{Icons.providers}</button>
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
    </aside>
  )
})

interface RowProps {
  b: BoardSummary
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

const BoardRow = memo(function BoardRow({ b, now, active, focusable, renaming, trashed, onOpen, onRenameStart, onRenameEnd, onMenu }: RowProps) {
  const time = relativeTime(trashed ? b.deletedAt ?? b.updatedAt : b.updatedAt, now)
  return (
    <div className="board-row" role="option" aria-selected={active} aria-current={active ? 'page' : undefined} tabIndex={focusable ? 0 : -1}
      data-id={trashed ? undefined : b.id} data-trash-id={trashed ? b.id : undefined} data-trashed={trashed ? '' : undefined}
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
          {/* reserved for the coordinator's state (running, needs you); empty until the AI layer lands */}
          <span className="board-status" data-status="idle" aria-hidden="true" />
        </span>
      </span>
    </div>
  )
})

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

function Menu({ x, y, items, onClose }: MenuState & { onClose(): void }) {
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

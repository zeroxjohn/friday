import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

export interface MenuItem { label: string; hint?: string; danger?: boolean; run: () => void }
export interface MenuState { x: number; y: number; items: MenuItem[]; returnFocus: HTMLElement | null }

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
  return createPortal(
    <div ref={ref} className="menu" role="menu" style={{ left: pos.left, top: pos.top, transformOrigin: `${x - pos.left}px ${y - pos.top}px` }} onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it) => (
        <button key={it.label} role="menuitem" className="menu-item" data-danger={it.danger || undefined} tabIndex={-1}
          onClick={() => { onClose(); it.run() }}>
          <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
        </button>
      ))}
    </div>,
    document.body,
  )
}

/// <reference types="vite/client" />
import { useState, type KeyboardEvent } from 'react'
import { Icons } from './icons'
import type { SettingsSection } from './settings/section'
import '../styles/providers.css'
import '../styles/settings.css'

/** Every section file in ./settings, in nav order. */
const SECTIONS = Object.values(import.meta.glob<{ section: SettingsSection }>('./settings/*.tsx', { eager: true }))
  .map((m) => m.section)
  .sort((a, b) => a.order - b.order)

/**
 * Settings (⌘, or the sidebar's gear): a nav of sections on the left; on the right a "Settings / General" breadcrumb,
 * the close button and the section's cards. Modal: Escape, × and a press on the scrim close it. Layout after t3code's
 * settings shell (apps/web/src/components/settings: SettingsSidebarNav, SettingsBreadcrumb, SettingsGroup).
 */
export function Settings({ onClose, section }: { onClose(): void; /** The section to open on; the first when absent or unknown. */ section?: string }) {
  const [id, setId] = useState((SECTIONS.find((s) => s.id === section) ?? SECTIONS[0]).id)
  const current = SECTIONS.find((s) => s.id === id) ?? SECTIONS[0]

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // friday's own shortcuts stay off while Settings is open; a sign-in terminal, a menu or a confirm handle their own keys
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
  }
  const onNavKey = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const next = SECTIONS[(SECTIONS.indexOf(current) + step + SECTIONS.length) % SECTIONS.length]
    setId(next.id)
    e.currentTarget.querySelector<HTMLElement>(`[data-section="${next.id}"]`)?.focus()
  }

  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog settings" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} onKeyDown={onKey}
        ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus() }}>
        <nav className="set-nav" aria-label="Settings sections" onKeyDown={onNavKey}>
          {SECTIONS.map((s) => (
            <button key={s.id} type="button" className="set-nav-item" data-section={s.id} aria-current={s.id === current.id ? 'page' : undefined} onClick={() => setId(s.id)}>
              {s.icon}<span>{s.label}</span>
            </button>
          ))}
        </nav>
        <div className="set-main">
          <header className="set-head">
            <ol className="set-crumbs" aria-label="Breadcrumb">
              <li>Settings</li>
              <li aria-current="page">{current.label}</li>
            </ol>
            <button className="sb-icon set-close" aria-label="Close settings" title="Close  esc" onClick={onClose}>{Icons.close}</button>
          </header>
          <div className="set-page" data-section={current.id}>
            <current.Page key={current.id} />
          </div>
        </div>
      </div>
    </div>
  )
}

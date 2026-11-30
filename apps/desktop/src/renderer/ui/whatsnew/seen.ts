import { useEffect, useState, useSyncExternalStore } from 'react'

const KEY = 'friday:whatsnew:seen'
const desktop = window.fridayDesktop
const listeners = new Set<() => void>()
const read = () => localStorage.getItem(KEY)
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
const write = (v: string) => { localStorage.setItem(KEY, v); listeners.forEach((f) => f()) }
const build = desktop?.app.info().then((i) => i.version, () => null) ?? Promise.resolve(null)

/** This build's version, and whether its notes are unread. A first launch has nothing to compare with, so it starts read. */
export function useUnread(): { version: string | null; unread: boolean } {
  const [version, setVersion] = useState<string | null>(null)
  const seen = useSyncExternalStore(subscribe, read)
  useEffect(() => { void build.then((v) => { setVersion(v); if (v && read() === null) write(v) }) }, [])
  return { version, unread: !!version && seen !== null && seen !== version }
}

/** The notes of this build were shown: the chip loses its dot. */
export function markSeen(): void {
  void build.then((v) => { if (v) write(v) })
}

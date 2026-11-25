import { useCallback, useEffect, useRef, useState } from 'react'

export type Peek = 'open' | 'closing' | null

/** When the last pointer release was: a drag that ends at a screen edge must not peek. */
let lastUp = 0
addEventListener('pointerup', () => { lastUp = performance.now() }, true)

/**
 * A collapsed side panel that peeks: the pointer at the window edge shows it floating over the canvas until the pointer
 * leaves it (250 ms of grace, then 160 ms for the slide out), a press outside keep or Escape puts it away at once.
 * The boards sidebar uses it; it stays a hook of its own so another edge panel can share the timings.
 * keep: the selector of what a press may land on without ending the peek (the panel, its menus, its toggle).
 */
export function usePeek(keep: string) {
  const [peek, setPeek] = useState<Peek>(null)
  const timer = useRef(0)
  const open = useCallback(() => { clearTimeout(timer.current); setPeek('open') }, [])
  const end = useCallback((now = false) => {
    clearTimeout(timer.current)
    if (now) return setPeek(null)
    timer.current = window.setTimeout(() => {
      setPeek('closing')
      timer.current = window.setTimeout(() => setPeek(null), 160)
    }, 250)
  }, [])
  const leave = useCallback(() => end(), [end])
  /** The edge zone's pointerenter: not while a button is down, nor right after a release. */
  const enterEdge = useCallback((e: { buttons: number }) => { if (e.buttons === 0 && performance.now() - lastUp > 300) open() }, [open])
  useEffect(() => {
    if (!peek) return
    const onDown = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest?.(keep)) end(true) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') end(true) }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('keydown', onKey) }
  }, [peek, keep, end])
  useEffect(() => () => clearTimeout(timer.current), [])
  return { peek, open, end, leave, enterEdge }
}

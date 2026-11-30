// The threads card's resizing: the height to keep (pure, unit-tested in test/agent-card.test.ts) and the bottom-edge handle.
// Its own chunk, which AgentCard loads when the card opens, so the first screen does not pay for it.

/** The threads list's height before #72 (d66bdb0) made the card taller: its max-height then. The card never resizes below the height this gives it. */
export const LIST_MIN = 232

/** The card's resized height in px: no taller than cap (70% of the window, as the CSS), no shorter than its chrome (everything but the list) plus LIST_MIN, a window that is too short for that excepted. */
export function clampCardHeight(h: number, chrome: number, cap: number): number {
  return Math.round(Math.max(Math.min(chrome + LIST_MIN, cap), Math.min(cap, h)))
}

/** The card's height the person dragged it to, in px, kept across launches. Without it the card is as tall as its threads, up to the cap. */
const HEIGHT_KEY = 'friday.agentCard.height'
const STEP = 16

/**
 * Adds the handle on the card's bottom edge and gives the card the height kept from before. Drag it, or press ↑ ↓ on it, to
 * set the card's height (--ac-h, in px, which agent.css caps); the height is kept when the drag ends or a key moves it.
 * Returns what takes the handle away again.
 */
export function attachResize(card: HTMLElement, list: HTMLElement | null): () => void {
  const chrome = () => {
    if (!list) return card.offsetHeight
    const s = getComputedStyle(card)
    return card.clientTop + list.offsetTop + parseFloat(s.paddingBottom) + parseFloat(s.borderBottomWidth)
  }
  const sizeTo = (h: number, keep: boolean) => {
    const cap = Math.min(innerHeight * 0.7, (card.offsetParent?.clientHeight ?? innerHeight) - 59)
    const px = clampCardHeight(h, chrome(), cap)
    card.style.setProperty('--ac-h', px + 'px')
    card.toggleAttribute('data-sized', true)
    if (keep) localStorage.setItem(HEIGHT_KEY, String(px))
  }
  const kept = Number(localStorage.getItem(HEIGHT_KEY))
  if (kept > 0) sizeTo(kept, false)
  const grip = document.createElement('div')
  grip.className = 'ac-resize'
  grip.tabIndex = 0
  grip.setAttribute('role', 'separator')
  grip.setAttribute('aria-orientation', 'horizontal')
  grip.setAttribute('aria-label', 'Resize threads panel')
  let from: { y: number; h: number } | null = null
  const dragTo = (e: PointerEvent, keep: boolean) => {
    if (from && (!keep || e.clientY !== from.y)) sizeTo(from.h + e.clientY - from.y, keep)
    if (keep) { from = null; card.toggleAttribute('data-resizing', false) }
  }
  grip.onkeydown = (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    sizeTo(card.offsetHeight + (e.key === 'ArrowUp' ? -STEP : STEP), true)
  }
  grip.onpointerdown = (e) => { grip.setPointerCapture(e.pointerId); from = { y: e.clientY, h: card.offsetHeight }; card.toggleAttribute('data-resizing', true) }
  grip.onpointermove = (e) => dragTo(e, false)
  grip.onpointerup = grip.onpointercancel = (e) => dragTo(e, true)
  card.append(grip)
  return () => grip.remove()
}

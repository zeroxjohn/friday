// A wheel over a box on the board that scrolls (a resized answer card's body, a notebook output, a file card's page
// strip) belongs to that box: it scrolls the box and stops at its ends, and never pans the board, momentum included. The
// box's CSS has overscroll-behavior: contain, so the browser does not chain it either. A pinch still zooms the board,
// and a box whose content fits lets the wheel pan the board as before.

const SCROLLS = /^(auto|scroll|overlay)$/

/** True when the wheel's main axis can scroll some box between its target and `root` (root itself not counted). */
export function wheelInScroller(e: Pick<WheelEvent, 'target' | 'deltaX' | 'deltaY' | 'ctrlKey' | 'metaKey' | 'shiftKey'>, root: Element): boolean {
  if (e.ctrlKey || e.metaKey) return false
  const across = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)
  for (let n = e.target as HTMLElement | null; n && n !== root; n = n.parentElement) {
    if (n.nodeType !== 1) continue
    const s = getComputedStyle(n)
    if (across ? SCROLLS.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1 : SCROLLS.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1) return true
  }
  return false
}

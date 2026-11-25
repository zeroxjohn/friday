// One spring, critically damped by default (a panel that was not thrown must not overshoot, [apple] §4), integrated
// as App.tsx moves the boards sidebar: stiffness from a tokens.css spring, four substeps a frame, starting from the
// current position and speed so a second toggle reverses it mid-flight. Reduced motion jumps to the target.
export type Pair = [stiffness: number, damping: number]

export function readSpring(name: string, fallback: Pair): Pair {
  const parts = getComputedStyle(document.documentElement).getPropertyValue(name).trim().split(/\s+/).map(Number)
  return parts.length === 2 && parts.every(Number.isFinite) ? [parts[0], parts[1]] : fallback
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export interface SpringState { x: number; v: number; raf: number }

export function springTo(s: SpringState, target: number, apply: (x: number) => void, o: { pair: Pair; critical?: boolean; animate?: boolean; eps?: number; onRest?: () => void }) {
  cancelAnimationFrame(s.raf)
  s.raf = 0
  const eps = o.eps ?? 0.5
  if (o.animate === false || reducedMotion()) {
    s.x = target; s.v = 0; apply(target); o.onRest?.()
    return
  }
  const k = o.pair[0], c = o.critical === false ? o.pair[1] : 2 * Math.sqrt(k)
  let last = performance.now()
  const step = (t: number) => {
    const dt = Math.min(0.032, (t - last) / 1000)
    last = t
    for (let i = 0; i < 4; i++) {
      const h = dt / 4
      s.v += (-k * (s.x - target) - c * s.v) * h
      s.x += s.v * h
    }
    if (Math.abs(s.x - target) < eps && Math.abs(s.v) < eps * 8) { s.x = target; s.v = 0; s.raf = 0; apply(target); o.onRest?.(); return }
    apply(s.x)
    s.raf = requestAnimationFrame(step)
  }
  s.raf = requestAnimationFrame(step)
}

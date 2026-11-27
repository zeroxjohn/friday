import type { Editor } from './editor'
import { cachedBounds } from './render'
import { viewBounds } from './minimap'
import type { Bounds } from './types'

/** A mark is seen once this much of it has been on screen for SEEN_MS; it then fades over FADE_MS and goes. */
export const SEEN_MS = 1200
export const FADE_MS = 400
/** The first appearance of a mark pulses once on the minimap over PULSE_MS. */
export const PULSE_MS = 1400
const SEEN_SHARE = 0.5

/** What one agent run added or changed on the board, until the user has seen it. */
export interface Mark {
  runId: string
  title: string
  ids: string[]
  bornAt: number
  seenSince: number | null
  fadeAt: number | null
}

/** The box around a mark's elements that are still on the board, or null when none are. */
export function markBounds(editor: Editor, m: Mark): Bounds | null {
  let b: Bounds | null = null
  for (const id of m.ids) {
    const el = editor.scene.get(id)
    if (!el) continue
    const e = cachedBounds(el)
    b = b ? { minX: Math.min(b.minX, e.minX), minY: Math.min(b.minY, e.minY), maxX: Math.max(b.maxX, e.maxX), maxY: Math.max(b.maxY, e.maxY) } : { ...e }
  }
  return b
}

/** The share of b's area inside v (a line or a dot counts as 1 when it touches v). */
export function shareInside(b: Bounds, v: Bounds): number {
  const w = Math.max(0, Math.min(b.maxX, v.maxX) - Math.max(b.minX, v.minX)), h = Math.max(0, Math.min(b.maxY, v.maxY) - Math.max(b.minY, v.minY))
  const bw = b.maxX - b.minX, bh = b.maxY - b.minY
  if (Math.min(b.maxX, v.maxX) < Math.max(b.minX, v.minX) || Math.min(b.maxY, v.maxY) < Math.max(b.minY, v.minY)) return 0
  return (bw > 0 ? w / bw : 1) * (bh > 0 ? h / bh : 1)
}

/** 1 while a mark is shown, falling to 0 over its fade. */
export function markAlpha(m: Mark, now: number) {
  return m.fadeAt === null ? 1 : Math.max(0, 1 - (now - m.fadeAt) / FADE_MS)
}

/**
 * Where each agent run's new work is, for the minimap marks and the off-screen chips. A run's writes add to its mark;
 * a mark fades once it has been on screen for SEEN_MS, or when it is dismissed. It never moves the view by itself.
 */
export class NewWork {
  marks: Mark[] = []
  private listeners = new Set<() => void>()
  private timer = 0
  private raf = 0
  private off: () => void

  constructor(private editor: Editor) {
    this.off = editor.onFrame(() => this.check())
  }

  destroy() {
    this.off()
    clearTimeout(this.timer)
    cancelAnimationFrame(this.raf)
  }

  onChange(fn: () => void) {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  private emit() { this.listeners.forEach((f) => f()) }

  /** A run wrote these elements (added or changed) and deleted those. */
  add(runId: string, title: string, put: string[], del: string[] = []) {
    const gone = new Set(del)
    for (const m of this.marks) if (gone.size) m.ids = m.ids.filter((id) => !gone.has(id))
    let m = this.marks.find((x) => x.runId === runId)
    if (put.length) {
      if (!m) this.marks.push(m = { runId, title, ids: [], bornAt: performance.now(), seenSince: null, fadeAt: null })
      m.title = title
      m.ids = [...new Set([...m.ids, ...put])]
      m.seenSince = null
      m.fadeAt = null
    }
    this.marks = this.marks.filter((x) => x.ids.length)
    this.check()
    this.emit()
    this.animate()
  }

  dismiss(runId: string) {
    const m = this.marks.find((x) => x.runId === runId)
    if (!m || m.fadeAt !== null) return
    m.fadeAt = performance.now()
    this.emit()
    this.animate()
  }

  clear() {
    this.marks = []
    this.emit()
  }

  /** Start or stop each mark's seen clock from what the canvas shows now. */
  private check() {
    if (!this.marks.length) return
    const now = performance.now(), { w, h } = this.editor.viewSize()
    if (!w) return
    const v = viewBounds(this.editor.viewport, w, h)
    let changed = false, next = Infinity
    for (const m of this.marks) {
      if (m.fadeAt !== null) continue
      const b = markBounds(this.editor, m)
      if (!b) continue
      if (shareInside(b, v) >= SEEN_SHARE) {
        if (m.seenSince === null) { m.seenSince = now; changed = true }
        if (now - m.seenSince >= SEEN_MS) { m.fadeAt = now; changed = true }
        else next = Math.min(next, m.seenSince + SEEN_MS - now)
      } else if (m.seenSince !== null) { m.seenSince = null; changed = true }
    }
    clearTimeout(this.timer)
    this.timer = next < Infinity ? window.setTimeout(() => this.check(), next + 16) : 0
    if (changed) { this.emit(); this.animate() }
  }

  /** While a mark pulses or fades: tell the listeners every frame, then drop the marks that have faded. */
  private animate() {
    if (this.raf) return
    const step = () => {
      const now = performance.now()
      const before = this.marks.length
      this.marks = this.marks.filter((m) => markAlpha(m, now) > 0)
      const busy = this.marks.some((m) => m.fadeAt !== null || now - m.bornAt < PULSE_MS)
      if (this.marks.length !== before || busy) this.emit()
      this.raf = busy ? requestAnimationFrame(step) : 0
    }
    this.raf = requestAnimationFrame(step)
  }
}

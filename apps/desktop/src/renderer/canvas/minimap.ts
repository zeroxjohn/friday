import type { Editor } from './editor'
import { drawable, imagesVersion } from './images'
import { markAlpha, markBounds, PULSE_MS, type NewWork } from './newWork'
import { drawEmbedPlaceholder, embedRuntime, embedsLoaded } from '../embeds/load'
import { cachedBounds } from './render'
import type { Bounds, Element, Viewport } from './types'
import { hasPoints, isBoundText } from './types'

/** Space between the panel's edge and the drawing, in CSS px: the panel's 20px corners do not cut into the board. */
export const MINIMAP_PAD = 12
/** The cached board is drawn again at most this often while the scene changes (a drag changes it every frame). */
export const REBUILD_MS = 150
/** The viewport rectangle is never smaller than this, in CSS px, so it can be seen and grabbed at any zoom. */
const MIN_RECT = 6
/** A new-work mark is never smaller than this, in CSS px, so a single new note can be seen and pressed. */
const MIN_MARK = 8

/** world -> minimap CSS px: p * scale + offset */
export interface Fit { scale: number; x: number; y: number }

/** The box around every element, or null for an empty board. */
export function boardBounds(elements: readonly Element[]): Bounds | null {
  let b: Bounds | null = null
  for (const el of elements) {
    const e = cachedBounds(el)
    if (!b) b = { ...e }
    else {
      if (e.minX < b.minX) b.minX = e.minX
      if (e.minY < b.minY) b.minY = e.minY
      if (e.maxX > b.maxX) b.maxX = e.maxX
      if (e.maxY > b.maxY) b.maxY = e.maxY
    }
  }
  return b
}

/** The part of the board the canvas shows. */
export function viewBounds(vp: Viewport, w: number, h: number): Bounds {
  return { minX: -vp.scrollX, minY: -vp.scrollY, maxX: -vp.scrollX + w / vp.zoom, maxY: -vp.scrollY + h / vp.zoom }
}

export function union(a: Bounds | null, b: Bounds): Bounds {
  if (!a) return b
  return { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }
}

/** Scale b to fit a w x h box less pad on each side, keeping its shape, centred. A very wide board fills the width. */
export function fitBounds(b: Bounds, w: number, h: number, pad = MINIMAP_PAD): Fit {
  const bw = Math.max(b.maxX - b.minX, 1), bh = Math.max(b.maxY - b.minY, 1)
  const scale = Math.max(1e-9, Math.min((w - pad * 2) / bw, (h - pad * 2) / bh))
  return { scale, x: w / 2 - ((b.minX + b.maxX) / 2) * scale, y: h / 2 - ((b.minY + b.maxY) / 2) * scale }
}

const isClear = (c: string) => !c || c === 'transparent'

/** One element as a block in its colours: shapes filled, free text as a bar, lines as thin polylines. px is one device pixel in world units. */
function drawBlock(ctx: CanvasRenderingContext2D, el: Element, px: number, dark: boolean) {
  const w = Math.max(el.width, px), h = Math.max(el.height, px)
  if (el.type === 'image') {
    // the picture itself, inverted first in dark mode as on the canvas (the scene canvas inverts again); a block while it loads
    const src = drawable(el, dark)
    if (src) ctx.drawImage(src, 0, 0, w, h)
    else { ctx.fillStyle = '#EFEDEB'; ctx.fillRect(0, 0, w, h) }
    return
  }
  if (el.type === 'web') {
    ctx.fillStyle = '#EFEDEB'
    ctx.fillRect(0, 0, w, h)
    return
  }
  if (el.type === 'file' || el.type === 'notebook' || el.type === 'notebook-output') {
    // a block in the sunken tone (tokens.css --fd-sunken), as an image is while it loads
    ctx.fillStyle = '#EFEDEB'
    ctx.fillRect(0, 0, w, h)
    return
  }
  if (el.type === 'graph') {
    const rt = embedRuntime()
    return rt ? rt.drawGraphPreview(ctx, el) : drawEmbedPlaceholder(ctx, w, h)
  }
  if (el.type === 'matrix') {
    const rt = embedRuntime()
    return rt ? rt.drawMatrixPreview(ctx, el) : drawEmbedPlaceholder(ctx, w, h)
  }
  if (el.type === 'text') {
    ctx.globalAlpha *= 0.4
    ctx.fillStyle = el.strokeColor
    ctx.fillRect(0, 0, w, h)
    return
  }
  if (hasPoints(el)) {
    const pts = el.points
    if (pts.length < 2) return
    const step = Math.max(1, Math.ceil(pts.length / 24))
    ctx.beginPath()
    ctx.moveTo(pts[0][0], pts[0][1])
    for (let i = step; i < pts.length; i += step) ctx.lineTo(pts[i][0], pts[i][1])
    const last = pts[pts.length - 1]
    ctx.lineTo(last[0], last[1])
    ctx.strokeStyle = el.strokeColor
    ctx.lineWidth = Math.max(px, el.strokeWidth)
    ctx.stroke()
    return
  }
  ctx.beginPath()
  if (el.type === 'ellipse') ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
  else if (el.type === 'diamond') { ctx.moveTo(w / 2, 0); ctx.lineTo(w, h / 2); ctx.lineTo(w / 2, h); ctx.lineTo(0, h / 2); ctx.closePath() }
  else ctx.rect(0, 0, w, h)
  if (!isClear(el.backgroundColor)) {
    ctx.fillStyle = el.backgroundColor
    ctx.fill()
    return
  }
  // an outline-only shape: a faint block with its outline, so it still reads as a block at a glance
  const a = ctx.globalAlpha
  ctx.globalAlpha = a * 0.12
  ctx.fillStyle = el.strokeColor
  ctx.fill()
  ctx.globalAlpha = a * 0.7
  ctx.strokeStyle = el.strokeColor
  ctx.lineWidth = px
  ctx.stroke()
}

/**
 * The bird's-eye view of a board, drawn in two canvases in a host box.
 *
 * - The board is drawn once into an offscreen canvas (the cache), at about the panel's resolution. A scene change asks
 *   for a new cache, at most once per REBUILD_MS.
 * - Each editor frame fits the board plus the viewport into the panel. When that fit changes, the cache is copied
 *   into the scene canvas with one drawImage. The viewport rectangle has a canvas of its own and is the only thing
 *   drawn on every frame.
 *
 * - An agent run's new work (NewWork) is a soft accent block on the viewport canvas, which pulses once when it first
 *   appears. Pressing it flies the canvas there (onMark).
 *
 * Press outside the rectangle to jump there (a short spring), drag the rectangle to pan, and the wheel zooms the board.
 * While a press is down or a jump runs, the fit does not change, so the rectangle stays under the pointer.
 */
export class Minimap {
  /** ms per cache build and per frame, read by the e2e and perf checks. */
  buildTimes: number[] = []
  drawTimes: number[] = []
  builds = 0
  private scene = document.createElement('canvas')
  private view = document.createElement('canvas')
  private sctx = this.scene.getContext('2d')!
  private vctx = this.view.getContext('2d')!
  private off = document.createElement('canvas')
  private cache: { bounds: Bounds; scale: number; margin: number } | null = null
  private builtVersion = -1
  /** Besides a scene change, the cache is stale when an image loads or the theme flips (images are drawn per theme). */
  private builtImages = ''
  private imagesKey = () => imagesVersion() + ':' + this.editor.theme + ':' + embedsLoaded()
  private lastBuild = -Infinity
  private timer = 0
  private w = 0
  private h = 0
  private dpr = 1
  private fit: Fit | null = null
  private frozen: Fit | null = null
  private drawnKey = ''
  private rect: Bounds | null = null
  private colors = { theme: '', stroke: '', fill: '' }
  private marks: { runId: string; b: Bounds }[] = []
  private dprWatch: (() => void) | null = null
  private visible = true
  private press: { dx: number; dy: number; moved: boolean } | null = null
  private jump = { raf: 0, x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 }
  private cleanup: (() => void)[] = []

  constructor(private editor: Editor, private host: HTMLElement, private work: NewWork | null = null, private onMark: (runId: string) => void = () => {}) {
    this.scene.className = 'minimap-scene'
    this.view.className = 'minimap-view'
    host.append(this.scene, this.view)
    const ro = new ResizeObserver(() => this.resize())
    ro.observe(host)
    const on = <E extends Event>(type: string, fn: (e: E) => void, opts?: AddEventListenerOptions) => {
      this.view.addEventListener(type, fn as EventListener, opts)
      this.cleanup.push(() => this.view.removeEventListener(type, fn as EventListener, opts))
    }
    on<PointerEvent>('pointerdown', (e) => this.onDown(e))
    on<PointerEvent>('pointermove', (e) => this.onMove(e))
    on<PointerEvent>('pointerup', (e) => this.onUp(e))
    on<PointerEvent>('pointercancel', (e) => this.onUp(e))
    on<WheelEvent>('wheel', (e) => this.onWheel(e), { passive: false })
    this.cleanup.push(editor.onFrame(() => this.update()), () => ro.disconnect())
    if (work) this.cleanup.push(work.onChange(() => { if (this.visible && this.fit && this.w) this.drawRect(this.fit) }))
    this.resize()
  }

  destroy() {
    this.cleanup.forEach((f) => f())
    clearTimeout(this.timer)
    cancelAnimationFrame(this.jump.raf)
    this.dprWatch?.()
    this.scene.remove()
    this.view.remove()
  }

  /** A hidden minimap does no work. Shown again, it builds at once. */
  setVisible(v: boolean) {
    if (v === this.visible) return
    this.visible = v
    clearTimeout(this.timer)
    this.timer = 0
    if (v) { this.build(); this.update() }
  }

  /**
   * Size both canvases to the panel's layout box times devicePixelRatio. The layout box, not getBoundingClientRect: a
   * collapsed panel is scale(0.5), and measuring it there gave a half-size backing store that the open panel stretched.
   * A DPR change (the window moved to another display) sizes them again.
   */
  private resize() {
    this.w = this.host.clientWidth
    this.h = this.host.clientHeight
    this.dpr = window.devicePixelRatio || 1
    for (const cv of [this.scene, this.view]) {
      cv.width = Math.round(this.w * this.dpr)
      cv.height = Math.round(this.h * this.dpr)
    }
    this.dprWatch?.()
    const mq = matchMedia('(resolution: ' + this.dpr + 'dppx)'), onDpr = () => this.resize()
    mq.addEventListener('change', onDpr)
    this.dprWatch = () => mq.removeEventListener('change', onDpr)
    this.drawnKey = ''
    if (this.visible) { this.build(); this.update() }
  }

  /** Called after every editor frame. */
  private update() {
    if (!this.visible || !this.w) return
    if (this.editor.scene.version !== this.builtVersion || this.imagesKey() !== this.builtImages) this.requestBuild()
    this.draw()
  }

  private requestBuild() {
    const wait = this.lastBuild + REBUILD_MS - performance.now()
    if (wait <= 0) return this.build()
    if (this.timer) return
    this.timer = window.setTimeout(() => {
      this.timer = 0
      if (!this.visible) return
      this.build()
      this.draw()
    }, wait)
  }

  /** Draw every element as a block into the offscreen cache, scaled so the board fills the panel at device pixels. */
  private build() {
    const t0 = performance.now()
    const els = this.editor.scene.elements
    this.builtVersion = this.editor.scene.version
    this.builtImages = this.imagesKey()
    this.lastBuild = t0
    this.drawnKey = ''
    const b = boardBounds(els)
    if (!b || !this.w) { this.cache = null; return }
    const margin = 2
    const dw = Math.max(1, (this.w - MINIMAP_PAD * 2) * this.dpr), dh = Math.max(1, (this.h - MINIMAP_PAD * 2) * this.dpr)
    const bw = Math.max(b.maxX - b.minX, 1), bh = Math.max(b.maxY - b.minY, 1)
    const s = Math.min(dw / bw, dh / bh)
    const off = this.off
    off.width = Math.min(4096, Math.ceil(bw * s) + margin * 2)
    off.height = Math.min(4096, Math.ceil(bh * s) + margin * 2)
    const ctx = off.getContext('2d')!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, off.width, off.height)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const px = 1 / s
    const ids = new Set<string>()
    for (const el of els) ids.add(el.id)
    for (const el of els) {
      // a bound text is drawn by its shape's block
      if (isBoundText(el) && ids.has(el.containerId!)) continue
      const cx = el.x + el.width / 2, cy = el.y + el.height / 2
      const c = Math.cos(el.angle), sn = Math.sin(el.angle)
      ctx.setTransform(s * c, s * sn, -s * sn, s * c, (cx - b.minX) * s + margin, (cy - b.minY) * s + margin)
      ctx.translate(-Math.max(el.width, px) / 2, -Math.max(el.height, px) / 2)
      ctx.globalAlpha = el.opacity / 100
      drawBlock(ctx, el, px, this.editor.theme === 'dark')
    }
    ctx.globalAlpha = 1
    this.cache = { bounds: b, scale: s, margin }
    this.builds++
    this.buildTimes.push(performance.now() - t0)
    if (this.buildTimes.length > 500) this.buildTimes.splice(0, 250)
  }

  private currentFit(): Fit {
    const { w, h } = this.editor.viewSize()
    const v = viewBounds(this.editor.viewport, w, h)
    return fitBounds(union(this.cache?.bounds ?? null, v), this.w, this.h)
  }

  private draw() {
    const t0 = performance.now()
    const fit = this.frozen ?? this.currentFit()
    this.fit = fit
    const d = this.dpr
    const key = fit.scale + ',' + fit.x + ',' + fit.y
    if (key !== this.drawnKey) {
      this.drawnKey = key
      const ctx = this.sctx
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, this.scene.width, this.scene.height)
      const c = this.cache
      if (c) {
        const k = fit.scale / c.scale
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(this.off, (c.bounds.minX * fit.scale + fit.x) * d - c.margin * k * d, (c.bounds.minY * fit.scale + fit.y) * d - c.margin * k * d, this.off.width * k * d, this.off.height * k * d)
      }
    }
    this.drawRect(fit)
    this.drawTimes.push(performance.now() - t0)
    if (this.drawTimes.length > 2000) this.drawTimes.splice(0, 1000)
  }

  private drawRect(fit: Fit) {
    const theme = this.editor.theme
    if (this.colors.theme !== theme) {
      const cs = getComputedStyle(this.host)
      this.colors = { theme, stroke: cs.getPropertyValue('--fd-focus').trim(), fill: cs.getPropertyValue('--fd-selection').trim() }
    }
    const { w, h } = this.editor.viewSize()
    const v = viewBounds(this.editor.viewport, w, h)
    let x0 = v.minX * fit.scale + fit.x, y0 = v.minY * fit.scale + fit.y
    let x1 = v.maxX * fit.scale + fit.x, y1 = v.maxY * fit.scale + fit.y
    if (x1 - x0 < MIN_RECT) { const m = (x0 + x1) / 2; x0 = m - MIN_RECT / 2; x1 = m + MIN_RECT / 2 }
    if (y1 - y0 < MIN_RECT) { const m = (y0 + y1) / 2; y0 = m - MIN_RECT / 2; y1 = m + MIN_RECT / 2 }
    this.rect = { minX: x0, minY: y0, maxX: x1, maxY: y1 }
    const d = this.dpr, ctx = this.vctx
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.view.width, this.view.height)
    ctx.setTransform(d, 0, 0, d, 0, 0)
    this.drawMarks(fit)
    ctx.beginPath()
    ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 3)
    ctx.fillStyle = this.colors.fill
    ctx.fill()
    ctx.lineWidth = 1.5
    ctx.strokeStyle = this.colors.stroke
    ctx.stroke()
  }

  /** Each run's new work: a soft accent block, and once, when it first appears, a ring that grows out of it and fades. */
  private drawMarks(fit: Fit) {
    this.marks = []
    const work = this.work
    if (!work?.marks.length) return
    const ctx = this.vctx, now = performance.now(), still = matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const m of work.marks) {
      const b = markBounds(this.editor, m)
      if (!b) continue
      let x0 = b.minX * fit.scale + fit.x, y0 = b.minY * fit.scale + fit.y, x1 = b.maxX * fit.scale + fit.x, y1 = b.maxY * fit.scale + fit.y
      if (x1 - x0 < MIN_MARK) { const c = (x0 + x1) / 2; x0 = c - MIN_MARK / 2; x1 = c + MIN_MARK / 2 }
      if (y1 - y0 < MIN_MARK) { const c = (y0 + y1) / 2; y0 = c - MIN_MARK / 2; y1 = c + MIN_MARK / 2 }
      this.marks.push({ runId: m.runId, b: { minX: x0, minY: y0, maxX: x1, maxY: y1 } })
      const a = markAlpha(m, now)
      ctx.strokeStyle = ctx.fillStyle = this.colors.stroke
      const k = (now - m.bornAt) / PULSE_MS
      if (!still && k < 1 && m.fadeAt === null) {
        const e = 1 - (1 - k) ** 3, g = 2 + 8 * e
        ctx.globalAlpha = 0.5 * (1 - e) * a
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.roundRect(x0 - g, y0 - g, x1 - x0 + g * 2, y1 - y0 + g * 2, 3 + g)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 3)
      ctx.globalAlpha = 0.22 * a
      ctx.fill()
      ctx.globalAlpha = 0.8 * a
      ctx.lineWidth = 1
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }

  private markAt(sx: number, sy: number) {
    const slop = 3
    for (let i = this.marks.length - 1; i >= 0; i--) {
      const { runId, b } = this.marks[i]
      if (sx >= b.minX - slop && sx <= b.maxX + slop && sy >= b.minY - slop && sy <= b.maxY + slop) return runId
    }
    return null
  }

  // ---------- input ----------

  private local(e: MouseEvent) {
    const r = this.view.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top] as const
  }

  private toWorld(fit: Fit, sx: number, sy: number) {
    return [(sx - fit.x) / fit.scale, (sy - fit.y) / fit.scale] as const
  }

  private viewCentre() {
    const { w, h } = this.editor.viewSize()
    const v = viewBounds(this.editor.viewport, w, h)
    return [(v.minX + v.maxX) / 2, (v.minY + v.maxY) / 2] as const
  }

  private onRect(sx: number, sy: number) {
    const r = this.rect, slop = 4
    return !!r && sx >= r.minX - slop && sx <= r.maxX + slop && sy >= r.minY - slop && sy <= r.maxY + slop
  }

  private onDown(e: PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    this.view.setPointerCapture(e.pointerId)
    const fit = this.fit ?? this.currentFit()
    this.frozen = fit
    const [sx, sy] = this.local(e)
    const [wx, wy] = this.toWorld(fit, sx, sy)
    const [cx, cy] = this.viewCentre()
    const mark = this.onRect(sx, sy) ? null : this.markAt(sx, sy)
    if (mark) {
      // a new-work mark: fly the canvas there, as the agent card's rows do; the press is not a drag
      cancelAnimationFrame(this.jump.raf)
      this.jump.raf = 0
      this.frozen = null
      this.view.releasePointerCapture(e.pointerId)
      return this.onMark(mark)
    }
    if (this.onRect(sx, sy)) {
      cancelAnimationFrame(this.jump.raf)
      this.jump.raf = 0
      this.press = { dx: cx - wx, dy: cy - wy, moved: false }
    } else {
      // jump: the rectangle centres on the press, then follows the pointer if it moves on
      this.press = { dx: 0, dy: 0, moved: false }
      this.jumpTo(wx, wy)
    }
    this.view.style.cursor = 'grabbing'
  }

  private onMove(e: PointerEvent) {
    const [sx, sy] = this.local(e)
    if (!this.press) {
      this.view.style.cursor = this.onRect(sx, sy) ? 'grab' : this.markAt(sx, sy) ? 'pointer' : 'default'
      return
    }
    const [wx, wy] = this.toWorld(this.frozen!, sx, sy)
    // a drag takes over from a running jump: the board follows the pointer 1:1, from where it was grabbed
    cancelAnimationFrame(this.jump.raf)
    this.jump.raf = 0
    this.press.moved = true
    this.editor.centerOn(wx + this.press.dx, wy + this.press.dy)
  }

  private onUp(e: PointerEvent) {
    if (!this.press) return
    this.press = null
    if (this.view.hasPointerCapture(e.pointerId)) this.view.releasePointerCapture(e.pointerId)
    const [sx, sy] = this.local(e)
    this.view.style.cursor = this.onRect(sx, sy) ? 'grab' : 'default'
    if (!this.jump.raf) this.unfreeze()
  }

  private unfreeze() {
    this.frozen = null
    this.update()
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault()
    const z = this.editor.viewport.zoom
    this.editor.zoomAt(z * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.01)))
  }

  /** Move the board's centre to (x, y) on a critically damped spring (--fd-spring-lead's stiffness): a press is not a throw, so no overshoot. */
  private jumpTo(x: number, y: number) {
    const j = this.jump
    const [cx, cy] = this.viewCentre()
    cancelAnimationFrame(j.raf)
    if (!j.raf) { j.vx = 0; j.vy = 0 }
    j.x = cx; j.y = cy; j.tx = x; j.ty = y
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      j.raf = 0
      this.editor.centerOn(x, y)
      return
    }
    const k = Number(getComputedStyle(this.host).getPropertyValue('--fd-spring-lead').trim().split(/\s+/)[0]) || 620
    const c = 2 * Math.sqrt(k)
    let last = performance.now()
    const step = (t: number) => {
      const dt = Math.min(0.032, (t - last) / 1000)
      last = t
      for (let i = 0; i < 4; i++) {
        const h = dt / 4
        j.vx += (-k * (j.x - j.tx) - c * j.vx) * h
        j.vy += (-k * (j.y - j.ty) - c * j.vy) * h
        j.x += j.vx * h
        j.y += j.vy * h
      }
      const z = this.editor.viewport.zoom
      if (Math.hypot(j.x - j.tx, j.y - j.ty) * z < 0.5 && Math.hypot(j.vx, j.vy) * z < 5) {
        j.raf = 0
        this.editor.centerOn(j.tx, j.ty)
        if (!this.press) this.unfreeze()
        return
      }
      this.editor.centerOn(j.x, j.y)
      j.raf = requestAnimationFrame(step)
    }
    j.raf = requestAnimationFrame(step)
  }
}

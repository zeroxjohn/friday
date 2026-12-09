import { CENTER_SNAP, freeText, labelHit, layoutBoundText, minContainerSize, movedBoundText } from './boundText'
import { bindingTarget, boundTo, fixedPointOf, focusOf, globalPoints, placeBoundEnds, projectOntoDiagonals, sideMidpointSnap } from './binding'
import { center, distToSegment, hitBox, hitTest, normalizePoints, rotate, signedDistance, snapAngle, toLocal, unionBounds, boundsContain } from './geometry'
import { cachedBounds, handleColors, handlePositions, HANDLE_HIT, layerModule, renderOverlay, SIDE_GRAB, renderStatic, type Box, type HandleName } from './render'
import { History, newId, newSeed, Scene } from './scene'
import { dropShape, measureText, fontString } from './shapes'
import type { Binding, Element, FileElement, FreedrawElement, GraphElement, ImageElement, LinearElement, NotebookElement, NotebookOutputElement, Point, Style, TextElement, Viewport, WebElement } from './types'
import { hasPoints, isBoundText, isImage, isLinear, isTextContainer } from './types'
import { forgetPages, onImagesChanged, seedImage } from './images'
import { embedsLoaded, isMathText, onEmbedsLoaded } from '../embeds/load'
import { fromFile, ImageError, importedCard, readAnyFile, type ImageSource, type ReadDoc, type ReadImage } from './imageImport'
import { cardPage, FILE_CARD, fileCardSize } from './fileCard'
import type { DocPreview, FridayDesktop } from '../../bridge/types'
import { foldedTexts, type ShapeLike } from '../../shared/shapes'
import { NOTEBOOK_CARD, OUTPUT_BOX } from '../notebook/output/staticCard'
import { NOTEBOOK_MAX_SCALE, NOTEBOOK_MIN_H, NOTEBOOK_MIN_SCALE, NOTEBOOK_MIN_W } from '../../shared/notebook'
import { onNotebooks, seedNotebook } from '../notebook/output/docs'
import { requestNotebookFocus } from '../notebook/output/events'
import { attachDragOut } from '../notebook/output/dragOut'
import { eventKeepsKeys, keepsKeys } from './keyTarget'
import { parseLink, webSize, type VideoNow } from '../../shared/webEmbed'

export type Tool = 'hand' | 'selection' | 'rectangle' | 'diamond' | 'ellipse' | 'arrow' | 'line' | 'freedraw' | 'text' | 'eraser' | 'image' | 'notebook'
export type Theme = 'light' | 'dark'

const DEFAULT_STYLE: Style = {
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  rounded: true,
  fontSize: 20,
  fontFamily: 'hand',
  textAlign: 'left',
  verticalAlign: 'middle',
  startArrowhead: null,
  endArrowhead: 'arrow',
}

/** Two UI snapshots hold the same values: fields compared one level deep (the style, the selection's types). */
function sameUI(a: UIState, b: UIState) {
  for (const k of Object.keys(b) as (keyof UIState)[]) {
    const x = a[k], y = b[k]
    if (x === y) continue
    if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false
    const xs = x as Record<string, unknown>, ys = y as Record<string, unknown>
    const keys = Object.keys(ys)
    if (keys.length !== Object.keys(xs).length || keys.some((j) => xs[j] !== ys[j])) return false
  }
  return true
}

/** A style value, or null when the selected elements disagree. */
export type MixedStyle = { [K in keyof Style]: Style[K] | null }

export interface UIState {
  tool: Tool
  locked: boolean
  style: MixedStyle
  selectionCount: number
  selectionTypes: string[]
  /** The selected ids, joined: a change of selection that keeps the count and the types is still a change. */
  selectionKey: string
  canUndo: boolean
  canRedo: boolean
  theme: Theme
  editingText: boolean
  /** The selection holds a shape with a bound text, or the bound text being written. */
  boundText: boolean
  /** The selection is one free text and one shape without a text: they can be bound. */
  canBindText: boolean
  sceneVersion: number
  elementCount: number
  /** The graph or notebook that takes the pointer and keys: its own pan, zoom, sliders, points or cells (double-click or ↩ in, Esc out). */
  focusedEmbed: string | null
}

type Drag =
  | { kind: 'pan'; sx: number; sy: number; scrollX: number; scrollY: number }
  | { kind: 'move'; start: Point; originals: Map<string, Element>; moved: boolean; boxOnly: boolean }
  | { kind: 'resize'; handle: HandleName; box: Box; originals: Map<string, Element>; grab: Point; labelFonts: Map<string, number> }
  | { kind: 'rotate'; center: Point; startAngle: number; originals: Map<string, Element> }
  | { kind: 'marquee'; start: Point; base: Set<string> }
  | { kind: 'create'; id: string; start: Point }
  | { kind: 'linear'; id: string; start: Point; startBinding: Binding | null }
  | { kind: 'freedraw'; id: string }
  | { kind: 'erase'; last: Point }
  | { kind: 'point'; id: string; index: number; original: Element; insert?: boolean }

const SHAPE_TOOLS = new Set<Tool>(['rectangle', 'diamond', 'ellipse'])
const MIN_ZOOM = 0.1, MAX_ZOOM = 30
/** How far past a stroke a press still hits the element, in screen px at every zoom. */
const HIT_TOLERANCE = 10
/** Radius of a linear element's point handles, in screen px (Excalidraw LinearElementEditor.POINT_HANDLE_SIZE / 2). */
const POINT_HANDLE = 5

const clipboardType = 'friday/clipboard'

/** CSS cubic-bezier(x1, y1, x2, y2) as a function of progress (Newton's method on x). */
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 10; i++) {
      const d = 3 * x1 * (1 - t) ** 2 + 6 * (x2 - x1) * t * (1 - t) + 3 * (1 - x2) * t * t
      if (Math.abs(d) < 1e-6) break
      t = Math.min(1, Math.max(0, t - (at(x1, x2, t) - x) / d))
    }
    return at(y1, y2, t)
  }
}

export class Editor {
  scene = new Scene()
  history = new History()
  viewport: Viewport = { scrollX: 0, scrollY: 0, zoom: 1 }
  selection = new Set<string>()
  tool: Tool = 'selection'
  locked = false
  viewOnly = false
  style: Style = { ...DEFAULT_STYLE }
  theme: Theme = 'light'

  private container!: HTMLElement
  private staticCanvas!: HTMLCanvasElement
  private overlayCanvas!: HTMLCanvasElement
  private sctx!: CanvasRenderingContext2D
  private octx!: CanvasRenderingContext2D
  private cssW = 0
  private cssH = 0
  private dpr = 1
  private drag: Drag | null = null
  private multi: { id: string } | null = null
  private pointEdit: { id: string; active: number | null } | null = null
  /** The shape an arrow end would bind to right now, drawn highlighted. */
  private bindHover: string | null = null
  private erasing = new Set<string>()
  private spaceDown = false
  private cursorWorld: Point = [0, 0]
  private textEditor: { id: string; el: HTMLTextAreaElement; isNew: boolean; off: () => void } | null = null
  /**
   * A shape's height before its bound text first grew it, so the shape shrinks back to it, no further, as the text gets
   * shorter (Excalidraw's original container cache). Forgotten when the shape is resized by hand or its text unbound.
   */
  private originalHeights = new Map<string, number>()
  /** Shape id -> its bound text, rebuilt when the scene changes. */
  private labels = { version: -1, map: new Map<string, TextElement>() }
  private panelPress = false
  private copiedStyle: Partial<Style> | null = null
  private staticDirty = true
  private overlayDirty = true
  private raf = 0
  /** The hover cursor check: the frame that holds back further ones, and the latest pointer position held back. */
  private hoverRaf = 0
  private hoverNext: Parameters<Editor['updateHoverCursor']> | null = null
  private listeners = new Set<() => void>()
  private frameListeners = new Set<() => void>()
  private focused: string | null = null
  private ui: UIState
  private uiDirty = false
  private cleanup: (() => void)[] = []
  /** An agent's edit pulsing once: the elements, the colour, and when it started (performance.now()). */
  private pulsing: { ids: string[]; color: string; t0: number } | null = null
  private pulseRaf = 0
  private flyRaf = 0
  /** Frame timing samples (ms spent rendering), read by the perf harness. */
  renderTimes: number[] = []
  lastDrawn = 0

  constructor() {
    this.ui = this.buildUI()
    this.history.reset(this.scene)
  }

  // ---------- lifecycle ----------

  attach(container: HTMLElement) {
    this.container = container
    this.staticCanvas = document.createElement('canvas')
    this.overlayCanvas = document.createElement('canvas')
    this.staticCanvas.className = 'canvas-static'
    this.overlayCanvas.className = 'canvas-overlay'
    container.append(this.staticCanvas, this.overlayCanvas)
    this.sctx = this.staticCanvas.getContext('2d', { alpha: true })!
    this.octx = this.overlayCanvas.getContext('2d')!
    const ro = new ResizeObserver(() => this.resize())
    ro.observe(container)
    this.resize()
    const on = <K extends keyof HTMLElementEventMap>(t: EventTarget, type: K | string, fn: (e: never) => void, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn as EventListener, opts)
      this.cleanup.push(() => t.removeEventListener(type, fn as EventListener, opts))
    }
    const c = this.overlayCanvas
    on(c, 'pointerdown', (e: PointerEvent) => this.onPointerDown(e))
    on(c, 'pointermove', (e: PointerEvent) => this.onPointerMove(e))
    on(c, 'pointerup', (e: PointerEvent) => this.onPointerUp(e))
    on(c, 'pointercancel', (e: PointerEvent) => this.onPointerUp(e))
    on(c, 'dblclick', (e: MouseEvent) => this.onDoubleClick(e))
    on(c, 'wheel', (e: WheelEvent) => this.onWheel(e), { passive: false })
    on(window, 'keydown', (e: KeyboardEvent) => this.onKeyDown(e))
    on(window, 'keyup', (e: KeyboardEvent) => this.onKeyUp(e))
    on(window, 'blur', () => { this.spaceDown = false; this.updateCursor() })
    on(document, 'copy', (e: ClipboardEvent) => this.onCopy(e, false))
    on(document, 'cut', (e: ClipboardEvent) => { if (!this.viewOnly) this.onCopy(e, true) })
    on(document, 'paste', (e: ClipboardEvent) => this.onPaste(e))
    // images and documents dropped from Finder land where they are dropped; a board file (.friday, .excalidraw, .json) goes on to the app
    on(container, 'dragover', (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } })
    on(container, 'drop', (e: DragEvent) => {
      const all = [...(e.dataTransfer?.files ?? [])]
      const images = all.filter((f) => !/\.(friday|excalidraw|json)$/i.test(f.name))
      if (!images.length || this.viewOnly) return
      e.preventDefault()
      e.stopPropagation()
      void this.insertFiles(images.map(fromFile), this.screenToWorld(...this.eventPoint(e)))
    })
    this.cleanup.push(onImagesChanged(() => this.invalidate()))
    this.cleanup.push(onEmbedsLoaded(() => this.invalidate()))
    this.cleanup.push(onNotebooks(() => this.invalidate()))
    this.cleanup.push(attachDragOut(this, container))
    this.cleanup.push(() => ro.disconnect())
    this.updateCursor()
    this.invalidate()
  }

  detach() {
    this.cleanup.forEach((f) => f())
    this.cleanup = []
    cancelAnimationFrame(this.raf)
    cancelAnimationFrame(this.hoverRaf)
    this.hoverRaf = 0
    this.hoverNext = null
    cancelAnimationFrame(this.pulseRaf)
    cancelAnimationFrame(this.flyRaf)
    this.staticCanvas?.remove()
    this.overlayCanvas?.remove()
  }

  private resize() {
    const r = this.container.getBoundingClientRect()
    this.cssW = r.width
    this.cssH = r.height
    this.dpr = window.devicePixelRatio || 1
    for (const cv of [this.staticCanvas, this.overlayCanvas]) {
      cv.width = Math.round(r.width * this.dpr)
      cv.height = Math.round(r.height * this.dpr)
      cv.style.width = r.width + 'px'
      cv.style.height = r.height + 'px'
    }
    this.invalidate()
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  getUI = () => this.ui

  private buildUI(): UIState {
    const sel = this.selected()
    const labelled = sel.some((e) => this.labelOf(e.id))
    return {
      tool: this.tool,
      locked: this.locked,
      style: this.effectiveStyle(sel),
      selectionCount: sel.length,
      selectionTypes: [...new Set([...sel.map((e) => e.type), ...(labelled ? ['text'] : [])])],
      selectionKey: sel.map((e) => e.id).join(','),
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      theme: this.theme,
      editingText: !!this.textEditor,
      boundText: labelled || sel.some(isBoundText),
      canBindText: sel.length === 2 && sel.some((e) => e.type === 'text' && !isBoundText(e)) && sel.some((e) => isTextContainer(e) && !this.labelOf(e.id)),
      sceneVersion: this.scene.version,
      elementCount: this.scene.elements.length,
      focusedEmbed: this.focused && this.scene.get(this.focused) ? this.focused : null,
    }
  }

  private emit() {
    this.uiDirty = true
    this.schedule()
  }

  invalidate(staticToo = true) {
    if (staticToo) this.staticDirty = true
    this.overlayDirty = true
    this.schedule()
  }

  private schedule() {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => this.frame())
  }

  private frame() {
    this.raf = 0
    // the editor is a DOM box over the canvas: it follows every pan, zoom and resize in the frame the canvas redraws
    if (this.staticDirty) this.syncTextEditor()
    if (this.staticDirty && this.sctx) {
      const t0 = performance.now()
      this.lastDrawn = renderStatic(this.sctx, this.scene.elements, this.viewport, this.cssW, this.cssH, this.dpr, {
        hidden: this.textEditor ? new Set([this.textEditor.id]) : undefined,
        faded: this.erasing,
        dark: this.theme === 'dark',
        onLayers: () => this.invalidate(),
        skip: (el) => embedsLoaded() && isMathText(el),
      })
      this.renderTimes.push(performance.now() - t0)
      if (this.renderTimes.length > 2000) this.renderTimes.splice(0, 1000)
      this.staticDirty = false
    }
    if (this.overlayDirty && this.octx) {
      this.renderOverlayNow()
      this.overlayDirty = false
    }
    if (this.uiDirty) {
      this.uiDirty = false
      // the same snapshot while nothing in it changed, so a pan or a zoom renders no React (listeners still hear it: the
      // board's view is saved, the zoom label reads the viewport)
      const next = this.buildUI()
      if (!sameUI(this.ui, next)) this.ui = next
      this.listeners.forEach((f) => f())
    }
    this.frameListeners.forEach((f) => f())
  }

  /** layers.ts (canvas/render.ts): the sidebar thumbnail of a board with images is made there. */
  layerModule = layerModule

  /** The text being written, if any: the live layer leaves it to the text editor. */
  get editingTextId() {
    return this.textEditor?.id ?? null
  }

  /** Give a graph, a notebook or a web page the pointer and keys (a graph's pan, zoom, sliders and points; a notebook's cells; a page's scroll, clicks and typing), or with null give them back to the board. A locked page can still be used. */
  focusEmbed(id: string | null) {
    const el = id ? this.scene.get(id) : undefined
    const next = ((el?.type === 'graph' || el?.type === 'notebook') && !el.locked) || el?.type === 'web' ? el.id : null
    if (next === this.focused) return
    this.focused = next
    if (next) this.selection = new Set([next])
    else {
      ;(document.activeElement as HTMLElement | null)?.closest?.('.board-embeds') && (document.activeElement as HTMLElement).blur()
      // the text selection left in a cell would still take ⌘X/⌘C (a clipboard event goes to the selection, and the cell's editor cuts its line)
      const s = document.getSelection(), at = s?.anchorNode
      if (at && (at instanceof Element ? at : at.parentElement)?.closest('.board-embeds')) s.removeAllRanges()
    }
    this.invalidate(false)
    this.emit()
  }

  /** What the person changed in a graph (a slider, a dragged point): saved with the element, as one undo step. */
  setEmbedState(id: string, state: GraphElement['state']) {
    const el = this.scene.get(id)
    if (!el || el.type !== 'graph' || JSON.stringify(el.state ?? {}) === JSON.stringify(state ?? {})) return
    this.scene.update<GraphElement>(id, { state })
    this.invalidate()
    this.commit()
  }

  /**
   * What a web page's guest reports (its address after the person browses, its title, the video's time), or a notebook's
   * title and file after a rename or a move: saved with the element, outside the undo history, as neither is a board edit.
   */
  setEmbedMeta(id: string, patch: Partial<Pick<WebElement, 'url' | 'title' | 'videoTime' | 'pageZoom'>> | Partial<Pick<NotebookElement, 'title' | 'path'>>) {
    const el = this.scene.get(id)
    if ((el?.type !== 'web' && el?.type !== 'notebook') || Object.entries(patch).every(([k, v]) => el[k as keyof typeof el] === v)) return
    this.history.absorb(this.scene.update(id, patch)!)
    this.invalidate()
    this.emit()
  }

  /**
   * The page a file card shows (docs/files.md), from its page strip, PageUp/PageDown or the reader: saved and synced with
   * the element, outside the undo history, as turning a page is reading, not a board edit.
   */
  setFilePage(id: string, page: number) {
    const el = this.scene.get(id)
    if (el?.type !== 'file') return
    const next = cardPage({ ...el, page })
    if (next === cardPage(el)) return
    this.history.absorb(this.scene.update(id, { page: next })!)
    this.invalidate()
    this.emit()
  }

  /**
   * A document's pages are made (filePreviews.ts): every card of the file takes the page count, the pages with an image
   * and where they came from, and a card still at its own width takes the height of its page 1. Outside the undo
   * history, as setFilePage. Null: the ask failed; the card only redraws.
   */
  applyFilePreview(fileId: string, p: DocPreview | null) {
    for (const el of this.scene.elements) {
      if (!p || el.type !== 'file' || el.fileId !== fileId) continue
      const patch: Partial<FileElement> = {}
      if ((el.pages ?? null) !== p.pages) patch.pages = p.pages
      if ((el.rendered ?? 0) !== p.rendered) patch.rendered = p.rendered
      if (p.via && el.via !== p.via) patch.via = p.via
      const h = fileCardSize(p).h
      if (el.width === FILE_CARD.width && p.rendered && el.height !== h) patch.height = h
      if (!Object.keys(patch).length) continue
      if (patch.via && el.rendered) forgetPages(fileId, patch.via)
      this.history.absorb(this.scene.update(el.id, patch)!)
    }
    this.invalidate()
    this.emit()
  }

  /** Set by the app: Enter on a selected file card with pages opens it in the reader. */
  onReadFile: ((id: string) => void) | null = null

  /**
   * Set by the live layer, for a press on a web element: on its body it focuses the page and replays the press there, so
   * one click plays a video or follows a link; on a header button it presses the button. False: a board press (move, select).
   */
  onWebPress: ((id: string, clientX: number, clientY: number) => boolean) | null = null

  /** Set by the live layer: ⌘+ (1), ⌘- (-1) or ⌘0 (0) while a web page has control zooms that page, not the board. */
  onWebZoom: ((id: string, step: 1 | -1 | 0) => void) | null = null

  /** Set by the live layer, by element id: where a YouTube player is now, read from it (null when it has no video yet). */
  readonly videoNow = new Map<string, () => Promise<VideoNow | null>>()

  /** Runs after every frame the editor draws: any change to the scene, the viewport, the size or the theme draws one. */
  onFrame(fn: () => void) {
    this.frameListeners.add(fn)
    return () => { this.frameListeners.delete(fn) }
  }

  /** The canvas size in CSS pixels. */
  viewSize() {
    return { w: this.cssW, h: this.cssH }
  }

  private renderOverlayNow() {
    const sel = this.selected()
    const creating = this.drag && (this.drag.kind === 'create' || this.drag.kind === 'linear' || this.drag.kind === 'freedraw')
    const box = !creating && !this.multi && !this.textEditor ? this.selectionBox(sel) : null
    const point = this.pointEdit ? this.scene.get(this.pointEdit.id) : undefined
    const single = !point && box && sel.length === 1 && isLinear(sel[0]) && !sel[0].locked ? sel[0] : null
    // a text written in a selected shape is part of it: only the shape gets an outline
    const folded = sel.length > 1 ? foldedTexts(this.selection, this.scene.elements as readonly ShapeLike[]) : null
    renderOverlay(this.octx, this.viewport, this.dpr, {
      selected: folded?.size ? sel.filter((e) => !folded.has(e.id)) : sel,
      box: point || (single && single.points.length === 2) ? null : box,
      showHandles: !this.drag || this.drag.kind === 'resize' || this.drag.kind === 'rotate' ? !sel.some((e) => e.locked) : false,
      marquee: this.drag?.kind === 'marquee' ? this.marqueeBounds(this.drag.start) : null,
      ...handleColors(this.theme),
      linePoints: point ? { el: point, active: this.pointEdit!.active, mid: null } : single ? { el: single, active: null, mid: this.midpointHandle(single) } : null,
      highlight: this.bindHover ? this.scene.get(this.bindHover) ?? null : null,
      highlightColor: this.theme === 'dark' ? 'rgb(104, 182, 240)' : 'rgb(106, 189, 252)',
      pulse: this.pulseNow(),
    })
  }

  /** The pulse's elements and its phase: 0.1 s after it starts, a sine up and down over 0.9 s (the FRID-46 mock). */
  private pulseNow() {
    const p = this.pulsing
    if (!p) return null
    const k = Math.min(1, Math.max(0, (performance.now() - p.t0 - 100) / 900))
    const els = p.ids.map((id) => this.scene.get(id)).filter((e): e is Element => !!e && !isBoundText(e))
    return { els, color: p.color, alpha: Math.sin(Math.PI * k), grow: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : k }
  }

  /**
   * Fly the view so world point (x, y) ends at the canvas centre, at the zoom it has now: the centre glides on
   * --fd-ease-in-out over ms, and the zoom dips to 90% of itself mid-flight (the FRID-46 mock). Any pan, zoom or press
   * stops it; reduced motion jumps.
   */
  flyTo(x: number, y: number, ms = 1000) {
    cancelAnimationFrame(this.flyRaf)
    const z0 = this.viewport.zoom, w = this.cssW, h = this.cssH
    const [x0, y0] = this.screenToWorld(w / 2, h / 2)
    const at = (cx: number, cy: number, z: number) => {
      this.viewport = { zoom: z, scrollX: w / 2 / z - cx, scrollY: h / 2 / z - cy }
      this.invalidate()
      this.emit()
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return at(x, y, z0)
    const ease = cubicBezier(0.77, 0, 0.175, 1)
    const t0 = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms), p = ease(k)
      at(x0 + (x - x0) * p, y0 + (y - y0) * p, z0 * (1 - 0.1 * Math.sin(Math.PI * k)))
      this.flyRaf = k < 1 ? requestAnimationFrame(step) : 0
    }
    this.flyRaf = requestAnimationFrame(step)
  }

  /** Pulse these elements once in color: their outline and a halo, drawn on the overlay, never on the board. */
  pulse(ids: string[], color: string) {
    cancelAnimationFrame(this.pulseRaf)
    this.pulsing = { ids, color, t0: performance.now() }
    const tick = () => {
      this.invalidate(false)
      if (this.pulsing && performance.now() - this.pulsing.t0 < 1000) this.pulseRaf = requestAnimationFrame(tick)
      else { this.pulsing = null; this.invalidate(false) }
    }
    this.pulseRaf = requestAnimationFrame(tick)
  }

  // ---------- coordinates ----------

  screenToWorld(sx: number, sy: number): Point {
    const v = this.viewport
    return [sx / v.zoom - v.scrollX, sy / v.zoom - v.scrollY]
  }

  worldToScreen(x: number, y: number): Point {
    const v = this.viewport
    return [(x + v.scrollX) * v.zoom, (y + v.scrollY) * v.zoom]
  }

  private eventPoint(e: MouseEvent): Point {
    const r = this.overlayCanvas.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }

  // ---------- selection helpers ----------

  selected(): Element[] {
    const out: Element[] = []
    for (const id of this.selection) {
      const el = this.scene.get(id)
      if (el) out.push(el)
    }
    return out
  }

  private selectionBox(sel: Element[]): Box | null {
    if (!sel.length) return null
    if (sel.length === 1) {
      const e = sel[0]
      return { x: e.x, y: e.y, w: e.width, h: e.height, angle: e.angle }
    }
    const b = unionBounds(sel)!
    return { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY, angle: 0 }
  }

  setSelection(ids: Iterable<string>) {
    this.selection = new Set(ids)
    if (this.pointEdit && !this.selection.has(this.pointEdit.id)) this.pointEdit = null
    this.invalidate(false)
    this.emit()
  }

  /** Expand ids to whole groups (outermost group wins). */
  private withGroups(ids: string[]): string[] {
    const groups = new Set<string>()
    for (const id of ids) {
      const el = this.scene.get(id)
      if (el?.groupIds.length) groups.add(el.groupIds[el.groupIds.length - 1])
    }
    if (!groups.size) return ids
    const out = new Set(ids)
    for (const el of this.scene.elements) if (!isBoundText(el) && el.groupIds.some((g) => groups.has(g))) out.add(el.id)
    return [...out]
  }

  /** The bound text of a shape (Excalidraw getBoundTextElement). */
  labelOf(containerId: string): TextElement | undefined {
    if (this.labels.version !== this.scene.version) {
      const map = new Map<string, TextElement>()
      for (const el of this.scene.elements) if (isBoundText(el) && !map.has(el.containerId!)) map.set(el.containerId!, el)
      this.labels = { version: this.scene.version, map }
    }
    return this.labels.map.get(containerId)
  }

  /** ids with the bound texts of the shapes among them: what a delete, copy or duplicate of those shapes takes along. */
  private withLabels(ids: string[]): string[] {
    const out = new Set(ids)
    for (const id of ids) { const t = this.labelOf(id); if (t) out.add(t.id) }
    return [...out]
  }

  /** An element's own outline, or for a shape also the text written in it: a label is part of its shape. */
  private hitShape(el: Element, x: number, y: number, tol: number) {
    if (hitTest(el, x, y, tol)) return true
    const t = this.labelOf(el.id)
    return !!t && labelHit(t, x, y)
  }

  /**
   * The shape a text written at this point would go into (Excalidraw getTextBindableContainerAtPosition): of the
   * shapes whose box holds the point, above the first filled one, the smallest one centred on the point, else the top one.
   */
  private containerAt(x: number, y: number): Element | null {
    const hits: Element[] = []
    const els = this.scene.elements
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i]
      if (!isTextContainer(el) || el.locked) continue
      const [lx, ly] = toLocal(el, x, y)
      if (lx <= 0 || lx >= el.width || ly <= 0 || ly >= el.height) continue
      hits.push(el)
      if (el.backgroundColor !== 'transparent') break
    }
    const centred = hits.filter((el) => { const [cx, cy] = center(el); return Math.hypot(x - cx, y - cy) < CENTER_SNAP })
    return centred.sort((a, b) => a.width * a.height - b.width * b.height)[0] ?? hits[0] ?? null
  }

  /** Lay a shape's bound text out again and grow the shape to hold it. minHeight: see originalHeights. */
  private layoutLabel(containerId: string, minHeight?: number) {
    const c = this.scene.get(containerId)
    const t = c && this.labelOf(containerId)
    if (!c || !t) return
    const r = layoutBoundText(c, t, minHeight)
    if (r.container !== c) this.scene.set(r.container)
    if (r.text !== t) this.scene.set(r.text)
  }

  /** Bound texts as they must be after a load or an outside change: laid out in their shapes, or freed when the shape is gone. */
  private settleLabels() {
    for (const el of [...this.scene.elements]) {
      if (!isBoundText(el)) continue
      const c = this.scene.get(el.containerId!)
      if (!c || !isTextContainer(c) || this.labelOf(c.id)?.id !== el.id) this.scene.set(freeText(el))
      else this.layoutLabel(c.id)
    }
  }

  /**
   * Topmost element under the point, Excalidraw's rules: a selected element with a box is hit anywhere in that box,
   * and where two elements are hit, the top one wins only if its own outline is hit at half the tolerance.
   */
  private hitElement(x: number, y: number): Element | null {
    const tol = HIT_TOLERANCE / this.viewport.zoom
    const els = this.scene.elements
    let top: Element | null = null
    for (let i = els.length - 1; i >= 0; i--) {
      const el = els[i]
      if (el.locked || isBoundText(el) || !(this.hitSelectedBox(el, x, y, tol) || this.hitShape(el, x, y, tol))) continue
      if (!top) top = el
      else return this.hitShape(top, x, y, tol / 2) ? top : el
    }
    return top
  }

  private hitSelectedBox(el: Element, x: number, y: number, tol: number) {
    if (!this.selection.has(el.id) || this.pointEdit) return false
    if (isLinear(el) && el.points.length <= 2) return false
    return hitBox(el, x, y, tol)
  }

  /**
   * The handle under a screen point, Excalidraw's resizeTest: the rotation handle first, then a corner, each a square
   * sized for the pointer; then a side, anywhere within SIDE_GRAB px of the drawn selection outline along its length.
   * All in screen px, so the zones are the same size at every zoom.
   */
  private hitHandle(sx: number, sy: number, pointerType: string): HandleName | null {
    const sel = this.selected()
    const box = this.selectionBox(sel)
    if (!box || sel.some((e) => e.locked)) return null
    if (sel.length === 1 && isLinear(sel[0]) && sel[0].points.length === 2) return null
    const half = (HANDLE_HIT[pointerType] ?? HANDLE_HIT.mouse) / 2
    const handles = handlePositions(box, this.viewport.zoom).map(([name, x, y]) => [name, ...this.worldToScreen(x, y)] as const)
    const inSquare = ([, hx, hy]: (typeof handles)[number]) => Math.abs(hx - sx) <= half && Math.abs(hy - sy) <= half
    const rotation = handles.find(([name]) => name === 'rotate')!
    if (inSquare(rotation)) return 'rotate'
    const corner = handles.find((h) => h[0] !== 'rotate' && inSquare(h))
    if (corner) return corner[0]
    const at = (n: HandleName): Point => { const h = handles.find(([name]) => name === n)!; return [h[1], h[2]] }
    const sides: [HandleName, Point, Point][] = [['n', at('nw'), at('ne')], ['e', at('ne'), at('se')], ['s', at('se'), at('sw')], ['w', at('sw'), at('nw')]]
    for (const [name, a, b] of sides) if (distToSegment(sx, sy, a[0], a[1], b[0], b[1]) < SIDE_GRAB) return name
    return null
  }

  private insideSelectionBox(x: number, y: number) {
    const sel = this.selected()
    const box = this.selectionBox(sel)
    if (!box) return false
    const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2]
    const [lx, ly] = rotate(x, y, cx, cy, -box.angle)
    const tol = HIT_TOLERANCE / this.viewport.zoom
    return lx >= box.x - tol && lx <= box.x + box.w + tol && ly >= box.y - tol && ly <= box.y + box.h + tol
  }

  /** A single selected 2-point linear element's midpoint handle, unless the segment is too short (Excalidraw isSegmentTooShort). */
  private midpointHandle(el: LinearElement): Point | null {
    if (el.points.length !== 2) return null
    const [a, b] = globalPoints(el)
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) * this.viewport.zoom < POINT_HANDLE * 2 * 4) return null
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  }

  /** Point or midpoint handle of the single selected linear element under the screen point. */
  private hitLinearHandle(sx: number, sy: number): { el: LinearElement; index: number; insert: boolean } | null {
    const sel = this.selected()
    const el = sel.length === 1 && isLinear(sel[0]) && !sel[0].locked ? sel[0] : null
    if (!el || this.pointEdit) return null
    const near = ([x, y]: Point) => { const [hx, hy] = this.worldToScreen(x, y); return Math.hypot(hx - sx, hy - sy) < POINT_HANDLE * 2 + 1 }
    const pts = globalPoints(el)
    for (let i = pts.length - 1; i >= 0; i--) if (near(pts[i])) return { el, index: i, insert: false }
    const mid = this.midpointHandle(el)
    return mid && near(mid) ? { el, index: 1, insert: true } : null
  }

  /** The shapes among ids that have a label, each as it is now, with the label. Taken before a move, for syncBound. */
  private labelled(ids: Iterable<string>) {
    const out: [Element, TextElement][] = []
    for (const id of ids) {
      const c = this.scene.get(id), t = this.labelOf(id)
      if (c && t) out.push([c, t])
    }
    return out
  }

  /**
   * Re-place the bound ends of arrows bound to any of these elements. Arrows in skip move as they are. moved: what
   * labelled(ids) gave before a move, so a label whose shape only moved is shifted with it and not laid out again.
   */
  private syncBound(ids: Iterable<string>, skip: ReadonlySet<string> = new Set(), moved?: [Element, TextElement][]) {
    const set = new Set(ids)
    if (!set.size) return
    if (!moved) for (const id of set) this.layoutLabel(id)
    else for (const [from, label] of moved) {
      const next = movedBoundText(from, this.scene.get(from.id)!, label)
      if (!next) this.layoutLabel(from.id)
      else if (this.scene.get(next.id) !== next) this.scene.set(next)
    }
    const get = (id: string) => this.scene.get(id)
    for (const el of this.scene.elements) {
      if (skip.has(el.id) || !boundTo(el, set)) continue
      const next = placeBoundEnds(el as LinearElement, get)
      if (next !== el) this.scene.set(next)
    }
  }

  /**
   * The binding for an arrow end at p, Excalidraw's rules (binding.ts): no binding with Cmd held or with no shape in
   * reach; 'inside' at p with Option held or when p is inside the shape; otherwise 'orbit', aimed at the side midpoint
   * next to p, else at p projected onto the shape's diagonals from the other end, else at p. A new arrow's end aims at p.
   */
  private bindingFor(arrow: LinearElement, which: 'start' | 'end', p: Point, e: { altKey: boolean; metaKey: boolean }, creating: boolean): Binding | null {
    if (arrow.type !== 'arrow' || e.metaKey) return null
    const target = bindingTarget(this.scene.elements, p[0], p[1], this.viewport.zoom)
    if (!target) return null
    const at = (q: Point, mode: Binding['mode']): Binding => ({ elementId: target.id, mode, fixedPoint: fixedPointOf(target, q) })
    if (e.altKey) return at(p, 'inside')
    if (creating) return at(p, 'orbit')
    if (signedDistance(target, p[0], p[1]) <= 0) return at(p, 'inside')
    const other = which === 'start' ? arrow.endBinding : arrow.startBinding
    const oshape = other && this.scene.get(other.elementId)
    const pts = globalPoints(arrow)
    const from = pts.length === 2 && other && oshape ? focusOf(other, oshape) : pts[which === 'start' ? 1 : pts.length - 2]
    return at(sideMidpointSnap(target, p, this.viewport.zoom) ?? projectOntoDiagonals(target, from, p) ?? p, 'orbit')
  }

  private setBindHover(id: string | null) {
    if (this.bindHover === id) return
    this.bindHover = id
    this.invalidate(false)
  }

  // ---------- commits ----------

  /** Close an undo step. Call after every user action that changed the scene. */
  commit() {
    this.history.commit(this.scene, [...this.selection])
    this.emit()
  }

  undo() {
    if (this.textEditor) return
    this.finishMulti()
    const sel = this.history.undo(this.scene)
    if (sel) this.afterHistory(sel)
  }

  redo() {
    if (this.textEditor) return
    const sel = this.history.redo(this.scene)
    if (sel) this.afterHistory(sel)
  }

  private afterHistory(sel: string[]) {
    this.pointEdit = null
    this.selection = new Set(sel.filter((id) => this.scene.get(id)))
    this.invalidate()
    this.emit()
  }

  // ---------- element factory ----------

  private base(type: Element['type'], x: number, y: number) {
    const s = this.style
    return {
      id: newId(), type, x, y, width: 0, height: 0, angle: 0, seed: newSeed(), version: 1,
      strokeColor: s.strokeColor, backgroundColor: s.backgroundColor, fillStyle: s.fillStyle,
      strokeWidth: s.strokeWidth, strokeStyle: s.strokeStyle, roughness: s.roughness, opacity: s.opacity,
      rounded: s.rounded, groupIds: [] as string[], locked: false,
    }
  }

  // ---------- pointer ----------

  private onPointerDown(e: PointerEvent) {
    // a hover check still held back runs now: the press keeps the cursor of where the pointer is
    if (this.hoverNext) this.updateHoverCursor(...this.hoverNext)
    this.hoverNext = null
    cancelAnimationFrame(this.flyRaf)
    if (this.focused) this.focusEmbed(null)
    // no compatibility mousedown: it would move focus and blur a text editor opened by this press
    e.preventDefault()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    if (this.textEditor) {
      this.commitText()
      if (this.tool !== 'text') return
    }
    const [sx, sy] = this.eventPoint(e)
    const [x, y] = this.screenToWorld(sx, sy)
    this.cursorWorld = [x, y]
    this.overlayCanvas.setPointerCapture(e.pointerId)

    if (e.button === 1 || (e.button === 0 && (this.spaceDown || this.tool === 'hand' || this.viewOnly))) {
      this.drag = { kind: 'pan', sx, sy, scrollX: this.viewport.scrollX, scrollY: this.viewport.scrollY }
      this.updateCursor()
      return
    }
    if (e.button !== 0) return

    if (this.multi) {
      // click-click arrow: each click fixes a point, a click on the last point finishes
      const el = this.scene.get(this.multi.id) as LinearElement
      const pts = el.points
      const last = pts[pts.length - 2]
      const [lx, ly] = toLocal(el, x, y)
      if (pts.length > 2 && Math.hypot(lx - last[0], ly - last[1]) * this.viewport.zoom < 8) {
        this.finishMulti()
        return
      }
      this.scene.set(normalizePoints({ ...el, points: [...pts, [lx, ly]], endBinding: null, version: el.version + 1 }))
      this.invalidate()
      return
    }

    const tool = this.tool
    if (tool === 'selection') return this.selectionDown(e, sx, sy, x, y)
    if (tool === 'eraser') {
      this.drag = { kind: 'erase', last: [x, y] }
      this.eraseAt(x, y)
      return
    }
    if (tool === 'text') {
      const hit = this.hitElement(x, y)
      if (hit?.type === 'text') return this.editText(hit.id, false)
      return this.writeAt(x, y, e)
    }
    if (tool === 'notebook') return void this.placeNotebook([x, y])
    this.selection.clear()
    if (SHAPE_TOOLS.has(tool)) {
      const el = { ...this.base(tool as Element['type'], x, y), type: tool } as Element
      this.scene.add(el)
      this.drag = { kind: 'create', id: el.id, start: [x, y] }
    } else if (tool === 'arrow' || tool === 'line') {
      const el: LinearElement = {
        ...this.base(tool, x, y), type: tool, points: [[0, 0], [0, 0]],
        startArrowhead: tool === 'arrow' ? this.style.startArrowhead : null,
        endArrowhead: tool === 'arrow' ? this.style.endArrowhead : null,
      }
      this.scene.add(el)
      // a new arrow's start binds where it was pressed, 'inside' only with Option (Excalidraw arrowStartIsInside)
      const start = this.bindingFor(el, 'start', [x, y], { altKey: false, metaKey: e.metaKey }, true)
      this.drag = { kind: 'linear', id: el.id, start: [x, y], startBinding: start && e.altKey ? { ...start, mode: 'inside' } : start }
    } else if (tool === 'freedraw') {
      const el: FreedrawElement = {
        ...this.base('freedraw', x, y), type: 'freedraw', points: [[0, 0]], pressures: [e.pointerType === 'pen' ? e.pressure : 0.5],
        backgroundColor: 'transparent',
      }
      this.scene.add(el)
      this.drag = { kind: 'freedraw', id: el.id }
    }
    this.invalidate()
  }

  private selectionDown(e: PointerEvent, sx: number, sy: number, x: number, y: number) {
    if (this.pointEdit) {
      const el = this.scene.get(this.pointEdit.id)
      if (el && hasPoints(el)) {
        const idx = el.points.findIndex(([px, py]) => {
          const [cx, cy] = center(el)
          const [wx, wy] = rotate(el.x + px, el.y + py, cx, cy, el.angle)
          const [hx, hy] = this.worldToScreen(wx, wy)
          return Math.hypot(hx - sx, hy - sy) < 10
        })
        if (idx >= 0) {
          this.pointEdit.active = idx
          this.drag = { kind: 'point', id: el.id, index: idx, original: el }
          this.invalidate(false)
          return
        }
      }
      if (!el || !hitTest(el, x, y, HIT_TOLERANCE / this.viewport.zoom)) this.pointEdit = null
    }
    const lh = this.hitLinearHandle(sx, sy)
    if (lh) {
      this.drag = { kind: 'point', id: lh.el.id, index: lh.index, original: lh.el, insert: lh.insert }
      this.invalidate(false)
      return
    }
    const handle = this.pointEdit ? null : this.hitHandle(sx, sy, e.pointerType)
    if (handle) {
      const sel = this.selected()
      const originals = new Map(sel.map((el) => [el.id, el]))
      if (handle !== 'rotate') sel.forEach((el) => this.originalHeights.delete(el.id))
      if (handle === 'rotate') {
        const box = this.selectionBox(sel)!
        const c: Point = [box.x + box.w / 2, box.y + box.h / 2]
        this.drag = { kind: 'rotate', center: c, startAngle: Math.atan2(y - c[1], x - c[0]), originals }
      } else {
        const box = this.selectionBox(sel)!
        // keep the offset between the pointer and the edge it holds, so the edge does not jump
        const [lx, ly] = rotate(x, y, box.x + box.w / 2, box.y + box.h / 2, -box.angle)
        const ex = handle.includes('e') ? box.x + box.w : handle.includes('w') ? box.x : lx
        const ey = handle.includes('s') ? box.y + box.h : handle.startsWith('n') ? box.y : ly
        const labelFonts = new Map(sel.flatMap((el) => { const t = this.labelOf(el.id); return t ? [[t.id, t.fontSize] as const] : [] }))
        this.drag = { kind: 'resize', handle, box, originals, grab: [lx - ex, ly - ey], labelFonts }
      }
      this.invalidate(false)
      return
    }
    const hit = this.hitElement(x, y)
    // a press on a web page's body uses the page, and one on its header's buttons presses them; Shift or Option keep it a board press
    if (hit?.type === 'web' && !e.shiftKey && !e.altKey && this.onWebPress?.(hit.id, e.clientX, e.clientY)) {
      this.overlayCanvas.releasePointerCapture(e.pointerId)
      return
    }
    const inBox = this.selection.size > 1 && this.insideSelectionBox(x, y)
    if (hit || inBox) {
      if (hit && !this.selection.has(hit.id)) {
        const ids = this.withGroups([hit.id])
        if (e.shiftKey) ids.forEach((id) => this.selection.add(id))
        else this.selection = new Set(ids)
      } else if (hit && e.shiftKey && !inBox) {
        for (const id of this.withGroups([hit.id])) this.selection.delete(id)
        this.invalidate(false)
        this.emit()
        return
      }
      // a click that hits only a selected box, not the drawn shape, deselects on release unless it drags
      const boxOnly = !e.altKey && (hit ? !this.hitShape(hit, x, y, HIT_TOLERANCE / this.viewport.zoom) : inBox)
      if (e.altKey) this.duplicateSelection(0, false)
      const originals = new Map(this.selected().map((el) => [el.id, el]))
      this.drag = { kind: 'move', start: [x, y], originals, moved: false, boxOnly }
      this.invalidate(false)
      this.emit()
      return
    }
    if (!e.shiftKey) this.selection.clear()
    this.drag = { kind: 'marquee', start: [x, y], base: new Set(this.selection) }
    this.invalidate(false)
    this.emit()
  }

  private onPointerMove(e: PointerEvent) {
    const [sx, sy] = this.eventPoint(e)
    const [x, y] = this.screenToWorld(sx, sy)
    this.cursorWorld = [x, y]
    const d = this.drag
    if (!d) {
      if (this.multi) {
        const el = this.scene.get(this.multi.id) as LinearElement
        const pts = el.points.slice()
        let [lx, ly] = toLocal(el, x, y)
        if (e.shiftKey) {
          const prev = pts[pts.length - 2]
          const [dx, dy] = snapAngle(lx - prev[0], ly - prev[1])
          lx = prev[0] + dx; ly = prev[1] + dy
        }
        pts[pts.length - 1] = [lx, ly]
        const moved = normalizePoints({ ...el, points: pts, version: el.version + 1 })
        const end = this.bindingFor(moved, 'end', globalPoints(moved).at(-1)!, e, true)
        this.setBindHover(end?.elementId ?? null)
        this.scene.set(placeBoundEnds({ ...moved, endBinding: end }, (id) => this.scene.get(id)))
        this.invalidate()
      } else if (this.tool === 'selection') this.hoverCursor(sx, sy, x, y, e.pointerType)
      else if (this.tool === 'arrow') this.setBindHover(e.metaKey ? null : bindingTarget(this.scene.elements, x, y, this.viewport.zoom)?.id ?? null)
      return
    }
    switch (d.kind) {
      case 'pan':
        this.viewport = { ...this.viewport, scrollX: d.scrollX + (sx - d.sx) / this.viewport.zoom, scrollY: d.scrollY + (sy - d.sy) / this.viewport.zoom }
        this.invalidate()
        this.emit()
        return
      case 'move': {
        let dx = x - d.start[0], dy = y - d.start[1]
        if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0)
        const moving = new Set(d.originals.keys())
        const labels = this.labelled(moving)
        for (const [, o] of d.originals) {
          const n = { ...o, x: o.x + dx, y: o.y + dy, version: o.version + 1 }
          // an arrow moved without the shape it is bound to lets go of it (Excalidraw dragElements)
          if (n.type === 'arrow') {
            if (n.startBinding && !moving.has(n.startBinding.elementId)) n.startBinding = null
            if (n.endBinding && !moving.has(n.endBinding.elementId)) n.endBinding = null
          }
          this.scene.set(n)
        }
        this.syncBound(moving, moving, labels)
        d.moved = true
        this.invalidate()
        return
      }
      case 'resize':
        this.resizeTo(d, x, y, e.shiftKey, e.altKey)
        this.syncBound(d.originals.keys(), new Set(d.originals.keys()))
        this.invalidate()
        return
      case 'rotate': {
        let delta = Math.atan2(y - d.center[1], x - d.center[0]) - d.startAngle
        for (const [, o] of d.originals) {
          let angle = o.angle + delta
          if (e.shiftKey) angle = Math.round(angle / (Math.PI / 12)) * (Math.PI / 12)
          if (d.originals.size === 1) delta = angle - o.angle
          const [ocx, ocy] = center(o)
          const [ncx, ncy] = rotate(ocx, ocy, d.center[0], d.center[1], delta)
          this.scene.set({ ...o, angle: normAngle(o.angle + delta), x: ncx - o.width / 2, y: ncy - o.height / 2, version: o.version + 1 })
        }
        this.syncBound(d.originals.keys(), new Set(d.originals.keys()))
        this.invalidate()
        return
      }
      case 'marquee': {
        const m = this.marqueeBounds(d.start)
        const ids = new Set(d.base)
        for (const el of this.scene.elements) if (!el.locked && !isBoundText(el) && boundsContain(m, cachedBounds(el))) ids.add(el.id)
        this.selection = new Set(this.withGroups([...ids]))
        this.invalidate(false)
        this.emit()
        return
      }
      case 'create': {
        const el = this.scene.get(d.id)!
        let w = x - d.start[0], h = y - d.start[1]
        if (e.shiftKey) {
          const m = Math.max(Math.abs(w), Math.abs(h))
          w = Math.sign(w || 1) * m
          h = Math.sign(h || 1) * m
        }
        let x0 = d.start[0], y0 = d.start[1]
        if (e.altKey) { x0 -= w; y0 -= h; w *= 2; h *= 2 }
        this.scene.set({ ...el, x: Math.min(x0, x0 + w), y: Math.min(y0, y0 + h), width: Math.abs(w), height: Math.abs(h), version: el.version + 1 })
        this.invalidate()
        return
      }
      case 'linear': {
        const el = this.scene.get(d.id) as LinearElement
        let dx = x - d.start[0], dy = y - d.start[1]
        if (e.shiftKey) [dx, dy] = snapAngle(dx, dy)
        const drawn = normalizePoints({ ...el, x: d.start[0], y: d.start[1], width: 0, height: 0, points: [[0, 0], [dx, dy]], version: el.version + 1 })
        let end = this.bindingFor(drawn, 'end', [d.start[0] + dx, d.start[1] + dy], e, true)
        let start = d.startBinding
        // both ends on the same shape: both sit where they were pressed (Excalidraw: inside -> inside)
        if (start && end && end.elementId === start.elementId) { start = { ...start, mode: 'inside' }; end = { ...end, mode: 'inside' } }
        this.setBindHover(end?.elementId ?? null)
        this.scene.set(Math.hypot(dx, dy) > 0 ? placeBoundEnds({ ...drawn, startBinding: start, endBinding: end }, (id) => this.scene.get(id)) : { ...drawn, startBinding: start, endBinding: end })
        this.invalidate()
        return
      }
      case 'freedraw': {
        const el = this.scene.get(d.id) as FreedrawElement
        const evs = e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]
        const pts = el.points.slice(), pr = el.pressures.slice()
        for (const ev of evs) {
          const [wx, wy] = this.screenToWorld(...this.eventPoint(ev))
          pts.push([wx - el.x, wy - el.y])
          pr.push(ev.pointerType === 'pen' ? ev.pressure : 0.5)
        }
        // freedraw keeps its origin while drawing; bounds are fixed on pointerup
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
        this.scene.set({ ...el, points: pts, pressures: pr, width: Math.max(...xs), height: Math.max(...ys), version: el.version + 1 })
        this.invalidate()
        return
      }
      case 'erase':
        this.eraseAlong(d.last, [x, y])
        d.last = [x, y]
        return
      case 'point': {
        const o = d.original as LinearElement
        const [lx, ly] = toLocal(o, x, y)
        const pts = o.points.slice()
        if (d.insert) pts.splice(d.index, 0, [lx, ly])
        else pts[d.index] = [lx, ly]
        let next = normalizePoints({ ...o, points: pts, version: o.version + 1 })
        const which = d.insert ? null : d.index === 0 ? 'start' : d.index === pts.length - 1 ? 'end' : null
        if (which && next.type === 'arrow') {
          const b = this.bindingFor(next, which, [x, y], e, false)
          next = which === 'start' ? { ...next, startBinding: b } : { ...next, endBinding: b }
          this.setBindHover(b?.elementId ?? null)
        }
        this.scene.set(placeBoundEnds(next, (id) => this.scene.get(id)))
        this.invalidate()
        return
      }
    }
  }

  private onPointerUp(e: PointerEvent) {
    const d = this.drag
    this.drag = null
    try { this.overlayCanvas.releasePointerCapture(e.pointerId) } catch { /* not captured */ }
    if (!d) return
    if (!this.multi) this.setBindHover(null)
    switch (d.kind) {
      case 'pan':
        this.updateCursor()
        return
      case 'marquee':
        this.invalidate(false)
        this.commit()
        return
      case 'move':
        if (!d.moved && d.boxOnly) {
          this.selection.clear()
          this.emit()
        }
        this.invalidate(false)
        this.commit()
        return
      case 'resize':
      case 'rotate':
      case 'point':
        this.invalidate(false)
        this.commit()
        return
      case 'erase':
        if (this.erasing.size) {
          this.scene.remove(this.erasing)
          this.erasing.forEach((id) => this.selection.delete(id))
          this.erasing.clear()
          this.invalidate()
          this.commit()
        }
        return
      case 'create': {
        const el = this.scene.get(d.id)!
        if (el.width * this.viewport.zoom < 3 && el.height * this.viewport.zoom < 3) {
          this.scene.remove([d.id])
          this.invalidate()
          return
        }
        this.finishCreate(d.id)
        return
      }
      case 'linear': {
        const el = this.scene.get(d.id) as LinearElement
        const [a, b] = el.points
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) * this.viewport.zoom < 4) {
          // a click without a drag starts click-click mode
          this.multi = { id: d.id }
          this.invalidate()
          return
        }
        this.finishCreate(d.id)
        return
      }
      case 'freedraw': {
        const el = this.scene.get(d.id) as FreedrawElement
        if (el.points.length === 1) el.points.push([0.01, 0.01])
        this.scene.set(normalizePoints({ ...el, version: el.version + 1 }))
        this.commit()
        this.invalidate()
        return
      }
    }
  }

  private finishCreate(id: string) {
    this.selection = isLinear(this.scene.get(id)!) ? new Set() : new Set([id])
    if (!this.locked) this.tool = 'selection'
    this.updateCursor()
    this.invalidate()
    this.commit()
  }

  private finishMulti() {
    if (!this.multi) return
    const el = this.scene.get(this.multi.id) as LinearElement | undefined
    this.multi = null
    if (!el) return
    const pts = el.points.slice(0, -1)
    if (pts.length < 2) {
      this.scene.remove([el.id])
      this.invalidate()
      this.emit()
      return
    }
    const done = normalizePoints({ ...el, points: pts, version: el.version + 1 })
    const end = this.bindingFor(done, 'end', globalPoints(done).at(-1)!, { altKey: false, metaKey: false }, true)
    this.setBindHover(null)
    this.scene.set(placeBoundEnds({ ...done, endBinding: end }, (id) => this.scene.get(id)))
    this.finishCreate(el.id)
  }

  private onDoubleClick(e: MouseEvent) {
    if (this.viewOnly) return
    if (this.tool !== 'selection' || this.multi) return
    const [x, y] = this.screenToWorld(...this.eventPoint(e))
    const hit = this.hitElement(x, y)
    if (hit?.type === 'text') return this.editText(hit.id, false)
    if (hit?.type === 'graph' || hit?.type === 'notebook') {
      this.selection = new Set([hit.id])
      return this.focusEmbed(hit.id)
    }
    if (hit?.type === 'matrix' || hit?.type === 'notebook-output') return
    if (hit?.type === 'file') {
      this.selection = new Set([hit.id])
      this.invalidate(false)
      this.emit()
      return this.openFile?.(hit)
    }
    if (hit && hasPoints(hit) && hit.type !== 'freedraw') {
      this.selection = new Set([hit.id])
      this.pointEdit = { id: hit.id, active: null }
      this.invalidate(false)
      this.emit()
      return
    }
    this.writeAt(x, y, e)
  }

  /**
   * Write text where a double-click or the text tool lands, Excalidraw's rules (App.handleCanvasDoubleClick,
   * startTextEditing). The shape is the selected one, else the one at the point. A shape that has a text opens it.
   * A press on a filled shape or on its outline counts as at its centre. Within 30 units of the centre the text is
   * bound into the shape; anywhere else, or with ⌥, it is a free text at the point. ⌘ never binds.
   */
  private writeAt(x: number, y: number, e: { altKey: boolean; metaKey: boolean }) {
    const sel = this.selected()
    const container = e.metaKey ? null
      : this.tool === 'selection' && sel.length === 1 ? (isTextContainer(sel[0]) && !sel[0].locked ? sel[0] : null)
      : this.containerAt(x, y)
    if (container) {
      const label = this.labelOf(container.id)
      if (label) return this.editText(label.id, false)
      const c = center(container)
      const p = container.backgroundColor !== 'transparent' || hitTest(container, x, y, HIT_TOLERANCE / this.viewport.zoom) ? c : [x, y]
      if (!e.altKey && Math.hypot(p[0] - c[0], p[1] - c[1]) < CENTER_SNAP) return this.createBoundText(container)
    }
    this.createText(x, y)
  }

  /**
   * Move elements by (dx, dy) world units, with their labels, and keep the arrows bound to them attached (a pinned note
   * stepping out of an agent's new shapes). One step of a glide: the caller commits once it lands.
   */
  moveElements(ids: readonly string[], dx: number, dy: number) {
    const moving = new Set(ids.filter((id) => this.scene.get(id)))
    const labels = this.labelled(moving)
    for (const id of moving) { const o = this.scene.get(id)!; this.scene.set({ ...o, x: o.x + dx, y: o.y + dy, version: o.version + 1 }) }
    this.syncBound(moving, moving, labels)
    this.invalidate()
  }

  /** A wheel or pinch over UI that floats on the canvas (an answer card) pans or zooms the board, as over the canvas. */
  wheel(e: WheelEvent) { this.onWheel(e) }

  /**
   * A press over UI that floats on the canvas (an answer card): a middle press, or a press while Space is held, pans the
   * board as it does on the canvas. The canvas captures the pointer, so the drag goes on there. True when it took the press.
   */
  panFrom(e: PointerEvent): boolean {
    if (e.button !== 1 && !(e.button === 0 && this.spaceDown)) return false
    cancelAnimationFrame(this.flyRaf)
    e.preventDefault()
    if (this.textEditor) this.commitText()
    const [sx, sy] = this.eventPoint(e)
    this.overlayCanvas.setPointerCapture(e.pointerId)
    this.drag = { kind: 'pan', sx, sy, scrollX: this.viewport.scrollX, scrollY: this.viewport.scrollY }
    this.updateCursor()
    return true
  }

  private onWheel(e: WheelEvent) {
    cancelAnimationFrame(this.flyRaf)
    e.preventDefault()
    const [sx, sy] = this.eventPoint(e)
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.01))
      this.zoomAt(this.viewport.zoom * factor, sx, sy)
      return
    }
    let dx = e.deltaX, dy = e.deltaY
    if (e.shiftKey && !dx) { dx = dy; dy = 0 }
    this.viewport = { ...this.viewport, scrollX: this.viewport.scrollX - dx / this.viewport.zoom, scrollY: this.viewport.scrollY - dy / this.viewport.zoom }
    this.invalidate()
    this.emit()
  }

  zoomAt(zoom: number, sx = this.cssW / 2, sy = this.cssH / 2) {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
    const [wx, wy] = this.screenToWorld(sx, sy)
    this.viewport = { zoom: z, scrollX: sx / z - wx, scrollY: sy / z - wy }
    this.invalidate()
    this.emit()
  }

  zoomStep(dir: 1 | -1) {
    const steps = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 30]
    const z = this.viewport.zoom
    const next = dir > 0 ? steps.find((s) => s > z + 1e-6) ?? MAX_ZOOM : [...steps].reverse().find((s) => s < z - 1e-6) ?? MIN_ZOOM
    this.zoomAt(next)
  }

  zoomToFit(onlySelection = false) {
    const els = onlySelection && this.selection.size ? this.selected() : this.scene.elements
    const b = unionBounds(els)
    if (!b) {
      this.viewport = { scrollX: this.cssW / 2, scrollY: this.cssH / 2, zoom: 1 }
    } else {
      const pad = 60
      const w = Math.max(b.maxX - b.minX, 1), h = Math.max(b.maxY - b.minY, 1)
      const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((this.cssW - pad * 2) / w, (this.cssH - pad * 2) / h, onlySelection ? MAX_ZOOM : 1)))
      this.viewport = { zoom: z, scrollX: this.cssW / 2 / z - (b.minX + w / 2), scrollY: this.cssH / 2 / z - (b.minY + h / 2) }
    }
    this.invalidate()
    this.emit()
  }

  resetZoom() {
    this.zoomAt(1)
  }

  /** Pan, keeping the zoom, so world point (x, y) is at the centre of the canvas. */
  centerOn(x: number, y: number) {
    const z = this.viewport.zoom
    this.viewport = { zoom: z, scrollX: this.cssW / 2 / z - x, scrollY: this.cssH / 2 / z - y }
    this.invalidate()
    this.emit()
  }

  scrollBy(dx: number, dy: number) {
    this.viewport = { ...this.viewport, scrollX: this.viewport.scrollX + dx, scrollY: this.viewport.scrollY + dy }
    this.invalidate()
  }

  private marqueeBounds(start: Point) {
    const [x, y] = this.cursorWorld
    return { minX: Math.min(start[0], x), minY: Math.min(start[1], y), maxX: Math.max(start[0], x), maxY: Math.max(start[1], y) }
  }

  // ---------- resize ----------

  private resizeTo(d: Extract<Drag, { kind: 'resize' }>, x: number, y: number, keepAspect: boolean, fromCenter: boolean) {
    const { box, handle } = d
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2
    const [px, py] = rotate(x, y, cx, cy, -box.angle).map((v, i) => v - (i ? box.y : box.x) - d.grab[i]) as Point
    const w = box.w || 1, h = box.h || 1
    let x0 = 0, y0 = 0, x1 = w, y1 = h
    if (handle.includes('e')) x1 = px
    if (handle.includes('w')) x0 = px
    if (handle.includes('s')) y1 = py
    if (handle.startsWith('n')) y0 = py
    if (fromCenter) {
      if (handle.includes('e')) x0 = w - x1
      if (handle.includes('w')) x1 = w - x0
      if (handle.includes('s')) y0 = h - y1
      if (handle.startsWith('n')) y1 = h - y0
    }
    const shapes = [...d.originals.values()].filter((e): boolean => !isBoundText(e))
    // Excalidraw resizeMultipleElements: a selection with a rotated element, a text or a group scales evenly
    // an image keeps its aspect ratio unless Shift frees it (Excalidraw); for other shapes Shift keeps it
    // a notebook card alone scales as an answer card: a corner scales the card and its text, a side or Shift+corner reflows
    const notebook = shapes.length === 1 && shapes[0].type === 'notebook' ? shapes[0] : null
    const k = notebook?.scale ?? 1
    // and never flips or gets smaller than its header and a cell: at its scale, or for a corner (which scales it) at the smallest scale
    const floor = handle.length === 2 && !keepAspect ? NOTEBOOK_MIN_SCALE : k
    if (notebook && !fromCenter) {
      if (handle.includes('e')) x1 = Math.max(x1, NOTEBOOK_MIN_W * floor)
      if (handle.includes('w')) x0 = Math.min(x0, w - NOTEBOOK_MIN_W * floor)
      if (handle.includes('s')) y1 = Math.max(y1, NOTEBOOK_MIN_H * floor)
      if (handle.startsWith('n')) y0 = Math.min(y0, h - NOTEBOOK_MIN_H * floor)
    }
    const uniform = notebook ? handle.length === 2 && !keepAspect
      : (shapes.some(isImage) ? !keepAspect : keepAspect) || shapes.every((e) => e.type === 'text') || (shapes.length > 1 && shapes.some((e) => e.angle !== 0 || e.type === 'text' || e.groupIds.length > 0))
    if (uniform) {
      const sx = (x1 - x0) / w, sy = (y1 - y0) / h
      const side = handle.length === 1
      let s = side ? (handle === 'e' || handle === 'w' ? Math.abs(sx) : Math.abs(sy)) : Math.max(Math.abs(sx), Math.abs(sy))
      if (!isFinite(s)) s = 1
      if (notebook) s = Math.max(s, NOTEBOOK_MIN_SCALE / k)
      const nw = s * w * Math.sign(sx || 1), nh = s * h * Math.sign(sy || 1)
      if (fromCenter) { x0 = (w - nw) / 2; x1 = (w + nw) / 2 }
      else if (handle.includes('w')) x0 = x1 - nw
      else if (handle.includes('e')) x1 = x0 + nw
      else { x0 = (w - Math.abs(nw)) / 2; x1 = x0 + Math.abs(nw) }
      if (fromCenter) { y0 = (h - nh) / 2; y1 = (h + nh) / 2 }
      else if (handle.startsWith('n')) y0 = y1 - nh
      else if (handle.includes('s')) y1 = y0 + nh
      else { y0 = (h - Math.abs(nh)) / 2; y1 = y0 + Math.abs(nh) }
    }
    const sx = (x1 - x0) / w, sy = (y1 - y0) / h
    // a bound text keeps its font size and rewraps, or scales with its shape when the resize is even (Excalidraw)
    const fontScale = uniform ? (handle === 'n' || handle === 's' ? Math.abs(sy) : Math.abs(sx)) : 1
    for (const [id, size] of d.labelFonts) this.scene.update(id, { fontSize: Math.max(1, size * fontScale) })
    if (shapes.length === 1) {
      const o = shapes[0]
      const scaled = scaleElement(o, x0, y0, sx, sy, cx, cy, box)
      const placed = notebook && uniform ? { ...scaled, scale: Math.min(NOTEBOOK_MAX_SCALE, k * Math.abs(sx)) } as Element : scaled
      this.scene.set(placed)
      this.layoutLabel(o.id)
      // a shape grown to hold its text grows away from the side that stays put
      const grown = this.scene.get(o.id)!
      if (grown === placed) return
      let fx = fromCenter ? 0.5 : handle.includes('w') ? 1 : handle.includes('e') ? 0 : 0.5
      let fy = fromCenter ? 0.5 : handle.startsWith('n') ? 1 : handle.includes('s') ? 0 : 0.5
      if (sx < 0) fx = 1 - fx
      if (sy < 0) fy = 1 - fy
      const anchor = (e: Element) => rotate(e.x + fx * e.width, e.y + fy * e.height, ...center(e), e.angle)
      const [bx, by] = anchor(placed), [gx, gy] = anchor(grown)
      this.scene.set({ ...grown, x: grown.x + bx - gx, y: grown.y + by - gy })
      this.layoutLabel(o.id)
      return
    }
    // multi: map every element through the box transform (box is axis aligned)
    const ax = box.x + x0, ay = box.y + y0
    for (const o of shapes) {
      const [ocx, ocy] = center(o)
      const ncx = ax + (ocx - box.x) * sx, ncy = ay + (ocy - box.y) * sy
      if (hasPoints(o)) {
        const pts = o.points.map(([qx, qy]) => [(qx - o.width / 2) * sx, (qy - o.height / 2) * sy] as Point)
        const el = normalizePoints({ ...o, points: pts, x: ncx, y: ncy, width: 0, height: 0 } as typeof o)
        this.scene.set({ ...el, version: o.version + 1 })
      } else if (o.type === 'text') {
        const s = Math.min(Math.abs(sx), Math.abs(sy))
        const nw = o.width * s, nh = o.height * s
        this.scene.set({ ...o, fontSize: Math.max(1, o.fontSize * s), width: nw, height: nh, x: ncx - nw / 2, y: ncy - nh / 2, version: o.version + 1 })
      } else {
        const nw = o.width * Math.abs(sx), nh = o.height * Math.abs(sy)
        this.scene.set({ ...o, width: nw, height: nh, x: ncx - nw / 2, y: ncy - nh / 2, version: o.version + 1, ...flipped(o, sx, sy) } as Element)
      }
    }
  }

  // ---------- eraser ----------

  private eraseAt(x: number, y: number) {
    const tol = 8 / this.viewport.zoom
    for (const el of this.scene.elements) {
      if (el.locked || this.erasing.has(el.id)) continue
      // a shape's text erases with its shape
      const target = isBoundText(el) ? (labelHit(el, x, y) ? this.scene.get(el.containerId!) : undefined) : hitTest(el, x, y, tol) ? el : undefined
      if (target && !target.locked) this.withLabels(this.withGroups([target.id])).forEach((id) => this.erasing.add(id))
    }
    this.invalidate()
  }

  private eraseAlong(a: Point, b: Point) {
    const steps = Math.max(1, Math.ceil((Math.hypot(b[0] - a[0], b[1] - a[1]) * this.viewport.zoom) / 4))
    for (let i = 1; i <= steps; i++) this.eraseAt(a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps)
  }

  // ---------- text ----------

  private createText(x: number, y: number, centred = false) {
    const s = this.style
    const m = measureText('', s.fontSize, s.fontFamily)
    const el: TextElement = {
      ...this.base('text', x, y), type: 'text', text: '', fontSize: s.fontSize, fontFamily: s.fontFamily,
      textAlign: centred ? 'center' : s.textAlign, lineHeight: 1.25, width: m.width, height: m.height,
      backgroundColor: 'transparent',
    }
    el.y = y - el.height / 2
    if (centred) el.x = x
    this.scene.add(el)
    this.editText(el.id, true, centred ? x : undefined)
  }

  /**
   * A new text bound into the shape, written from its centre (startTextEditing with a container): the shape first grows
   * to hold one line, the text is centred both ways, and it takes the shape's angle.
   */
  private createBoundText(container: Element) {
    const s = this.style
    const text: TextElement = {
      ...this.base('text', container.x, container.y), type: 'text', text: '', fontSize: s.fontSize, fontFamily: s.fontFamily,
      textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25, containerId: container.id, angle: container.angle,
      backgroundColor: 'transparent',
    }
    const min = minContainerSize(text)
    if (container.width < min.width || container.height < min.height) {
      this.scene.set({ ...container, width: Math.max(container.width, min.width), height: Math.max(container.height, min.height), version: container.version + 1 })
    }
    this.scene.add(text)
    this.layoutLabel(container.id)
    this.editText(text.id, true)
  }

  editText(id: string, isNew: boolean, anchorX?: number) {
    const el = this.scene.get(id) as TextElement
    const container = el.containerId ? this.scene.get(el.containerId) : undefined
    if (container && !this.originalHeights.has(container.id)) this.originalHeights.set(container.id, container.height)
    this.selection = new Set([id])
    const ta = document.createElement('textarea')
    ta.className = container ? 'text-editor text-editor-bound' : 'text-editor'
    ta.value = el.text
    ta.spellcheck = true
    ta.dataset.anchor = anchorX === undefined ? '' : String(anchorX)
    this.container.append(ta)
    // a press on the style panel blurs the editor. Excalidraw keeps the editor open through it, so does friday:
    // the blur is ignored for the press, and focus returns to the editor after it
    const inPanel = (e: Event) => !!(e.target as HTMLElement | null)?.closest?.('.properties')
    const refocus = () => this.textEditor?.el === ta && ta.focus({ preventScroll: true })
    const onDown = (e: PointerEvent) => { if (inPanel(e)) this.panelPress = true }
    const onUp = (e: PointerEvent) => {
      if (!this.panelPress) return
      // a native picker keeps focus until it reports its change
      const picker = (e.target as HTMLElement).closest('input[type="color"], label, select')
      setTimeout(() => { this.panelPress = false; if (!picker) refocus() }, 0)
    }
    const onChange = (e: Event) => { if (inPanel(e)) { this.panelPress = false; refocus() } }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    window.addEventListener('change', onChange, true)
    const off = () => {
      this.panelPress = false
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
      window.removeEventListener('change', onChange, true)
    }
    this.textEditor = { id, el: ta, isNew, off }
    const onInput = () => {
      const cur = this.scene.get(id) as TextElement
      if (cur.containerId) {
        // the shape grows with the text and shrinks back to where it started, and arrows bound to it follow
        this.scene.set({ ...cur, text: ta.value, version: cur.version + 1 })
        this.layoutLabel(cur.containerId, this.originalHeights.get(cur.containerId))
        this.syncBound([cur.containerId])
        this.syncTextEditor()
        this.invalidate()
        return
      }
      const m = measureText(ta.value, cur.fontSize, cur.fontFamily, cur.lineHeight)
      let nx = cur.x
      if (cur.textAlign === 'center') nx = cur.x + cur.width / 2 - m.width / 2
      else if (cur.textAlign === 'right') nx = cur.x + cur.width - m.width
      this.scene.set({ ...cur, text: ta.value, width: m.width, height: m.height, x: nx, version: cur.version + 1 })
      this.syncTextEditor()
    }
    ta.addEventListener('input', onInput)
    // a wheel or pinch over the editor pans or zooms the board, as it does over the canvas
    ta.addEventListener('wheel', (e) => this.onWheel(e), { passive: false })
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault()
        this.commitText(true)
      }
    })
    ta.addEventListener('blur', () => setTimeout(() => this.textEditor?.el === ta && !this.panelPress && this.commitText(), 0))
    this.syncTextEditor()
    onInput()
    ta.focus()
    ta.select()
    this.invalidate()
    this.emit()
  }

  private syncTextEditor() {
    const t = this.textEditor
    if (!t) return
    const el = this.scene.get(t.id) as TextElement
    if (!el) return
    const z = this.viewport.zoom
    const look = { font: fontString(el), lineHeight: String(el.lineHeight), textAlign: el.textAlign, color: el.strokeColor, opacity: String(el.opacity / 100) }
    if (el.containerId) {
      // a bound text's editor is the text's own box, the shape's inner width, turned about its centre like the shape:
      // the browser wraps it where the canvas does, and an empty one puts the caret in the middle of the shape
      const [cx, cy] = this.worldToScreen(el.x + el.width / 2, el.y + el.height / 2)
      Object.assign(t.el.style, {
        ...look,
        left: cx - el.width / 2 + 'px', top: cy - el.height / 2 + 'px', width: el.width + 'px', height: el.height + 'px',
        transformOrigin: '50% 50%', transform: `scale(${z}) rotate(${el.angle}rad)`,
      })
      return
    }
    const [sx, sy] = this.worldToScreen(el.x, el.y)
    Object.assign(t.el.style, {
      left: sx + 'px',
      top: sy + 'px',
      width: Math.max(el.width, 4) + el.fontSize + 'px',
      height: el.height + 'px',
      font: fontString(el),
      lineHeight: String(el.lineHeight),
      textAlign: el.textAlign,
      color: el.strokeColor,
      opacity: String(el.opacity / 100),
      transform: `scale(${z}) rotate(${el.angle}rad)`,
    })
  }

  /** Close the text editor. An empty text is deleted. viaKeyboard (Esc, ⌘↩) leaves a bound text's shape selected. */
  commitText(viaKeyboard = false) {
    const t = this.textEditor
    if (!t) return
    this.textEditor = null
    t.off()
    t.el.remove()
    const el = this.scene.get(t.id) as TextElement | undefined
    const containerId = el?.containerId && this.scene.get(el.containerId) ? el.containerId : null
    if (el && !el.text.trim()) {
      this.scene.remove([el.id])
      this.selection.delete(el.id)
    } else if (el) this.syncBound([el.id])
    if (containerId) {
      this.syncBound([containerId])
      this.selection = new Set(viaKeyboard ? [containerId] : [])
    }
    if (!this.locked) this.tool = 'selection'
    this.updateCursor()
    this.invalidate()
    this.commit()
    this.overlayCanvas.focus?.()
  }

  // ---------- keyboard ----------

  private onKeyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement
    // a focused page whose keys are here (its header was pressed) still zooms itself, not the board
    if (this.focused && this.scene.get(this.focused)?.type === 'web' && (e.metaKey || e.ctrlKey) && !e.altKey) {
      const step = e.key === '=' || e.key === '+' ? 1 : e.key === '-' || e.key === '_' ? -1 : e.key === '0' ? 0 : null
      if (step !== null) { e.preventDefault(); return this.onWebZoom?.(this.focused, step) }
    }
    // a focused graph keeps its keys (its sliders, its own zoom); Esc gives the board back
    if (this.focused && (e.key === 'Escape' || target?.closest?.('.board-embeds'))) {
      if (e.key === 'Escape') { e.preventDefault(); this.focusEmbed(null) }
      return
    }
    if (eventKeepsKeys(e)) return
    const mod = e.metaKey || e.ctrlKey
    const k = e.key.toLowerCase()
    // a view-only board keeps only its zoom keys and the space-bar pan
    if (this.viewOnly && e.key !== ' ' && !(mod && ['=', '+', '-', '_', '0'].includes(e.key))) return
    if (e.key === ' ') {
      if (!this.spaceDown) { this.spaceDown = true; this.updateCursor() }
      e.preventDefault()
      return
    }
    if (mod) {
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); return this.undo() }
      if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); return this.redo() }
      if (k === 'a') { e.preventDefault(); return this.selectAll() }
      if (k === 'd') { e.preventDefault(); return this.duplicateSelection(10, true) }
      if (k === 'g' && !e.shiftKey) { e.preventDefault(); return this.group() }
      if (k === 'g' && e.shiftKey) { e.preventDefault(); return this.ungroup() }
      if (e.code === 'BracketRight') { e.preventDefault(); return this.reorder(e.shiftKey ? 'front' : 'forward') }
      if (e.code === 'BracketLeft') { e.preventDefault(); return this.reorder(e.shiftKey ? 'back' : 'backward') }
      if (e.key === '=' || e.key === '+') { e.preventDefault(); return this.zoomStep(1) }
      if (e.key === '-' || e.key === '_') { e.preventDefault(); return this.zoomStep(-1) }
      if (e.key === '0') { e.preventDefault(); return this.resetZoom() }
      if (e.altKey && e.code === 'KeyC') { e.preventDefault(); return this.copyStyles() }
      if (e.altKey && e.code === 'KeyV') { e.preventDefault(); return this.pasteStyles() }
      if (e.shiftKey && k === 'l') { e.preventDefault(); return this.toggleLock() }
      return
    }
    if (e.altKey && e.shiftKey && e.code === 'KeyD') { e.preventDefault(); return this.setTheme(this.theme === 'dark' ? 'light' : 'dark') }
    if (e.shiftKey && e.code === 'Digit1') { e.preventDefault(); return this.zoomToFit() }
    if (e.shiftKey && e.code === 'Digit2') { e.preventDefault(); return this.zoomToFit(true) }
    if (e.shiftKey && k === 'h') { e.preventDefault(); return this.flip('h') }
    if (e.shiftKey && k === 'v') { e.preventDefault(); return this.flip('v') }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (this.multi) return this.finishMulti()
      if (this.pointEdit) { this.pointEdit = null; this.invalidate(false); return }
      if (this.tool !== 'selection') return this.setTool('selection')
      return this.setSelection([])
    }
    if (e.key === 'Enter') {
      if (this.multi) return this.finishMulti()
      const sel = this.selected()
      if (sel.length === 1 && sel[0].type === 'text') { e.preventDefault(); return this.editText(sel[0].id, false) }
      if (sel.length === 1 && (sel[0].type === 'graph' || sel[0].type === 'notebook' || sel[0].type === 'web')) { e.preventDefault(); return this.focusEmbed(sel[0].id) }
      if (sel.length === 1 && sel[0].type === 'file' && sel[0].rendered && this.onReadFile) { e.preventDefault(); return this.onReadFile(sel[0].id) }
      if (sel.length === 1 && isTextContainer(sel[0]) && !sel[0].locked) {
        e.preventDefault()
        const label = this.labelOf(sel[0].id)
        return label ? this.editText(label.id, false) : this.createBoundText(sel[0])
      }
      if (sel.length === 1 && isLinear(sel[0])) { this.pointEdit = { id: sel[0].id, active: null }; this.invalidate(false); return }
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return this.deleteSelection() }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      const sel = this.selected()
      if (sel.length !== 1 || sel[0].type !== 'file' || !sel[0].rendered) return
      e.preventDefault()
      return this.setFilePage(sel[0].id, cardPage(sel[0]) + (e.key === 'PageDown' ? 1 : -1))
    }
    if (e.key.startsWith('Arrow') && this.selection.size) {
      e.preventDefault()
      const step = e.shiftKey ? 5 : 1
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
      for (const el of this.selected()) if (!el.locked) this.scene.update(el.id, { x: el.x + dx, y: el.y + dy })
      this.syncBound(this.selection, this.selection)
      this.invalidate()
      this.commit()
      return
    }
    if (e.altKey || e.shiftKey) return
    const map: Record<string, Tool> = {
      h: 'hand', v: 'selection', '1': 'selection', r: 'rectangle', '2': 'rectangle', d: 'diamond', '3': 'diamond',
      o: 'ellipse', '4': 'ellipse', a: 'arrow', '5': 'arrow', l: 'line', '6': 'line', p: 'freedraw', x: 'freedraw', '7': 'freedraw',
      t: 'text', '8': 'text', e: 'eraser', '0': 'eraser', n: 'notebook',
    }
    if (k === 'q') return this.setLocked(!this.locked)
    if (k === '9') { e.preventDefault(); return void this.pickImages() }
    const tool = map[k]
    if (tool) { e.preventDefault(); this.setTool(tool) }
  }

  private onKeyUp(e: KeyboardEvent) {
    if (e.key === ' ') {
      this.spaceDown = false
      this.updateCursor()
    }
  }

  private updateCursor() {
    if (!this.overlayCanvas) return
    // the cursor set here is newer than any hover check still held back
    this.hoverNext = null
    let c = 'default'
    if (this.drag?.kind === 'pan') c = 'grabbing'
    else if (this.spaceDown || this.tool === 'hand') c = 'grab'
    else if (this.tool === 'text') c = 'text'
    else if (this.tool === 'eraser') c = 'cell'
    else if (this.tool !== 'selection') c = 'crosshair'
    this.overlayCanvas.style.cursor = c
  }

  /** updateHoverCursor at most once a frame: a move at once, and of the moves that follow it in the same frame the last. */
  private hoverCursor(...at: Parameters<Editor['updateHoverCursor']>) {
    if (this.hoverRaf) {
      this.hoverNext = at
      return
    }
    this.updateHoverCursor(...at)
    this.hoverRaf = requestAnimationFrame(() => {
      this.hoverRaf = 0
      const next = this.hoverNext
      this.hoverNext = null
      if (next) this.hoverCursor(...next)
    })
  }

  private updateHoverCursor(sx: number, sy: number, x: number, y: number, pointerType: string) {
    if (this.spaceDown) return
    const h = this.hitHandle(sx, sy, pointerType)
    let c = 'default'
    if (this.hitLinearHandle(sx, sy)) c = 'pointer'
    else if (h === 'rotate') c = 'grab'
    else if (h) {
      const box = this.selectionBox(this.selected())!
      c = resizeCursor(h, box.angle)
    } else if (this.hitElement(x, y) || (this.selection.size > 1 && this.insideSelectionBox(x, y))) c = 'move'
    this.overlayCanvas.style.cursor = c
  }

  // ---------- commands ----------

  setTool(tool: Tool) {
    if (tool === 'image') return void this.pickImages()
    if (this.textEditor) this.commitText()
    this.finishMulti()
    this.tool = tool
    this.pointEdit = null
    this.bindHover = null
    if (tool !== 'selection') this.selection.clear()
    this.updateCursor()
    this.invalidate(false)
    this.emit()
  }

  /** A shared board this account may only view ("Anyone can edit" is off): a drag pans, and nothing on it changes. */
  setViewOnly(v: boolean) {
    this.viewOnly = v
    if (v) { this.selection.clear(); this.focusEmbed(null) }
    this.invalidate(false)
    this.emit()
  }

  setLocked(v: boolean) {
    this.locked = v
    this.emit()
  }

  setTheme(theme: Theme) {
    this.theme = theme
    // in dark mode images are drawn on layers with no filter (canvas/layers.ts), so the board redraws too
    this.invalidate()
    this.emit()
  }

  selectAll() {
    this.setTool('selection')
    this.setSelection(this.scene.elements.filter((e) => !e.locked && !isBoundText(e)).map((e) => e.id))
  }

  deleteSelection() {
    if (!this.selection.size) return
    if (this.pointEdit && this.pointEdit.active !== null) {
      const el = this.scene.get(this.pointEdit.id) as LinearElement
      if (el.points.length > 2) {
        const pts = el.points.filter((_, i) => i !== this.pointEdit!.active)
        this.scene.set(normalizePoints({ ...el, points: pts, version: el.version + 1 }))
        this.pointEdit.active = null
        this.invalidate()
        this.commit()
        return
      }
    }
    const ids = this.withLabels(this.selected().filter((e) => !e.locked).map((e) => e.id))
    ids.forEach(dropShape)
    ids.forEach((id) => this.originalHeights.delete(id))
    this.scene.remove(ids)
    const gone = new Set(ids)
    for (const el of this.scene.elements) {
      if (!boundTo(el, gone)) continue
      const a = el as LinearElement
      this.scene.update<LinearElement>(a.id, {
        startBinding: a.startBinding && gone.has(a.startBinding.elementId) ? null : a.startBinding,
        endBinding: a.endBinding && gone.has(a.endBinding.elementId) ? null : a.endBinding,
      })
    }
    this.selection.clear()
    this.pointEdit = null
    this.invalidate()
    this.commit()
  }

  duplicateSelection(offset: number, commit: boolean) {
    const sel = this.withLabels([...this.selection]).map((id) => this.scene.get(id)!).filter(Boolean)
    if (!sel.length) return
    const groupMap = new Map<string, string>()
    const clones = remapBindings(sel.map((el) => ({
      ...structuredClone(el), id: newId(), seed: newSeed(), x: el.x + offset, y: el.y + offset, version: 1,
      groupIds: el.groupIds.map((g) => groupMap.get(g) ?? (groupMap.set(g, newId()), groupMap.get(g)!)),
    })), sel)
    this.scene.add(...clones)
    this.selection = new Set(clones.filter((c) => !isBoundText(c)).map((c) => c.id))
    this.invalidate()
    if (commit) this.commit()
  }

  reorder(to: 'front' | 'back' | 'forward' | 'backward') {
    if (!this.selection.size) return
    this.scene.reorder(this.selection, to)
    this.invalidate()
    this.commit()
  }

  group() {
    const sel = this.selected()
    if (sel.length < 2) return
    const g = newId()
    for (const el of sel) this.scene.update(el.id, { groupIds: [...el.groupIds, g] })
    this.commit()
  }

  ungroup() {
    const sel = this.selected()
    for (const el of sel) if (el.groupIds.length) this.scene.update(el.id, { groupIds: el.groupIds.slice(0, -1) })
    this.commit()
  }

  /** Lock the selection, or with nothing selected unlock every locked element (locked ones cannot be selected). */
  toggleLock() {
    const sel = this.selected()
    if (!sel.length) {
      const locked = this.scene.elements.filter((e) => e.locked)
      if (!locked.length) return
      for (const el of locked) this.scene.update(el.id, { locked: false })
      this.selection = new Set(locked.map((e) => e.id))
      this.invalidate()
      this.commit()
      return
    }
    const lock = !sel.every((e) => e.locked)
    for (const el of sel) this.scene.update(el.id, { locked: lock })
    if (lock) this.selection.clear()
    this.invalidate()
    this.commit()
  }

  flip(axis: 'h' | 'v') {
    const sel = this.selected()
    const b = unionBounds(sel)
    if (!b) return
    const mx = (b.minX + b.maxX) / 2, my = (b.minY + b.maxY) / 2
    for (const el of sel) {
      if (el.locked) continue
      const [cx, cy] = center(el)
      const ncx = axis === 'h' ? 2 * mx - cx : cx, ncy = axis === 'v' ? 2 * my - cy : cy
      const patch: Partial<Element> & Record<string, unknown> = { x: ncx - el.width / 2, y: ncy - el.height / 2, angle: normAngle(-el.angle) }
      if (hasPoints(el)) patch.points = el.points.map(([px, py]) => (axis === 'h' ? [el.width - px, py] : [px, el.height - py]) as Point)
      if (isImage(el)) patch.scale = axis === 'h' ? [-(el.scale?.[0] ?? 1), el.scale?.[1] ?? 1] : [el.scale?.[0] ?? 1, -(el.scale?.[1] ?? 1)]
      this.scene.update<Element>(el.id, patch as Partial<Element>)
    }
    this.syncBound(this.selection, this.selection)
    this.invalidate()
    this.commit()
  }

  copyStyles() {
    const el = this.selected()[0]
    if (el) this.copiedStyle = styleOf(el)
  }

  pasteStyles() {
    if (this.copiedStyle) this.applyStyle(this.copiedStyle)
  }

  /** Change style: updates the selection and the defaults for new elements. */
  applyStyle(patch: Partial<Style>) {
    this.style = { ...this.style, ...patch }
    const sel = this.selected()
    const relayout: string[] = []
    for (const el of sel) {
      const p: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(patch)) {
        if (k in el || (isBoundText(el) && k === 'verticalAlign')) p[k] = v
      }
      if (el.type === 'freedraw' || el.type === 'text') delete p.backgroundColor
      // a shape's text takes the text styles, its colour and opacity with the shape (Excalidraw includeBoundTextElement)
      const label = this.labelOf(el.id)
      if (label) {
        const lp: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(patch)) if (LABEL_KEYS.has(k)) lp[k] = v
        if (Object.keys(lp).length) { this.scene.update(label.id, lp); relayout.push(el.id) }
      }
      if (el.type === 'text' && el.containerId) {
        if (Object.keys(p).length) this.scene.update(el.id, p)
        relayout.push(el.containerId)
        continue
      }
      if (el.type === 'text' && ('fontSize' in p || 'fontFamily' in p)) {
        const t = { ...el, ...p } as TextElement
        const m = measureText(t.text, t.fontSize, t.fontFamily, t.lineHeight)
        p.width = m.width
        p.height = m.height
      }
      if (Object.keys(p).length) this.scene.update(el.id, p)
    }
    for (const id of relayout) this.layoutLabel(id, this.textEditor ? this.originalHeights.get(id) : undefined)
    this.syncBound([...this.selection, ...relayout])
    this.syncTextEditor()
    this.invalidate()
    // while the editor is open the style joins the edit, which commits as one undo step when it closes
    if (sel.length && !this.textEditor) this.commit()
    else this.emit()
  }

  /** For each style key: the selection's shared value, null when it differs, the default when no element has the key. */
  private effectiveStyle(sel: Element[]): MixedStyle {
    if (!sel.length) return this.style
    const out = { ...this.style } as Record<string, unknown>
    for (const k of Object.keys(this.style)) {
      const values = new Set<unknown>()
      for (const el of sel) {
        if (k === 'backgroundColor' && (el.type === 'text' || el.type === 'freedraw')) continue
        if (k in el) values.add((el as unknown as Record<string, unknown>)[k])
        const label = TEXT_KEYS.has(k) ? this.labelOf(el.id) : undefined
        if (label) values.add((label as unknown as Record<string, unknown>)[k] ?? (k === 'verticalAlign' ? 'middle' : undefined))
        if (k === 'verticalAlign' && isBoundText(el) && !el.verticalAlign) values.add('middle')
      }
      if (values.size === 1) out[k] = [...values][0]
      else if (values.size > 1) out[k] = null
    }
    return out as MixedStyle
  }

  // ---------- clipboard ----------

  // a clipboard event targets the DOM selection, which can outlive a notebook the person left; focus decides whose it is
  private onCopy(e: ClipboardEvent, cut: boolean) {
    if (e.defaultPrevented || keepsKeys(document.activeElement)) return
    const sel = this.selected()
    if (!sel.length) return
    e.preventDefault()
    const elements = this.withLabels(sel.map((el) => el.id)).map((id) => this.scene.get(id)!)
    e.clipboardData?.setData('text/plain', JSON.stringify({ type: clipboardType, elements }))
    if (cut) this.deleteSelection()
  }

  private onPaste(e: ClipboardEvent) {
    if (this.viewOnly) return
    if (e.defaultPrevented || keepsKeys(document.activeElement)) return
    const text = e.clipboardData?.getData('text/plain') ?? ''
    e.preventDefault()
    // friday's own elements first: they may be images, and they paste as elements, not as a new file
    const files = [...(e.clipboardData?.files ?? [])]
    if (files.length && !text.includes(clipboardType)) return void this.insertFiles(files.map(fromFile), this.cursorWorld)
    this.pasteText(text)
  }

  /** The link a free text is, or null: a pasted address stays text, and ui/LinkEmbed.tsx offers to embed it (docs/embeds.md). */
  linkOf(el: Element | undefined) {
    return el?.type === 'text' && !el.containerId ? parseLink(el.text) : null
  }

  /**
   * A link text as a live embed (a YouTube video or the page), or a web element back as its link text: in place, with the
   * same id, top-left, z-order, group and arrows, as one undo step.
   */
  toggleEmbed(id: string) {
    const el = this.scene.get(id)
    if (!el || el.locked) return
    const keep = { id: el.id, x: el.x, y: el.y, angle: el.angle, groupIds: el.groupIds, locked: el.locked, opacity: el.opacity }
    let next: Element
    if (el.type === 'web') {
      const s = this.style
      const m = measureText(el.url, s.fontSize, s.fontFamily)
      next = { ...this.base('text', el.x, el.y), ...keep, type: 'text', text: el.url, fontSize: s.fontSize, fontFamily: s.fontFamily, textAlign: 'left', lineHeight: 1.25, width: m.width, height: m.height, backgroundColor: 'transparent', version: el.version + 1 }
    } else {
      const link = this.linkOf(el)
      if (!link) return
      const { w, h } = webSize(link.kind)
      next = { ...this.base('web', el.x, el.y), ...keep, type: 'web', kind: link.kind, url: link.url, title: null, width: w, height: h, strokeColor: 'transparent', backgroundColor: 'transparent', version: el.version + 1 }
    }
    if (this.focused === id) this.focusEmbed(null)
    this.scene.set(next)
    this.selection = new Set([id])
    this.invalidate()
    this.commit()
  }

  pasteText(text: string) {
    let parsed: { type?: string; elements?: unknown[] } | null = null
    try { parsed = JSON.parse(text) } catch { parsed = null }
    if (parsed && Array.isArray(parsed.elements) && (parsed.type === clipboardType || parsed.type === 'excalidraw/clipboard' || parsed.type === 'excalidraw')) {
      const els = parsed.type === clipboardType ? (parsed.elements as Element[]) : this.importer?.(parsed) ?? []
      this.insertElements(els)
      return
    }
    if (!text.trim()) return
    const [x, y] = this.cursorWorld
    const s = this.style
    const m = measureText(text, s.fontSize, s.fontFamily)
    const el: TextElement = { ...this.base('text', x, y), type: 'text', text, fontSize: s.fontSize, fontFamily: s.fontFamily, textAlign: s.textAlign, lineHeight: 1.25, width: m.width, height: m.height, backgroundColor: 'transparent' }
    this.scene.add(el)
    this.setTool('selection')
    this.selection = new Set([el.id])
    this.invalidate()
    this.commit()
  }

  /** Set by the app so pasted Excalidraw clipboard data goes through the importer. */
  importer: ((data: unknown) => Element[]) | null = null
  /** Set by the app: the desktop file store, the native picker, opening a document, and a toast for what could not be read in. */
  files: FridayDesktop['files'] | null = null
  pickFiles: (() => Promise<ImageSource[]>) | null = null
  openFile: ((el: FileElement) => void) | null = null
  notify: ((msg: string, action?: { label: string; run: () => void }) => void) | null = null
  /** Imports still running, read by the e2e checks. */
  importing = 0
  /** Set by the app: the notebook bridge and the open board, which the Notebook tool makes its notebooks for. */
  notebooks: FridayDesktop['notebook'] | null = null
  boardId: (() => string | null) | null = null
  private placingNotebook = false

  /**
   * The Notebook tool: a new notebook (its .ipynb made by main) as a card centred on at, or on the view's centre. The card
   * is one undo step, ends up selected and focused, the tool goes back to selection, and the card is asked to focus its
   * first cell.
   */
  async placeNotebook(at?: Point) {
    const boardId = this.boardId?.() ?? null
    if (!this.notebooks || !boardId) return this.notify?.('Notebooks need the friday desktop app and an open board.')
    if (this.placingNotebook) return
    this.placingNotebook = true
    if (this.textEditor) this.commitText()
    const [cx, cy] = at ?? this.screenToWorld(this.cssW / 2, this.cssH / 2)
    try {
      const doc = await this.notebooks.create({ boardId })
      seedNotebook(doc)
      const el: NotebookElement = {
        ...this.base('notebook', cx - NOTEBOOK_CARD.width / 2, cy - NOTEBOOK_CARD.height / 2), type: 'notebook',
        width: NOTEBOOK_CARD.width, height: NOTEBOOK_CARD.height, strokeColor: 'transparent', backgroundColor: 'transparent',
        notebookId: doc.notebookId, path: doc.path, title: doc.title,
      }
      this.scene.add(el)
      this.selection = new Set([el.id])
      if (!this.locked) this.tool = 'selection'
      this.updateCursor()
      this.invalidate()
      this.commit()
      this.focusEmbed(el.id)
      requestNotebookFocus(doc.notebookId)
    } catch {
      this.notify?.('friday could not make a notebook.')
    } finally {
      this.placingNotebook = false
    }
  }

  /** A cell's outputs dragged out of a notebook card: a live output element with its top-left at at, one undo step, selected. */
  placeNotebookOutput(notebookId: string, cellId: string, at: Point, size: { w: number; h: number }) {
    const b = OUTPUT_BOX
    const width = Math.round(Math.min(b.maxW, Math.max(b.minW, size.w + 2 * b.pad)))
    const height = Math.round(Math.min(b.maxH, Math.max(b.minH, size.h + 2 * b.pad)))
    const el: NotebookOutputElement = {
      ...this.base('notebook-output', at[0] - b.pad, at[1] - b.pad), type: 'notebook-output', width, height,
      strokeColor: 'transparent', backgroundColor: 'transparent', notebookId, cellId,
    }
    if (this.focused) this.focusEmbed(null)
    this.scene.add(el)
    this.selection = new Set([el.id])
    this.invalidate()
    this.commit()
    return el
  }

  /** The native file picker, then the chosen images and documents at the centre of the view. */
  async pickImages() {
    const picked = await this.pickFiles?.()
    if (picked?.length) await this.insertFiles(picked, this.viewCenter())
  }

  /** The board point at the centre of the view: where Insert puts files, and board_add_files when it is given no place. */
  viewCenter(): Point {
    return this.screenToWorld(this.cssW / 2, this.cssH / 2)
  }

  /**
   * Read images and documents in and put them on the board, centred on at, side by side in the order given. Each shows
   * as a placeholder while it is read; one that fails is taken away again and named in a toast. An image becomes an
   * image element, a document a file card. All of them that land are one undo step, and they end up selected.
   */
  async insertFiles(sources: ImageSource[], at: Point) {
    if (!sources.length) return
    if (!this.files) return this.notify?.('Images and files need the friday desktop app.')
    this.importing++
    const gap = 20
    const ph = { w: 200, h: 150 }
    const row = (sizes: { w: number; h: number }[]) => {
      const total = sizes.reduce((n, s) => n + s.w, 0) + gap * (sizes.length - 1)
      let x = at[0] - total / 2
      return sizes.map((s) => { const p = { x, y: at[1] - s.h / 2 }; x += s.w + gap; return p })
    }
    const placeholders: ImageElement[] = row(sources.map(() => ph)).map((p, i) => ({
      ...this.base('image', p.x, p.y), type: 'image', width: ph.w, height: ph.h, fileId: null, status: 'pending', scale: [1, 1],
      name: sources[i].name, mimeType: '', sizeBytes: sources[i].size, strokeColor: 'transparent', backgroundColor: 'transparent',
    }))
    if (this.textEditor) this.commitText()
    this.scene.add(...placeholders)
    this.invalidate()
    const results: (ReadImage | ReadDoc | ImageError)[] = []
    // one at a time, so fifty large photos never hold fifty decoded originals at once
    for (const s of sources) {
      try { results.push(await readAnyFile(s, this.files)) } catch (err) { results.push(err instanceof ImageError ? err : new ImageError(`“${s.name}” could not be read in.`)) }
    }
    this.importing--
    const ok = results.map((r, i) => ({ r, el: placeholders[i] })).filter((x): x is { r: ReadImage | ReadDoc; el: ImageElement } => !(x.r instanceof ImageError))
    const failed = results.filter((r): r is ImageError => r instanceof ImageError)
    this.scene.remove(failed.map((_, i) => placeholders[results.indexOf(failed[i])].id))
    const made = ok.map(({ r }) => importedCard(r))
    const spots = row(made.map((m) => ({ w: m.width, h: m.height })))
    const placed: string[] = []
    ok.forEach(({ r, el }, i) => {
      if (!this.scene.get(el.id)) return
      if ('doc' in r) {
        const { status: _s, scale: _c, fileId: _f, ...rest } = el
        this.scene.set({ ...rest, ...spots[i], ...made[i], version: el.version + 1 } as FileElement)
        placed.push(el.id)
        return
      }
      if (r.img) seedImage(r.meta.id, r.img)
      this.scene.set({ ...el, ...spots[i], ...made[i], version: el.version + 1 } as ImageElement)
      placed.push(el.id)
    })
    if (failed.length) this.notify?.(failed[0].message + (failed.length > 1 ? ` And ${failed.length - 1} more could not be added.` : ''))
    if (placed.length) {
      this.tool = 'selection'
      this.selection = new Set(placed)
      this.updateCursor()
    }
    this.invalidate()
    this.commit()
  }

  insertElements(els: Element[]) {
    if (!els.length) return
    const b = unionBounds(els)!
    const [x, y] = this.cursorWorld
    const dx = x - (b.minX + b.maxX) / 2, dy = y - (b.minY + b.maxY) / 2
    const groupMap = new Map<string, string>()
    const clones = remapBindings(els.map((el) => ({
      ...structuredClone(el), id: newId(), x: el.x + dx, y: el.y + dy, version: 1,
      groupIds: (el.groupIds ?? []).map((g) => groupMap.get(g) ?? (groupMap.set(g, newId()), groupMap.get(g)!)),
    })), els)
    this.scene.add(...clones)
    this.setTool('selection')
    this.selection = new Set(clones.filter((c) => !isBoundText(c)).map((c) => c.id))
    this.settleLabels()
    this.invalidate()
    this.commit()
  }

  /**
   * Free the text of each selected shape (Excalidraw unbindText): it stays where it was drawn, its wrapping kept as line
   * breaks, and the shape goes back to the height it had before the text grew it. Shapes and texts stay selected.
   */
  unbindText() {
    const sel = this.selected()
    const freed: string[] = []
    for (const c of sel) {
      const t = this.labelOf(c.id)
      if (!t) continue
      this.scene.set(freeText(t))
      freed.push(t.id)
      const h = this.originalHeights.get(c.id)
      this.originalHeights.delete(c.id)
      if (h !== undefined && h < c.height) this.scene.update(c.id, { height: h })
    }
    if (!freed.length) return
    this.syncBound(sel.map((e) => e.id))
    this.selection = new Set([...sel.map((e) => e.id), ...freed])
    this.invalidate()
    this.commit()
  }

  /** Bind the selected free text into the selected shape without one (Excalidraw bindText), centred; the shape stays selected. */
  bindText() {
    const sel = this.selected()
    const t = sel.find((e): e is TextElement => e.type === 'text' && !isBoundText(e))
    const c = sel.find((e) => isTextContainer(e) && !this.labelOf(e.id))
    if (sel.length !== 2 || !t || !c) return
    this.scene.set({ ...t, containerId: c.id, textAlign: 'center', verticalAlign: 'middle', angle: c.angle, version: t.version + 1 })
    this.layoutLabel(c.id)
    this.originalHeights.set(c.id, c.height)
    this.syncBound([c.id])
    this.selection = new Set([c.id])
    this.invalidate()
    this.commit()
  }

  // ---------- documents ----------

  load(elements: Element[], viewport?: Viewport) {
    if (this.textEditor) { this.textEditor.off(); this.textEditor.el.remove(); this.textEditor = null }
    this.multi = null
    this.pointEdit = null
    this.scene.replaceAll(elements)
    this.originalHeights.clear()
    this.settleLabels()
    this.selection.clear()
    this.history.reset(this.scene)
    if (viewport) this.viewport = viewport
    else this.zoomToFit()
    this.invalidate()
    this.emit()
  }

  /**
   * A change made outside the page: an agent's board tool, applied in the main process. The scene takes the stored
   * elements, the viewport and the selection stay as the person left them, and the change becomes one undo step of its
   * own, so ⌘Z after an agent's edit takes the board back to how it was before that edit. taken: the ids another
   * device wrote (sync). That change is no undo step, so ⌘Z never takes it back.
   */
  applyRemote(elements: Element[], taken?: string[]) {
    if (this.textEditor) { this.textEditor.off(); this.textEditor.el.remove(); this.textEditor = null }
    this.scene.replaceAll(elements)
    this.settleLabels()
    this.selection = new Set([...this.selection].filter((id) => !!this.scene.get(id)))
    if (taken) this.history.take(this.scene, taken)
    else this.history.commit(this.scene, [...this.selection])
    this.emit()
    this.invalidate()
  }

  /** Centre the viewport on world origin when the board is first shown. */
  centerOrigin() {
    this.viewport = { zoom: 1, scrollX: this.cssW / 2, scrollY: this.cssH / 2 }
    this.invalidate()
  }
}

function scaleElement(o: Element, x0: number, y0: number, sx: number, sy: number, cx: number, cy: number, box: Box): Element {
  const w = o.width, h = o.height
  const nx0 = Math.min(x0, x0 + w * sx), ny0 = Math.min(y0, y0 + h * sy)
  const nw = Math.abs(w * sx), nh = Math.abs(h * sy)
  const [wcx, wcy] = rotate(box.x + nx0 + nw / 2, box.y + ny0 + nh / 2, cx, cy, box.angle)
  if (hasPoints(o)) {
    const pts = o.points.map(([px, py]) => [x0 + px * sx, y0 + py * sy] as Point)
    // points live in the old local frame; normalize re-anchors them with the rotation
    const el = normalizePoints({ ...o, points: pts } as typeof o)
    return { ...el, version: o.version + 1 }
  }
  if (o.type === 'text') {
    const s = Math.abs(sy)
    return { ...o, fontSize: Math.max(1, o.fontSize * s), width: nw, height: nh, x: wcx - nw / 2, y: wcy - nh / 2, version: o.version + 1 }
  }
  return { ...o, width: Math.max(nw, 0), height: Math.max(nh, 0), x: wcx - nw / 2, y: wcy - nh / 2, version: o.version + 1, ...flipped(o, sx, sy) } as Element
}

/** An image resized past its opposite edge is mirrored on that axis (Excalidraw scale). Other elements: nothing. */
function flipped(o: Element, sx: number, sy: number): Partial<ImageElement> {
  if (!isImage(o)) return {}
  const [a, b] = o.scale ?? [1, 1]
  return { scale: [sx < 0 ? -a : a, sy < 0 ? -b : b] }
}

const normAngle = (a: number) => {
  const t = a % (Math.PI * 2)
  return t < 0 ? t + Math.PI * 2 : t
}

/**
 * Copies keep a binding only to a shape copied with them, renamed to the copy (Excalidraw
 * fixDuplicatedBindingsAfterDuplication). clones[i] is the copy of originals[i].
 */
function remapBindings(clones: Element[], originals: Element[]): Element[] {
  const ids = new Map(originals.map((o, i) => [o.id, clones[i].id]))
  const map = (b: Binding | null | undefined) => (b && ids.has(b.elementId) ? { ...b, elementId: ids.get(b.elementId)! } : null)
  return clones.map((c) => {
    if (c.type === 'arrow') return { ...c, startBinding: map(c.startBinding), endBinding: map(c.endBinding) }
    // a shape's text goes with the copy of its shape; copied without it, it is a free text
    if (isBoundText(c)) return ids.has(c.containerId!) ? { ...c, containerId: ids.get(c.containerId!)! } : freeText(c)
    return c
  })
}

/** Style keys a shape passes to its bound text. */
const TEXT_KEYS = new Set(['fontSize', 'fontFamily', 'textAlign', 'verticalAlign'])
const LABEL_KEYS = new Set([...TEXT_KEYS, 'strokeColor', 'opacity'])

function resizeCursor(h: HandleName, angle: number) {
  const base: Record<string, number> = { e: 0, se: 45, s: 90, sw: 135, w: 180, nw: 225, n: 270, ne: 315 }
  const deg = ((base[h] + (angle * 180) / Math.PI) % 180 + 180) % 180
  const names = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize']
  return names[Math.round(deg / 45) % 4]
}

function styleOf(el: Element): Partial<Style> {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(DEFAULT_STYLE)) if (k in el) out[k] = (el as unknown as Record<string, unknown>)[k]
  return out as Partial<Style>
}

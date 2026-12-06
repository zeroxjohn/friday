import type { BoardData, ElementPut, PatchResult, SceneEvent } from '../../bridge/types'
import { reorderKeys } from '../../shared/zorder'
import type { Editor } from '../canvas/editor'
import { measureText } from '../canvas/shapes'
import type { Element, Viewport } from '../canvas/types'

const DEBOUNCE_MS = 400
const MAX_WAIT_MS = 2000
const THUMB_EVERY_MS = 4000
const THUMB_PX = 72

/** The page's unsaved version of a shape that another device's change replaced: the element, null when the page had deleted it. */
export interface Lost { id: string; el: Element | null }
export interface SyncUpdate { id: string; rev?: number; updatedAt?: number; elementCount?: number; activity?: string; thumbnail?: string }

const NAMES: Record<string, [string, string]> = {
  rectangle: ['a rectangle', 'rectangles'], ellipse: ['an ellipse', 'ellipses'], diamond: ['a diamond', 'diamonds'],
  arrow: ['an arrow', 'arrows'], line: ['a line', 'lines'], freedraw: ['a drawing', 'drawings'], text: ['text', 'text boxes'],
}
const count = new Intl.NumberFormat()
const excerpt = (s: string) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > 48 ? one.slice(0, 47) + '…' : one
}

/** One line for the sidebar: what the last save did, in words. */
function describe(added: Element[], changed: Element[], deleted: number): string {
  const text = [...added, ...changed].find((e) => e.type === 'text' && 'text' in e && e.text.trim())
  if (text && added.length + changed.length === 1 && 'text' in text) return `Wrote “${excerpt(text.text)}”`
  if (added.length) {
    const types = new Set(added.map((e) => e.type))
    const [one, many] = types.size === 1 ? NAMES[added[0].type] ?? ['a shape', 'shapes'] : ['a shape', 'shapes']
    return added.length === 1 ? 'Added ' + one : `Added ${count.format(added.length)} ${many}`
  }
  if (deleted) return deleted === 1 ? 'Deleted a shape' : `Deleted ${count.format(deleted)} shapes`
  if (changed.length) return changed.length === 1 ? 'Edited ' + (NAMES[changed[0].type]?.[0] ?? 'a shape') : `Edited ${count.format(changed.length)} shapes`
  return ''
}

/**
 * Keeps the open board and the library in step. The editor stays the only owner of the scene; this class reads
 * it, diffs it by object identity against what the library has (elements are immutable, so a changed element is
 * a new object), and writes the difference as one patch against the board's revision. Debounced, with a max wait
 * so a long drawing session still saves, and flushed before a switch, an export and quit.
 */
export class BoardSync {
  id: string | null = null
  rev = 0
  private persisted = new Map<string, Element>()
  private keys = new Map<string, string>()
  private order: string[] = []
  private savedVersion = -1
  private savedView = ''
  private timer = 0
  private firstDirty = 0
  private lastThumb = 0
  private thumbVersion = -1
  private chain: Promise<unknown> = Promise.resolve()
  private tick = 0
  /** Set by boards/syncPage.ts: shapes where another device's change won over the page's unsaved version. */
  onLost?: (boardId: string, lost: Lost[]) => void

  constructor(private editor: Editor, private onUpdate: (u: SyncUpdate) => void) {}

  private get api() { return window.fridayDesktop!.boards }

  start() {
    const off = this.editor.subscribe(() => this.poke())
    // scroll and some programmatic edits do not emit, so a slow tick catches them
    this.tick = window.setInterval(() => this.poke(true), 1000)
    return () => { off(); clearInterval(this.tick); clearTimeout(this.timer) }
  }

  private poke(slow = false) {
    if (!this.id) return
    const sceneDirty = this.editor.scene.version !== this.savedVersion
    if (!sceneDirty && !(slow && this.viewKey() !== this.savedView)) return
    const now = performance.now()
    if (!this.firstDirty) this.firstDirty = now
    clearTimeout(this.timer)
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, MAX_WAIT_MS - (now - this.firstDirty)))
    this.timer = window.setTimeout(() => void this.flush(), wait)
  }

  private viewKey() {
    const v = this.editor.viewport
    return `${v.scrollX.toFixed(1)},${v.scrollY.toFixed(1)},${v.zoom.toFixed(4)}`
  }

  /** Load a board into the editor. Pending changes to the current board are written first. */
  async open(id: string): Promise<BoardData> {
    this.editor.commitText()
    await this.flush()
    const data = await this.api.open(id)
    this.show(data)
    return data
  }

  show(data: BoardData) {
    // text an agent wrote while this board was closed has the main process's estimated width: measure it with the page's fonts
    const els = (JSON.parse(data.elements) as Element[]).map((e) => this.measured(e as unknown as Record<string, unknown>))
    this.editor.load(els, data.viewport ?? undefined)
    if (!data.viewport && !els.length) this.editor.centerOrigin()
    this.id = data.board.id
    this.rev = data.rev
    this.persisted = new Map(els.map((e) => [e.id, e]))
    this.keys = new Map(els.map((e, i) => [e.id, data.z[i]]))
    this.order = els.map((e) => e.id)
    this.savedVersion = this.editor.scene.version
    this.savedView = this.viewKey()
    this.firstDirty = 0
    this.lastThumb = 0
    this.thumbVersion = data.board.thumbnail ? this.savedVersion : -1
    clearTimeout(this.timer)
    if (!data.board.thumbnail) this.timer = window.setTimeout(() => void this.flush(), 600)
  }

  /**
   * The agent changed the board: main already wrote the patch through the same compare-and-set path, and sends what it
   * applied. The page shows it as one undo step and adopts the stored state for the elements the change wrote. The
   * person's own edits that are not saved yet stay pending, so the debounced writer still sends them. A change another
   * device made (from 'sync') is no undo step.
   */
  applyRemote(e: SceneEvent) {
    if (this.id !== e.boardId) return
    // a half-typed text is kept, as a board switch keeps it, unless this change deletes it
    const typing = this.editor.editingTextId
    if (typing && !e.del.includes(typing)) this.editor.commitText()
    const dirty = this.editor.scene.version !== this.savedVersion
    // the page's unsaved order (a new shape, a bring to front) keeps its place among the stored keys
    const local = reorderKeys(this.editor.scene.elements.map((el) => el.id), this.keys)
    const byId = new Map(this.editor.scene.elements.map((el) => [el.id, el]))
    const lost = e.from ? [...e.put.map((p) => p.id), ...e.del.filter((id) => byId.has(id))].filter((id) => byId.get(id) !== this.persisted.get(id)).map((id) => ({ id, el: byId.get(id) ?? null })) : []
    for (const p of e.put) {
      const el = this.measured(p.el)
      byId.set(p.id, el)
      this.persisted.set(p.id, el)
      this.keys.set(p.id, p.z)
      local.delete(p.id)
    }
    for (const id of e.del) { byId.delete(id); this.persisted.delete(id); this.keys.delete(id) }
    const key = (id: string) => local.get(id) ?? this.keys.get(id) ?? ''
    const els = [...byId.values()].sort((a, b) => (key(a.id) < key(b.id) ? -1 : key(a.id) > key(b.id) ? 1 : 0))
    this.editor.applyRemote(els, e.from && [...e.put.map((p) => p.id), ...e.del])
    this.order = [...this.keys].sort((a, b) => (a[1] < b[1] ? -1 : 1)).map(([id]) => id)
    this.rev = e.rev
    if (!dirty) this.savedVersion = this.editor.scene.version
    this.onUpdate({ id: e.boardId, rev: e.rev, updatedAt: Date.now(), activity: e.label, elementCount: els.length })
    if (lost.length) this.onLost?.(e.boardId, lost)
  }

  /** Text the agent wrote is measured with the page's own fonts, so it draws at the size the person sees. */
  private measured(el: Record<string, unknown>): Element {
    const element = el as unknown as Element
    if (element.type !== 'text' || element.containerId) return element
    const { width, height } = measureText(element.text, element.fontSize, element.fontFamily, element.lineHeight)
    return { ...element, width, height }
  }

  /** Write pending changes now. Calls queue behind each other, so writes reach the library in order. */
  flush(): Promise<void> {
    clearTimeout(this.timer)
    const run = this.chain.then(() => this.write())
    this.chain = run.catch(() => {})
    return run
  }

  private async write() {
    this.firstDirty = 0
    const id = this.id
    if (!id) return
    const scene = this.editor.scene
    const version = scene.version
    const view = this.viewKey()
    if (version !== this.savedVersion) {
      const els = scene.elements
      const ids = els.map((e) => e.id)
      const sameOrder = ids.length === this.order.length && ids.every((x, i) => x === this.order[i])
      const newKeys = sameOrder ? new Map<string, string>() : reorderKeys(ids, this.keys)
      const put: ElementPut[] = []
      const added: Element[] = [], changed: Element[] = []
      const seen = new Set<string>()
      for (const el of els) {
        seen.add(el.id)
        const prev = this.persisted.get(el.id)
        const z = newKeys.get(el.id)
        if (prev === el && z === undefined) continue
        if (!prev) added.push(el)
        else if (prev !== el) changed.push(el)
        put.push({ id: el.id, z: z ?? this.keys.get(el.id)!, el: el as unknown as Record<string, unknown> })
      }
      const del = [...this.persisted.keys()].filter((x) => !seen.has(x))
      if (put.length || del.length) {
        const res = await this.api.patch({ id, baseRev: this.rev, put, del, activity: describe(added, changed, del.length) || undefined, commandId: crypto.randomUUID() })
        if (this.id !== id) return
        this.rev = res.rev
        for (const p of put) { this.persisted.set(p.id, p.el as unknown as Element); this.keys.set(p.id, p.z) }
        for (const x of del) { this.persisted.delete(x); this.keys.delete(x) }
        this.order = ids
        this.applyConflicts(res)
        this.onUpdate({ id, rev: res.rev, updatedAt: res.updatedAt, elementCount: res.elementCount, activity: res.activity })
      }
      this.savedVersion = version
    }
    const stale = scene.version !== this.thumbVersion
    const thumbDue = stale && performance.now() - this.lastThumb > THUMB_EVERY_MS
    if (stale && !thumbDue) this.timer = window.setTimeout(() => void this.flush(), THUMB_EVERY_MS)
    if (view !== this.savedView || thumbDue) {
      const thumb = thumbDue ? await this.thumbnail() : null
      if (thumbDue) {
        this.lastThumb = performance.now()
        this.thumbVersion = scene.version
      }
      this.api.setView({ id, viewport: { ...this.editor.viewport } as Viewport, ...(thumb ? { thumbnail: thumb.bytes } : {}) })
      this.savedView = view
      if (thumb) this.onUpdate({ id, thumbnail: thumb.url })
    }
  }

  /** Another writer changed these elements after our base: take theirs and redraw. The person's undo stack resets. */
  private applyConflicts(res: PatchResult) {
    if (!res.conflicts.length) return
    const byId = new Map(this.editor.scene.elements.map((e) => [e.id, e]))
    for (const c of res.conflicts) {
      if (c.el && c.z) {
        byId.set(c.id, c.el as unknown as Element)
        this.persisted.set(c.id, c.el as unknown as Element)
        this.keys.set(c.id, c.z)
      } else {
        byId.delete(c.id)
        this.persisted.delete(c.id)
        this.keys.delete(c.id)
      }
    }
    const els = [...byId.values()].sort((a, b) => ((this.keys.get(a.id) ?? '') < (this.keys.get(b.id) ?? '') ? -1 : 1))
    this.editor.load(els, this.editor.viewport)
    this.order = els.map((e) => e.id)
    this.savedVersion = this.editor.scene.version
  }

  /**
   * A small square of the drawing, copied from the canvas the person sees (light colours; the sidebar inverts it in
   * dark mode): the part of the screen the elements cover, padded, fitted into the square. No second render.
   */
  private async thumbnail(): Promise<{ url: string; bytes: Uint8Array } | null> {
    const src = document.querySelector('.canvas-static') as HTMLCanvasElement | null
    if (!src || !src.width || !src.height) return null
    let c = document.createElement('canvas')
    c.width = c.height = THUMB_PX
    const g = c.getContext('2d')!
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, THUMB_PX, THUMB_PX)
    const els = this.editor.scene.elements
    if (els.length) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (const e of els) {
        x0 = Math.min(x0, e.x, e.x + e.width); y0 = Math.min(y0, e.y, e.y + e.height)
        x1 = Math.max(x1, e.x, e.x + e.width); y1 = Math.max(y1, e.y, e.y + e.height)
      }
      const k = src.width / src.getBoundingClientRect().width
      const [ax, ay] = this.editor.worldToScreen(x0, y0)
      const [bx, by] = this.editor.worldToScreen(x1, y1)
      // a square around the content, 8% padding, kept inside the canvas
      const side = Math.min(Math.max(bx - ax, by - ay) * 1.16 * k, src.width, src.height)
      const sx = Math.max(0, Math.min(src.width - side, ((ax + bx) / 2) * k - side / 2))
      const sy = Math.max(0, Math.min(src.height - side, ((ay + by) / 2) * k - side / 2))
      if (side > 1 && els.some((e) => e.type === 'image')) {
        // the sidebar inverts a thumbnail in dark mode, and that turns images wrong: with images, a second square is made for dark mode (canvas/layers.ts)
        c = (await this.editor.layerModule()).thumbPair(this.editor, els, sx, sy, side, k, THUMB_PX)
      } else if (side > 1) g.drawImage(src, sx, sy, side, side, 0, 0, THUMB_PX, THUMB_PX)
    }
    const url = c.toDataURL('image/webp', 0.7)
    const bin = atob(url.slice(url.indexOf(',') + 1))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return { url, bytes }
  }
}

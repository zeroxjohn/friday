import type { Element } from './types'

let counter = 0
export const newId = () => Date.now().toString(36) + (counter++).toString(36) + Math.random().toString(36).slice(2, 8)
export const newSeed = () => Math.floor(Math.random() * 2 ** 31)

/** Ordered element list. Elements are immutable; an update swaps in a new object. */
export class Scene {
  elements: Element[] = []
  private index = new Map<string, number>()
  version = 0

  get(id: string) {
    const i = this.index.get(id)
    return i === undefined ? undefined : this.elements[i]
  }

  replaceAll(elements: Element[]) {
    this.elements = elements
    this.reindex()
  }

  add(...els: Element[]) {
    for (const el of els) {
      this.index.set(el.id, this.elements.length)
      this.elements.push(el)
    }
    this.version++
  }

  update<T extends Element>(id: string, patch: Partial<T>): T | undefined {
    const i = this.index.get(id)
    if (i === undefined) return undefined
    const next = { ...this.elements[i], ...patch, version: this.elements[i].version + 1 } as T
    this.elements[i] = next
    this.version++
    return next
  }

  set(el: Element) {
    const i = this.index.get(el.id)
    if (i === undefined) return this.add(el)
    this.elements[i] = el
    this.version++
  }

  remove(ids: Iterable<string>) {
    const drop = new Set(ids)
    if (!drop.size) return
    this.elements = this.elements.filter((e) => !drop.has(e.id))
    this.reindex()
  }

  /** Move ids to the front (top) or back (bottom), or one step either way. */
  reorder(ids: Set<string>, to: 'front' | 'back' | 'forward' | 'backward') {
    const els = this.elements
    if (to === 'front' || to === 'back') {
      const moved = els.filter((e) => ids.has(e.id))
      const rest = els.filter((e) => !ids.has(e.id))
      this.elements = to === 'front' ? [...rest, ...moved] : [...moved, ...rest]
    } else if (to === 'forward') {
      for (let i = els.length - 2; i >= 0; i--) {
        if (ids.has(els[i].id) && !ids.has(els[i + 1].id)) [els[i], els[i + 1]] = [els[i + 1], els[i]]
      }
    } else {
      for (let i = 1; i < els.length; i++) {
        if (ids.has(els[i].id) && !ids.has(els[i - 1].id)) [els[i], els[i - 1]] = [els[i - 1], els[i]]
      }
    }
    this.reindex()
  }

  private reindex() {
    this.index.clear()
    this.elements.forEach((e, i) => this.index.set(e.id, i))
    this.version++
  }
}

/**
 * Undo history. A commit diffs the scene against the last committed snapshot
 * by object identity, so it is O(n) and stores only the changed elements.
 */
export class History {
  private undoStack: { before: Map<string, Element | null>; after: Map<string, Element | null>; orderBefore: string[] | null; orderAfter: string[] | null; selBefore: string[]; selAfter: string[] }[] = []
  private redoStack: typeof this.undoStack = []
  private base = new Map<string, Element>()
  private baseOrder: string[] = []
  private baseSel: string[] = []

  reset(scene: Scene, selection: string[] = []) {
    this.undoStack = []
    this.redoStack = []
    this.snapshot(scene, selection)
  }

  private snapshot(scene: Scene, selection: string[]) {
    this.base = new Map(scene.elements.map((e) => [e.id, e]))
    this.baseOrder = scene.elements.map((e) => e.id)
    this.baseSel = selection
  }

  /** Take an element's new state as already committed, so the next commit does not make an undo step of it. */
  absorb(el: Element) {
    if (this.base.has(el.id)) this.base.set(el.id, el)
  }

  /**
   * Another device wrote these elements (sync): the scene has them now. That is not an undo step, and no step made here
   * holds them any more, so ⌘Z never takes back another device's change. A step left with nothing in it is dropped.
   */
  take(scene: Scene, ids: string[]) {
    for (const id of ids) {
      const el = scene.get(id)
      if (el) this.base.set(id, el)
      else this.base.delete(id)
      for (const s of [...this.undoStack, ...this.redoStack]) { s.before.delete(id); s.after.delete(id) }
    }
    const kept = (s: (typeof this.undoStack)[number]) => s.before.size > 0 || !!s.orderBefore
    this.undoStack = this.undoStack.filter(kept)
    this.redoStack = this.redoStack.filter(kept)
    this.baseOrder = scene.elements.map((e) => e.id)
  }

  /** Record the change since the last commit. Returns false when nothing changed. */
  commit(scene: Scene, selection: string[]): boolean {
    const before = new Map<string, Element | null>()
    const after = new Map<string, Element | null>()
    const seen = new Set<string>()
    for (const el of scene.elements) {
      seen.add(el.id)
      const prev = this.base.get(el.id)
      if (prev !== el) {
        before.set(el.id, prev ?? null)
        after.set(el.id, el)
      }
    }
    for (const [id, prev] of this.base) {
      if (!seen.has(id)) {
        before.set(id, prev)
        after.set(id, null)
      }
    }
    const order = scene.elements.map((e) => e.id)
    const orderChanged = order.length !== this.baseOrder.length || order.some((id, i) => id !== this.baseOrder[i])
    if (!before.size && !orderChanged) {
      this.baseSel = selection
      return false
    }
    this.undoStack.push({ before, after, orderBefore: orderChanged ? this.baseOrder : null, orderAfter: orderChanged ? order : null, selBefore: this.baseSel, selAfter: selection })
    if (this.undoStack.length > 500) this.undoStack.shift()
    this.redoStack = []
    this.snapshot(scene, selection)
    return true
  }

  get canUndo() { return this.undoStack.length > 0 }
  get canRedo() { return this.redoStack.length > 0 }

  undo(scene: Scene): string[] | null {
    const e = this.undoStack.pop()
    if (!e) return null
    this.apply(scene, e.before, e.orderBefore)
    this.redoStack.push(e)
    this.snapshot(scene, e.selBefore)
    return e.selBefore
  }

  redo(scene: Scene): string[] | null {
    const e = this.redoStack.pop()
    if (!e) return null
    this.apply(scene, e.after, e.orderAfter)
    this.undoStack.push(e)
    this.snapshot(scene, e.selAfter)
    return e.selAfter
  }

  private apply(scene: Scene, state: Map<string, Element | null>, order: string[] | null) {
    const map = new Map(scene.elements.map((e) => [e.id, e]))
    for (const [id, el] of state) {
      if (el) map.set(id, el)
      else map.delete(id)
    }
    // an element the order does not name goes on top: one this step brings back, or one another device added since
    const ids = new Set(order ?? scene.elements.map((e) => e.id))
    for (const id of map.keys()) ids.add(id)
    scene.replaceAll([...ids].map((id) => map.get(id)).filter((e): e is Element => !!e))
  }
}

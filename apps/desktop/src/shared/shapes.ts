// What a person sees as one shape: a shape with the words written in it. A bound text (containerId) belongs to its
// container, and so does a free text grouped with a shape whose box holds it (the seed boards' title and subtitle).
// Selecting such a shape draws, counts and sends only the shape, with its words as its label, like Excalidraw.
export interface ShapeLike {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  groupIds?: readonly string[]
  containerId?: string | null
  text?: string
}

const CONTAINERS = new Set(['rectangle', 'ellipse', 'diamond'])

const holds = (s: ShapeLike, t: ShapeLike) =>
  t.x >= s.x - 1 && t.y >= s.y - 1 && t.x + t.width <= s.x + s.width + 1 && t.y + t.height <= s.y + s.height + 1

/** The shape a text is written in, or null when it stands alone. */
export function ownerOf(el: ShapeLike, byId: Map<string, ShapeLike>, all: readonly ShapeLike[]): ShapeLike | null {
  if (el.type !== 'text') return null
  if (el.containerId) return byId.get(el.containerId) ?? null
  const groups = el.groupIds ?? []
  if (!groups.length) return null
  return all.find((s) => s !== el && CONTAINERS.has(s.type) && s.groupIds?.[0] === groups[0] && holds(s, el)) ?? null
}

/** The words written in a shape, top to bottom: its bound text and the grouped texts inside it. */
export function wordsOf(shape: ShapeLike, byId: Map<string, ShapeLike>, all: readonly ShapeLike[]): string[] {
  if (shape.type === 'text') return [shape.text ?? '']
  return all
    .filter((t) => t.type === 'text' && ownerOf(t, byId, all) === shape)
    .sort((a, b) => a.y - b.y)
    .map((t) => (t.text ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

/**
 * The selected ids as shapes: a text written in a shape becomes that shape, each shape once, in selection order, with
 * its words.
 */
export function selectedShapes(ids: Iterable<string>, all: readonly ShapeLike[]): { id: string; type: string; words: string[] }[] {
  const byId = new Map(all.map((e) => [e.id, e]))
  const seen = new Set<string>()
  const out: { id: string; type: string; words: string[] }[] = []
  for (const id of ids) {
    const el = byId.get(id)
    if (!el) continue
    const shape = ownerOf(el, byId, all) ?? el
    if (seen.has(shape.id)) continue
    seen.add(shape.id)
    out.push({ id: shape.id, type: shape.type, words: wordsOf(shape, byId, all) })
  }
  return out
}

/** The selected texts that are written in another selected shape: drawn and counted as part of that shape. */
export function foldedTexts(ids: ReadonlySet<string>, all: readonly ShapeLike[]): Set<string> {
  const out = new Set<string>()
  let byId: Map<string, ShapeLike> | null = null
  for (const el of all) {
    if (el.type !== 'text' || !ids.has(el.id) || (!el.containerId && !el.groupIds?.length)) continue
    byId ??= new Map(all.map((e) => [e.id, e]))
    const owner = ownerOf(el, byId, all)
    if (owner && ids.has(owner.id)) out.add(el.id)
  }
  return out
}

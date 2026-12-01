// A board's elements laid out the way the canvas lays out a board it did not draw itself (an agent's change, a
// snapshot): a box's label wraps and centres in its box, free text gets the size the real fonts give it
// (boards/sync.ts measured), and an arrow's bound ends sit on the shapes they bind to. Used by board_snapshot
// (boards/snapshot.ts) and the snapshot link viewer (src/viewer).
import { placeBoundEnds } from './binding'
import { layoutBoundText } from './boundText'
import { measureText } from './shapes'
import type { Element, LinearElement, TextElement } from './types'
import { isBoundText, isLinear } from './types'

export function laidOut(elements: Element[]): Element[] {
  const byId = new Map(elements.map((e) => [e.id, e]))
  for (const e of elements) {
    if (isBoundText(e) && byId.has(e.containerId!)) {
      const { container, text } = layoutBoundText(byId.get(e.containerId!)!, e)
      byId.set(container.id, container)
      byId.set(text.id, text)
    } else if (e.type === 'text') {
      const t = e as TextElement
      byId.set(t.id, { ...t, ...measureText(t.text, t.fontSize, t.fontFamily, t.lineHeight) })
    }
  }
  for (const e of byId.values()) if (isLinear(e)) byId.set(e.id, placeBoundEnds(e as LinearElement, (id) => byId.get(id)))
  return elements.map((e) => byId.get(e.id)!)
}

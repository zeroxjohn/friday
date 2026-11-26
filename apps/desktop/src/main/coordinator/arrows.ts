// Bound arrow ends, placed the way the canvas places them (renderer/canvas/binding.ts placeBoundEnds). An agent gives
// an arrow's points and its bindings, usually from centre to centre. The page only moves a bound end when a person drags
// the arrow or its shape, so without this the stored arrow kept the agent's centre points: its head sat on the shape's
// label. Here every arrow a patch touches, and every arrow bound to a shape the patch moves, ends at its shape's
// outline, a small gap outside it.
import { placeBoundEnds } from '../../renderer/canvas/binding'
import type { Element, LinearElement } from '../../renderer/canvas/types'

type El = Record<string, unknown>

const isArrow = (el: El) => el.type === 'arrow' || el.type === 'line'
const bindingId = (b: unknown) => (b && typeof b === 'object' ? String((b as El).elementId ?? '') : '')
const boundIds = (el: El) => [bindingId(el.startBinding), bindingId(el.endBinding)].filter(Boolean)

/**
 * The arrows whose bound ends move, with their ends at the outlines. board: every element on the board once the patch
 * lands, by id. changed: the ids the patch puts. An arrow comes back only when its points or box changed; it keeps its
 * version, so the caller stores it as one change.
 */
export function placeArrows(board: ReadonlyMap<string, El>, changed: ReadonlySet<string>): El[] {
  const get = (id: string) => board.get(id) as Element | undefined
  const out: El[] = []
  for (const el of board.values()) {
    if (!isArrow(el)) continue
    const ids = boundIds(el)
    if (!ids.length || !(changed.has(String(el.id)) || ids.some((id) => changed.has(id)))) continue
    const next = placeBoundEnds(el as unknown as LinearElement, get) as unknown as El
    if (next === el) continue
    out.push({ ...next, version: el.version })
  }
  return out
}

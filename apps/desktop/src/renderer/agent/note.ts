// Pin: an answer card becomes a real note on the board, where the card stood. The note is a yellow box with the gist of
// the answer written in it in the normal font, as all agent text is (friday-diagramming: a note is #fff3bf), tied to the shapes by a dashed connector without
// arrowheads. The card keeps the thread; the note's chip opens it (AnswerCards).
import { layoutBoundText } from '../canvas/boundText'
import { newId, newSeed } from '../canvas/scene'
import type { Bounds, Element, LinearElement, TextElement } from '../canvas/types'

export const NOTE_W = 236
export const NOTE_FILL = '#fff3bf'
const GIST_MAX = 160

/** The answer's first sentences, up to 160 characters, cut at a word with "…", as plain words (no markdown marks). */
export function gist(answer: string): string {
  const flat = answer
    .replace(/^\s*(```|~~~).*$/gm, '').replace(/^\s*(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`)/g, '')
    .replace(/\s+/g, ' ').trim()
  if (flat.length <= GIST_MAX) return flat
  const sentences = flat.match(/[^.!?]+[.!?]+(\s|$)/g) ?? []
  let out = ''
  for (const s of sentences) { if ((out + s).trim().length > GIST_MAX) break; out += s }
  if (out.trim()) return out.trim()
  const cut = flat.slice(0, GIST_MAX)
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).replace(/[\s,;:]+$/, '') + '…'
}

const base = (type: Element['type'], x: number, y: number) => ({
  id: newId(), type, x, y, width: 0, height: 0, angle: 0, seed: newSeed(), version: 1, strokeColor: '#1e1e1e', backgroundColor: 'transparent',
  fillStyle: 'solid' as const, strokeWidth: 2, strokeStyle: 'solid' as const, roughness: 1, opacity: 100, rounded: true, groupIds: [] as string[], locked: false,
})

/**
 * The note for a pinned card: its top-left at (x, y) in world units, with text in it; and, when the card was about
 * shapes (anchor: their box, and the one shape to bind to), a dashed connector from them to the note. The note's id is
 * first.
 */
export function noteElements(o: { x: number; y: number; text: string; anchor: { box: Bounds; bindTo: string | null } | null }): Element[] {
  const box = { ...base('rectangle', o.x, o.y), type: 'rectangle' as const, width: NOTE_W, height: 80, backgroundColor: NOTE_FILL, roughness: 0.6 }
  const words: TextElement = {
    ...base('text', o.x, o.y), type: 'text', text: o.text, fontSize: 16, fontFamily: 'normal', textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25, containerId: box.id,
  }
  const laid = layoutBoundText(box, words)
  const note = laid.container
  if (!o.anchor) return [note, laid.text]
  const a = o.anchor.box, right = note.x >= a.maxX
  const from: [number, number] = right ? [a.maxX + 8, (a.minY + a.maxY) / 2] : [(a.minX + a.maxX) / 2, a.maxY + 8]
  const to: [number, number] = right ? [note.x - 8, Math.min(Math.max(from[1], note.y + 16), note.y + note.height - 16)] : [note.x + note.width / 2, note.y - 8]
  const link: LinearElement = {
    ...base('arrow', from[0], from[1]), type: 'arrow', strokeStyle: 'dashed', width: Math.abs(to[0] - from[0]), height: Math.abs(to[1] - from[1]),
    points: [[0, 0], [to[0] - from[0], to[1] - from[1]]], startArrowhead: null, endArrowhead: null,
    startBinding: o.anchor.bindTo ? { elementId: o.anchor.bindTo, fixedPoint: right ? [1, 0.5] : [0.5, 1], mode: 'orbit' } : null,
    endBinding: { elementId: note.id, fixedPoint: right ? [0, (to[1] - note.y) / note.height] : [0.5, 0], mode: 'orbit' },
  }
  return [note, laid.text, link]
}

const overlap = (a: Bounds, b: Bounds) => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY
const shift = (b: Bounds, dx: number, dy: number): Bounds => ({ minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy })

/** The gap, in world units, between a note that stepped aside and the shapes it stepped out of. */
export const NOTE_GAP = 24

/**
 * Where a pinned note goes when an agent's patch adds shapes on it: the move (dx, dy) in world units to the nearest
 * clear spot below, right of, left of or above the new shapes it covers, stepped on past anything else in the way;
 * null when it covers none of them. added: the new shapes' bounds. others: the other shapes on the board, which the
 * note also avoids when it can (else it only clears the new ones).
 */
export function clearNote(note: Bounds, added: readonly Bounds[], others: readonly Bounds[]): [number, number] | null {
  const hit = added.filter((a) => overlap(a, note))
  if (!hit.length) return null
  const u = hit.reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }))
  const all = [...added, ...others]
  const dirs: [number, number, (b: Bounds) => number][] = [
    [0, 1, (b) => b.maxY + NOTE_GAP - note.minY], [1, 0, (b) => b.maxX + NOTE_GAP - note.minX],
    [-1, 0, (b) => note.maxX - (b.minX - NOTE_GAP)], [0, -1, (b) => note.maxY - (b.minY - NOTE_GAP)],
  ]
  const tries = dirs.map(([ux, uy, past]) => {
    let d = past(u)
    for (let i = 0; i < all.length; i++) {
      const at = shift(note, ux * d, uy * d), block = all.filter((b) => overlap(b, at))
      if (!block.length) return { d, ux, uy, clear: true }
      d = Math.max(...block.map(past))
    }
    return { d: past(u), ux, uy, clear: false }
  })
  const best = tries.filter((t) => t.clear).sort((a, b) => a.d - b.d)[0] ?? tries.sort((a, b) => a.d - b.d)[0]
  return [best.ux * best.d, best.uy * best.d]
}

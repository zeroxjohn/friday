// Where new cards go when an agent adds them without coordinates: a tidy row in free space, as near as it can be to
// where the person looks. The row is laid left to right, tops aligned, GAP apart; it is then moved in steps around the
// spot it wants until no card in it comes within MARGIN of anything on the board.
//
//   wanted spot        rings of candidate spots, nearest first
//   [a][b][c]   →   . . . . .
//                   . . x . .     x: the first spot where the whole row is clear
//                   . . . . .

export interface Box { x: number; y: number; w: number; h: number }

/** Between cards in one row: as when files are dropped together (canvas/editor.ts insertFiles). */
export const ROW_GAP = 20
/** Room kept from what is on the board: the layout check calls anything closer crowded. */
export const MARGIN = 40
const STEP = 40
const RINGS = 60

/** The cards' top-left corners in one row from x, y: left to right, tops aligned. */
export function rowAt(sizes: { w: number; h: number }[], x: number, y: number): Box[] {
  let at = x
  return sizes.map((s) => { const b = { x: at, y, w: s.w, h: s.h }; at += s.w + ROW_GAP; return b })
}

const clear = (row: Box[], obstacles: Box[]) =>
  row.every((a) => obstacles.every((b) => a.x + a.w + MARGIN <= b.x || b.x + b.w + MARGIN <= a.x || a.y + a.h + MARGIN <= b.y || b.y + b.h + MARGIN <= a.y))

/**
 * The row's boxes with its top-left as near to (x, y) as free space allows. Spots are tried ring by ring around it,
 * nearest first; if none of them is clear, the row goes under everything on the board.
 */
export function placeRow(sizes: { w: number; h: number }[], obstacles: Box[], x: number, y: number): Box[] {
  if (!sizes.length) return []
  const spots: [number, number][] = [[0, 0]]
  for (let r = 1; r <= RINGS; r++) {
    for (let i = -r; i <= r; i++) spots.push([i, -r], [i, r])
    for (let j = -r + 1; j < r; j++) spots.push([-r, j], [r, j])
  }
  spots.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]))
  for (const [i, j] of spots) {
    const row = rowAt(sizes, Math.round(x + i * STEP), Math.round(y + j * STEP))
    if (clear(row, obstacles)) return row
  }
  const bottom = Math.max(...obstacles.map((b) => b.y + b.h))
  return rowAt(sizes, Math.round(x), Math.round(bottom + MARGIN * 2))
}

/** The size of a row of these cards. */
export function rowSize(sizes: { w: number; h: number }[]) {
  return { w: sizes.reduce((n, s) => n + s.w, 0) + ROW_GAP * Math.max(0, sizes.length - 1), h: Math.max(0, ...sizes.map((s) => s.h)) }
}

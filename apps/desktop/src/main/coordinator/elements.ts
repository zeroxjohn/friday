// Board elements written by an agent, in friday's own model (src/renderer/canvas/types.ts). An agent gives the fields it
// means (a type, a position, a label); this fills the rest with the same defaults a person's tool uses
// (renderer/canvas/editor.ts DEFAULT_STYLE), so an agent's rectangle looks like a drawn one.
import { randomBytes } from 'node:crypto'
import type { BoardStore } from '../boards/store'

type El = Record<string, unknown>

const STYLE = {
  strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid',
  roughness: 1, opacity: 100, rounded: true, fontSize: 20, fontFamily: 'hand', textAlign: 'left',
}

export const newElementId = () => 'a' + Date.now().toString(36) + randomBytes(4).toString('hex')

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

/** A complete element from an agent's partial one. existing: the stored element when the patch updates one. */
export function normalizeElement(partial: El, existing: El | null): El {
  const type = String(partial.type ?? existing?.type ?? 'rectangle') as string
  const base: El = {
    id: String(partial.id ?? existing?.id ?? newElementId()),
    type,
    x: num(partial.x, num(existing?.x, 0)),
    y: num(partial.y, num(existing?.y, 0)),
    width: num(partial.width, num(existing?.width, 120)),
    height: num(partial.height, num(existing?.height, 60)),
    angle: num(partial.angle, num(existing?.angle, 0)),
    seed: num(existing?.seed, Math.floor(Math.random() * 2 ** 31)),
    version: num(existing?.version, 0) + 1,
    groupIds: Array.isArray(existing?.groupIds) ? existing.groupIds : [],
    locked: existing?.locked === true ? true : existing?.locked === false ? false : partial.locked === true,
    ...STYLE,
  }
  for (const k of Object.keys(STYLE)) if (k in partial) base[k] = partial[k]
  for (const k of ['strokeColor', 'backgroundColor', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'opacity', 'rounded', 'locked', 'angle']) {
    if (k in partial) base[k] = partial[k]
  }
  if (type === 'text') {
    const text = String(partial.text ?? existing?.text ?? '')
    const fontSize = num(partial.fontSize, num(existing?.fontSize, 20))
    base.text = text
    base.fontSize = fontSize
    base.fontFamily = partial.fontFamily ?? existing?.fontFamily ?? 'hand'
    base.lineHeight = num(existing?.lineHeight, 1.25)
    setTextSize(base, text, fontSize)
    // a shape's label (canvas/types.ts containerId): the page wraps and places it in the shape
    const containerId = 'containerId' in partial ? partial.containerId : existing?.containerId
    if (typeof containerId === 'string' && containerId) {
      base.containerId = containerId
      base.verticalAlign = partial.verticalAlign ?? existing?.verticalAlign ?? 'middle'
      if (!('textAlign' in partial)) base.textAlign = existing?.textAlign ?? 'center'
    }
  } else if (type === 'arrow' || type === 'line') {
    base.points = Array.isArray(partial.points) ? partial.points : (existing?.points ?? [[0, 0], [120, 0]])
    base.startArrowhead = partial.startArrowhead ?? existing?.startArrowhead ?? null
    base.endArrowhead = partial.endArrowhead ?? existing?.endArrowhead ?? 'arrow'
    base.startBinding = existing?.startBinding ?? null
    base.endBinding = existing?.endBinding ?? null
  } else if (type === 'freedraw') {
    base.points = Array.isArray(partial.points) ? partial.points : (existing?.points ?? [])
    base.pressures = Array.isArray(existing?.pressures) ? existing.pressures : []
  }
  return base
}

/**
 * An estimate of a text element's box. The page measures the same text with the real fonts before it draws it
 * (renderer/boards/sync.ts applyRemote), so what the person sees is exact; this keeps the stored box close.
 */
export function setTextSize(el: El, text: string, fontSize: number) {
  const lines = text.split('\n')
  const widest = lines.reduce((n, l) => Math.max(n, l.length), 0)
  el.width = Math.max(fontSize * 0.6, Math.round(widest * fontSize * 0.58))
  el.height = Math.round(Math.max(1, lines.length) * fontSize * 1.25)
}

/** Live elements of a board, in draw order, with their z keys. */
export function readScene(store: BoardStore, boardId: string): { rev: number; rows: { z: string; el: El }[] } {
  const r = store.db.prepare('SELECT rev FROM boards WHERE id = ?').get(boardId) as { rev: number } | undefined
  if (!r) throw new Error('no such board: ' + boardId)
  const rows = store.db.prepare('SELECT z, data FROM elements WHERE board_id = ? AND deleted = 0 ORDER BY z').all(boardId) as { z: string; data: string }[]
  return { rev: r.rev, rows: rows.map((x) => ({ z: x.z, el: JSON.parse(x.data) as El })) }
}

export function getElement(store: BoardStore, boardId: string, id: string): El | null {
  const row = store.db.prepare('SELECT data FROM elements WHERE board_id = ? AND id = ? AND deleted = 0').get(boardId, id) as { data: string } | undefined
  return row ? (JSON.parse(row.data) as El) : null
}

/** A short name for an element in a sentence: "a text box saying “Retries: 3”", "a rectangle". */
export function describeElement(el: El): string {
  const kind = el.type === 'text' ? 'text box' : el.type === 'freedraw' ? 'drawing' : String(el.type)
  const text = typeof el.text === 'string' ? el.text.replace(/\s+/g, ' ').trim() : ''
  return text ? `a ${kind} saying “${text.length > 40 ? text.slice(0, 39) + '…' : text}”` : `a ${kind}`
}

/** The anchor a link keeps, so the link reads after the element is gone (docs/board-model.md §6). */
export function anchorOf(el: El, rev: number) {
  const text = typeof el.text === 'string' ? el.text.replace(/\s+/g, ' ').trim().slice(0, 120) : null
  return {
    type: String(el.type),
    bounds: { x: Math.round(num(el.x, 0)), y: Math.round(num(el.y, 0)), w: Math.round(num(el.width, 0)), h: Math.round(num(el.height, 0)) },
    text: text || null,
    rev,
  }
}

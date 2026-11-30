// Board elements written by an agent, in friday's own model (src/renderer/canvas/types.ts). An agent gives the fields it
// means (a type, a position, a label); this fills the rest with the same defaults a person's tool uses
// (renderer/canvas/editor.ts DEFAULT_STYLE), so an agent's rectangle looks like a drawn one. Text is the exception:
// a person writes in the hand font, an agent in the normal font, and code in monospace (codeText.ts).
import { randomBytes } from 'node:crypto'
import type { BoardStore } from '../boards/store'
import { codeOf } from './codeText'
import { isWebUrl, parseLink } from '../../shared/webEmbed'

type El = Record<string, unknown>

const STYLE = {
  strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid',
  roughness: 1, opacity: 100, rounded: true, fontSize: 20, fontFamily: 'normal', textAlign: 'left',
}

export const newElementId = () => 'a' + Date.now().toString(36) + randomBytes(4).toString('hex')

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

const BINDABLE = new Set(['rectangle', 'diamond', 'ellipse', 'text', 'image', 'file', 'graph', 'matrix', 'notebook', 'notebook-output', 'web'])

/**
 * An arrow end's binding (canvas/types.ts Binding), or null when it is not one. live maps the id of each element that is
 * on the board once the patch lands to its type: a binding to an element that is not there, or that no arrow can bind
 * to, is dropped. Without live only the shape of the binding is checked.
 */
function normalizeBinding(v: unknown, self: string, live: ReadonlyMap<string, string> | undefined): El | null {
  if (!v || typeof v !== 'object') return null
  const b = v as El
  const target = b.elementId
  if (typeof target !== 'string' || target === self) return null
  if (live && !BINDABLE.has(live.get(target) ?? '')) return null
  const fp = b.fixedPoint
  if (!Array.isArray(fp) || fp.length !== 2 || !fp.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  return { elementId: target, fixedPoint: [fp[0], fp[1]], mode: b.mode === 'inside' ? 'inside' : 'orbit' }
}

const groupIdsOf = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((g) => typeof g === 'string' && g.length > 0 && g.length <= 128) ? v.slice(0, 32) : null

/**
 * A complete element from an agent's partial one. existing: the stored element when the patch updates one. live: the
 * id and type of every element on the board after the patch, to check arrow bindings against.
 */
export function normalizeElement(partial: El, existing: El | null, live?: ReadonlyMap<string, string>): El {
  const type = String(partial.type ?? existing?.type ?? 'rectangle') as string
  const base: El = {
    id: String(partial.id ?? existing?.id ?? newElementId()),
    type,
    x: num(partial.x, num(existing?.x, 0)),
    y: num(partial.y, num(existing?.y, 0)),
    width: num(partial.width, num(existing?.width, 120)),
    height: num(partial.height, num(existing?.height, 60)),
    angle: num(partial.angle, num(existing?.angle, 0)),
    seed: num(partial.seed, num(existing?.seed, Math.floor(Math.random() * 2 ** 31))),
    version: num(existing?.version, 0) + 1,
    groupIds: groupIdsOf(partial.groupIds) ?? groupIdsOf(existing?.groupIds) ?? [],
    locked: existing?.locked === true ? true : existing?.locked === false ? false : partial.locked === true,
    ...STYLE,
  }
  for (const k of Object.keys(STYLE)) if (k in partial) base[k] = partial[k]
  for (const k of ['strokeColor', 'backgroundColor', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'opacity', 'rounded', 'locked', 'angle']) {
    if (k in partial) base[k] = partial[k]
  }
  if (type === 'text') {
    const code = codeOf(partial)
    const text = code ? code.code : String(partial.text ?? existing?.text ?? '')
    const fontSize = num(partial.fontSize, num(existing?.fontSize, 20))
    base.text = text
    base.fontSize = fontSize
    // code is monospace; else the font the agent names, else the one the text has (a person's stays hand), else normal
    const named = partial.fontFamily === 'normal' || partial.fontFamily === 'hand' ? partial.fontFamily : null
    base.fontFamily = code ? 'code' : named ?? existing?.fontFamily ?? 'normal'
    base.lineHeight = num(existing?.lineHeight, 1.25)
    // a width or height the agent gives is kept; one it does not give is estimated only when the text changed
    const unchanged = existing?.text === text && existing?.fontSize === fontSize
    const size = textSize(text, fontSize)
    if (typeof partial.width !== 'number' && !unchanged) base.width = size.width
    if (typeof partial.height !== 'number' && !unchanged) base.height = size.height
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
    // null is a choice (a plain line), so only a missing field takes the default
    base.endArrowhead = 'endArrowhead' in partial ? partial.endArrowhead ?? null : existing?.endArrowhead ?? 'arrow'
    for (const k of ['startBinding', 'endBinding'] as const) base[k] = normalizeBinding(k in partial ? partial[k] : existing?.[k], String(base.id), live)
  } else if (type === 'image') {
    // an image keeps its file and record: an agent moves, resizes or deletes it, and cannot point it at other bytes
    for (const k of ['fileId', 'status', 'scale', 'name', 'mimeType', 'sizeBytes']) base[k] = existing?.[k] ?? partial[k] ?? null
    base.strokeColor = 'transparent'
    base.backgroundColor = 'transparent'
  } else if (type === 'file') {
    // a file card keeps its file and record, as an image does
    for (const k of ['fileId', 'kind', 'name', 'mimeType', 'sizeBytes', 'pages', 'rendered', 'page', 'via']) base[k] = existing?.[k] ?? partial[k] ?? null
  } else if (type === 'graph' || type === 'matrix') {
    // a graph keeps its spec and what the person set in it (sliders, dragged points) when an agent moves or resizes it
    base.spec = partial.spec ?? existing?.spec ?? null
    if (type === 'graph') base.state = 'state' in partial ? partial.state : existing?.state
    base.strokeColor = 'transparent'
  } else if (type === 'notebook') {
    // a notebook card keeps the notebook it shows (its .ipynb lives in main); only the title follows a rename
    for (const k of ['notebookId', 'path']) base[k] = existing?.[k] ?? (typeof partial[k] === 'string' ? partial[k] : '')
    base.title = typeof partial.title === 'string' ? partial.title : typeof existing?.title === 'string' ? existing.title : 'Untitled notebook'
    if (typeof existing?.scale === 'number') base.scale = existing.scale
    base.strokeColor = 'transparent'
    base.backgroundColor = 'transparent'
  } else if (type === 'notebook-output') {
    for (const k of ['notebookId', 'cellId']) base[k] = existing?.[k] ?? (typeof partial[k] === 'string' ? partial[k] : '')
  } else if (type === 'web') {
    // a web element's address is http(s) only; an agent may add one or move it, and its kind follows the address
    const url = isWebUrl(partial.url) ? partial.url : isWebUrl(existing?.url) ? existing.url : ''
    base.url = url
    base.kind = (url && parseLink(url)?.kind) || 'page'
    base.title = existing?.url === url ? existing?.title ?? null : null
    if (existing?.url === url && typeof existing?.videoTime === 'number') base.videoTime = existing.videoTime
    if (typeof existing?.pageZoom === 'number') base.pageZoom = existing.pageZoom
    base.strokeColor = 'transparent'
    base.backgroundColor = 'transparent'
  } else if (type === 'freedraw') {
    base.points = Array.isArray(partial.points) ? partial.points : (existing?.points ?? [])
    base.pressures = Array.isArray(existing?.pressures) ? existing.pressures : []
  }
  return base
}

/**
 * An estimate of a text element's box, for text the agent gave no size for. The main process has no fonts to measure
 * with. The page measures the same text with the real fonts before it draws it (renderer/boards/sync.ts), when it opens
 * the board and when an agent changes it, so what the person sees is exact; this keeps the stored box close.
 */
export function textSize(text: string, fontSize: number) {
  const lines = text.split('\n')
  const widest = lines.reduce((n, l) => Math.max(n, l.length), 0)
  return { width: Math.max(fontSize * 0.6, Math.round(widest * fontSize * 0.58)), height: Math.round(Math.max(1, lines.length) * fontSize * 1.25) }
}

export const setTextSize = (el: El, text: string, fontSize: number) => Object.assign(el, textSize(text, fontSize))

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

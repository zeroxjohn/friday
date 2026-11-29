import type { PatchArgs, ProjectSummary } from '../../bridge/types'
import { CHANNELS } from '../../bridge/channels.mjs'
import { SEEDS, type SeedName } from '../../shared/seeds'
import { any, handle, on } from '../ipc'
import { MAX_TITLE, type BoardStore } from './store'

const B = CHANNELS.boards
const ELEMENT_TYPES = new Set(['rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw', 'text', 'image', 'file', 'graph', 'matrix', 'notebook', 'notebook-output', 'web'])
const MAX_ELEMENTS = 100_000
const MAX_THUMBNAIL = 256 * 1024

const obj = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a)
const isId = (a: unknown): a is string => typeof a === 'string' && /^[0-9a-z]{1,40}$/.test(a)
const isTitle = (a: unknown): a is string => typeof a === 'string' && a.length <= MAX_TITLE * 4
const isKey = (a: unknown): a is string => typeof a === 'string' && /^[0-9A-Za-z]{1,512}$/.test(a) && !a.endsWith('0')
const isViewport = (v: unknown) => v == null || (obj(v) && [v.scrollX, v.scrollY, v.zoom].every((n) => typeof n === 'number' && isFinite(n)))
/** An element as the page sends it: friday's model (canvas/types.ts). Other fields pass through untouched. */
const isElement = (e: unknown): e is Record<string, unknown> =>
  obj(e) && typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 128 && ELEMENT_TYPES.has(e.type as string) &&
  [e.x, e.y, e.width, e.height].every((n) => typeof n === 'number' && isFinite(n))
const isElements = (a: unknown): a is Record<string, unknown>[] => Array.isArray(a) && a.length <= MAX_ELEMENTS && a.every(isElement)

const isPatch = (a: unknown): a is PatchArgs =>
  obj(a) && isId(a.id) && Number.isInteger(a.baseRev) && Array.isArray(a.put) && Array.isArray(a.del) &&
  a.put.length + a.del.length <= MAX_ELEMENTS &&
  a.put.every((p) => obj(p) && typeof p.id === 'string' && isKey(p.z) && isElement(p.el) && p.el.id === p.id) &&
  a.del.every((id) => typeof id === 'string' && id.length <= 128) &&
  (a.activity === undefined || (typeof a.activity === 'string' && a.activity.length <= 500)) &&
  (a.actor === undefined || a.actor === 'user') &&
  (a.commandId === undefined || (typeof a.commandId === 'string' && a.commandId.length <= 64))

const isCreate = (a: unknown): a is { title?: string; elements?: Record<string, unknown>[]; viewport?: unknown; source?: string; activity?: string } =>
  obj(a) && (a.title === undefined || isTitle(a.title)) && (a.elements === undefined || isElements(a.elements)) && isViewport(a.viewport) &&
  (a.source === undefined || ['new', 'friday-file', 'excalidraw-file', 'drop', 'seed:architecture'].includes(a.source as string)) &&
  (a.activity === undefined || (typeof a.activity === 'string' && a.activity.length <= 500))

const isSeed = (a: unknown): a is SeedName => typeof a === 'string' && Object.hasOwn(SEEDS, a)
const isReseed = (a: unknown): a is { name: SeedName; id: string; elements: Record<string, unknown>[] } =>
  obj(a) && isSeed(a.name) && isId(a.id) && isElements(a.elements)
const isRename = (a: unknown): a is { id: string; title: string } => obj(a) && isId(a.id) && isTitle(a.title)
const isView = (a: unknown): a is { id: string; viewport: unknown; thumbnail?: Uint8Array } =>
  obj(a) && isId(a.id) && isViewport(a.viewport) && (a.thumbnail === undefined || (a.thumbnail instanceof Uint8Array && a.thumbnail.byteLength <= MAX_THUMBNAIL))
const isAutosave = (a: unknown): a is { title: string; elements: Record<string, unknown>[]; viewport?: unknown } =>
  obj(a) && isTitle(a.title) && isElements(a.elements) && isViewport(a.viewport)

/** The boards bridge. Every handler goes through ipc.ts: sender and origin checked, then the input validated. */
export function registerBoards(store: () => BoardStore, onFlushed: () => void, projects: () => Promise<ProjectSummary[]> = async () => [], opened: (id: string) => void = () => {}) {
  handle(B.list, any, async () => ({ ...store().list(), activeId: store().getSetting('active_board'), projects: await projects() }))
  handle(B.create, isCreate, (a) => store().create(a))
  handle(B.open, isId, (id) => {
    const board = store().open(id)
    opened(id)
    return board
  })
  handle(B.rename, isRename, (a) => store().rename(a.id, a.title))
  handle(B.duplicate, isId, (id) => store().duplicate(id))
  handle(B.trash, isId, (id) => (store().trash(id), true))
  handle(B.restore, isId, (id) => store().restore(id))
  handle(B.seed, isSeed, (name) => store().seed(name))
  handle(B.reseed, isReseed, (a) => store().reseed(a.name, a.id, a.elements))
  handle(B.purge, isId, (id) => (store().purge(id), true))
  handle(B.patch, isPatch, (a) => store().patch(a))
  on(B.setView, isView, (a) => store().setView(a.id, a.viewport, a.thumbnail))
  handle(B.importAutosave, isAutosave, (a) => store().importAutosave(a))
  on(B.flushed, any, onFlushed)
}

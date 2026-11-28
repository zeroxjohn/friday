import { CHANNELS } from '../../bridge/channels.mjs'
import { handle } from '../ipc'
import type { CoordinatorService } from './service'
import type { ModelRoles } from '../../shared/roles'
import { isVideoNow, type VideoNow } from '../../shared/webEmbed'
import type { NotebookAskScope } from '../../shared/notebook'

const C = CHANNELS.coordinator
const obj = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a)
const isBoardId = (a: unknown): a is string => typeof a === 'string' && a.length > 0 && a.length <= 64
const isPair = (a: unknown, min: number): a is [number, number] =>
  Array.isArray(a) && a.length === 2 && a.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= min && Math.abs(n) < 1e7)
const isVideos = (v: unknown): v is Record<string, VideoNow> => obj(v) && Object.keys(v).length <= 50 && Object.entries(v).every(([k, x]) => k.length <= 64 && isVideoNow(x))
const isId = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 128
const isLine = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 1e6
export const isNotebookScope = (v: unknown): v is NotebookAskScope =>
  obj(v) && isId(v.notebookId) && Array.isArray(v.cellIds) && v.cellIds.length > 0 && v.cellIds.length <= 200 && v.cellIds.every(isId) &&
  (v.part === 'source' || v.part === 'output') && typeof v.text === 'string' && v.text.length <= 64 * 1024 &&
  (v.lines === null || (Array.isArray(v.lines) && v.lines.length === 2 && v.lines.every(isLine) && v.lines[0] <= v.lines[1]))
const isScale = (s: unknown) => s === undefined || (typeof s === 'number' && s >= 0.25 && s <= 6)
const isSend = (a: unknown): a is { boardId: string; text: string; selection?: string[]; cardId?: string; videos?: Record<string, VideoNow>; notebook?: NotebookAskScope; scale?: number } =>
  obj(a) && isBoardId(a.boardId) && typeof a.text === 'string' && a.text.length <= 32 * 1024 && (a.cardId === undefined || isBoardId(a.cardId)) &&
  (a.selection === undefined || (Array.isArray(a.selection) && a.selection.length <= 500 && a.selection.every((s) => typeof s === 'string' && s.length <= 64))) &&
  (a.videos === undefined || isVideos(a.videos)) && (a.notebook === undefined || isNotebookScope(a.notebook)) && isScale(a.scale)

/** The coordinator bridge (AI step 1). Events go to the page on CHANNELS.coordinator.event (ServiceDeps.emit in index.ts). */
export function registerCoordinator(agent: () => CoordinatorService) {
  handle(C.open, isBoardId, (id) => agent().open(id))
  handle(C.send, isSend, (a) => agent().send({ boardId: a.boardId, text: a.text, selection: a.selection, cardId: a.cardId, videos: a.videos, notebook: a.notebook, scale: a.scale }))
  handle(C.interrupt, isBoardId, (id) => agent().interrupt(id))
  handle(C.dismissCard, isBoardId, (id) => agent().dismissCard(id))
  handle(C.showCard, isBoardId, (id) => agent().showCard(id))
  handle(C.deleteCard, isBoardId, (id) => agent().deleteCard(id))
  handle(C.roles, (a: unknown): a is undefined => a === undefined, () => agent().roles())
  handle(C.setRoles, obj, (a) => agent().setRoles(a as Partial<ModelRoles>))
  handle(C.moveCard, (a: unknown): a is { cardId: string; at: [number, number] } => obj(a) && isBoardId(a.cardId) && isPair(a.at, -1e7),
    (a) => agent().moveCard({ cardId: a.cardId, at: a.at }))
  handle(C.resizeCard, (a: unknown): a is { cardId: string; at: [number, number]; size: [number, number]; scale?: number } => obj(a) && isBoardId(a.cardId) && isPair(a.at, -1e7) && isPair(a.size, 1) &&
    isScale(a.scale),
    (a) => agent().resizeCard({ cardId: a.cardId, at: a.at, size: a.size, scale: a.scale }))
}

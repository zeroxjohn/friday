import { CHANNELS } from '../../bridge/channels.mjs'
import { handle } from '../ipc'
import type { CoordinatorService } from './service'
import type { ModelRoles } from '../../shared/roles'
import { isVideoNow, type VideoNow } from '../../shared/webEmbed'

const C = CHANNELS.coordinator
const obj = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a)
const isBoardId = (a: unknown): a is string => typeof a === 'string' && a.length > 0 && a.length <= 64
const isPair = (a: unknown, min: number): a is [number, number] =>
  Array.isArray(a) && a.length === 2 && a.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= min && Math.abs(n) < 1e7)
const isVideos = (v: unknown): v is Record<string, VideoNow> => obj(v) && Object.keys(v).length <= 50 && Object.entries(v).every(([k, x]) => k.length <= 64 && isVideoNow(x))
const isSend = (a: unknown): a is { boardId: string; text: string; selection?: string[]; cardId?: string; videos?: Record<string, VideoNow> } =>
  obj(a) && isBoardId(a.boardId) && typeof a.text === 'string' && a.text.length <= 32 * 1024 && (a.cardId === undefined || isBoardId(a.cardId)) &&
  (a.selection === undefined || (Array.isArray(a.selection) && a.selection.length <= 500 && a.selection.every((s) => typeof s === 'string' && s.length <= 64))) &&
  (a.videos === undefined || isVideos(a.videos))

/** The coordinator bridge (AI step 1). Events go to the page on CHANNELS.coordinator.event (ServiceDeps.emit in index.ts). */
export function registerCoordinator(agent: () => CoordinatorService) {
  handle(C.open, isBoardId, (id) => agent().open(id))
  handle(C.send, isSend, (a) => agent().send({ boardId: a.boardId, text: a.text, selection: a.selection, cardId: a.cardId, videos: a.videos }))
  handle(C.interrupt, isBoardId, (id) => agent().interrupt(id))
  handle(C.dismissCard, isBoardId, (id) => agent().dismissCard(id))
  handle(C.showCard, isBoardId, (id) => agent().showCard(id))
  handle(C.roles, (a: unknown): a is undefined => a === undefined, () => agent().roles())
  handle(C.setRoles, obj, (a) => agent().setRoles(a as Partial<ModelRoles>))
  handle(C.moveCard, (a: unknown): a is { cardId: string; at: [number, number] } => obj(a) && isBoardId(a.cardId) && isPair(a.at, -1e7),
    (a) => agent().moveCard({ cardId: a.cardId, at: a.at }))
  handle(C.resizeCard, (a: unknown): a is { cardId: string; at: [number, number]; size: [number, number]; scale?: number } => obj(a) && isBoardId(a.cardId) && isPair(a.at, -1e7) && isPair(a.size, 1) &&
    (a.scale === undefined || (typeof a.scale === 'number' && a.scale >= 0.25 && a.scale <= 6)),
    (a) => agent().resizeCard({ cardId: a.cardId, at: a.at, size: a.size, scale: a.scale }))
}

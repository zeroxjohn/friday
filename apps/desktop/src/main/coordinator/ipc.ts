import type { ApprovalDecision, PermissionMode, ProviderId } from '../../bridge/types'
import { CHANNELS } from '../../bridge/channels.mjs'
import { any, handle } from '../ipc'
import { PROVIDERS } from '../providers/registry'
import type { CoordinatorService } from './service'

const C = CHANNELS.coordinator
const obj = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a)
const isBoardId = (a: unknown): a is string => typeof a === 'string' && /^[0-9a-z]{1,40}$/.test(a)
const isProvider = (a: unknown): a is ProviderId => PROVIDERS.includes(a as ProviderId)
const isMode = (a: unknown): a is PermissionMode => a === 'ask' || a === 'accept-edits' || a === 'full-access'
const isDecision = (a: unknown): a is ApprovalDecision => a === 'allow' || a === 'allow-session' || a === 'deny'
const isSend = (a: unknown): a is { boardId: string; text: string; selection?: string[] } =>
  obj(a) && isBoardId(a.boardId) && typeof a.text === 'string' && a.text.length <= 20_000 &&
  (a.selection === undefined || (Array.isArray(a.selection) && a.selection.length <= 200 && a.selection.every((s) => typeof s === 'string' && s.length <= 128)))
const isAnswer = (a: unknown): a is { approvalId: string; decision: ApprovalDecision } =>
  obj(a) && typeof a.approvalId === 'string' && a.approvalId.length <= 128 && isDecision(a.decision)
const isConfigure = (a: unknown): a is { boardId: string; provider?: ProviderId; model?: string | null; permissionMode?: PermissionMode } =>
  obj(a) && isBoardId(a.boardId) && (a.provider === undefined || isProvider(a.provider)) &&
  (a.model === undefined || a.model === null || (typeof a.model === 'string' && a.model.length <= 200)) &&
  (a.permissionMode === undefined || isMode(a.permissionMode))
const isSettings = (a: unknown): a is { claudeEntrypoint?: boolean } => obj(a) && (a.claudeEntrypoint === undefined || typeof a.claudeEntrypoint === 'boolean')

/** The coordinator bridge: one chat per board. Every handler goes through ipc.ts: sender checked, then the input. */
export function registerCoordinator(service: () => CoordinatorService) {
  handle(C.open, isBoardId, (boardId) => service().open(boardId))
  handle(C.send, isSend, (a) => service().send(a))
  handle(C.interrupt, isBoardId, (boardId) => service().interrupt(boardId))
  handle(C.answer, isAnswer, (a) => service().answer(a))
  handle(C.configure, isConfigure, (a) => service().configure(a))
  handle(C.models, isProvider, (p) => service().models(p))
  handle(C.settings, any, () => service().settings())
  handle(C.setSettings, isSettings, (s) => service().setSettings(s))
}

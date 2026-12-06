import type { ModelOption, ProviderId } from '../../bridge/types'
import { CHANNELS } from '../../bridge/channels.mjs'
import { any, handle, on } from '../ipc'
import { PROVIDERS, type ProviderRegistry } from './registry'

const P = CHANNELS.providers
const obj = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a)
const isProvider = (a: unknown): a is ProviderId => PROVIDERS.includes(a as ProviderId)
const isTerminalId = (a: unknown): a is string => typeof a === 'string' && /^[a-z]+-\d{1,9}$/.test(a)
const isSize = (n: unknown) => Number.isInteger(n) && (n as number) >= 2 && (n as number) <= 500
const isLogin = (a: unknown): a is { id: ProviderId; cols: number; rows: number } => obj(a) && isProvider(a.id) && isSize(a.cols) && isSize(a.rows)
const isSetPath = (a: unknown): a is { id: ProviderId; path: string | null } =>
  obj(a) && isProvider(a.id) && (a.path === null || (typeof a.path === 'string' && a.path.length <= 1024))
const isInput = (a: unknown): a is { terminalId: string; data: string } => obj(a) && isTerminalId(a.terminalId) && typeof a.data === 'string' && a.data.length <= 64 * 1024
const isResize = (a: unknown): a is { terminalId: string; cols: number; rows: number } => obj(a) && isTerminalId(a.terminalId) && isSize(a.cols) && isSize(a.rows)

/** The providers bridge. Every handler goes through ipc.ts: sender and origin checked, then the input validated. */
export function registerProviders(reg: () => ProviderRegistry, models?: (id: ProviderId) => Promise<ModelOption[]>) {
  handle(P.list, any, () => reg().list())
  handle(P.check, (a: unknown): a is ProviderId | 'all' => a === 'all' || isProvider(a), (id) =>
    Promise.all((id === 'all' ? PROVIDERS : [id]).map((p) => reg().check(p))))
  handle(P.login, isLogin, (a) => reg().login(a.id, a.cols, a.rows))
  handle(P.logout, isProvider, (id) => reg().logout(id))
  handle(P.setPath, isSetPath, (a) => reg().setPath(a.id, a.path))
  handle(P.models, isProvider, (id) => (models ? models(id) : Promise.resolve([{ id: null, label: 'Default', description: null }])))
  on(P.input, isInput, (a) => reg().terminals.write(a.terminalId, a.data))
  on(P.resize, isResize, (a) => reg().terminals.resize(a.terminalId, a.cols, a.rows))
  handle(P.cancel, isTerminalId, (id) => reg().terminals.kill(id))
}

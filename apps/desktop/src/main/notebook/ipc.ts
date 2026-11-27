// The page's notebook bridge (window.fridayDesktop.notebook) onto the NotebookApi.
import type { BrowserWindow } from 'electron'
import { CHANNELS } from '../../bridge/channels.mjs'
import type { CellPatch } from '../../shared/notebook'
import { handle, isString } from '../ipc'
import type { NotebookApi } from './api'

const N = CHANNELS.notebook
const obj = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a)
const str = (a: Record<string, unknown>, ...keys: string[]) => keys.every((k) => typeof a[k] === 'string')

export function registerNotebook(api: NotebookApi, win: () => BrowserWindow | null) {
  handle(N.create, (a): a is { boardId: string; title?: string } => obj(a) && str(a, 'boardId') && (a.title === undefined || typeof a.title === 'string'),
    (a) => api.create(a))
  handle(N.open, isString, (id) => api.open(id))
  handle(N.patch, (a): a is { notebookId: string; patch: CellPatch } => obj(a) && str(a, 'notebookId') && obj(a.patch) && typeof a.patch.op === 'string',
    (a) => api.patch(a.notebookId, a.patch, 'page'))
  handle(N.run, (a): a is { boardId: string; notebookId: string; cellId: string } => obj(a) && str(a, 'boardId', 'notebookId', 'cellId'), (a) => api.run(a))
  handle(N.interrupt, isString, (id) => api.interrupt(id))
  handle(N.restart, isString, (id) => api.restart(id))
  handle(N.complete, (a): a is { boardId: string; code: string; cursor: number } => obj(a) && str(a, 'boardId', 'code') && typeof a.cursor === 'number',
    (a) => api.complete(a))
  handle(N.env, isString, (id) => api.env(id))
  handle(N.install, (a): a is { boardId: string; packages: string[] } =>
    obj(a) && str(a, 'boardId') && Array.isArray(a.packages) && a.packages.length > 0 && a.packages.every((p) => typeof p === 'string' && /^[A-Za-z0-9_.\-\[\],<>=!~ ]{1,100}$/.test(p)),
    (a) => api.install(a))
  handle(N.setOwnEnv, (a): a is { boardId: string; own: boolean } => obj(a) && str(a, 'boardId') && typeof a.own === 'boolean', (a) => api.setOwnEnv(a))
  return api.onEvent((e) => win()?.webContents.send(N.event, e))
}

// The page's notebook bridge (window.fridayDesktop.notebook) onto the NotebookApi.
import type { BrowserWindow } from 'electron'
import { CHANNELS } from '../../bridge/channels.mjs'
import type { CellPatch, NotebookEvent } from '../../shared/notebook'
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
  // A loop that prints sends thousands of stream events. Streams of one name for one cell are joined into one event, as the
  // page's appendOutput would join them, and sent at most every 16 ms. Any other event sends the pending ones first, so
  // the order the page sees does not change, and a cell's finish (its 'doc' and 'cell' events) is never held back.
  const pending = new Map<string, Extract<NotebookEvent, { type: 'output' }>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const send = (e: NotebookEvent) => win()?.webContents.send(N.event, e)
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    const events = [...pending.values()]
    pending.clear()
    for (const e of events) send(e)
  }
  const off = api.onEvent((e) => {
    if (e.type !== 'output' || e.output.output_type !== 'stream') {
      flush()
      send(e)
      return
    }
    const key = e.notebookId + '/' + e.cellId
    const held = pending.get(key)
    if (held?.output.output_type === 'stream' && !e.clear && held.output.name === e.output.name) {
      pending.set(key, { ...held, output: { ...held.output, text: held.output.text + e.output.text } })
      return
    }
    flush()
    pending.set(key, e)
    timer = setTimeout(flush, 16)
  })
  return () => {
    off()
    flush()
  }
}

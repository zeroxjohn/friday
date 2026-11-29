import type { z } from 'zod'
import { LibraryResponse, PROTOCOL, PROTOCOL_HEADER, PullResponse, PushResponse, SyncError, type SyncErrorCode } from '@friday/sync'

/**
 * One sync call's outcome, decided here once; the engine switches on it and never reads a Response.
 * offline: the network, a 5xx or a 429, so the same request can be sent again later. rejected: a refusal that
 * sending the same request again cannot fix.
 */
export type Result<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'offline' }
  | { kind: 'unauthorized' }
  | { kind: 'upgrade-required' }
  | { kind: 'rejected'; code: SyncErrorCode }

/** apiFetch in the app (Chromium's network stack: Node's fetch cannot reach friday-api from every network); a fake Worker in tests. */
export type Fetch = (input: URL, init?: RequestInit) => Promise<Response>

/** friday-api's three sync routes (docs/sync.md 2.1). Every answer is parsed with the protocol's schemas here and nowhere else. */
export class SyncClient {
  constructor(private api: string, private fetch: Fetch) {}

  push(token: string, boardId: string, body: string) {
    return this.call(PushResponse, token, `/v1/boards/${encodeURIComponent(boardId)}/push`, { method: 'POST', body, headers: { 'content-type': 'application/json' } })
  }

  pull(token: string, boardId: string, after: number) {
    return this.call(PullResponse, token, `/v1/boards/${encodeURIComponent(boardId)}/pull?after=${after}`)
  }

  library(token: string) {
    return this.call(LibraryResponse, token, '/v1/library')
  }

  private async call<T>(schema: z.ZodType<T>, token: string, path: string, init: RequestInit = {}): Promise<Result<T>> {
    let res: Response
    let body: unknown
    try {
      res = await this.fetch(new URL(path, this.api), { ...init, headers: { ...init.headers, authorization: 'Bearer ' + token, [PROTOCOL_HEADER]: String(PROTOCOL) } })
      if (res.status >= 500 || res.status === 429) return { kind: 'offline' }
      body = await res.json().catch(() => null)
    } catch {
      return { kind: 'offline' }
    }
    if (res.ok) {
      const v = schema.safeParse(body)
      if (v.success) return { kind: 'ok', value: v.data }
      // a cut-off answer or a server we do not understand: keep what is pending and ask again later
      console.error('[friday] sync: ' + path + ' answered something this build cannot read', v.error.issues.slice(0, 3))
      return { kind: 'offline' }
    }
    const code = SyncError.safeParse(body).data?.error.code
    if (res.status === 401 || code === 'unauthorized') return { kind: 'unauthorized' }
    if (res.status === 426 || code === 'upgrade-required') return { kind: 'upgrade-required' }
    return { kind: 'rejected', code: code ?? 'bad-request' }
  }
}

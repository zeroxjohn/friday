import type { z } from 'zod'
import {
  FilesCheckResponse, FileStored, LibraryResponse, PROTOCOL, PROTOCOL_HEADER, PullResponse, PushResponse, SyncError,
  type FileName, type FileTarget, type SyncErrorCode,
} from '@friday/sync'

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
type Failure = Exclude<Result<never>, { kind: 'ok' }>

/** apiFetch in the app (Chromium's network stack: Node's fetch cannot reach friday-api from every network); a fake Worker in tests. */
export type Fetch = (input: URL, init?: RequestInit) => Promise<Response>

/** friday-api's sync routes (docs/sync.md 2.1 and 2.6). Every answer is parsed with the protocol's schemas here and nowhere else. */
export class SyncClient {
  constructor(private api: string, private fetch: Fetch) {}

  push(token: string, boardId: string, body: string) {
    return this.json(PushResponse, token, this.at(`/v1/boards/${encodeURIComponent(boardId)}/push`), { method: 'POST', body, headers: { 'content-type': 'application/json' } })
  }

  pull(token: string, boardId: string, after: number) {
    return this.json(PullResponse, token, this.at(`/v1/boards/${encodeURIComponent(boardId)}/pull?after=${after}`))
  }

  library(token: string) {
    return this.json(LibraryResponse, token, this.at('/v1/library'))
  }

  /** Which of these names the server lacks, and where to send each. */
  check(token: string, names: FileName[]) {
    return this.json(FilesCheckResponse, token, this.at('/v1/files/check'), { method: 'POST', body: JSON.stringify({ names }), headers: { 'content-type': 'application/json' } })
  }

  /**
   * One file to the url its check gave, which is opaque: today the Worker, later a presigned R2 URL, so the token goes
   * only to the API's own origin. A Blob body has a known size, so net.fetch sends a content-length (the Worker
   * answers 411 to a chunked body).
   */
  put(token: string, target: FileTarget, body: Blob) {
    const url = new URL(target.url)
    return this.json(FileStored, url.origin === new URL(this.api).origin ? token : null, url, { method: target.method, body })
  }

  /** A file's bytes, as they arrive. */
  async get(token: string, name: FileName): Promise<Result<ReadableStream<Uint8Array>>> {
    const res = await this.send(token, this.at('/v1/files/' + name), {})
    if (!(res instanceof Response)) return res
    return res.body ? { kind: 'ok', value: res.body } : { kind: 'offline' }
  }

  private at(path: string) {
    return new URL(path, this.api)
  }

  private async json<T>(schema: z.ZodType<T>, token: string | null, url: URL, init: RequestInit = {}): Promise<Result<T>> {
    const res = await this.send(token, url, init)
    if (!(res instanceof Response)) return res
    const v = schema.safeParse(await res.json().catch(() => null))
    if (v.success) return { kind: 'ok', value: v.data }
    // a cut-off answer or a server we do not understand: keep what is pending and ask again later
    console.error('[friday] sync: ' + url.pathname + ' answered something this build cannot read', v.error.issues.slice(0, 3))
    return { kind: 'offline' }
  }

  /** The request, with the account's token and the protocol only for the API's own origin. A Response means 2xx. */
  private async send(token: string | null, url: URL, init: RequestInit): Promise<Response | Failure> {
    let res: Response
    let body: unknown
    try {
      const own: Record<string, string> = token === null ? {} : { authorization: 'Bearer ' + token, [PROTOCOL_HEADER]: String(PROTOCOL) }
      res = await this.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), ...own } })
      if (res.status >= 500 || res.status === 429) return { kind: 'offline' }
      if (res.ok) return res
      body = await res.json().catch(() => null)
    } catch {
      return { kind: 'offline' }
    }
    const code = SyncError.safeParse(body).data?.error.code
    if (res.status === 401 || code === 'unauthorized') return { kind: 'unauthorized' }
    if (res.status === 426 || code === 'upgrade-required') return { kind: 'upgrade-required' }
    // Cloudflare's own 413 (a body over the zone's limit, before the Worker runs) is not a SyncError: it is too large too
    if (res.status === 413) return { kind: 'rejected', code: code === 'quota' ? 'quota' : 'too-large' }
    return { kind: 'rejected', code: code ?? 'bad-request' }
  }
}

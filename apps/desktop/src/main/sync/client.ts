import type { z } from 'zod'
import {
  FilesCheckResponse, FileStored, LibraryResponse, PROTOCOL, PROTOCOL_HEADER, PullResponse, PushResponse, SyncError,
  type FileName, type FileTarget, type FileToSend, type SyncErrorCode,
} from '@friday/sync'
import { nodeUpload, type Source, type Upload } from './upload'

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
  constructor(private api: string, private fetch: Fetch, private transfer: Upload = nodeUpload) {}

  push(token: string, boardId: string, body: string) {
    return this.json(PushResponse, token, this.at(`/v1/boards/${encodeURIComponent(boardId)}/push`), { method: 'POST', body, headers: { 'content-type': 'application/json' } })
  }

  pull(token: string, boardId: string, after: number) {
    return this.json(PullResponse, token, this.at(`/v1/boards/${encodeURIComponent(boardId)}/pull?after=${after}`))
  }

  library(token: string) {
    return this.json(LibraryResponse, token, this.at('/v1/library'))
  }

  /**
   * Which of these files the server lacks, and where to send each: a presigned url when the server has R2 keys. With a
   * shared board (docs/share-v2.md): missing only when nobody on the board has it; the targets are still this account's own space.
   */
  check(token: string, files: FileToSend[], boardId: string | null = null) {
    const path = boardId === null ? '/v1/files/check' : `/v1/boards/${encodeURIComponent(boardId)}/files/check`
    return this.json(FilesCheckResponse, token, this.at(path), { method: 'POST', body: JSON.stringify({ files }), headers: { 'content-type': 'application/json' } })
  }

  /**
   * One file to a target with no headers: the Worker's own PUT, with the token only when the url is on the API's own
   * origin. A Blob body has a known size, so net.fetch sends a content-length (the Worker answers 411 to a chunked body).
   */
  put(token: string, target: FileTarget, body: Blob) {
    const url = new URL(target.url)
    return this.json(FileStored, url.origin === new URL(this.api).origin ? token : null, url, { method: target.method, body })
  }

  /**
   * One file to a presigned url, streamed (upload.ts), with exactly the headers the target names and never the token.
   * R2 answers 403 to an expired url or a changed body length, 400 to bytes that do not hash to the signed sha256.
   */
  async upload(target: FileTarget & { headers: Record<string, string> }, body: Source): Promise<Result<null>> {
    let res: { status: number; text: string }
    try {
      res = await this.transfer(new URL(target.url), target.headers, body)
    } catch {
      return { kind: 'offline' }
    }
    if (res.status >= 200 && res.status < 300) return { kind: 'ok', value: null }
    if (res.status >= 500 || res.status === 429) return { kind: 'offline' }
    console.error('[friday] sync: R2 refused the upload of ' + target.name + ' (' + res.status + '): ' + res.text.slice(0, 300))
    return { kind: 'rejected', code: res.status === 413 ? 'too-large' : 'bad-request' }
  }

  /** After a presigned upload: the Worker checks the object and records the file. */
  commit(token: string, name: FileName) {
    return this.json(FileStored, token, this.at('/v1/files/' + name), { method: 'POST' })
  }

  /** A file's bytes, as they arrive. With a shared board: from whoever on the board has it, while the board draws it. */
  async get(token: string, name: FileName, boardId: string | null = null): Promise<Result<ReadableStream<Uint8Array>>> {
    const res = await this.send(token, this.at(boardId === null ? '/v1/files/' + name : `/v1/boards/${encodeURIComponent(boardId)}/files/${name}`), {})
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

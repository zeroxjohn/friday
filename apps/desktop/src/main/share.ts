// Snapshot links (docs/share.md): the Share dialog's calls to friday-api, and "Import a copy" from a link's page
// (friday://import?snapshot=<id>). The owner's calls need the account; reading a link does not.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BoardLink, BoardPeople, Email, PROTOCOL, PROTOCOL_HEADER, PublicSnapshot, Snapshot, SnapshotId, SnapshotList, SyncError } from '@friday/sync'
import type { SetPeople, ShareLink } from '@friday/sync'
import type { ShareResult } from '../bridge/types'

export interface ShareDeps {
  api: string
  fetch: (url: URL, init?: RequestInit) => Promise<Response>
  /** The access token; fresh: the last one was refused. null: signed out. */
  token(fresh: boolean): Promise<string | null>
  /** Send what this device has not pushed yet, so a link freezes the board as the person sees it. */
  flush(): Promise<void>
  /** friday's file store folder (main/files/store.ts): files are named by their hash there, as in R2. */
  filesRoot: string
  /** The copy to open as a new board, as a .friday file. */
  open(file: { text: string; name: string }): void
  /** Why a copy could not be made, for the page to say. */
  failed(message: string): void
}

const PublicWithFiles = PublicSnapshot.extend({ files: PublicSnapshot.shape.elements })
/** A notebook lives in its owner's folder or account; a copy cannot run it, so Import a copy leaves it out. */
const LEFT_OUT = new Set(['notebook', 'notebook-output'])

export class ShareService {
  constructor(private deps: ShareDeps) {}

  list(boardId: string) {
    return this.call(SnapshotList, 'GET', '/v1/snapshots?board=' + encodeURIComponent(boardId))
  }

  async create(a: { boardId: string; expiresAt: number | null; allowImport: boolean }) {
    await this.deps.flush()
    return this.call(Snapshot, 'POST', '/v1/snapshots', a)
  }

  async update(a: { id: string; expiresAt?: number | null; allowImport?: boolean; refreeze?: true }) {
    const { id, ...patch } = a
    if (patch.refreeze) await this.deps.flush()
    return this.call(Snapshot, 'PATCH', '/v1/snapshots/' + encodeURIComponent(id), patch)
  }

  async revoke(id: string): Promise<ShareResult<null>> {
    const r = await this.call(null, 'DELETE', '/v1/snapshots/' + encodeURIComponent(id))
    return r.ok ? { ok: true, value: null } : r
  }

  // ---------- sharing v2 (docs/share-v2.md): the people of a shared board, and the board's offline link ----------

  people(boardId: string) {
    return this.call(BoardPeople, 'GET', board(boardId) + '/people')
  }

  /** The email is checked here, so a typing mistake never reaches the server. */
  async invite(a: { boardId: string; email: string }): Promise<ShareResult<BoardPeople>> {
    const email = Email.safeParse(a.email)
    if (!email.success) return { ok: false, error: 'That is not an email address.', code: 'refused' }
    return this.call(BoardPeople, 'PUT', board(a.boardId) + '/people/' + encodeURIComponent(email.data))
  }

  async remove(a: { boardId: string; email: string }): Promise<ShareResult<BoardPeople>> {
    const email = Email.safeParse(a.email)
    if (!email.success) return { ok: false, error: 'That is not an email address.', code: 'refused' }
    return this.call(BoardPeople, 'DELETE', board(a.boardId) + '/people/' + encodeURIComponent(email.data))
  }

  /** Then one sync cycle, so the board leaves this device without waiting for the next library read. */
  async leave(boardId: string): Promise<ShareResult<null>> {
    const r = await this.call(null, 'DELETE', board(boardId) + '/people/me')
    if (!r.ok) return r
    await this.deps.flush()
    return { ok: true, value: null }
  }

  /** The switch "Anyone with the link can join". */
  setJoinByLink(a: { boardId: string; on: boolean }) {
    return this.call(BoardPeople, 'PUT', board(a.boardId) + '/people', { joinByLink: a.on } satisfies SetPeople)
  }

  /** A new join link: the one people have stops working, and nobody on the board is removed. */
  resetBoardLink(boardId: string) {
    return this.call(BoardPeople, 'PUT', board(boardId) + '/people', { resetJoinKey: true } satisfies SetPeople)
  }

  async link(boardId: string): Promise<ShareResult<ShareLink | null>> {
    const r = await this.call(BoardLink, 'GET', board(boardId) + '/link')
    return r.ok ? { ok: true, value: r.value.link } : r
  }

  /** The link gives the board as the cloud has it, so what this device has not sent goes first. */
  async makeLink(boardId: string): Promise<ShareResult<ShareLink>> {
    await this.deps.flush()
    const r = await this.call(BoardLink, 'PUT', board(boardId) + '/link')
    if (!r.ok) return r
    return r.value.link ? { ok: true, value: r.value.link } : { ok: false, error: 'friday-api made no link. Try again.', code: 'offline' }
  }

  async stopLink(boardId: string): Promise<ShareResult<null>> {
    const r = await this.call(BoardLink, 'DELETE', board(boardId) + '/link')
    return r.ok ? { ok: true, value: null } : r
  }

  /** One owner call: a refused token is refreshed once. Every failure is a sentence the dialog shows as it is. */
  private async call<T>(schema: { parse(v: unknown): T } | null, method: string, path: string, body?: unknown): Promise<ShareResult<T>> {
    for (let fresh = false; ; fresh = true) {
      const token = await this.deps.token(fresh)
      if (!token) return { ok: false, error: 'Sign in to friday to share a link.', code: 'signed-out' }
      let res: Response
      try {
        res = await this.deps.fetch(new URL(path, this.deps.api), {
          method,
          headers: { authorization: 'Bearer ' + token, [PROTOCOL_HEADER]: String(PROTOCOL), ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        })
      } catch {
        return { ok: false, error: 'friday could not reach ' + new URL(this.deps.api).host + '. Check the connection and try again.', code: 'offline' }
      }
      if (res.status === 401 && !fresh) continue
      if (res.ok) return { ok: true, value: schema ? schema.parse(res.status === 204 ? null : await res.json()) : (null as T) }
      const err = SyncError.safeParse(await res.json().catch(() => null))
      return { ok: false, error: err.success ? sentence(err.data.error.message) : `friday-api answered ${res.status}. Try again.`, code: res.status >= 500 ? 'offline' : 'refused' }
    }
  }

  /**
   * friday://import?snapshot=<id>: the link's files go into the file store (each original checked against its hash,
   * derived files first, as sync does), then the page opens the elements as a new board.
   */
  async importLink(url: string): Promise<boolean> {
    let id: string | null
    try {
      const u = new URL(url)
      id = u.protocol === 'friday:' && u.host === 'import' ? u.searchParams.get('snapshot') : null
    } catch {
      return false
    }
    if (id === null) return false
    if (!SnapshotId.safeParse(id).success) {
      this.deps.failed('That link is not a friday snapshot link.')
      return true
    }
    try {
      const res = await this.deps.fetch(new URL('/v1/s/' + id, this.deps.api))
      if (!res.ok) {
        const err = SyncError.safeParse(await res.json().catch(() => null))
        this.deps.failed(err.success ? err.data.error.message : 'friday could not open that link.')
        return true
      }
      const s = PublicWithFiles.parse(await res.json())
      if (!s.allowImport) {
        this.deps.failed('The owner of “' + s.title + '” turned off Import a copy for this link.')
        return true
      }
      await mkdir(this.deps.filesRoot, { recursive: true })
      const originals = s.files.filter((n) => /^[0-9a-f]{64}\.[a-z]+$/.test(n))
      for (const name of [...s.files.filter((n) => !originals.includes(n)), ...originals]) {
        const path = join(this.deps.filesRoot, name)
        if (existsSync(path)) continue
        const f = await this.deps.fetch(new URL(`/v1/s/${id}/f/${name}`, this.deps.api))
        if (!f.ok) continue
        const bytes = new Uint8Array(await f.arrayBuffer())
        if (originals.includes(name) && createHash('sha256').update(bytes).digest('hex') !== name.slice(0, 64)) continue
        const tmp = path + '.' + process.pid + '.part'
        await writeFile(tmp, bytes)
        await rename(tmp, path)
      }
      const elements = s.elements.map((e) => JSON.parse(e) as { type?: string }).filter((e) => !LEFT_OUT.has(e.type ?? ''))
      this.deps.open({ text: JSON.stringify({ type: 'friday', version: 1, source: 'snapshot:' + id, elements }), name: s.title + '.friday' })
    } catch {
      this.deps.failed('friday could not make a copy of that board. Check the connection and try again.')
    }
    return true
  }
}

const board = (id: string) => '/v1/boards/' + encodeURIComponent(id)
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : s + '.').replace(/^./, (c) => c.toUpperCase())

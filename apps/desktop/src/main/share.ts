// Sharing (docs/share-v2.md, docs/share.md): the Share card's calls to friday-api, and opening an offline link
// (friday://import?snapshot=<id>) as a new board of this account. Both need the account.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BoardLink, BoardPeople, Email, LinkView, PROTOCOL, PROTOCOL_HEADER, PullResponse, Snapshot, SnapshotId, SnapshotList, SyncError } from '@friday/sync'
import type { SetPeople, ShareLink, StoredRecord } from '@friday/sync'
import type { ShareResult } from '../bridge/types'
import { copyBoard } from './boards/copy'
import type { BoardStore } from './boards/store'
import type { NotebookHost } from './sync/notebooks'

export interface ShareDeps {
  api: string
  fetch: (url: URL, init?: RequestInit) => Promise<Response>
  /** The access token; fresh: the last one was refused. null: signed out. */
  token(fresh: boolean): Promise<string | null>
  /** Send what this device has not pushed yet, so a link freezes the board as the person sees it. With a board: its
   * project notebooks too (SyncEngine.publish), so an offline link's copy has their content. */
  flush(boardId?: string): Promise<void>
  /** friday's file store folder (main/files/store.ts): files are named by their hash there, as in R2. */
  filesRoot: string
  /** After a leave: the board goes from this device (SyncEngine.left), without telling the page it was removed. */
  left(boardId: string): Promise<void>
  /** friday.db, where an offline link's copy is written (boards/copy.ts). */
  store(): BoardStore
  /** The notebook store and the scratch folder, where the copy's scratch notebooks go. */
  notebooks(): NotebookHost
  /** A stored link's copy (friday 0.20.0) to open as a new board, as a .friday file. */
  open(file: { text: string; name: string }): void
  /** A live link's copy is a board of this account now (share.onOpened). */
  opened(c: { boardId: string; title: string; ownerName: string }): void
  /** Why a copy could not be made, for the page to say. */
  failed(message: string): void
}

/** A stored link has no notebook content; a copy cannot run its notebooks, so it leaves them out. */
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

  /** Then the board leaves this device, without waiting for the next library read. */
  async leave(boardId: string): Promise<ShareResult<null>> {
    const r = await this.call(null, 'DELETE', board(boardId) + '/people/me')
    if (!r.ok) return r
    await this.deps.left(boardId)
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
    if (r.ok && r.value.link) void this.deps.flush(boardId)
    return r.ok ? { ok: true, value: r.value.link } : r
  }

  /** The link gives the board as the cloud has it, so what this device has not sent goes first. */
  async makeLink(boardId: string): Promise<ShareResult<ShareLink>> {
    await this.deps.flush(boardId)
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
   * friday://import?snapshot=<id>: the board behind an offline link, as it is now, as a new board of this account. The
   * view, then every record, then the files into the file store (each original and notebook checked against its hash,
   * derived files first, as sync does), then the board in one transaction (boards/copy.ts), then its scratch notebooks.
   * A stored link (friday 0.20.0) has no records: its shapes and files open as a .friday file, as 0.20.0 did.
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
      this.deps.failed('That link is not a friday link.')
      return true
    }
    const signedOut = () => this.deps.failed('Sign in to friday to open this board.')
    try {
      const res = await this.read('/v1/s/' + id)
      if (!res) {
        signedOut()
        return true
      }
      if (!res.ok) {
        const err = SyncError.safeParse(await res.json().catch(() => null))
        this.deps.failed(err.success ? sentence(err.data.error.message) : 'friday could not open that link.')
        return true
      }
      const view = LinkView.parse(await res.json())
      const records: StoredRecord[] = []
      for (let after = 0; view.kind === 'live';) {
        const page = await this.read(`/v1/s/${id}/pull?after=${after}`)
        if (!page) {
          signedOut()
          return true
        }
        if (!page.ok) throw new Error('pull answered ' + page.status)
        const p = PullResponse.parse(await page.json())
        records.push(...p.records)
        if (!p.more) break
        after = p.next
      }
      const notebooks = new Set(records.filter((r) => r.kind === 'nb' && !r.deleted).map((r) => (JSON.parse(r.data) as { sha256?: unknown }).sha256).filter((h): h is string => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)))
      await this.download(id, [...view.files, ...[...notebooks].map((h) => h + '.ipynb')])
      if (view.kind === 'stored') {
        const elements = view.elements.map((e) => JSON.parse(e) as { type?: string }).filter((e) => !LEFT_OUT.has(e.type ?? ''))
        this.deps.open({ text: JSON.stringify({ type: 'friday', version: 1, source: 'snapshot:' + id, elements }), name: view.title + '.friday' })
        return true
      }
      const copy = copyBoard(this.deps.store(), { title: view.title, source: 'link:' + id, records })
      const host = this.deps.notebooks()
      for (const nb of copy.notebooks) {
        const path = join(this.deps.filesRoot, nb.sha256 + '.ipynb')
        if (!existsSync(path)) continue
        try {
          await host.store.receive(nb.notebookId, await readFile(path, 'utf8'), { boardId: copy.boardId, dir: host.scratchFolder(), title: nb.title })
        } catch (err) {
          console.error('[friday] share: the notebook ' + nb.title + ' of a copy could not be written', err)
        }
      }
      this.deps.opened({ boardId: copy.boardId, title: copy.title, ownerName: view.ownerName })
    } catch {
      this.deps.failed('friday could not make a copy of that board. Check the connection and try again.')
    }
    return true
  }

  /** A reader's GET with the account: a refused token is refreshed once. null: signed out. */
  private async read(path: string): Promise<Response | null> {
    for (let fresh = false; ; fresh = true) {
      const token = await this.deps.token(fresh)
      if (!token) return null
      const res = await this.deps.fetch(new URL(path, this.deps.api), { headers: { authorization: 'Bearer ' + token, [PROTOCOL_HEADER]: String(PROTOCOL) } })
      if (res.status === 401 && !fresh) continue
      return res.status === 401 ? null : res
    }
  }

  /** The link's files into the file store, derived files first; an original is kept only when its bytes match its name. */
  private async download(id: string, names: string[]) {
    await mkdir(this.deps.filesRoot, { recursive: true })
    const original = (n: string) => /^[0-9a-f]{64}\.[a-z]+$/.test(n)
    for (const name of [...names.filter((n) => !original(n)), ...names.filter(original)]) {
      const path = join(this.deps.filesRoot, name)
      if (existsSync(path)) continue
      const f = await this.read(`/v1/s/${id}/f/${name}`)
      if (!f?.ok) continue
      const bytes = new Uint8Array(await f.arrayBuffer())
      if (original(name) && createHash('sha256').update(bytes).digest('hex') !== name.slice(0, 64)) continue
      const tmp = path + '.' + process.pid + '.part'
      await writeFile(tmp, bytes)
      await rename(tmp, path)
    }
  }
}

const board = (id: string) => '/v1/boards/' + encodeURIComponent(id)
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : s + '.').replace(/^./, (c) => c.toUpperCase())

import { LIVE } from '@friday/sync'
import type { SceneEvent, SyncState } from '../../bridge/types'
import type { BoardStore, Conflict } from '../boards/store'
import type { ChatTaken } from './chat'
import type { FileStore } from '../files/store'
import { SyncClient, type Fetch, type Result } from './client'
import { FileSync, type FileProblem } from './files'
import type { Live } from './live'
import { NotebookSync, type NotebookHost } from './notebooks'
import type { Upload } from './upload'
import { collect, cursors, dirtyBoards, dropPending, pendingOf, position, resetEpoch, settle, take, type Took } from './state'

export type { SyncState }
/**
 * A board that syncs only in part. too-large: count shapes cannot be one record (over its size limit) and stay on
 * this device. rejected: the server refused the board's last push or pull. file-too-large: count files on the board
 * are over the upload cap (src/main/sync/files.ts FILE_CAP) and stay on this device. quota: count files wait for room
 * in the account's storage.
 */
export interface BoardProblem { boardId: string; problem: 'too-large' | 'cut' | 'rejected' | FileProblem['problem']; count?: number }
export interface SyncStatus { engine: SyncState; problems: BoardProblem[] }

export interface SyncDeps {
  store: BoardStore
  /** The attachments folder: the files the boards' elements name (docs/sync.md 3.1). */
  files: FileStore
  api: string
  fetch: Fetch
  /** A PUT to a presigned R2 url, streamed from disk (upload.ts); tests send it to their fake. */
  upload?: Upload
  /** The account's access token, null when signed out. fresh: the last one got a 401, so get a new one. */
  token(fresh: boolean): Promise<string | null>
  /** A change to a board's scene, after its commit, for the page (boards.external). */
  scene(e: SceneEvent): void
  /** Another device's version won over count shapes this device had not pushed; event seq keeps this device's. After its commit. */
  conflict(boardId: string, c: Conflict): void
  /**
   * The board list changed: a board from another device was added, or another device's rename, trash or restore landed,
   * or the people of a shared board changed, or a shared board left. After its commit.
   */
  listed(): void
  /**
   * This account is no longer on a shared board (its owner removed it, or stopped sharing): the board left friday.db.
   * Not after left(): the person who leaves knows.
   */
  removed?(b: { boardId: string; title: string; ownerName: string }): void
  /** Chat rows another device wrote are in friday.db now, so the page shows them (docs/sync.md 4.9). After its commit. */
  chat?(boardId: string, rows: ChatTaken): void
  /** A file another device sent is in the attachments folder now (sync.file), so the page draws it. */
  file(fileId: string): void
  changed(s: SyncStatus): void
  /**
   * The live doorbell (live.ts, docs/share-v2.md). The engine names the open shared board with watch. While bell
   * answers null it pulls that board on every pass; with a bell, only when the bell's rev is past its cursor.
   */
  live?: Pick<Live, 'watch' | 'bell'>
  /** Scratch notebooks (docs/sync.md 3.2): the app's notebooks and this device's name. Absent: notebooks do not sync. */
  notebooks?: { host(): NotebookHost; device: string }
  now(): number
  /** setTimeout in the app; tests run the loop by hand. Returns a cancel. */
  later(fn: () => void, ms: number): () => void
}

/** friday.db is bound to the first account that syncs it; another account's sign-in blocks sync and uploads nothing. */
export const ACCOUNT_KEY = 'account:user_id'
const TICK_MS = 3_000
const LIBRARY_MS = 60_000
const FOCUS_MS = 10_000
const BACKOFF_MIN_MS = 2_000
const BACKOFF_MAX_MS = 5 * 60_000
const STOPPED = new Error('sync stopped')

/**
 * Board sync in main (docs/sync.md, DESIGN.md section 4). One loop drives everything from the state in friday.db, so
 * no trigger has to be remembered: every few seconds it syncs each board with dirty rows or a push in flight, and
 * each board whose server rev is not its cursor; every minute it reads the library, which also adopts boards made on
 * other devices. One pass at a time and one board at a time, so a board never runs two cycles at once, and a board
 * pulls only once its push has an answer, so it never conflicts with its own lost answer.
 */
export class SyncEngine {
  private engine: SyncState = { state: 'off' }
  private problems = new Map<string, BoardProblem>()
  /** The server rev of each board, from the library and from answers. */
  private known = new Map<string, number>()
  private opened = new Set<string>()
  /** The board the page has open: the one live board, pulled every pass while it is shared and its socket is down. */
  private current: string | null = null
  private soon: (() => void) | null = null
  /** A board whose last push or pull the server refused, and when to try it again. The wait doubles, as for offline. */
  private refused = new Map<string, { wait: number; at: number }>()
  private client: SyncClient
  private files: FileSync
  private notebooks: NotebookSync | null
  private libraryAt = 0
  private focusAt = 0
  private backoff = 0
  private gen = 0
  private busy: Promise<void> | null = null
  private again = false
  private cancel: (() => void) | null = null

  constructor(private deps: SyncDeps) {
    this.client = new SyncClient(deps.api, deps.fetch, deps.upload)
    this.files = new FileSync({ store: deps.store, files: deps.files, client: this.client, now: deps.now, arrived: (id) => deps.file(id) })
    this.notebooks = deps.notebooks ? new NotebookSync({
      store: deps.store, files: deps.files, client: this.client, host: deps.notebooks.host, device: deps.notebooks.device, now: deps.now,
      served: (boardId, rev) => this.known.set(boardId, rev), scene: deps.scene,
    }) : null
    deps.store.onPatched((id) => this.edited(id))
  }

  status(): SyncStatus {
    return { engine: this.engine, problems: [...this.problems.values()] }
  }

  /** Signed in. Again while running (every token refresh says signed-in) or blocked: nothing changes. */
  start() {
    if (this.engine.state !== 'off') return
    this.gen++
    this.libraryAt = 0
    this.backoff = 0
    this.refused.clear()
    this.set({ state: 'syncing' })
    this.cancel = this.deps.later(() => void this.tick(), 0)
  }

  /** Signed out or quitting. A request in flight still settles; nothing new is sent. */
  stop() {
    this.gen++
    this.cancel?.()
    this.cancel = null
    this.set({ state: 'off' })
  }

  /** A board the person opened: pull it now. A shared one is the board the live socket listens to. */
  open(boardId: string) {
    this.current = boardId
    this.watch()
    if (!this.live()) return
    this.opened.add(boardId)
    void this.tick()
  }

  /**
   * This account left a shared board (ShareService.leave, after the server said so): the board leaves friday.db now,
   * with no removed event.
   */
  left(boardId: string) {
    this.forget(boardId)
  }

  /** A local change to a board's scene. With its live socket up, push it after LIVE.pushAfterMs, not at the next 3 s tick. */
  private edited(boardId: string) {
    if (!this.live() || this.soon || !this.deps.live?.bell(boardId)) return
    this.soon = this.deps.later(() => {
      this.soon = null
      void this.tick()
    }, LIVE.pushAfterMs)
  }

  /** The open board when it is shared, for the live socket; null when the open board is private or none is open. */
  private watch() {
    const id = this.current
    this.deps.live?.watch(id !== null && this.deps.store.get(id)?.shared ? id : null)
  }

  /**
   * The open shared board is pulled when the live socket is down (every pass, as a poll), or when its bell says the
   * server is past this device: a rev past the cursor, or another epoch (the cloud copy was replaced).
   */
  private ringing(boardId: string) {
    if (boardId !== this.current || !this.deps.store.get(boardId)?.shared) return false
    const bell = this.deps.live?.bell(boardId) ?? null
    const { epoch, cursor } = position(this.deps.store, boardId)
    return !bell || bell.rev > cursor || (epoch !== null && bell.epoch !== epoch)
  }

  /** The board leaves friday.db and every map here; the page hears it as a list change. What it was, or null. */
  private forget(boardId: string) {
    const b = this.deps.store.remove(boardId)
    this.known.delete(boardId)
    this.opened.delete(boardId)
    this.refused.delete(boardId)
    for (const [key, p] of this.problems) if (p.boardId === boardId) this.problems.delete(key)
    if (this.current === boardId) this.current = null
    this.watch()
    if (b) this.deps.listed()
    return b
  }

  /** Read the library in a pass now, not up to a minute from now: the window got focus, or a test wants it. */
  refresh(): Promise<void> {
    this.libraryAt = 0
    return this.tick()
  }

  /** The window got focus: refresh, at most once every 10 s, so switching to this device shows the other one's work. */
  focused() {
    if (!this.live() || this.deps.now() < this.focusAt) return
    this.focusAt = this.deps.now() + FOCUS_MS
    void this.refresh()
  }

  /** A pass now that also sends the board's project notebooks, so its offline link's copy has their content. */
  publish(boardId: string): Promise<void> {
    this.notebooks?.publish(boardId)
    return this.tick()
  }

  /** One pass of the loop; the timer calls it, and so can a test or the e2e hook. */
  tick(): Promise<void> {
    if (!this.live()) return Promise.resolve()
    if (this.busy) {
      this.again = true
      return this.busy
    }
    this.cancel?.()
    this.cancel = null
    this.busy = (async () => {
      do {
        this.again = false
        await this.pass(this.gen)
      } while (this.again && this.live())
    })().finally(() => {
      this.busy = null
      if (!this.live()) return
      const wait = this.engine.state === 'offline' ? Math.max(0, this.engine.retryAt - this.deps.now()) : TICK_MS
      this.cancel = this.deps.later(() => void this.tick(), wait)
    })
    return this.busy
  }

  private live() {
    return this.engine.state !== 'off' && this.engine.state !== 'blocked'
  }

  private async pass(gen: number) {
    try {
      if (this.deps.now() >= this.libraryAt && !(await this.library(gen))) return
      const local = cursors(this.deps.store)
      const due = new Set([...dirtyBoards(this.deps.store), ...this.opened, ...[...this.known].filter(([id, rev]) => rev !== (local.get(id) ?? rev)).map(([id]) => id)])
      if (this.current !== null && this.ringing(this.current)) due.add(this.current)
      const now = this.deps.now()
      for (const id of due) if (local.has(id) && now >= (this.refused.get(id)?.at ?? 0) && !(await this.cycle(id, gen))) return
      // notebooks and files after the boards, so a board never waits for a file; a pass that ran out of time runs again at once
      const notebooks = (await this.notebooks?.pass((send) => this.call(gen, send))) ?? { halt: null, problems: [], more: false }
      if (notebooks.halt) return void this.halt(notebooks.halt)
      const files = await this.files.pass((send) => this.call(gen, send))
      this.fileProblems([...notebooks.problems, ...files.problems])
      if (files.halt) return void this.halt(files.halt)
      if (files.more || notebooks.more) this.again = true
      this.backoff = 0
      if (this.engine.state === 'syncing') this.set({ state: 'idle', at: this.deps.now() })
    } catch (err) {
      if (err !== STOPPED) console.error('[friday] sync failed', err)
    }
  }

  /** The account's board list: binds friday.db to the account, notes each board's server rev, adopts new boards. */
  private async library(gen: number): Promise<boolean> {
    const { store } = this.deps
    const r = await this.call(gen, (t) => this.client.library(t))
    if (r.kind === 'rejected') console.error('[friday] sync: the library was refused: ' + r.code)
    if (r.kind !== 'ok') return this.halt(r.kind === 'rejected' ? { kind: 'offline' } : r)
    const bound = store.getSetting(ACCOUNT_KEY)
    if (bound && bound !== r.value.userId) {
      this.halt({ kind: 'blocked', reason: 'other-account' })
      return false
    }
    if (!bound) store.setSetting(ACCOUNT_KEY, r.value.userId)
    const local = cursors(store)
    let listed = false
    for (const b of r.value.boards) {
      // a board in the server's trash is not brought back, so one purged here stays gone
      if (!local.has(b.id) && b.deletedAt !== null) continue
      // a board shared with this account is made here and filled at its first pull, as one from another device is
      if (!local.has(b.id)) {
        store.adopt({ id: b.id, title: b.title, createdAt: b.createdAt, updatedAt: b.updatedAt, shared: b.shared ?? null })
        listed = true
      } else if (store.setShared(b.id, b.shared ?? null)) listed = true
      this.known.set(b.id, b.rev)
    }
    // a board shared with this account that the library no longer lists: its pull says whether it is still ours (404: no)
    const ids = new Set<string>(r.value.boards.map((b) => b.id))
    const all = store.list()
    for (const b of [...all.boards, ...all.trash]) if (b.shared && b.shared.role !== 'owner' && !ids.has(b.id)) this.opened.add(b.id)
    if (listed) {
      this.watch()
      this.deps.listed()
    }
    this.libraryAt = this.deps.now() + LIBRARY_MS
    return true
  }

  /** One board: resend or push (and settle) until nothing fits in another push, then pull while there is more. */
  private async cycle(boardId: string, gen: number): Promise<boolean> {
    const { store } = this.deps
    let rejected = false
    // a viewer's board ("Anyone can edit" off) only pulls: the server refuses its pushes
    for (; store.get(boardId)?.shared?.role !== 'viewer';) {
      let sent = pendingOf(store, boardId), more = false
      if (!sent) {
        const c = collect(store, boardId)
        this.problem(boardId, 'too-large', c.tooLarge)
        this.problem(boardId, 'cut', c.cut)
        if (!c.pending) break
        sent = c.pending
        more = c.more
      }
      const body = sent.body
      const r = await this.call(gen, (t) => this.client.push(t, boardId, body))
      if (this.lost(boardId, r)) return true
      if (r.kind === 'rejected') {
        dropPending(store, boardId)
        rejected = true
        break
      }
      if (r.kind === 'upgrade-required') dropPending(store, boardId)
      if (r.kind !== 'ok') return this.halt(r)
      this.known.set(boardId, r.value.rev)
      this.emit(boardId, settle(store, boardId, sent, r.value))
      if (!more) break
    }
    // a server rev below the cursor means the cloud copy was replaced: the pull's epoch says so
    let pull = this.opened.delete(boardId) || (this.known.get(boardId) ?? position(store, boardId).cursor) !== position(store, boardId).cursor || this.ringing(boardId)
    while (pull) {
      const { epoch, cursor } = position(store, boardId)
      const r = await this.call(gen, (t) => this.client.pull(t, boardId, cursor))
      if (this.lost(boardId, r)) return true
      if (r.kind === 'rejected') {
        rejected = true
        break
      }
      if (r.kind !== 'ok') return this.halt(r)
      const page = r.value
      if (epoch !== null && epoch !== page.epoch) {
        resetEpoch(store, boardId, page.epoch)
        continue
      }
      this.known.set(boardId, page.rev)
      this.emit(boardId, take(store, { boardId, epoch: page.epoch, cursor: page.next, settle: false }, page.records))
      pull = page.more
    }
    // a refusal is not retried every tick: the same request would get the same answer
    const wait = rejected ? Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, (this.refused.get(boardId)?.wait ?? 0) * 2)) : 0
    if (rejected) this.refused.set(boardId, { wait, at: this.deps.now() + wait })
    else this.refused.delete(boardId)
    this.problem(boardId, 'rejected', rejected ? 1 : 0)
    return true
  }

  /**
   * A 404 on a board shared with this account: the owner removed it, or stopped sharing, so the board leaves this
   * device and the page hears whose it was. A 404 on any other board is a refusal, as before.
   */
  private lost(boardId: string, r: Result<unknown>): boolean {
    if (r.kind !== 'rejected' || r.code !== 'not-found') return false
    const shared = this.deps.store.get(boardId)?.shared
    if (!shared || shared.role === 'owner') return false
    const b = this.forget(boardId)
    // an account with no name set is named by its email, so the page never says " removed you"
    if (b) this.deps.removed?.({ boardId, title: b.title, ownerName: shared.owner.name || shared.owner.email })
    return true
  }

  /** A request with the account's token. A 401 asks auth for a new token once; a second 401 turns sync off. */
  private async call<T>(gen: number, send: (token: string) => Promise<Result<T>>): Promise<Result<T>> {
    for (const fresh of [false, true]) {
      if (gen !== this.gen) throw STOPPED
      let token: string | null
      try {
        token = await this.deps.token(fresh)
      } catch {
        return { kind: 'offline' }
      }
      if (gen !== this.gen) throw STOPPED
      if (!token) return { kind: 'unauthorized' }
      if (this.engine.state !== 'syncing') this.set({ state: 'syncing' })
      const r = await send(token)
      if (r.kind !== 'unauthorized') return r
    }
    return { kind: 'unauthorized' }
  }

  /** Ends the pass. offline: back off, 2 s doubling to 5 min, and keep what is pending. */
  private halt(r: { kind: 'offline' | 'unauthorized' | 'upgrade-required' } | { kind: 'blocked'; reason: 'other-account' }): false {
    if (r.kind === 'offline') {
      this.backoff = Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_MIN_MS, this.backoff * 2))
      this.set({ state: 'offline', retryAt: this.deps.now() + this.backoff })
    } else if (r.kind === 'unauthorized') this.stop()
    else {
      this.gen++
      this.set({ state: 'blocked', reason: r.kind === 'blocked' ? r.reason : 'upgrade-required' })
    }
    return false
  }

  private emit(boardId: string, t: Took | null) {
    if (t && (t.put.length || t.del.length)) this.deps.scene({ boardId, rev: t.rev, put: t.put, del: t.del, runId: null, label: 'Changed on another device', from: 'sync' })
    if (t?.conflict) this.deps.conflict(boardId, t.conflict)
    if (t?.board) this.deps.listed()
    if (t && (t.chat.put.length || t.chat.del.length)) this.deps.chat?.(boardId, t.chat)
  }

  /** count 0 clears the problem. */
  private problem(boardId: string, problem: BoardProblem['problem'], count: number) {
    const key = boardId + '/' + problem
    const before = JSON.stringify(this.problems.get(key) ?? null)
    if (!count) this.problems.delete(key)
    else this.problems.set(key, problem === 'rejected' ? { boardId, problem } : { boardId, problem, count })
    if (JSON.stringify(this.problems.get(key) ?? null) !== before) this.deps.changed(this.status())
  }

  /** The file problems of this pass replace the last pass's. */
  private fileProblems(list: FileProblem[]) {
    for (const p of this.problems.values()) {
      if ((p.problem === 'file-too-large' || p.problem === 'quota') && !list.some((q) => q.boardId === p.boardId && q.problem === p.problem)) this.problem(p.boardId, p.problem, 0)
    }
    for (const p of list) this.problem(p.boardId, p.problem, p.count)
  }

  private set(s: SyncState) {
    if (JSON.stringify(s) === JSON.stringify(this.engine)) return
    this.engine = s
    this.deps.changed(this.status())
  }
}

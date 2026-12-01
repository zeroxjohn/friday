import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { basename, dirname, relative, isAbsolute } from 'node:path'
import { encodeNotebook, FileName, LIMITS, NOTEBOOK_KIND, Rev, type NotebookVersion } from '@friday/sync'
import type { SceneEvent } from '../../bridge/types'
import type { BoardStore } from '../boards/store'
import type { FileStore } from '../files/store'
import { cleanNotebookTitle, fileStem, freePath, fromIpynb, type NotebookStore } from '../notebook/store'
import { keysBetween } from '../../shared/zorder'
import type { SyncClient } from './client'
import { FILE_CAP, fileRows, getFile, retryLater, sendFile, setFileRow, type Call, type FilePass, type FileProblem, type Halt, type Row } from './files'
import { dropPending, notebookRows, notebookValue, pendingOf, setNotebookBase, setPending, settle, type NotebookRow, type Pending } from './state'

/** A version is cut once the file's content has stood this long with nothing unsaved (docs/sync.md 3.2). */
export const IDLE_MS = 30_000
/** A pass starts no new transfer after this long, so the files get their turn. */
const PASS_MS = 2_000
/** The gap between a notebook's card and its conflict copy's card, as the agent places a card beside a shape. */
const COPY_GAP = 56

/** The app's notebooks: the store that owns every .ipynb, and the folder scratch notebooks live in (NotebookService). */
export interface NotebookHost { store: NotebookStore; scratchFolder(): string }

export interface NotebookSyncDeps {
  store: BoardStore
  /** The attachments folder: a download goes to a .part file there, which FileStore.sweepPartial clears after a crash. */
  files: FileStore
  client: SyncClient
  host(): NotebookHost
  /** This device's name, for the title of a conflict copy. */
  device: string
  now(): number
  /** The server rev a push answered with, so the engine pulls what landed between. */
  served(boardId: string, rev: number): void
  /** A card this device added to a board (a conflict copy), for the page. */
  scene(e: SceneEvent): void
}

/** A live notebook card on a board with no project, outside the trash: the notebook it names. */
interface Shown { boardId: string; notebookId: string; el: Record<string, unknown>; z: string; project: boolean }
/** This device's file of a notebook, when it is in the scratch folder. idle: it may be cut as a version. */
interface Local { path: string; sha256: string; size: number; idle: boolean }
/** What one pass does for one notebook: the table in docs/sync.md 3.2. */
type Step = 'none' | 'base' | 'take' | 'fork' | 'send' | 'too-large'

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const contentName = (sha: string) => FileName.parse(sha + '.ipynb')

/**
 * Scratch notebooks (docs/sync.md 3.2): each version is the file <sha256>.ipynb on the file routes, and one nb record
 * on the board names the current one. Every pass derives what to do from the live cards, this device's files,
 * sync_records and sync_files, so no trigger has to be remembered and a crash at any point resumes cleanly. It runs
 * inside the engine's pass, after the board cycles; the engine's call and halt handle offline, 401 and 426.
 */
export class NotebookSync {
  /** Each file's last hash, and when this device first saw that content: the start of its idle time. */
  private seen = new Map<string, { mtimeMs: number; size: number; sha256: string; since: number }>()
  /** Boards whose offline link is being made or opened: their project notebooks go as they are now (docs/share-v2.md). */
  private published = new Set<string>()

  constructor(private deps: NotebookSyncDeps) {}

  /** The next pass sends the board's project notebooks once, so its link's copy has their content. */
  publish(boardId: string) {
    this.published.add(boardId)
  }

  async pass(call: Call): Promise<FilePass> {
    const { store, now } = this.deps
    const host = this.deps.host()
    const files = fileRows(store)
    const problems = new Map<string, FileProblem>()
    const count = (boardId: string, problem: FileProblem['problem']) => {
      const p = problems.get(boardId + '/' + problem) ?? { boardId, problem, count: 0 }
      p.count++
      problems.set(boardId + '/' + problem, p)
    }
    const deadline = now() + PASS_MS
    const out = (halt: Halt | null, more = false): FilePass => ({ halt, problems: [...problems.values()], more })
    for (const [boardId, shown] of this.shown()) {
      const rows = notebookRows(store, boardId)
      const send: { s: Shown; local: Local; base: number }[] = []
      for (const s of shown) {
        if (s.project) {
          const local = this.local(host, s.notebookId, true)
          const server = rows.get(s.notebookId)?.server.sha256
          if (!local || local === 'elsewhere' || local.sha256 === server) continue
          if (local.size > FILE_CAP || files.get(local.sha256)?.state === 'too-large') count(boardId, 'file-too-large')
          else send.push({ s, local, base: rows.get(s.notebookId)?.rev ?? 0 })
          continue
        }
        const local = this.local(host, s.notebookId)
        if (local === 'elsewhere') continue
        const row = rows.get(s.notebookId) ?? null
        const st = step(local, row, files, now())
        if (st === 'too-large') count(boardId, 'file-too-large')
        if (st === 'base') setNotebookBase(store, boardId, s.notebookId, row!.server.sha256)
        if (st === 'send') send.push({ s, local: local!, base: row?.rev ?? 0 })
        if (st !== 'take' && st !== 'fork') continue
        if (now() >= deadline) return out(null, true)
        if (st === 'fork' && !this.fork(host, s, local!)) continue
        const halt = await this.take(call, host, s, row!)
        if (halt) return out(halt)
      }
      const ready: { id: string; version: NotebookVersion; base: number }[] = []
      for (const { s, local, base } of send) {
        if (now() >= deadline) return out(null, true)
        const r = files.get(local.sha256)?.state === 'held' ? 'sent' : await this.upload(call, local)
        if (r === 'sent') ready.push({ id: s.notebookId, version: { sha256: local.sha256, title: titleOf(local.path, s.el) }, base })
        else if (r === 'too-large' || r === 'quota') count(boardId, r === 'quota' ? 'quota' : 'file-too-large')
        else if (r !== 'later') return out(r)
      }
      const halt = await this.push(call, boardId, ready)
      if (halt) return out(halt)
      if (!pendingOf(store, boardId)) this.published.delete(boardId)
    }
    return out(null)
  }

  /**
   * The live notebook cards outside the trash, by board: on boards with no project, and on the boards being published.
   * project: the card is on a published board and its file is not a scratch notebook, so it is only ever sent.
   */
  private shown(): Map<string, Shown[]> {
    const host = this.deps.host()
    const rows = this.deps.store.db.prepare(`SELECT e.board_id AS board, e.z, e.data, b.project_id AS project FROM elements e JOIN boards b ON b.id = e.board_id
      WHERE e.deleted = 0 AND b.deleted_at IS NULL AND json_extract(e.data, '$.type') = 'notebook'`).all() as { board: string; z: string; data: string; project: string | null }[]
    const out = new Map<string, Shown[]>()
    for (const r of rows) {
      const published = this.published.has(r.board)
      if (r.project !== null && !published) continue
      const el = JSON.parse(r.data) as Record<string, unknown>
      if (typeof el.notebookId !== 'string' || !el.notebookId || el.notebookId.length > 128) continue
      const project = r.project !== null || (published && this.local(host, el.notebookId) === 'elsewhere')
      out.set(r.board, [...(out.get(r.board) ?? []), { boardId: r.board, notebookId: el.notebookId, el, z: r.z, project }])
    }
    return out
  }

  /** This device's file of the notebook: null when it has none, 'elsewhere' when the file is not in the scratch folder (anywhere: any folder). */
  private local(host: NotebookHost, notebookId: string, anywhere = false): Local | null | 'elsewhere' {
    const path = host.store.pathOf(notebookId)
    if (!path) return null
    const rel = relative(host.scratchFolder(), path)
    if (!anywhere && (!rel || rel.startsWith('..') || isAbsolute(rel))) return 'elsewhere'
    if (!existsSync(path)) return null
    const st = statSync(path)
    let seen = this.seen.get(path)
    if (!seen || seen.mtimeMs !== st.mtimeMs || seen.size !== st.size) {
      const sha = sha256(readFileSync(path))
      seen = { mtimeMs: st.mtimeMs, size: st.size, sha256: sha, since: seen?.sha256 === sha ? seen.since : this.deps.now() }
      this.seen.set(path, seen)
    }
    return { path, sha256: seen.sha256, size: seen.size, idle: this.deps.now() - seen.since >= IDLE_MS && !host.store.busy(notebookId) }
  }

  /**
   * This device's version lost: keep it as a new notebook beside the original, with a card right of the original's.
   * Both ids come from the notebook and the version, so a crash between steps makes this same copy again, never a second.
   * false: the file cannot be read as a notebook, so it is not replaced.
   */
  private fork(host: NotebookHost, s: Shown, local: Local): boolean {
    const { store } = this.deps
    const key = sha256(s.notebookId + ':' + local.sha256)
    const copyId = 'nb' + key.slice(0, 24)
    let copy = host.store.pathOf(copyId)
    const named = titleOf(local.path, s.el)
    const title = cleanNotebookTitle(named + ' (' + this.deps.device + ')')
    if (!copy) {
      let doc
      try {
        doc = fromIpynb(JSON.parse(readFileSync(local.path, 'utf8')), { notebookId: copyId, boardId: s.boardId, path: local.path })
      } catch (err) {
        console.error('[friday] sync: the notebook at ' + local.path + ' cannot be read, so another device\'s version waits', err)
        return false
      }
      copy = freePath(dirname(local.path), fileStem(title))
      host.store.create({ ...doc, title: basename(copy, '.ipynb') === fileStem(title) ? title : basename(copy, '.ipynb'), path: copy })
    }
    const elId = 'a' + key.slice(0, 20)
    if (store.db.prepare('SELECT 1 FROM elements WHERE board_id = ? AND id = ? AND deleted = 0').get(s.boardId, elId)) return true
    const board = store.db.prepare('SELECT rev FROM boards WHERE id = ?').get(s.boardId) as { rev: number }
    const top = store.db.prepare('SELECT z FROM elements WHERE board_id = ? ORDER BY z DESC LIMIT 1').get(s.boardId) as { z: string }
    const x = Number(s.el.x) || 0, width = Number(s.el.width) || 0
    const el = { ...s.el, id: elId, notebookId: copyId, path: copy, title: basename(copy, '.ipynb'), x: x + width + COPY_GAP }
    const put = [{ id: elId, z: keysBetween(top.z, null, 1)[0], el }]
    const label = 'Kept this device\'s version of “' + named.slice(0, 60) + '”'
    const res = store.patch({ id: s.boardId, baseRev: board.rev, put, del: [], actor: 'sync', activity: label })
    this.deps.scene({ boardId: s.boardId, rev: res.rev, put, del: [], runId: null, label, from: 'sync', kept: named })
    return true
  }

  /** The server's version into this device's file (NotebookStore.receive), after its bytes are checked against its name. */
  private async take(call: Call, host: NotebookHost, s: Shown, row: NotebookRow): Promise<Halt | null> {
    const { store, files, client, now } = this.deps
    const sha = row.server.sha256
    const got = await getFile(call, client, contentName(sha), files.root)
    if (got.kind === 'rejected') {
      retryLater(store, sha, now())
      return null
    }
    if (got.kind !== 'ok') return got
    const text = await readFile(got.value, 'utf8')
    await rm(got.value, { force: true })
    await host.store.receive(s.notebookId, text, { boardId: s.boardId, dir: host.scratchFolder(), title: row.server.title })
    setFileRow(store, sha, { state: 'held' })
    setNotebookBase(store, s.boardId, s.notebookId, sha)
    return null
  }

  /** The version's content to the server, unless it has it. Read again here: content that changed since its hash waits. */
  private async upload(call: Call, local: Local): Promise<'sent' | 'later' | 'too-large' | 'quota' | Halt> {
    const { store, client, now } = this.deps
    const bytes = readFileSync(local.path)
    if (sha256(bytes) !== local.sha256) return 'later'
    const name = contentName(local.sha256)
    const checked = await call((t) => client.check(t, [{ name, size: bytes.length }]))
    if (checked.kind === 'rejected') {
      // a server older than the ipynb name answers 400: not yet
      retryLater(store, local.sha256, now())
      return 'later'
    }
    if (checked.kind !== 'ok') return checked
    const target = checked.value.missing.find((m) => m.name === name)
    if (target) {
      const r = await sendFile(call, client, target, bytes)
      if (r.kind === 'rejected') {
        if (r.code === 'too-large') {
          setFileRow(store, local.sha256, { state: 'too-large' })
          return 'too-large'
        }
        retryLater(store, local.sha256, now())
        return r.code === 'quota' ? 'quota' : 'later'
      }
      if (r.kind !== 'ok') return r
    }
    setFileRow(store, local.sha256, { state: 'held' })
    return 'sent'
  }

  /** The records that name the versions just sent, as the board's push in flight: the board's own cycle resends it after a crash. */
  private async push(call: Call, boardId: string, ready: { id: string; version: NotebookVersion; base: number }[]): Promise<Halt | null> {
    const { store, client } = this.deps
    if (!ready.length) return null
    const pending: Pending | null = store.tx(() => {
      if (pendingOf(store, boardId)) return null
      const commandId = randomUUID()
      const ops = ready.slice(0, LIMITS.pushOps).map((r) => ({ kind: NOTEBOOK_KIND, id: r.id, base: Rev.parse(r.base), deleted: false, data: encodeNotebook(r.version) }))
      const p: Pending = { commandId, body: JSON.stringify({ commandId, ops }), items: ops.map((o, i) => ({ kind: NOTEBOOK_KIND, id: o.id, value: notebookValue(ready[i].version, ready[i].version.sha256) })) }
      setPending(store, boardId, p)
      return p
    })
    if (!pending) return null
    const r = await call((t) => client.push(t, boardId, pending.body))
    if (r.kind === 'rejected' || r.kind === 'upgrade-required') dropPending(store, boardId)
    if (r.kind === 'rejected') return null
    if (r.kind !== 'ok') return r
    this.deps.served(boardId, r.value.rev)
    settle(store, boardId, pending, r.value)
    return null
  }
}

/** The step for one notebook this pass (docs/sync.md 3.2). */
function step(local: Local | null, row: NotebookRow | null, files: Map<string, Row>, now: number): Step {
  const waits = (sha: string) => { const f = files.get(sha); return f?.state === 'later' && f.retryAt > now }
  const server = row?.server.sha256 ?? null, base = row?.base ?? null
  if (!local) return server && !waits(server) ? 'take' : 'none'
  if (server && server !== base) {
    if (local.sha256 === server) return 'base'
    if (waits(server)) return 'none'
    return local.sha256 === base ? 'take' : 'fork'
  }
  if (local.sha256 === base || !local.idle) return 'none'
  if (local.size > FILE_CAP || files.get(local.sha256)?.state === 'too-large') return 'too-large'
  return waits(local.sha256) ? 'none' : 'send'
}

/** The notebook's title: the one its file names (metadata.friday.title), else its card's. */
function titleOf(path: string, el: Record<string, unknown>): string {
  let saved: unknown
  try { saved = JSON.parse(readFileSync(path, 'utf8'))?.metadata?.friday?.title } catch { /* not JSON: the card's title */ }
  return cleanNotebookTitle(typeof saved === 'string' ? saved : typeof el.title === 'string' ? el.title : undefined)
}

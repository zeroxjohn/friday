import { createHash } from 'node:crypto'
import { existsSync, openAsBlob } from 'node:fs'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { FileName, fileKind, LIMITS, ORIGINAL_TYPES, type FileTarget } from '@friday/sync'
import type { BoardStore } from '../boards/store'
import { DOC_EXT } from '../../shared/docs'
import { IMAGE_EXT } from '../../shared/images'
import type { FileStore } from '../files/store'
import type { Result, SyncClient } from './client'
import type { Source } from './upload'

/**
 * The largest file this device uploads: LIMITS.fileBytes (200 MiB), the import cap, so every file friday can import
 * syncs. It goes straight to R2 through a presigned url (docs/sync.md 2.6), one PUT, streamed from disk.
 */
export const FILE_CAP = LIMITS.fileBytes
/**
 * Cloudflare refuses a request body over 100 MB before the Worker runs (the zone's plan, docs/sync.md 2.6). A server
 * with no R2 key answers the Worker's own url, so a larger file waits for one that has it.
 */
export const WORKER_BODY_CAP = 100 * 1000 * 1000
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 5 * 60_000
/** After a quota refusal: usage changes only when a file is added or deleted, so the check is asked again this much later. */
const QUOTA_MS = 10 * 60_000
/** A pass starts no new transfer after this long, so the boards get the next turn: boards never wait for files. */
const PASS_MS = 2_000

/**
 * A file a live element names: its sha256, its original's name, and the boards that show it. via: a shared board that
 * shows it (docs/share-v2.md), whose file routes it is checked and fetched through; null: the account's own routes.
 */
interface Named { id: string; original: FileName; boards: Set<string>; via: string | null }
/** sync_files: what this device knows about a file beyond its own folder (docs/sync.md 3.1). */
export type Row = { state: 'held' } | { state: 'too-large' } | { state: 'later'; wait: number; retryAt: number }
/** What one pass does for one file: the table in docs/sync.md 3.1. */
type Step = 'none' | 'too-large' | 'upload' | 'wait' | 'download'
type Failure = Exclude<Result<never>, { kind: 'ok' }>
/** What ends the engine's pass, as for a board. */
export type Halt = Extract<Failure, { kind: 'offline' | 'unauthorized' | 'upgrade-required' }>
/** The engine's call: the account's token, and one more try with a new token after a 401. */
export type Call = <T>(send: (token: string) => Promise<Result<T>>) => Promise<Result<T>>
export interface FileProblem { boardId: string; problem: 'file-too-large' | 'quota'; count: number }
export interface FilePass { halt: Halt | null; problems: FileProblem[]; more: boolean }

export interface FileSyncDeps {
  store: BoardStore
  files: FileStore
  client: SyncClient
  now(): number
  /** The file's original and derived files are all in the attachments folder now, for the page to draw it. */
  arrived(fileId: string): void
}

const EXT_OF_TYPE = new Map(Object.entries(ORIGINAL_TYPES).map(([ext, type]) => [type as string, ext]))
const isDoc = (ext: string) => Object.values(DOC_EXT).includes(ext)
const EXT = { ...IMAGE_EXT, ...DOC_EXT } as Record<string, string>

/**
 * The files of the synced boards (docs/sync.md 3.1): every file a live element names goes up once and comes down
 * where it is missing. Each pass derives what to do from the live elements, the attachments folder and sync_files, so
 * no trigger has to be remembered and a crash at any point resumes cleanly. One transfer at a time, inside the
 * engine's pass, after the board cycles; the engine's call and halt handle offline, 401 and 426.
 */
export class FileSync {
  /** After a 413 quota, or a file that cannot fit: no upload, and no check, before this time. */
  private quotaUntil = 0

  constructor(private deps: FileSyncDeps) {}

  async pass(call: Call): Promise<FilePass> {
    const { files, now } = this.deps
    const rows = this.rows()
    const up: Named[] = [], down: Named[] = []
    const tooLarge = new Set<string>(), quota = new Set<string>()
    const named = this.named()
    for (const f of named) {
      const s = step(f.id, rows.get(f.id) ?? null, now(), files)
      if (s === 'too-large') tooLarge.add(f.id)
      // a document whose pages are still being made (LibreOffice can take a minute) waits for the pass after
      else if (s === 'upload' && !files.previewPending(f.id)) up.push(f)
      else if (s === 'download') down.push(f)
    }
    const deadline = now() + PASS_MS
    const r = (await this.upload(up, call, deadline, tooLarge, quota)) ?? (await this.download(down, call, deadline))
    const problems = new Map<string, FileProblem>()
    for (const f of named) {
      for (const [ids, problem] of [[tooLarge, 'file-too-large'], [quota, 'quota']] as const) {
        if (!ids.has(f.id)) continue
        for (const boardId of f.boards) {
          const p = problems.get(boardId + '/' + problem) ?? { boardId, problem, count: 0 }
          p.count++
          problems.set(boardId + '/' + problem, p)
        }
      }
    }
    return { halt: r === 'more' ? null : r, problems: [...problems.values()], more: r === 'more' }
  }

  /** Every file a live element names, on every board in friday.db: all of them sync. */
  private named(): Named[] {
    const rows = this.deps.store.db.prepare(`SELECT board_id AS board, json_extract(data, '$.fileId') AS id, json_extract(data, '$.mimeType') AS mime
      FROM elements WHERE deleted = 0 AND json_extract(data, '$.type') IN ('image', 'file')`).all() as { board: string; id: unknown; mime: unknown }[]
    const shared = new Set((this.deps.store.db.prepare('SELECT id FROM boards WHERE shared IS NOT NULL ORDER BY id').all() as { id: string }[]).map((b) => b.id))
    const out = new Map<string, Named>()
    for (const r of rows) {
      const ext = typeof r.mime === 'string' ? EXT_OF_TYPE.get(r.mime) : undefined
      const name = FileName.safeParse(String(r.id) + '.' + ext)
      if (!ext || !name.success) continue
      const f = out.get(name.data) ?? { id: String(r.id), original: name.data, boards: new Set(), via: null }
      f.boards.add(r.board)
      if (shared.has(r.board) && (f.via === null || r.board < f.via)) f.via = r.board
      out.set(name.data, f)
    }
    return [...out.values()]
  }

  private rows(): Map<string, Row> {
    return fileRows(this.deps.store)
  }

  private setRow(id: string, row: Row) {
    setFileRow(this.deps.store, id, row)
  }

  private later(id: string) {
    retryLater(this.deps.store, id, this.deps.now())
  }

  /** The names of one file to send, derived files first and the original last (docs/sync.md 3.1: order). */
  private async namesOf(f: Named): Promise<{ name: FileName; path: string; size: number }[]> {
    const { files } = this.deps
    const meta = files.get(f.id)!
    const original = FileName.parse(f.id + '.' + EXT[meta.kind])
    const derived: string[] = []
    if (isDoc(EXT[meta.kind])) {
      // the page list (and the page images) travel with a document, so make them first if this device never did
      const p = await files.docPreview(f.id)
      for (let n = 1; n <= p.rendered; n++) derived.push(f.id + '-p' + n + '.png')
      derived.push(f.id + '-converted.pdf', f.id + '-pages.json')
    }
    if (meta.render) derived.push(f.id + '-render.webp')
    const out = derived.map((n) => FileName.parse(n)).filter((n) => existsSync(join(files.root, n)))
    return Promise.all([...out, original].map(async (name) => ({ name, path: join(files.root, name), size: (await stat(join(files.root, name))).size })))
  }

  private async upload(up: Named[], call: Call, deadline: number, tooLarge: Set<string>, quota: Set<string>): Promise<Halt | 'more' | null> {
    const { client, now } = this.deps
    if (now() < this.quotaUntil) {
      for (const f of up) quota.add(f.id)
      return null
    }
    // one check per batch, and a batch never mixes routes: a shared board's check also counts what the others on it have
    up = [...up].sort((a, b) => (a.via ?? '').localeCompare(b.via ?? ''))
    for (let i = 0; i < up.length; ) {
      const batch: { f: Named; names: { name: FileName; path: string; size: number }[] }[] = []
      const via = up[i].via
      for (let n = 0; i < up.length && up[i].via === via; i++) {
        const names = await this.namesOf(up[i])
        if (batch.length && n + names.length > LIMITS.checkNames) break
        batch.push({ f: up[i], names })
        n += names.length
      }
      const checked = await call((t) => client.check(t, batch.flatMap((b) => b.names.map(({ name, size }) => ({ name, size }))), via))
      if (checked.kind === 'rejected') {
        console.error('[friday] sync: a files check was refused: ' + checked.code)
        for (const b of batch) this.later(b.f.id)
        continue
      }
      if (checked.kind !== 'ok') return checked
      const missing = new Map(checked.value.missing.map((m) => [m.name as string, m]))
      let room = checked.value.quotaBytes - checked.value.usedBytes
      for (const [j, { f, names }] of batch.entries()) {
        const targets = names.flatMap((n) => (missing.has(n.name) ? [{ ...n, target: missing.get(n.name)! }] : []))
        if (targets.length && now() >= deadline) return 'more'
        let done = true
        for (const t of targets) {
          if (t.size > room) {
            this.quotaUntil = now() + QUOTA_MS
            for (const rest of [...batch.slice(j).map((b) => b.f), ...up.slice(i)]) quota.add(rest.id)
            return null
          }
          if (!t.target.headers && t.size > WORKER_BODY_CAP) {
            done = false
            this.later(f.id)
            break
          }
          const r = await sendFile(call, client, t.target, t)
          if (r.kind === 'ok') {
            room -= t.size
            continue
          }
          if (r.kind !== 'rejected') return r
          done = false
          if (r.code === 'quota') {
            this.quotaUntil = now() + QUOTA_MS
            for (const rest of [...batch.slice(j).map((b) => b.f), ...up.slice(i)]) quota.add(rest.id)
            return null
          }
          if (r.code === 'too-large') {
            this.setRow(f.id, { state: 'too-large' })
            tooLarge.add(f.id)
          } else {
            console.error('[friday] sync: the upload of ' + t.name + ' was refused: ' + r.code)
            this.later(f.id)
          }
          break
        }
        if (done) this.setRow(f.id, { state: 'held' })
      }
    }
    return null
  }

  private async download(down: Named[], call: Call, deadline: number): Promise<Halt | 'more' | null> {
    for (const f of down) {
      if (this.deps.now() >= deadline) return 'more'
      const r = await this.fetchFile(f, call)
      if (r) return r
    }
    return null
  }

  /**
   * One file into the attachments folder: each name to <name>.<pid>.part, then renamed into place, derived files first
   * and the original last, so the folder never holds half a file under a real name and "the original is here" means
   * "the file is here". A 404 on the original: the other device has not sent it yet. A 404 on a derived file: there is none.
   */
  private async fetchFile(f: Named, call: Call): Promise<Halt | null> {
    const { files, client } = this.deps
    const parts: { tmp: string; path: string }[] = []
    try {
      const get = async (name: FileName): Promise<Result<string>> => {
        const r = await getFile(call, client, name, files.root, f.via)
        if (r.kind === 'ok') parts.push({ tmp: r.value, path: join(files.root, name) })
        return r
      }
      const got = await get(f.original)
      if (got.kind === 'rejected') {
        this.later(f.id)
        return null
      }
      if (got.kind !== 'ok') return got
      const derived = async (name: string) => {
        const n = FileName.parse(name)
        if (existsSync(join(files.root, n))) return null
        const r = await get(n)
        return r.kind === 'ok' || r.kind === 'rejected' ? null : r
      }
      if (isDoc(f.original.slice(65))) {
        // an Office document's PDF too, so this Mac shows every page without LibreOffice; a PDF original has none
        for (const name of [...(f.original.endsWith('.pdf') ? [] : [f.id + '-converted.pdf']), f.id + '-pages.json']) {
          const halt = await derived(name)
          if (halt) return halt
        }
        const list = parts.find((p) => p.path.endsWith('-pages.json'))
        const rendered = list ? Number((await readJson(list.tmp))?.rendered) || 0 : 0
        for (let n = 1; n <= Math.min(rendered, 999); n++) {
          const h = await derived(f.id + '-p' + n + '.png')
          if (h) return h
        }
      } else {
        const halt = await derived(f.id + '-render.webp')
        if (halt) return halt
      }
      // the page list last of the derived files (FileStore.docPreview takes it as "the pages are made"), the original last of all
      const [original, ...rest] = parts
      rest.sort((a, b) => Number(a.path.endsWith('-pages.json')) - Number(b.path.endsWith('-pages.json')))
      for (const p of [...rest, original]) await rename(p.tmp, p.path)
      parts.length = 0
      this.setRow(f.id, { state: 'held' })
      this.deps.arrived(f.id)
      return null
    } finally {
      for (const p of parts) await rm(p.tmp, { force: true })
    }
  }
}

/**
 * One missing file to its target. With headers: a presigned PUT straight to R2, streamed, then the Worker's commit.
 * Without: the Worker's own PUT (a server with no R2 key). Either way ok means the server has the file.
 */
export async function sendFile(call: Call, client: SyncClient, target: FileTarget, body: Source): Promise<Result<unknown>> {
  const { headers } = target
  if (!headers) {
    const blob = body instanceof Uint8Array ? new Blob([body as Uint8Array<ArrayBuffer>]) : await openAsBlob(body.path)
    return call((t) => client.put(t, target, blob))
  }
  const sent = await client.upload({ ...target, headers }, body)
  return sent.kind === 'ok' ? call((t) => client.commit(t, target.name)) : sent
}

/** sync_files (docs/sync.md 3.1): what this device knows the server holds, by sha256. NotebookSync keeps its versions here too. */
export function fileRows(store: BoardStore): Map<string, Row> {
  const rows = store.db.prepare('SELECT file_id, state, wait, retry_at FROM sync_files').all() as { file_id: string; state: Row['state']; wait: number; retry_at: number }[]
  return new Map(rows.map((r) => [r.file_id, r.state === 'later' ? { state: 'later', wait: r.wait, retryAt: r.retry_at } : { state: r.state }]))
}

export function setFileRow(store: BoardStore, id: string, row: Row) {
  const later = row.state === 'later' ? row : { wait: 0, retryAt: 0 }
  store.db.prepare('INSERT INTO sync_files(file_id, state, wait, retry_at) VALUES(?, ?, ?, ?) ON CONFLICT(file_id) DO UPDATE SET state = excluded.state, wait = excluded.wait, retry_at = excluded.retry_at')
    .run(id, row.state, later.wait, later.retryAt)
}

/** A 404 or a refusal: not before a wait that doubles from 2 s to 5 min, as the engine's backoff does. */
export function retryLater(store: BoardStore, id: string, now: number) {
  const r = store.db.prepare('SELECT wait FROM sync_files WHERE file_id = ? AND state = ?').get(id, 'later') as { wait: number } | undefined
  const wait = Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, (r?.wait ?? 0) * 2))
  setFileRow(store, id, { state: 'later', wait, retryAt: now + wait })
}

/**
 * One name from the server into <dir>/<name>.<pid>.part, streamed (FileStore.sweepPartial removes what a crash leaves).
 * An original whose bytes do not hash to its name is refused and not kept. ok: the part file, for the caller to rename
 * into place or read.
 */
export async function getFile(call: Call, client: SyncClient, name: FileName, dir: string, boardId: string | null = null): Promise<Result<string>> {
  const r = await call((t) => client.get(t, name, boardId))
  if (r.kind !== 'ok') return r
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, name) + '.' + process.pid + '.part'
  const hash = createHash('sha256')
  const out = await open(tmp, 'w')
  let whole = false
  try {
    for await (const chunk of r.value) {
      hash.update(chunk)
      await out.write(chunk)
    }
    whole = true
  } catch {
    /* the answer was cut off */
  } finally {
    await out.close()
  }
  const want = fileKind(name).sha256
  if (whole && want && hash.digest('hex') !== want) console.error('[friday] sync: ' + name + ' came with bytes of another file; it is not kept')
  else if (whole) return { kind: 'ok', value: tmp }
  await rm(tmp, { force: true })
  return whole ? { kind: 'rejected', code: 'bad-request' } : { kind: 'offline' }
}

/** The step for one file this pass (docs/sync.md 3.1). A file waiting for its retry is not looked for on disk. */
function step(id: string, row: Row | null, now: number, files: FileStore): Step {
  if (row?.state === 'later' && row.retryAt > now) return 'wait'
  const have = files.get(id)
  if (!have) return 'download'
  if (row?.state === 'held') return 'none'
  if (row?.state === 'too-large' || have.size > FILE_CAP) return 'too-large'
  return 'upload'
}

async function readJson(path: string): Promise<{ rendered?: unknown } | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as { rendered?: unknown }
  } catch {
    return null
  }
}

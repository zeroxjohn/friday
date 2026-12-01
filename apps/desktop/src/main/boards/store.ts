import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { BOARD_CREATED, BOARD_KIND, BOARD_TITLE, BOARD_TRASH, type BoardShared } from '@friday/sync'
import { keysBetween } from '../../shared/zorder'
import type { BoardData, BoardSummary, ElementPut, PatchArgs, PatchResult } from '../../bridge/types'
import { SEEDS, type SeedName } from '../../shared/seeds'
import { MIGRATIONS } from './schema'

/** What seed() decides; see there. */
export interface SeedDue { due: boolean; existing: string | null; replace?: boolean; title?: string }

/**
 * The board's own sync registers (docs/sync.md 2.2) and the boards column each one mirrors. A register's value is
 * the column's value; it is synced when JSON.stringify(value) equals sync_records.synced.
 */
export const REGISTERS = { [BOARD_TITLE]: 'title', [BOARD_TRASH]: 'deleted_at', [BOARD_CREATED]: 'created_at' } as const
export type RegisterId = keyof typeof REGISTERS
export type RegisterValue = string | number | null
/** A record the server has, decoded: an element (data is its JSON, as friday.db keeps it) or a board register. */
export interface RemoteElement { id: string; rev: number; deleted: boolean; z: string; data: string }
export interface RemoteRegister { id: RegisterId; rev: number; value: RegisterValue }
/** Everything one push answer or one pull page brings for a board, written by takeRemote in one transaction. */
export interface RemoteTake {
  boardId: string; epoch: string; cursor: number; elements: RemoteElement[]; registers: RemoteRegister[]
  /** A push answer: its pending push is done. */
  settle: boolean
}
/**
 * What the page needs to redraw, emitted after COMMIT. conflict: the scene.conflict event this take wrote, and its loser
 * count. board: the take changed the board's title or trash state, so the board list changed.
 */
export interface Taken { rev: number; put: ElementPut[]; del: string[]; conflict?: Conflict; board?: true }
/** One scene.conflict event: its seq (what restoreConflict takes) and how many shapes it keeps. */
export interface Conflict { seq: number; count: number }
/** A local version that lost to another device's, kept in a scene.conflict event so Restore can put it back. */
export interface Loser { id: string; z: string; deleted: boolean; data: string }
interface ElementRow { z: string; rev: number; deleted: number; data: string; synced_rev: number | null; remote_rev: number }

/** Scene events kept per board. Older ones are pruned: the elements table is the snapshot they fold into. */
const KEEP_EVENTS = 500
const TRASH_DAYS = 30
export const MAX_TITLE = 200

export const newBoardId = () => Date.now().toString(36).padStart(9, '0') + randomBytes(5).toString('hex')

export const cleanTitle = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || 'Untitled'

interface BoardRow {
  id: string; title: string; created_at: number; updated_at: number; rev: number; element_count: number
  activity: string; thumbnail: Uint8Array | null; deleted_at: number | null; viewport: string | null; project_id: string | null
  shared: string | null
}

const summary = (r: BoardRow): BoardSummary => ({
  id: r.id, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at, rev: r.rev, elementCount: r.element_count,
  activity: r.activity, deletedAt: r.deleted_at, projectId: r.project_id ?? null, shared: r.shared ? (JSON.parse(r.shared) as BoardShared) : null,
  thumbnail: r.thumbnail ? 'data:image/webp;base64,' + Buffer.from(r.thumbnail).toString('base64') : null,
})

/**
 * The board library over one SQLite file (WAL). Synchronous: every call is one short transaction on the main
 * process, and the slowest (creating a 2,000-element board) takes a few ms. See docs/board-model.md.
 */
export class BoardStore {
  readonly db: DatabaseSync
  private now: () => number
  private patched = new Set<(boardId: string) => void>()

  constructor(path: string, now: () => number = Date.now) {
    this.now = now
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    const v = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    for (let i = v; i < MIGRATIONS.length; i++) {
      this.tx(() => {
        this.db.exec(MIGRATIONS[i])
        this.db.exec(`PRAGMA user_version = ${i + 1}`)
      })
    }
  }

  close() { this.db.close() }

  /** After each patch that changed the scene, outside its transaction: sync pushes it sooner while the board's live socket is up. Returns the unsubscribe. */
  onPatched(fn: (boardId: string) => void): () => void {
    this.patched.add(fn)
    return () => this.patched.delete(fn)
  }

  /** Inside another tx() it joins that one, so sync can settle its marks and takeRemote in one commit. */
  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      this.db.exec('COMMIT')
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  private row(id: string) {
    return this.db.prepare('SELECT * FROM boards WHERE id = ?').get(id) as BoardRow | undefined
  }

  private live(id: string) {
    const r = this.row(id)
    if (!r || r.deleted_at !== null) throw new Error('no such board: ' + id)
    return r
  }

  getSetting(key: string) {
    return (this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null
  }

  setSetting(key: string, value: string) {
    this.db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  /** Returns the event's seq. */
  private event(boardId: string, rev: number, type: string, actor: string, payload: unknown, commandId: string | null = null) {
    return Number(this.db.prepare('INSERT INTO board_events(board_id, rev, type, actor, at, command_id, payload) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(boardId, rev, type, actor, this.now(), commandId, JSON.stringify(payload)).lastInsertRowid)
  }

  list(): { boards: BoardSummary[]; trash: BoardSummary[] } {
    const cols = 'id, title, created_at, updated_at, rev, element_count, activity, thumbnail, deleted_at, project_id, shared, NULL AS viewport'
    const boards = this.db.prepare(`SELECT ${cols} FROM boards WHERE deleted_at IS NULL ORDER BY updated_at DESC, id DESC`).all() as unknown as BoardRow[]
    const trash = this.db.prepare(`SELECT ${cols} FROM boards WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`).all() as unknown as BoardRow[]
    return { boards: boards.map(summary), trash: trash.map(summary) }
  }

  get(id: string) {
    const r = this.row(id)
    return r ? summary(r) : null
  }

  /** A new board, empty or with imported elements (already in friday's model). Keys are assigned in list order. */
  create(a: { title?: string; elements?: Record<string, unknown>[]; viewport?: unknown; source?: string; activity?: string; projectId?: string | null } = {}): BoardSummary {
    return this.tx(() => this.insert(a))
  }

  /** The old localStorage autosave as a board, once: the flag and the board commit together. */
  importAutosave(a: { title: string; elements: Record<string, unknown>[]; viewport?: unknown }): BoardSummary | null {
    return this.tx(() => {
      if (this.getSetting('autosave_imported')) return null
      this.setSetting('autosave_imported', String(this.now()))
      return this.insert({ ...a, source: 'autosave', activity: 'Imported from the previous autosave' })
    })
  }

  /**
   * Built-in boards (src/renderer/boards/seeds) arrive once per library: due when the library never got one. A
   * board from a build before this flag counts as received; a live one is shown once more, a trashed one stays gone.
   * Creating a seed board sets the flag in the same transaction.
   *
   * Each seed has a version (shared/seeds.ts). The settings keep the version this library got (seed:<name>:version,
   * 1 when missing) and the board's rev just after it got it (seed:<name>:rev, 1 when missing: a new board with
   * elements starts at rev 1). When the seed is newer, a board still at that rev with its title unchanged is replaced
   * in place (replace: true, see reseed()); an edited one stays, and the new one comes as "<title> (v<n>)". A
   * deleted one stays gone.
   */
  seed(name: SeedName): SeedDue {
    const key = 'seed:' + name, s = SEEDS[name]
    return this.tx(() => {
      const id = this.getSetting(key)
      if (!id) {
        const row = this.db.prepare('SELECT id, deleted_at FROM boards WHERE source = ? ORDER BY deleted_at IS NULL DESC, created_at DESC LIMIT 1').get(key) as { id: string; deleted_at: number | null } | undefined
        if (!row) return { due: true, existing: null }
        this.setSetting(key, row.id)
        this.setSetting(key + ':version', String(s.version))
        return row.deleted_at === null ? { due: true, existing: row.id } : { due: false, existing: null }
      }
      if (Number(this.getSetting(key + ':version') ?? 1) >= s.version) return { due: false, existing: null }
      const row = this.row(id)
      if (!row || row.deleted_at !== null) {
        this.setSetting(key + ':version', String(s.version))
        return { due: false, existing: null }
      }
      if (row.rev === Number(this.getSetting(key + ':rev') ?? 1) && row.title === s.title) return { due: true, existing: row.id, replace: true }
      return { due: true, existing: null, title: `${s.title} (v${s.version})` }
    })
  }

  /**
   * Replace an unedited seed board's scene with the new version's, in place: same board, title and place in the
   * list. The old elements become tombstones and the change is one scene event, like any patch. Refused (null) when
   * the board is not the library's copy of the seed, or someone edited it since seed() said so.
   */
  reseed(name: SeedName, id: string, elements: Record<string, unknown>[]): BoardSummary | null {
    const key = 'seed:' + name, s = SEEDS[name]
    return this.tx(() => {
      const r = this.row(id)
      if (!r || r.deleted_at !== null || this.getSetting(key) !== id) return null
      if (r.rev !== Number(this.getSetting(key + ':rev') ?? 1) || r.title !== s.title) return null
      const next = r.rev + 1
      const del = (this.db.prepare('SELECT id FROM elements WHERE board_id = ? AND deleted = 0').all(id) as { id: string }[]).map((x) => x.id)
      this.db.prepare('UPDATE elements SET deleted = 1, rev = ? WHERE board_id = ? AND deleted = 0').run(next, id)
      const keys = keysBetween(null, null, elements.length)
      const put: ElementPut[] = elements.map((el, i) => ({ id: String(el.id), z: keys[i], el }))
      const up = this.db.prepare(`INSERT INTO elements(board_id, id, z, rev, deleted, data) VALUES(?, ?, ?, ?, 0, ?)
        ON CONFLICT(board_id, id) DO UPDATE SET z = excluded.z, rev = excluded.rev, deleted = 0, data = excluded.data`)
      for (const p of put) up.run(id, p.id, p.z, next, JSON.stringify(p.el))
      this.db.prepare('UPDATE boards SET rev = ?, updated_at = ?, element_count = ?, activity = ?, viewport = NULL, thumbnail = NULL WHERE id = ?')
        .run(next, this.now(), elements.length, `Updated to version ${s.version}`, id)
      this.event(id, next, 'scene.patched', 'seed', { baseRev: r.rev, put, del, seed: { name, version: s.version } })
      this.setSetting(key + ':version', String(s.version))
      this.setSetting(key + ':rev', String(next))
      return summary(this.row(id)!)
    })
  }

  private insert(a: { title?: string; elements?: Record<string, unknown>[]; viewport?: unknown; source?: string; activity?: string; projectId?: string | null }) {
    const id = newBoardId()
    const t = this.now()
    const els = a.elements ?? []
    if (a.source?.startsWith('seed:')) {
      const seed = SEEDS[a.source.slice(5) as SeedName]
      this.setSetting(a.source, id)
      if (seed) {
        this.setSetting(a.source + ':version', String(seed.version))
        this.setSetting(a.source + ':rev', String(els.length ? 1 : 0))
      }
    }
    {
      const rev = els.length ? 1 : 0
      this.db.prepare('INSERT INTO boards(id, title, created_at, updated_at, rev, element_count, activity, viewport, source, project_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, cleanTitle(a.title ?? 'Untitled'), t, t, rev, els.length, a.activity ?? '', a.viewport ? JSON.stringify(a.viewport) : null, a.source ?? 'new', a.projectId ?? null)
      const keys = keysBetween(null, null, els.length)
      const ins = this.db.prepare('INSERT INTO elements(board_id, id, z, rev, data) VALUES(?, ?, ?, ?, ?)')
      els.forEach((el, i) => ins.run(id, String(el.id), keys[i], rev, JSON.stringify(el)))
      this.event(id, rev, 'board.created', 'user', { title: a.title, source: a.source ?? 'new', elements: els.length, ...(a.projectId ? { projectId: a.projectId } : {}) })
      return summary(this.row(id)!)
    }
  }

  /** The scene in draw order. Element JSON is joined, not parsed, so the page parses it once. */
  open(id: string): BoardData {
    const r = this.live(id)
    const rows = this.db.prepare('SELECT z, data FROM elements WHERE board_id = ? AND deleted = 0 ORDER BY z').all(id) as { z: string; data: string }[]
    this.setSetting('active_board', id)
    return {
      board: summary(r), rev: r.rev, viewport: r.viewport ? JSON.parse(r.viewport) : null,
      elements: '[' + rows.map((x) => x.data).join(',') + ']', z: rows.map((x) => x.z),
    }
  }

  rename(id: string, title: string) {
    const r = this.live(id)
    const clean = cleanTitle(title)
    if (clean === r.title) return summary(r)
    return this.tx(() => {
      this.db.prepare('UPDATE boards SET title = ?, updated_at = ? WHERE id = ?').run(clean, this.now(), id)
      this.event(id, r.rev, 'board.renamed', 'user', { from: r.title, to: clean })
      return summary(this.row(id)!)
    })
  }

  /** A copy of the drawing only. The chat, runs and links stay with the original (they describe its history). */
  duplicate(id: string, title?: string) {
    const r = this.live(id)
    const nid = newBoardId()
    const t = this.now()
    return this.tx(() => {
      const rev = r.element_count ? 1 : 0
      this.db.prepare('INSERT INTO boards(id, title, created_at, updated_at, rev, element_count, activity, viewport, thumbnail, source, project_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(nid, cleanTitle(title ?? r.title + ' copy'), t, t, rev, r.element_count, 'Duplicated from ' + r.title, r.viewport, r.thumbnail, 'duplicate', r.project_id)
      this.db.prepare('INSERT INTO elements(board_id, id, z, rev, deleted, data) SELECT ?, id, z, ?, 0, data FROM elements WHERE board_id = ? AND deleted = 0').run(nid, rev, id)
      this.event(nid, rev, 'board.created', 'user', { source: 'duplicate', from: id, fromRev: r.rev })
      return summary(this.row(nid)!)
    })
  }

  /** Move to the trash. Nothing is lost until the trash is purged (after 30 days, or on purge()). */
  trash(id: string) {
    const r = this.live(id)
    this.db.prepare('UPDATE boards SET deleted_at = ? WHERE id = ?').run(this.now(), id)
    this.event(id, r.rev, 'board.trashed', 'user', {})
    if (this.getSetting('active_board') === id) this.db.prepare("DELETE FROM settings WHERE key = 'active_board'").run()
  }

  restore(id: string) {
    const r = this.row(id)
    if (!r || r.deleted_at === null) return r ? summary(r) : null
    this.db.prepare('UPDATE boards SET deleted_at = NULL WHERE id = ?').run(id)
    this.event(id, r.rev, 'board.restored', 'user', {})
    return summary(this.row(id)!)
  }

  purge(id: string) {
    this.db.prepare('DELETE FROM boards WHERE id = ? AND deleted_at IS NOT NULL').run(id)
  }

  purgeOldTrash() {
    this.db.prepare('DELETE FROM boards WHERE deleted_at IS NOT NULL AND deleted_at < ?').run(this.now() - TRASH_DAYS * 864e5)
  }

  /**
   * Apply a scene patch against a base revision (compare-and-set). When the base is current, every op applies.
   * When another writer moved the board on, ops on elements nobody else touched since the base still apply
   * (per-element merge); ops on elements changed after the base are refused and come back as conflicts, with the
   * stored version, for the caller to rebase. A retried command id returns the first result.
   */
  patch(a: PatchArgs): PatchResult {
    const before = this.row(a.id)?.rev
    const res = this.apply(a)
    if (before !== undefined && res.rev !== before && !this.db.isTransaction) for (const fn of this.patched) fn(a.id)
    return res
  }

  private apply(a: PatchArgs): PatchResult {
    return this.tx(() => {
      if (a.commandId) {
        const done = this.db.prepare('SELECT rev FROM board_events WHERE command_id = ?').get(a.commandId) as { rev: number } | undefined
        if (done) return { ...this.result(a.id, []), rev: done.rev }
      }
      const r = this.live(a.id)
      const next = r.rev + 1
      const stale = a.baseRev !== r.rev
      const cur = this.db.prepare('SELECT rev, deleted, z, data FROM elements WHERE board_id = ? AND id = ?')
      const conflicts: PatchResult['conflicts'] = []
      const touchedSince = (id: string) => {
        if (!stale) return false
        const row = cur.get(a.id, id) as { rev: number; deleted: number; z: string; data: string } | undefined
        if (!row || row.rev <= a.baseRev) return false
        conflicts.push({ id, z: row.deleted ? null : row.z, el: row.deleted ? null : JSON.parse(row.data) })
        return true
      }
      const put: ElementPut[] = a.put.filter((p) => !touchedSince(p.id))
      const del = a.del.filter((id) => !touchedSince(id))
      if (!put.length && !del.length) return this.result(a.id, conflicts)
      const up = this.db.prepare(`INSERT INTO elements(board_id, id, z, rev, deleted, data) VALUES(?, ?, ?, ?, 0, ?)
        ON CONFLICT(board_id, id) DO UPDATE SET z = excluded.z, rev = excluded.rev, deleted = 0, data = excluded.data`)
      for (const p of put) up.run(a.id, p.id, p.z, next, JSON.stringify(p.el))
      const tomb = this.db.prepare('UPDATE elements SET deleted = 1, rev = ? WHERE board_id = ? AND id = ? AND deleted = 0')
      for (const id of del) tomb.run(next, a.id, id)
      const count = (this.db.prepare('SELECT count(*) AS n FROM elements WHERE board_id = ? AND deleted = 0').get(a.id) as { n: number }).n
      this.db.prepare('UPDATE boards SET rev = ?, updated_at = ?, element_count = ?, activity = coalesce(?, activity) WHERE id = ?')
        .run(next, this.now(), count, a.activity ?? null, a.id)
      this.event(a.id, next, 'scene.patched', a.actor ?? 'user', { baseRev: a.baseRev, put, del }, a.commandId ?? null)
      this.db.prepare("DELETE FROM board_events WHERE board_id = ? AND type = 'scene.patched' AND rev <= ?").run(a.id, next - KEEP_EVENTS)
      return this.result(a.id, conflicts)
    })
  }

  private result(id: string, conflicts: PatchResult['conflicts']): PatchResult {
    const r = this.row(id)!
    return { rev: r.rev, updatedAt: r.updated_at, elementCount: r.element_count, activity: r.activity, conflicts }
  }

  /**
   * Write what the server sent for one board (src/main/sync): elements, board registers, the cursor and, for a push
   * answer, the end of its pending push. Each record applies once: one at or below the row's remote_rev is already
   * here. An element the same as the local row only gets marked synced. Any other take replaces the row at the next
   * local rev, synced; when the local row had changes the server never got, they lost the race, and their full local
   * version goes into one scene.conflict event for Restore. null: the board is gone (purged).
   */
  takeRemote(t: RemoteTake): Taken | null {
    return this.tx(() => {
      const r = this.row(t.boardId)
      if (!r) return null
      const next = r.rev + 1
      const cur = this.db.prepare('SELECT z, rev, deleted, data, synced_rev, remote_rev FROM elements WHERE board_id = ? AND id = ?')
      const mark = this.db.prepare('UPDATE elements SET remote_rev = ?, synced_rev = rev WHERE board_id = ? AND id = ?')
      const up = this.db.prepare(`INSERT INTO elements(board_id, id, z, rev, deleted, data, synced_rev, remote_rev) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(board_id, id) DO UPDATE SET z = excluded.z, rev = excluded.rev, deleted = excluded.deleted, data = excluded.data,
        synced_rev = excluded.synced_rev, remote_rev = excluded.remote_rev`)
      const put: ElementPut[] = [], del: string[] = [], losers: Loser[] = []
      let wrote = false, conflict: Conflict | undefined
      for (const e of t.elements) {
        const row = cur.get(t.boardId, e.id) as ElementRow | undefined
        if (row && e.rev <= row.remote_rev) continue
        if (row && (row.deleted === 1 ? e.deleted : !e.deleted && row.z === e.z && row.data === e.data)) {
          mark.run(e.rev, t.boardId, e.id)
          continue
        }
        if (row && row.synced_rev !== row.rev) losers.push({ id: e.id, z: row.z, deleted: row.deleted === 1, data: row.data })
        up.run(t.boardId, e.id, e.z, next, e.deleted ? 1 : 0, e.data, next, e.rev)
        wrote = true
        if (!e.deleted) put.push({ id: e.id, z: e.z, el: JSON.parse(e.data) })
        else if (row?.deleted === 0) del.push(e.id)
      }
      const known = this.db.prepare('SELECT remote_rev FROM sync_records WHERE board_id = ? AND kind = ? AND id = ?')
      const synced = this.db.prepare(`INSERT INTO sync_records(board_id, kind, id, remote_rev, synced) VALUES(?, ?, ?, ?, ?)
        ON CONFLICT(board_id, kind, id) DO UPDATE SET remote_rev = excluded.remote_rev, synced = excluded.synced`)
      let changed = wrote, board = false
      for (const g of t.registers) {
        const k = known.get(t.boardId, BOARD_KIND, g.id) as { remote_rev: number } | undefined
        if (k && g.rev <= k.remote_rev) continue
        synced.run(t.boardId, BOARD_KIND, g.id, g.rev, JSON.stringify(g.value))
        if (r[REGISTERS[g.id]] === g.value) continue
        this.db.prepare(`UPDATE boards SET ${REGISTERS[g.id]} = ? WHERE id = ?`).run(g.value, t.boardId)
        changed = board = true
        if (g.id === BOARD_TITLE) this.event(t.boardId, r.rev, 'board.renamed', 'sync', { from: r.title, to: g.value })
        if (g.id === BOARD_TRASH) this.event(t.boardId, r.rev, g.value === null ? 'board.restored' : 'board.trashed', 'sync', {})
        if (g.id === BOARD_TRASH && g.value !== null && this.getSetting('active_board') === t.boardId) this.db.prepare("DELETE FROM settings WHERE key = 'active_board'").run()
      }
      if (wrote) {
        const count = (this.db.prepare('SELECT count(*) AS n FROM elements WHERE board_id = ? AND deleted = 0').get(t.boardId) as { n: number }).n
        this.db.prepare('UPDATE boards SET rev = ?, element_count = ? WHERE id = ?').run(next, count, t.boardId)
        this.event(t.boardId, next, 'scene.patched', 'sync', { baseRev: r.rev, put, del })
        if (losers.length) conflict = { seq: this.event(t.boardId, next, 'scene.conflict', 'sync', { losers }), count: losers.length }
        this.db.prepare("DELETE FROM board_events WHERE board_id = ? AND type = 'scene.patched' AND rev <= ?").run(t.boardId, next - KEEP_EVENTS)
      }
      if (changed) this.db.prepare('UPDATE boards SET updated_at = ? WHERE id = ?').run(this.now(), t.boardId)
      this.db.prepare(`INSERT INTO sync_boards(board_id, epoch, cursor) VALUES(?, ?, ?)
        ON CONFLICT(board_id) DO UPDATE SET epoch = excluded.epoch, cursor = excluded.cursor`).run(t.boardId, t.epoch, t.cursor)
      if (t.settle) this.db.prepare('UPDATE sync_boards SET pending = NULL WHERE board_id = ?').run(t.boardId)
      return { rev: wrote ? next : r.rev, put, del, ...(conflict ? { conflict } : {}), ...(board ? { board: true as const } : {}) }
    })
  }

  /**
   * The board's scene.conflict events the person has not been offered yet (seq above sync_boards.conflicts_seen),
   * oldest first. They count as offered from here on, so each one is offered once, also after a restart.
   */
  takeConflicts(boardId: string): Conflict[] {
    return this.tx(() => {
      const seen = (this.db.prepare('SELECT conflicts_seen AS n FROM sync_boards WHERE board_id = ?').get(boardId) as { n: number } | undefined)?.n ?? 0
      const rows = this.db.prepare("SELECT seq, payload FROM board_events WHERE board_id = ? AND type = 'scene.conflict' AND seq > ? ORDER BY seq").all(boardId, seen) as { seq: number; payload: string }[]
      if (!rows.length) return []
      this.db.prepare(`INSERT INTO sync_boards(board_id, conflicts_seen) VALUES(?, ?)
        ON CONFLICT(board_id) DO UPDATE SET conflicts_seen = excluded.conflicts_seen`).run(boardId, rows.at(-1)!.seq)
      return rows.map((r) => ({ seq: r.seq, count: (JSON.parse(r.payload) as { losers: Loser[] }).losers.length }))
    })
  }

  /**
   * A board another device made, under its id, empty until its first pull. Its registers count as synced at rev 0:
   * the library just said the server has these values, so they are not pushed back, and the pull brings the real revs.
   */
  adopt(a: { id: string; title: string; createdAt: number; updatedAt: number; shared?: BoardShared | null }): BoardSummary {
    return this.tx(() => {
      const title = cleanTitle(a.title)
      this.db.prepare("INSERT INTO boards(id, title, created_at, updated_at, source, shared) VALUES(?, ?, ?, ?, 'sync', ?)").run(a.id, title, a.createdAt, a.updatedAt, a.shared ? JSON.stringify(a.shared) : null)
      const synced = this.db.prepare('INSERT INTO sync_records(board_id, kind, id, remote_rev, synced) VALUES(?, ?, ?, 0, ?)')
      for (const [id, value] of [[BOARD_TITLE, title], [BOARD_TRASH, null], [BOARD_CREATED, a.createdAt]] as const) synced.run(a.id, BOARD_KIND, id, JSON.stringify(value))
      this.event(a.id, 0, 'board.created', 'sync', { title, source: 'sync', elements: 0 })
      return summary(this.row(a.id)!)
    })
  }

  /**
   * Put the losers of one scene.conflict event back, as the person's own edit at the current rev, so the next push
   * makes them the server's version. Once per event: a second call changes nothing and returns no put or del.
   */
  restoreConflict(boardId: string, seq: number): Taken | null {
    return this.tx(() => {
      const ev = this.db.prepare("SELECT payload FROM board_events WHERE seq = ? AND board_id = ? AND type = 'scene.conflict'").get(seq, boardId) as { payload: string } | undefined
      if (!ev) return null
      const r = this.live(boardId)
      const commandId = 'restore-' + seq
      if (this.db.prepare('SELECT 1 FROM board_events WHERE command_id = ?').get(commandId)) return { rev: r.rev, put: [], del: [] }
      const { losers } = JSON.parse(ev.payload) as { losers: Loser[] }
      const put = losers.filter((l) => !l.deleted).map((l) => ({ id: l.id, z: l.z, el: JSON.parse(l.data) }))
      const del = losers.filter((l) => l.deleted).map((l) => l.id)
      const n = losers.length
      const res = this.patch({ id: boardId, baseRev: r.rev, put, del, actor: 'user', commandId, activity: `Restored ${n} shape${n === 1 ? '' : 's'} changed on another device` })
      return { rev: res.rev, put, del }
    })
  }

  /** The people of a shared board as the library says them; null: only this account has it. true when the column changed. */
  setShared(id: string, shared: BoardShared | null): boolean {
    const value = shared ? JSON.stringify(shared) : null
    return Number(this.db.prepare('UPDATE boards SET shared = ? WHERE id = ? AND shared IS NOT ?').run(value, id, value).changes) > 0
  }

  /**
   * A shared board this account is no longer on (removed, or left): it goes from friday.db with its chat, live or in
   * the trash. Returns what it was, or null when it was not here.
   */
  remove(id: string): BoardSummary | null {
    return this.tx(() => {
      const r = this.row(id)
      if (!r) return null
      this.db.prepare('DELETE FROM boards WHERE id = ?').run(id)
      if (this.getSetting('active_board') === id) this.db.prepare("DELETE FROM settings WHERE key = 'active_board'").run()
      return summary(r)
    })
  }

  /** View state: not part of the scene, so it never bumps the revision or the event log. */
  setView(id: string, viewport: unknown, thumbnail?: Uint8Array | null) {
    if (thumbnail === undefined) this.db.prepare('UPDATE boards SET viewport = ? WHERE id = ?').run(JSON.stringify(viewport), id)
    else this.db.prepare('UPDATE boards SET viewport = ?, thumbnail = ? WHERE id = ?').run(JSON.stringify(viewport), thumbnail, id)
  }
}

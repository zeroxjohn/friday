import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { keysBetween } from '../../shared/zorder'
import type { BoardData, BoardSummary, ElementPut, PatchArgs, PatchResult } from '../../bridge/types'
import { MIGRATIONS } from './schema'

/** Scene events kept per board. Older ones are pruned: the elements table is the snapshot they fold into. */
const KEEP_EVENTS = 500
const TRASH_DAYS = 30
export const MAX_TITLE = 200

export const newBoardId = () => Date.now().toString(36).padStart(9, '0') + randomBytes(5).toString('hex')

export const cleanTitle = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || 'Untitled'

interface BoardRow {
  id: string; title: string; created_at: number; updated_at: number; rev: number; element_count: number
  activity: string; thumbnail: Uint8Array | null; deleted_at: number | null; viewport: string | null; chat?: string | null
}

/** The coordinator's last assistant message, as one JSON column (messages(session_id, seq) is indexed). */
const CHAT_COL = `(SELECT json_object('content', m.content, 'at', m.created_at) FROM sessions s JOIN messages m ON m.session_id = s.id
  WHERE s.board_id = boards.id AND s.kind = 'coordinator' AND m.role = 'assistant' ORDER BY s.created_at DESC, m.seq DESC LIMIT 1) AS chat`

const chatPreview = (raw: string | null | undefined): BoardSummary['chat'] => {
  if (!raw) return null
  try {
    const j = JSON.parse(raw) as { content: string; at: number }
    const text = String((JSON.parse(j.content) as { text?: unknown }).text ?? '').replace(/\s+/g, ' ').trim()
    return text ? { text: text.slice(0, 300), at: j.at } : null
  } catch {
    return null
  }
}

const summary = (r: BoardRow): BoardSummary => ({
  id: r.id, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at, rev: r.rev, elementCount: r.element_count,
  activity: r.activity, deletedAt: r.deleted_at, chat: chatPreview(r.chat),
  thumbnail: r.thumbnail ? 'data:image/webp;base64,' + Buffer.from(r.thumbnail).toString('base64') : null,
})

/**
 * The board library over one SQLite file (WAL). Synchronous: every call is one short transaction on the main
 * process, and the slowest (creating a 2,000-element board) takes a few ms. See docs/board-model.md.
 */
export class BoardStore {
  readonly db: DatabaseSync
  private now: () => number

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

  tx<T>(fn: () => T): T {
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
    return this.db.prepare('SELECT *, ' + CHAT_COL + ' FROM boards WHERE id = ?').get(id) as BoardRow | undefined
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

  private event(boardId: string, rev: number, type: string, actor: string, payload: unknown, commandId: string | null = null) {
    this.db.prepare('INSERT INTO board_events(board_id, rev, type, actor, at, command_id, payload) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(boardId, rev, type, actor, this.now(), commandId, JSON.stringify(payload))
  }

  list(): { boards: BoardSummary[]; trash: BoardSummary[] } {
    const cols = 'id, title, created_at, updated_at, rev, element_count, activity, thumbnail, deleted_at, NULL AS viewport, ' + CHAT_COL
    const boards = this.db.prepare(`SELECT ${cols} FROM boards WHERE deleted_at IS NULL ORDER BY updated_at DESC, id DESC`).all() as unknown as BoardRow[]
    const trash = this.db.prepare(`SELECT ${cols} FROM boards WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`).all() as unknown as BoardRow[]
    return { boards: boards.map(summary), trash: trash.map(summary) }
  }

  get(id: string) {
    const r = this.row(id)
    return r ? summary(r) : null
  }

  /** A new board, empty or with imported elements (already in friday's model). Keys are assigned in list order. */
  create(a: { title?: string; elements?: Record<string, unknown>[]; viewport?: unknown; source?: string; activity?: string } = {}): BoardSummary {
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
   */
  seed(name: 'architecture'): { due: boolean; existing: string | null } {
    const key = 'seed:' + name
    return this.tx(() => {
      if (this.getSetting(key)) return { due: false, existing: null }
      const row = this.db.prepare('SELECT id, deleted_at FROM boards WHERE source = ? ORDER BY deleted_at IS NULL DESC, created_at DESC LIMIT 1').get(key) as { id: string; deleted_at: number | null } | undefined
      if (!row) return { due: true, existing: null }
      this.setSetting(key, row.id)
      return row.deleted_at === null ? { due: true, existing: row.id } : { due: false, existing: null }
    })
  }

  private insert(a: { title?: string; elements?: Record<string, unknown>[]; viewport?: unknown; source?: string; activity?: string }) {
    const id = newBoardId()
    const t = this.now()
    const els = a.elements ?? []
    if (a.source?.startsWith('seed:')) this.setSetting(a.source, id)
    {
      const rev = els.length ? 1 : 0
      this.db.prepare('INSERT INTO boards(id, title, created_at, updated_at, rev, element_count, activity, viewport, source) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, cleanTitle(a.title ?? 'Untitled'), t, t, rev, els.length, a.activity ?? '', a.viewport ? JSON.stringify(a.viewport) : null, a.source ?? 'new')
      const keys = keysBetween(null, null, els.length)
      const ins = this.db.prepare('INSERT INTO elements(board_id, id, z, rev, data) VALUES(?, ?, ?, ?, ?)')
      els.forEach((el, i) => ins.run(id, String(el.id), keys[i], rev, JSON.stringify(el)))
      this.event(id, rev, 'board.created', 'user', { title: a.title, source: a.source ?? 'new', elements: els.length })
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
      this.db.prepare('INSERT INTO boards(id, title, created_at, updated_at, rev, element_count, activity, viewport, thumbnail, source) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(nid, cleanTitle(title ?? r.title + ' copy'), t, t, rev, r.element_count, 'Duplicated from ' + r.title, r.viewport, r.thumbnail, 'duplicate')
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

  /** View state: not part of the scene, so it never bumps the revision or the event log. */
  setView(id: string, viewport: unknown, thumbnail?: Uint8Array | null) {
    if (thumbnail === undefined) this.db.prepare('UPDATE boards SET viewport = ? WHERE id = ?').run(JSON.stringify(viewport), id)
    else this.db.prepare('UPDATE boards SET viewport = ?, thumbnail = ? WHERE id = ?').run(JSON.stringify(viewport), thumbnail, id)
  }
}

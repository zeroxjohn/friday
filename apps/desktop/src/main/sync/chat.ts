import { randomBytes } from 'node:crypto'
import {
  CARD_KIND, decodeChat, encodeChat, LINK_KIND, MESSAGE_KIND, Rev, RUN_KIND, SESSION_KIND, TOOL_KIND, UserId,
  type ChatData, type ChatKind, type Op, type StoredRecord,
} from '@friday/sync'
import type { BoardStore } from '../boards/store'

// Sync's view of a board's chat rows (docs/sync.md section 4): which rows the server lacks, the ops that send them,
// what an answer marks, and the take of what another device wrote. sync_rows holds what the server has of each row; a
// row with no entry was never sent, and triggers (migration 10) bump ver on every change to a row that has one. Every
// function here runs inside the caller's transaction (state.ts collect, settle and take).

/** One chat row a push sends: settle marks ver as what the server has. */
export interface ChatItem { kind: ChatKind; id: string; ver: number }
/** What a take wrote, for the page (CoordinatorService.synced). card: a deleted run's card. */
export interface ChatTaken { put: { kind: ChatKind; id: string }[]; del: { kind: ChatKind; id: string; card: string | null }[] }

type Row = Record<string, string | number | null>
interface Spec { table: string; from: string; board: string; where?: string; order: string; data(r: Row): ChatData }

const json = <T>(s: unknown, fallback: T): T => {
  try { return typeof s === 'string' ? (JSON.parse(s) as T) : fallback } catch { return fallback }
}
const str = (v: unknown) => (v === null || v === undefined ? null : String(v))
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

/** Each kind: its table, how a row reaches its board, and its record data. Parents first: the order of a push and a take. */
const SPECS: Record<ChatKind, Spec> = {
  [CARD_KIND]: {
    table: 'answer_cards', from: 'answer_cards t', board: 't.board_id', order: 't.created_at, t.rowid',
    data: (r) => ({ anchor: json<string[]>(r.anchor, []), x: num(r.x), y: num(r.y), w: num(r.w), h: num(r.h), scale: num(r.scale), dismissed: num(r.dismissed_at), at: Number(r.created_at), name: str(r.name), named: Number(r.named_turns) }),
  },
  [SESSION_KIND]: {
    table: 'sessions', from: 'sessions t', board: 't.board_id', order: 't.created_at, t.rowid',
    data: (r) => ({ kind: r.kind as 'coordinator', parent: str(r.parent_session_id), title: String(r.title), at: Number(r.created_at) }),
  },
  [RUN_KIND]: {
    table: 'runs', from: 'runs t JOIN sessions s ON s.id = t.session_id', board: 's.board_id', order: 't.created_at, t.rowid',
    data: (r) => ({
      session: String(r.session_id), parent: str(r.parent_run_id), ordinal: Number(r.ordinal), kind: r.kind as 'turn', title: String(r.title), status: String(r.status),
      at: Number(r.created_at), started: num(r.started_at), ended: num(r.ended_at), result: str(r.result), card: str(r.card_id),
    }),
  },
  [MESSAGE_KIND]: {
    table: 'messages', from: 'messages t JOIN sessions s ON s.id = t.session_id', board: 's.board_id', order: 't.created_at, t.seq',
    data: (r) => {
      const c = json<{ text?: unknown; selection?: unknown }>(r.content, {})
      return {
        session: String(r.session_id), seq: Number(r.seq), role: r.role as 'user', run: str(r.run_id), at: Number(r.created_at),
        text: typeof c.text === 'string' ? c.text : '', selection: Array.isArray(c.selection) ? c.selection.map(String) : [],
      }
    },
  },
  [TOOL_KIND]: {
    table: 'tool_calls', from: 'tool_calls t JOIN runs u ON u.id = t.run_id JOIN sessions s ON s.id = u.session_id', board: 's.board_id', order: 't.started_at, t.rowid',
    data: (r) => ({ run: String(r.run_id), message: str(r.message_id), name: String(r.name), status: String(r.status), input: String(r.input), output: str(r.output), started: Number(r.started_at), ended: num(r.ended_at) }),
  },
  [LINK_KIND]: {
    table: 'links', from: 'links t', board: 't.board_id', where: "t.from_kind <> 'code_ref' AND t.to_kind <> 'code_ref'", order: 't.created_at, t.rowid',
    data: (r) => ({ from: { kind: String(r.from_kind), id: String(r.from_id) }, to: { kind: String(r.to_kind), id: String(r.to_id) }, role: String(r.role), anchor: str(r.anchor), at: Number(r.created_at) }),
  },
}
export const CHAT_ORDER = Object.keys(SPECS) as ChatKind[]
const rank = (k: ChatKind) => CHAT_ORDER.indexOf(k)
const where = (s: Spec) => (s.where ? ' AND ' + s.where : '')

/** Every board with a chat row the server lacks: a changed entry (the partial index), or a row with no entry. */
export function chatDirtyBoards(store: BoardStore): string[] {
  const fresh = CHAT_ORDER.map((k) => `SELECT ${SPECS[k].board} AS id FROM ${SPECS[k].from} WHERE ${SPECS[k].board} IS NOT NULL${where(SPECS[k])}
    AND NOT EXISTS (SELECT 1 FROM sync_rows r WHERE r.kind = '${k}' AND r.id = t.id)`)
  const rows = store.db.prepare(['SELECT board_id AS id FROM sync_rows WHERE synced IS NOT ver', ...fresh].join(' UNION ')).all() as { id: string }[]
  return rows.map((r) => r.id)
}

/** The row as a record: its data, or null when it cannot be one (docs/sync.md 4.3). */
function encode(kind: ChatKind, r: Row) {
  return encodeChat(kind, SPECS[kind].data(r) as never)
}

/**
 * The board's chat ops, after its elements: live rows parents first, then tombstones children first. add returns false
 * once the push is full; the rest waits for the next push, so a child never goes before its parent. A row sent for the
 * first time gets its entry here, in the transaction that writes the push as pending. tooLarge: rows that cannot be a
 * record. cut: the board's rows whose last push was cut to fit.
 */
export function collectChat(store: BoardStore, boardId: string, add: (op: Op, item: ChatItem) => boolean): { tooLarge: number; cut: number } {
  const { db } = store
  const entry = db.prepare(`INSERT INTO sync_rows(board_id, kind, id, cut) VALUES(?, ?, ?, ?)
    ON CONFLICT(kind, id) DO UPDATE SET cut = excluded.cut`)
  let tooLarge = 0, full = false
  for (const kind of CHAT_ORDER) {
    if (full) break
    const s = SPECS[kind]
    const rows = db.prepare(`SELECT t.*, r.ver AS sync_ver, r.remote_rev AS sync_base FROM ${s.from} LEFT JOIN sync_rows r ON r.kind = ? AND r.id = t.id
      WHERE ${s.board} = ?${where(s)} AND (r.id IS NULL OR r.synced IS NOT r.ver) ORDER BY ${s.order}`).all(kind, boardId) as Row[]
    for (const r of rows) {
      const e = encode(kind, r)
      if (!e) { tooLarge++; continue }
      const id = String(r.id)
      if (!add({ kind, id, base: Rev.parse(r.sync_base ?? 0), deleted: false, data: e.data }, { kind, id, ver: Number(r.sync_ver ?? 0) })) { full = true; break }
      entry.run(boardId, kind, id, e.cut ? 1 : 0)
    }
  }
  const clean = db.prepare('UPDATE sync_rows SET synced = ver WHERE kind = ? AND id = ?')
  for (const kind of [...CHAT_ORDER].reverse()) {
    if (full) break
    const s = SPECS[kind]
    const gone = db.prepare(`SELECT id, ver, remote_rev FROM sync_rows r WHERE board_id = ? AND kind = ? AND synced IS NOT ver
      AND NOT EXISTS (SELECT 1 FROM ${s.table} t WHERE t.id = r.id)`).all(boardId, kind) as { id: string; ver: number; remote_rev: number }[]
    for (const g of gone) {
      // never on the server: nothing to delete there
      if (!g.remote_rev) clean.run(kind, g.id)
      else if (!add({ kind, id: g.id, base: Rev.parse(g.remote_rev), deleted: true, data: 'null' }, { kind, id: g.id, ver: g.ver })) { full = true; break }
    }
  }
  const cut = (db.prepare('SELECT count(*) AS n FROM sync_rows WHERE board_id = ? AND cut = 1').get(boardId) as { n: number }).n
  return { tooLarge, cut }
}

/** An applied op: the server has the ver that was sent. A row changed since stays dirty, now on the new base. */
export function settleChat(store: BoardStore, item: ChatItem, rev: number) {
  store.db.prepare('UPDATE sync_rows SET synced = ?, remote_rev = ? WHERE kind = ? AND id = ?').run(item.ver, rev, item.kind, item.id)
}

/** The cloud copy was replaced: every chat row of the board is unsent again, and what waited for a parent is pulled again. */
export function resetChat(store: BoardStore, boardId: string) {
  store.db.prepare('UPDATE sync_rows SET remote_rev = 0, synced = NULL WHERE board_id = ?').run(boardId)
  store.db.prepare('DELETE FROM sync_parked WHERE board_id = ?').run(boardId)
}

const newId = () => Date.now().toString(36) + randomBytes(6).toString('hex')

/**
 * Write what another device has (a pulled page, or the stored version of a refused op), in the caller's transaction.
 * Each record applies once (one at or below the entry's remote_rev is already here). Deletes go first, children first;
 * then live rows, parents first. When the local row has changes the server never got and differs (docs/sync.md 4.5): a
 * message is kept as a new message, this device's own run or tool call stays and goes again on the stored base, and
 * anything else takes the stored record. A row whose parent has not arrived yet waits in sync_parked and is tried again
 * after every take; one whose parent was deleted here loses that reference, or is dropped when it cannot be without it.
 * Each record is written under its own savepoint: a row friday.db refuses is skipped and logged, and never stops the rest.
 */
export function takeChat(store: BoardStore, boardId: string, records: StoredRecord[]): ChatTaken {
  const { db } = store
  const out: ChatTaken = { put: [], del: [] }
  const known = db.prepare('SELECT ver, synced, remote_rev FROM sync_rows WHERE kind = ? AND id = ?')
  const mark = db.prepare(`INSERT INTO sync_rows(board_id, kind, id, ver, synced, remote_rev) VALUES(?, ?, ?, 0, 0, ?)
    ON CONFLICT(kind, id) DO UPDATE SET synced = ver, remote_rev = excluded.remote_rev`)
  const base = db.prepare('UPDATE sync_rows SET remote_rev = ? WHERE kind = ? AND id = ?')
  const park = db.prepare('INSERT OR REPLACE INTO sync_parked(board_id, kind, id, rev, data, author) VALUES(?, ?, ?, ?, ?, ?)')
  const unpark = db.prepare('DELETE FROM sync_parked WHERE kind = ? AND id = ?')
  const local = (kind: ChatKind, id: string) => db.prepare(`SELECT t.* FROM ${SPECS[kind].from} WHERE t.id = ?`).get(id) as Row | undefined
  const own = (kind: ChatKind, id: string) =>
    kind === RUN_KIND ? !!db.prepare('SELECT 1 FROM runs WHERE id = ? AND remote = 0').get(id)
      : kind === TOOL_KIND && !!db.prepare('SELECT 1 FROM tool_calls t JOIN runs u ON u.id = t.run_id WHERE t.id = ? AND u.remote = 0').get(id)
  /** A parent: here (its id), deleted here (null: it has an entry and no row), or not arrived yet (WAIT). */
  const WAIT = Symbol('wait')
  const ref = (kind: ChatKind, id: string | null): string | null | typeof WAIT => {
    if (id === null || db.prepare(`SELECT 1 FROM ${SPECS[kind].table} WHERE id = ?`).get(id)) return id
    return known.get(kind, id) ? null : WAIT
  }
  const sorted = (rs: { r: StoredRecord & { kind: ChatKind }; v: ChatData | null }[]) =>
    rs.sort((a, b) => rank(a.r.kind) - rank(b.r.kind) || ((a.v as { at?: number } | null)?.at ?? 0) - ((b.v as { at?: number } | null)?.at ?? 0))
  const chat = records.filter((r): r is StoredRecord & { kind: ChatKind } => Object.hasOwn(SPECS, r.kind))
  const dels = chat.filter((r) => r.deleted).sort((a, b) => rank(b.kind) - rank(a.kind)).map((r) => ({ r, v: null }))
  // within a kind, oldest first: a parent run before its subagents
  const lives = sorted(chat.filter((r) => !r.deleted).map((r) => ({ r, v: decodeChat(r.kind, r.data) })).filter((x) => x.v !== null))
  for (const { r, v } of [...dels, ...lives]) one(r, v)
  // what waited for a parent, until a pass places nothing more
  for (let left = Infinity; ; ) {
    const parked = db.prepare('SELECT kind, id, rev, data, author FROM sync_parked WHERE board_id = ?').all(boardId) as { kind: ChatKind; id: string; rev: number; data: string; author: string | null }[]
    if (parked.length >= left) break
    left = parked.length
    const records = parked.map(({ author, ...p }) => ({ ...p, rev: Rev.parse(p.rev), deleted: false, ...(author === null ? {} : { by: UserId.parse(author) }) }))
    for (const { r, v } of sorted(records.map((r) => ({ r, v: decodeChat(r.kind, r.data) })))) one(r, v)
  }
  return out

  /** One record. Anything but parked ends its wait in sync_parked. */
  function one(rec: StoredRecord & { kind: ChatKind }, value: ChatData | null) {
    if (apply(rec, value) !== 'parked') unpark.run(rec.kind, rec.id)
  }

  function apply(rec: StoredRecord & { kind: ChatKind }, value: ChatData | null): 'done' | 'parked' {
    const k = known.get(rec.kind, rec.id) as { ver: number; synced: number | null; remote_rev: number } | undefined
    if (k && rec.rev <= k.remote_rev) return 'done'
    if (!rec.deleted && !value) return 'done'
    const row = local(rec.kind, rec.id)
    const dirty = row ? !k || k.synced !== k.ver : !!k && k.synced !== k.ver
    // a message's seq is the order on its writer; this device may keep it elsewhere
    const mine = row ? encode(rec.kind, rec.kind === MESSAGE_KIND && value ? { ...row, seq: (value as ChatData<'message'>).seq } : row)?.data ?? null : null
    if (rec.deleted ? !row : mine === rec.data) {
      mark.run(boardId, rec.kind, rec.id, rec.rev)
      return 'done'
    }
    if (dirty && row && own(rec.kind, rec.id)) {
      base.run(rec.rev, rec.kind, rec.id)
      return 'done'
    }
    db.exec('SAVEPOINT chat_take')
    try {
      if (rec.deleted) {
        const card = rec.kind === RUN_KIND ? str(row!.card_id) : null
        if (dirty && rec.kind === MESSAGE_KIND) keep(row!)
        db.prepare(`DELETE FROM ${SPECS[rec.kind].table} WHERE id = ?`).run(rec.id)
        out.del.push({ kind: rec.kind, id: rec.id, card })
      } else {
        const w = write(rec.kind, rec.id, value!, !!row, rec.by ?? null)
        if (w === 'parked') park.run(boardId, rec.kind, rec.id, rec.rev, rec.data, rec.by ?? null)
        if (w !== 'done') {
          db.exec('RELEASE chat_take')
          return w === 'parked' ? 'parked' : 'done'
        }
        if (dirty && row && rec.kind === MESSAGE_KIND) keep(row)
        out.put.push({ kind: rec.kind, id: rec.id })
      }
      mark.run(boardId, rec.kind, rec.id, rec.rev)
      db.exec('RELEASE chat_take')
    } catch (err) {
      db.exec('ROLLBACK TO chat_take; RELEASE chat_take')
      console.error('[friday] sync: skipped a ' + rec.kind + ' this library refused', (err as Error).message)
    }
    return 'done'
  }

  /** A message written here that lost its id to another device's: it stays, as a new message. */
  function keep(row: Row) {
    const copy = newId()
    write(MESSAGE_KIND, copy, SPECS[MESSAGE_KIND].data(row), false, str(row.author))
    out.put.push({ kind: MESSAGE_KIND, id: copy })
  }

  /**
   * The row as the record says. Device-local columns keep their values. parked: a parent has not arrived yet. dropped: a
   * parent it cannot be without was deleted here. by: the account that wrote the record (StoredRecord.by), kept as a
   * run's or message's author so the page can say whose it is.
   */
  function write(kind: ChatKind, id: string, v: ChatData, exists: boolean, by: string | null): 'done' | 'parked' | 'dropped' {
    const refs: Partial<Record<string, string | null>> = {}
    const DROP = Symbol('drop')
    const need = (name: string, of: ChatKind, target: string | null, required = false) => {
      const r = ref(of, target)
      if (r === WAIT) throw WAIT
      if (r === null && required) throw DROP
      refs[name] = r
    }
    try {
      if (kind === SESSION_KIND) need('parent', SESSION_KIND, (v as ChatData<'session'>).parent)
      if (kind === RUN_KIND) {
        const r = v as ChatData<'run'>
        need('session', SESSION_KIND, r.session, true)
        need('parent', RUN_KIND, r.parent)
        need('card', CARD_KIND, r.card)
      }
      if (kind === MESSAGE_KIND) {
        need('session', SESSION_KIND, (v as ChatData<'message'>).session, true)
        need('run', RUN_KIND, (v as ChatData<'message'>).run)
      }
      if (kind === TOOL_KIND) {
        need('run', RUN_KIND, (v as ChatData<'tool'>).run, true)
        need('message', MESSAGE_KIND, (v as ChatData<'tool'>).message)
      }
    } catch (e) {
      if (e === WAIT) return 'parked'
      if (e === DROP) return 'dropped'
      throw e
    }
    const or = (name: string) => refs[name] ?? null
    switch (kind) {
      case CARD_KIND: {
        const c = v as ChatData<'card'>
        const cols = [JSON.stringify(c.anchor), c.x, c.y, c.w, c.h, c.scale, c.dismissed, c.at, c.name, c.named]
        if (exists) db.prepare('UPDATE answer_cards SET anchor = ?, x = ?, y = ?, w = ?, h = ?, scale = ?, dismissed_at = ?, created_at = ?, name = ?, named_turns = ? WHERE id = ?').run(...cols, id)
        else db.prepare('INSERT INTO answer_cards(anchor, x, y, w, h, scale, dismissed_at, created_at, name, named_turns, id, board_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...cols, id, boardId)
        return 'done'
      }
      case SESSION_KIND: {
        const s = v as ChatData<'session'>
        const cols = [s.kind, or('parent'), s.title, s.at]
        if (exists) db.prepare('UPDATE sessions SET kind = ?, parent_session_id = ?, title = ?, created_at = ? WHERE id = ?').run(...cols, id)
        else db.prepare("INSERT INTO sessions(kind, parent_session_id, title, created_at, updated_at, id, board_id, status) VALUES(?, ?, ?, ?, ?, ?, ?, 'idle')").run(...cols, s.at, id, boardId)
        return 'done'
      }
      case RUN_KIND: {
        const r = v as ChatData<'run'>
        const cols = [r.session, or('parent'), r.ordinal, r.kind, r.title, r.status, r.at, r.started, r.ended, r.result, or('card'), by]
        if (exists) db.prepare('UPDATE runs SET session_id = ?, parent_run_id = ?, ordinal = ?, kind = ?, title = ?, status = ?, created_at = ?, started_at = ?, ended_at = ?, result = ?, card_id = ?, author = coalesce(?, author) WHERE id = ?').run(...cols, id)
        else db.prepare('INSERT INTO runs(session_id, parent_run_id, ordinal, kind, title, status, created_at, started_at, ended_at, result, card_id, author, id, board_id, remote) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)').run(...cols, id, boardId)
        return 'done'
      }
      case MESSAGE_KIND: {
        const m = v as ChatData<'message'>
        const content = JSON.stringify({ text: m.text, ...(m.selection.length ? { selection: m.selection } : {}) })
        if (exists) {
          db.prepare('UPDATE messages SET role = ?, run_id = ?, created_at = ?, content = ?, author = coalesce(?, author) WHERE id = ?').run(m.role, or('run'), m.at, content, by, id)
          return 'done'
        }
        const taken = db.prepare('SELECT 1 FROM messages WHERE session_id = ? AND seq = ?').get(m.session, m.seq)
        const seq = taken ? (db.prepare('SELECT max(seq) + 1 AS n FROM messages WHERE session_id = ?').get(m.session) as { n: number }).n : m.seq
        db.prepare('INSERT INTO messages(id, session_id, seq, role, run_id, created_at, content, author) VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(id, m.session, seq, m.role, or('run'), m.at, content, by)
        return 'done'
      }
      case TOOL_KIND: {
        const t = v as ChatData<'tool'>
        const cols = [t.run, or('message'), t.name, t.status, t.input, t.output, t.started, t.ended]
        if (exists) db.prepare('UPDATE tool_calls SET run_id = ?, message_id = ?, name = ?, status = ?, input = ?, output = ?, started_at = ?, ended_at = ? WHERE id = ?').run(...cols, id)
        else db.prepare('INSERT INTO tool_calls(run_id, message_id, name, status, input, output, started_at, ended_at, id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...cols, id)
        return 'done'
      }
      case LINK_KIND: {
        const l = v as ChatData<'link'>
        const cols = [l.from.kind, l.from.id, l.to.kind, l.to.id, l.role, l.anchor, l.at]
        if (exists) db.prepare('UPDATE links SET from_kind = ?, from_id = ?, to_kind = ?, to_id = ?, role = ?, anchor = ?, created_at = ? WHERE id = ?').run(...cols, id)
        else db.prepare('INSERT INTO links(from_kind, from_id, to_kind, to_id, role, anchor, created_at, id, board_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...cols, id, boardId)
        return 'done'
      }
    }
  }
}

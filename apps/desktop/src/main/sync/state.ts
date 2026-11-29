import { randomUUID } from 'node:crypto'
import {
  BOARD_CREATED, BOARD_KIND, BOARD_TITLE, BOARD_TRASH, BoardCreated, BoardTitle, BoardTrash, decodeElement, decodeNotebook, ELEMENT_KIND, encodeElement,
  LIMITS, NOTEBOOK_KIND, Rev, ZKey, type NotebookVersion, type Op, type PushResponse, type StoredRecord,
} from '@friday/sync'
import { REGISTERS, type BoardStore, type RegisterId, type RemoteElement, type RemoteRegister, type RemoteTake, type Taken } from '../boards/store'
import { chatDirtyBoards, collectChat, resetChat, settleChat, takeChat, type ChatItem, type ChatTaken } from './chat'

/**
 * What a settle marks for one op it sent: the element's local rev, the sync_records value to write (a register's value
 * as sent; a notebook's NotebookRow with the version sent as both server and base), or the chat row's ver, as sent.
 */
export type PendingItem = { kind: typeof ELEMENT_KIND; id: string; rev: number } | { kind: typeof BOARD_KIND; id: RegisterId; value: string } | { kind: typeof NOTEBOOK_KIND; id: string; value: string } | ChatItem
/** A board's push in flight (sync_boards.pending). body is the exact JSON sent: a resend sends it as it is. */
export interface Pending { commandId: string; body: string; items: PendingItem[] }
/**
 * What collect() wrote: the push to send, or null when nothing is left. tooLarge: dirty elements that cannot be one
 * record (over LIMITS.dataLength, or a draw-order key the protocol refuses), left out for good. more: the push limits
 * cut it short, so another push follows at once.
 */
export interface Collected { pending: Pending | null; tooLarge: number; more: boolean; cut: number }
/** A take of the board's scene and of its chat, in one transaction (docs/sync.md 4.9). */
export type Took = Taken & { chat: ChatTaken }

// Sync's view of friday.db (src/main/sync/engine.ts runs the cycle): which rows the server lacks, the push in flight,
// what a push answer marks, and the epoch reset. Scene writes stay in BoardStore; every function here that writes is
// one transaction, and settle() joins BoardStore.takeRemote in the same one.

const VALUE = { [BOARD_TITLE]: BoardTitle, [BOARD_TRASH]: BoardTrash, [BOARD_CREATED]: BoardCreated }
const isRegister = (id: string): id is RegisterId => Object.hasOwn(REGISTERS, id)

interface RegisterRow { board: string; title: string; deleted_at: number | null; created_at: number; id: string | null; remote_rev: number | null; synced: string | null }

/** The board registers whose value the server does not have, for one board or (null) every board. */
function dirtyRegisters(store: BoardStore, boardId: string | null): { board: string; id: RegisterId; base: number; data: string }[] {
  const rows = store.db.prepare(`SELECT b.id AS board, b.title, b.deleted_at, b.created_at, r.id, r.remote_rev, r.synced FROM boards b
    LEFT JOIN sync_records r ON r.board_id = b.id AND r.kind = ? WHERE ? IS NULL OR b.id = ?`).all(BOARD_KIND, boardId, boardId) as unknown as RegisterRow[]
  const boards = new Map<string, RegisterRow[]>()
  for (const r of rows) boards.set(r.board, [...(boards.get(r.board) ?? []), r])
  return [...boards].flatMap(([board, rs]) => (Object.keys(REGISTERS) as RegisterId[]).flatMap((id) => {
    const data = JSON.stringify(rs[0][REGISTERS[id]])
    const known = rs.find((r) => r.id === id)
    return known?.synced === data ? [] : [{ board, id, base: known?.remote_rev ?? 0, data }]
  }))
}

/** Every board with something to push: rows the server lacks (the elements_dirty index), registers, chat rows, or a push in flight. */
export function dirtyBoards(store: BoardStore): string[] {
  const rows = store.db.prepare('SELECT DISTINCT board_id AS id FROM elements WHERE synced_rev IS NOT rev UNION SELECT board_id FROM sync_boards WHERE pending IS NOT NULL').all() as { id: string }[]
  return [...new Set([...rows.map((r) => r.id), ...dirtyRegisters(store, null).map((r) => r.board), ...chatDirtyBoards(store)])]
}

/** Every local board's cursor: the server rev it has pulled up to, 0 before its first sync. */
export function cursors(store: BoardStore): Map<string, number> {
  const rows = store.db.prepare('SELECT b.id, coalesce(s.cursor, 0) AS cursor FROM boards b LEFT JOIN sync_boards s ON s.board_id = b.id').all() as { id: string; cursor: number }[]
  return new Map(rows.map((r) => [r.id, r.cursor]))
}

export function position(store: BoardStore, boardId: string): { epoch: string | null; cursor: number } {
  return (store.db.prepare('SELECT epoch, cursor FROM sync_boards WHERE board_id = ?').get(boardId) as { epoch: string | null; cursor: number } | undefined) ?? { epoch: null, cursor: 0 }
}

export function pendingOf(store: BoardStore, boardId: string): Pending | null {
  const r = store.db.prepare('SELECT pending FROM sync_boards WHERE board_id = ?').get(boardId) as { pending: string | null } | undefined
  return r?.pending ? (JSON.parse(r.pending) as Pending) : null
}

/**
 * Build the board's next push from its dirty rows and write it as pending, in one transaction, so a crash after
 * this resends the same command. The limits are measured on the body exactly as it is sent. A row deleted before the
 * server ever had it is marked synced instead of sent.
 */
export function collect(store: BoardStore, boardId: string): Collected {
  return store.tx(() => {
    const commandId = randomUUID()
    const head = `{"commandId":${JSON.stringify(commandId)},"ops":[`
    const ops: string[] = [], items: PendingItem[] = []
    let bytes = Buffer.byteLength(head) + 2, tooLarge = 0, more = false
    const add = (op: Op, item: PendingItem) => {
      const s = JSON.stringify(op)
      const n = Buffer.byteLength(s) + (ops.length ? 1 : 0)
      if (more || ops.length === LIMITS.pushOps || bytes + n > LIMITS.pushBytes) return !(more = true)
      ops.push(s)
      items.push(item)
      bytes += n
      return true
    }
    for (const g of dirtyRegisters(store, boardId)) add({ kind: BOARD_KIND, id: g.id, base: Rev.parse(g.base), deleted: false, data: g.data }, { kind: BOARD_KIND, id: g.id, value: g.data })
    const rows = store.db.prepare('SELECT id, z, rev, deleted, data, remote_rev FROM elements WHERE board_id = ? AND synced_rev IS NOT rev').all(boardId) as { id: string; z: string; rev: number; deleted: number; data: string; remote_rev: number }[]
    const clean = store.db.prepare('UPDATE elements SET synced_rev = rev WHERE board_id = ? AND id = ?')
    for (const r of rows) {
      if (r.deleted && !r.remote_rev) {
        clean.run(boardId, r.id)
        continue
      }
      const z = ZKey.safeParse(r.z)
      const data = z.success ? encodeElement({ z: z.data, el: r.data }) : null
      if (!data || data.length > LIMITS.dataLength) tooLarge++
      else add({ kind: ELEMENT_KIND, id: r.id, base: Rev.parse(r.remote_rev), deleted: r.deleted === 1, data }, { kind: ELEMENT_KIND, id: r.id, rev: r.rev })
    }
    const chat = collectChat(store, boardId, add)
    tooLarge += chat.tooLarge
    if (!ops.length) return { pending: null, tooLarge, more: false, cut: chat.cut }
    const pending = { commandId, body: head + ops.join(',') + ']}', items }
    setPending(store, boardId, pending)
    return { pending, tooLarge, more, cut: chat.cut }
  })
}

/** The board's push in flight, written before it is sent, so a crash after this resends the same command. */
export function setPending(store: BoardStore, boardId: string, pending: Pending) {
  store.db.prepare('INSERT INTO sync_boards(board_id, pending) VALUES(?, ?) ON CONFLICT(board_id) DO UPDATE SET pending = excluded.pending').run(boardId, JSON.stringify(pending))
}

/** The server refused the push for good: forget it. Its rows stay dirty, so the next push sends them under a new command. */
export function dropPending(store: BoardStore, boardId: string) {
  store.db.prepare('UPDATE sync_boards SET pending = NULL WHERE board_id = ?').run(boardId)
}

/** The records the server sent, as BoardStore takes them. A kind or a value this build cannot read is skipped; chat kinds go to take(). */
export function decode(records: StoredRecord[]): { elements: RemoteElement[]; registers: RemoteRegister[] } {
  const elements: RemoteElement[] = [], registers: RemoteRegister[] = []
  for (const r of records) {
    if (r.kind === ELEMENT_KIND) {
      const e = decodeElement(r.data)
      if (e) elements.push({ id: r.id, rev: r.rev, deleted: r.deleted, z: e.z, data: e.el })
    } else if (r.kind === BOARD_KIND && isRegister(r.id)) {
      try {
        const v = VALUE[r.id].safeParse(JSON.parse(r.data))
        if (v.success) registers.push({ id: r.id, rev: r.rev, value: v.data })
      } catch { /* not JSON: skipped, like an unknown kind */ }
    }
  }
  return { elements, registers }
}

/**
 * The cloud copy was replaced (another epoch): forget what this board knew about the server. Every row becomes
 * dirty with base 0, so the next push uploads the board again; nothing local is lost.
 */
export function resetEpoch(store: BoardStore, boardId: string, epoch: string) {
  store.tx(() => {
    store.db.prepare('UPDATE sync_boards SET epoch = ?, cursor = 0, pending = NULL WHERE board_id = ?').run(epoch, boardId)
    store.db.prepare('UPDATE elements SET remote_rev = 0, synced_rev = NULL WHERE board_id = ?').run(boardId)
    store.db.prepare('DELETE FROM sync_records WHERE board_id = ?').run(boardId)
    resetChat(store, boardId)
  })
}

/**
 * A push answer, in one transaction: every applied op marks what was sent as synced at answer.rev (a row edited again
 * since stays dirty, now on the new base), every refused one takes the stored record, and pending ends. The cursor
 * moves past our own write only when nothing else landed in between (answer.prev is the cursor). An answer from
 * another epoch resets the board first; the answer itself is from the new copy, so it still applies.
 */
export function settle(store: BoardStore, boardId: string, sent: Pending, answer: PushResponse): Took | null {
  return store.tx(() => {
    if (!store.db.prepare('SELECT 1 FROM boards WHERE id = ?').get(boardId)) return null
    let { epoch, cursor } = position(store, boardId)
    if (epoch !== null && epoch !== answer.epoch) {
      resetEpoch(store, boardId, answer.epoch)
      cursor = 0
    }
    const applied = new Set(answer.applied.map((r) => r.kind + '/' + r.id))
    const element = store.db.prepare('UPDATE elements SET synced_rev = ?, remote_rev = ? WHERE board_id = ? AND id = ?')
    const register = store.db.prepare(`INSERT INTO sync_records(board_id, kind, id, remote_rev, synced) VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(board_id, kind, id) DO UPDATE SET remote_rev = excluded.remote_rev, synced = excluded.synced`)
    for (const it of sent.items) {
      if (!applied.has(it.kind + '/' + it.id)) continue
      if (it.kind === ELEMENT_KIND) element.run(it.rev, answer.rev, boardId, it.id)
      else if (it.kind === BOARD_KIND || it.kind === NOTEBOOK_KIND) register.run(boardId, it.kind, it.id, answer.rev, it.value)
      else settleChat(store, it, answer.rev)
    }
    return take(store, { boardId, epoch: answer.epoch, cursor: answer.prev === cursor ? answer.rev : cursor, settle: true }, answer.refused)
  })
}

/**
 * One pull page, or a push answer's refused records: BoardStore.takeRemote for the scene, then the notebook records and
 * the chat rows, in one transaction. null: the board is gone.
 */
export function take(store: BoardStore, t: Omit<RemoteTake, 'elements' | 'registers'>, records: StoredRecord[]): Took | null {
  return store.tx(() => {
    const taken = store.takeRemote({ ...t, ...decode(records) })
    if (!taken) return null
    takeNotebooks(store, t.boardId, records)
    return { ...taken, chat: takeChat(store, t.boardId, records) }
  })
}

/**
 * A notebook's sync_records row (kind nb, docs/sync.md 3.2). server: the newest record this device knows, at rev. base:
 * the sha256 this device's file last matched a server version at; null when it never did.
 */
export interface NotebookRow { rev: number; server: NotebookVersion; base: string | null }

export function notebookRows(store: BoardStore, boardId: string): Map<string, NotebookRow> {
  const rows = store.db.prepare('SELECT id, remote_rev, synced FROM sync_records WHERE board_id = ? AND kind = ?').all(boardId, NOTEBOOK_KIND) as { id: string; remote_rev: number; synced: string }[]
  return new Map(rows.map((r) => [r.id, { rev: r.remote_rev, ...(JSON.parse(r.synced) as Omit<NotebookRow, 'rev'>) }]))
}

/** The value a notebook's row holds in sync_records.synced. */
export const notebookValue = (server: NotebookVersion, base: string | null) => JSON.stringify({ server, base })

/** Records of kind nb the server sent: each newer one replaces the row's server version and keeps its base. Inside the caller's transaction. */
function takeNotebooks(store: BoardStore, boardId: string, records: StoredRecord[]) {
  const known = notebookRows(store, boardId)
  const put = store.db.prepare(`INSERT INTO sync_records(board_id, kind, id, remote_rev, synced) VALUES(?, ?, ?, ?, ?)
    ON CONFLICT(board_id, kind, id) DO UPDATE SET remote_rev = excluded.remote_rev, synced = excluded.synced`)
  for (const r of records) {
    const v = r.kind === NOTEBOOK_KIND && !r.deleted ? decodeNotebook(r.data) : null
    const row = known.get(r.id)
    if (!v || (row && r.rev <= row.rev)) continue
    put.run(boardId, NOTEBOOK_KIND, r.id, r.rev, notebookValue(v, row?.base ?? null))
  }
}

/** This device's file matches the server's version sha256 now (taken, or the same bytes). */
export function setNotebookBase(store: BoardStore, boardId: string, id: string, sha256: string) {
  store.tx(() => {
    const row = notebookRows(store, boardId).get(id)
    if (row) store.db.prepare('UPDATE sync_records SET synced = ? WHERE board_id = ? AND kind = ? AND id = ?').run(notebookValue(row.server, sha256), boardId, NOTEBOOK_KIND, id)
  })
}

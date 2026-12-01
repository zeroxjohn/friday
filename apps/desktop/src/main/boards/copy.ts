import { randomBytes } from 'node:crypto'
import {
  BOARD_KIND, BOARD_TITLE, CARD_KIND, decodeChat, decodeElement, decodeNotebook, ELEMENT_KIND, LINK_KIND, MESSAGE_KIND, NOTEBOOK_KIND, RUN_KIND, SESSION_KIND, TOOL_KIND,
  type ChatData, type ChatKind, type StoredRecord,
} from '@friday/sync'
import { newNotebookId } from '../notebook/store'
import { cleanTitle, newBoardId, type BoardStore } from './store'

// A board opened from an offline link (docs/share-v2.md section 3, reference 3.2): the records of someone else's board
// written as a new board of this account. Chat rows have ids that are primary keys in friday.db, so every chat row and
// every scratch notebook gets a new id and each reference goes through the map; shape ids stay (they are per board), and
// file names stay (a name is the hash of its bytes). One transaction, parents first. No sync_rows entry is written, so
// the next sync pass uploads the board, its chat and its files as this account's own.

/** What the link gave: the board's records as pulled (every page, in order), its title, and where it came from. */
export interface CopyOf { title: string; source: string; records: StoredRecord[] }
/** The new board, and each scratch notebook to write into it: its new id, and the .ipynb named by its hash. */
export interface Copied { boardId: string; title: string; notebooks: { notebookId: string; sha256: string; title: string }[] }

const newId = () => Date.now().toString(36) + randomBytes(6).toString('hex')
/** A link end's kind (links.from_kind) and the chat kind whose ids it names. */
const END: Record<string, ChatKind> = { message: MESSAGE_KIND, run: RUN_KIND, tool_call: TOOL_KIND }

export function copyBoard(store: BoardStore, src: CopyOf, now = Date.now()): Copied {
  // a later page can bring a record again: the newest version wins, and a deleted one is not copied
  const last = new Map<string, StoredRecord>()
  for (const r of src.records) {
    const k = r.kind + '/' + r.id
    if ((last.get(k)?.rev ?? -1) <= r.rev) last.set(k, r)
  }
  const live = [...last.values()].filter((r) => !r.deleted)
  const of = <K extends ChatKind>(kind: K) => live.filter((r) => r.kind === kind).map((r) => ({ id: r.id, v: decodeChat(kind, r.data) }))
    .filter((x): x is { id: string; v: ChatData<K> } => x.v !== null).sort((a, b) => ((a.v as { at?: number }).at ?? 0) - ((b.v as { at?: number }).at ?? 0))

  const titleRec = live.find((r) => r.kind === BOARD_KIND && r.id === BOARD_TITLE)
  let title = src.title
  try { if (titleRec) title = String(JSON.parse(titleRec.data)) } catch { /* the view's title */ }
  title = cleanTitle(title)

  // a notebook comes with its file (scratch, or a project one the owner's app synced); one whose file is missing or over the cap does not, and its card says so
  const scratch = new Set(live.filter((r) => r.kind === NOTEBOOK_KIND && decodeNotebook(r.data)).map((r) => r.id))
  const notebookIds = new Map<string, string>()
  const elements = live.filter((r) => r.kind === ELEMENT_KIND).flatMap((r) => {
    const d = decodeElement(r.data)
    if (!d) return []
    const el = JSON.parse(d.el) as Record<string, unknown>
    if (el.type === 'notebook') {
      delete el.path
      if (typeof el.notebookId !== 'string' || !scratch.has(el.notebookId)) el.notInCopy = true
      if (typeof el.notebookId === 'string') {
        const to = notebookIds.get(el.notebookId) ?? newNotebookId()
        notebookIds.set(el.notebookId, to)
        el.notebookId = to
      }
    }
    return [{ id: r.id, z: d.z as string, data: JSON.stringify(el) }]
  }).sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : 1))
  const notebooks = live.filter((r) => r.kind === NOTEBOOK_KIND && notebookIds.has(r.id)).flatMap((r) => {
    const v = decodeNotebook(r.data)
    return v ? [{ notebookId: notebookIds.get(r.id)!, sha256: v.sha256, title: v.title }] : []
  })

  const ids: Record<ChatKind, Map<string, string>> = {
    [CARD_KIND]: new Map(), [SESSION_KIND]: new Map(), [RUN_KIND]: new Map(), [MESSAGE_KIND]: new Map(), [TOOL_KIND]: new Map(), [LINK_KIND]: new Map(),
  }
  const map = (kind: ChatKind, id: string) => {
    const to = newId()
    ids[kind].set(id, to)
    return to
  }
  const to = (kind: ChatKind, id: string | null) => (id === null ? null : ids[kind].get(id) ?? null)

  return store.tx(() => {
    const { db } = store
    const boardId = newBoardId()
    const rev = elements.length ? 1 : 0
    db.prepare("INSERT INTO boards(id, title, created_at, updated_at, rev, element_count, activity, source) VALUES(?, ?, ?, ?, ?, ?, 'Opened from a link', ?)")
      .run(boardId, title, now, now, rev, elements.length, src.source)
    const el = db.prepare('INSERT INTO elements(board_id, id, z, rev, data) VALUES(?, ?, ?, ?, ?)')
    for (const e of elements) el.run(boardId, e.id, e.z, rev, e.data)
    db.prepare("INSERT INTO board_events(board_id, rev, type, actor, at, payload) VALUES(?, ?, 'board.created', 'user', ?, ?)")
      .run(boardId, rev, now, JSON.stringify({ title, source: src.source, elements: elements.length }))

    const card = db.prepare('INSERT INTO answer_cards(id, board_id, anchor, x, y, w, h, scale, dismissed_at, created_at, name, named_turns) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const { id, v } of of(CARD_KIND)) card.run(map(CARD_KIND, id), boardId, JSON.stringify(v.anchor), v.x, v.y, v.w, v.h, v.scale, v.dismissed, v.at, v.name, v.named)

    // parents are set once every row of the kind is in, so the order of the records does not matter
    const sessions = of(SESSION_KIND)
    const session = db.prepare("INSERT INTO sessions(id, board_id, kind, title, status, created_at, updated_at) VALUES(?, ?, ?, ?, 'idle', ?, ?)")
    for (const { id, v } of sessions) session.run(map(SESSION_KIND, id), boardId, v.kind, v.title, v.at, v.at)
    const sessionParent = db.prepare('UPDATE sessions SET parent_session_id = ? WHERE id = ?')
    for (const { id, v } of sessions) if (to(SESSION_KIND, v.parent)) sessionParent.run(to(SESSION_KIND, v.parent), to(SESSION_KIND, id))

    // a run that was working on the owner's Mac does not work here: it is this account's own run now, interrupted
    const runs = of(RUN_KIND).filter(({ v }) => to(SESSION_KIND, v.session))
    const run = db.prepare(`INSERT INTO runs(id, session_id, board_id, ordinal, kind, title, status, created_at, started_at, ended_at, result, card_id, remote)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
    for (const { id, v } of runs) {
      const working = v.status === 'queued' || v.status === 'running'
      const result = working ? JSON.stringify({ ...parse(v.result), error: 'This run was still working when the link was opened' }) : v.result
      run.run(map(RUN_KIND, id), to(SESSION_KIND, v.session), boardId, v.ordinal, v.kind, v.title, working ? 'interrupted' : v.status, v.at, v.started, working ? now : v.ended, result, to(CARD_KIND, v.card))
    }
    const runParent = db.prepare('UPDATE runs SET parent_run_id = ? WHERE id = ?')
    for (const { id, v } of runs) if (to(RUN_KIND, v.parent)) runParent.run(to(RUN_KIND, v.parent), to(RUN_KIND, id))

    const message = db.prepare('INSERT INTO messages(id, session_id, seq, role, run_id, created_at, content) VALUES(?, ?, ?, ?, ?, ?, ?)')
    const seqs = new Set<string>()
    for (const { id, v } of of(MESSAGE_KIND)) {
      const sessionId = to(SESSION_KIND, v.session)
      if (!sessionId || seqs.has(sessionId + '/' + v.seq)) continue
      seqs.add(sessionId + '/' + v.seq)
      message.run(map(MESSAGE_KIND, id), sessionId, v.seq, v.role, to(RUN_KIND, v.run), v.at, JSON.stringify({ text: v.text, ...(v.selection.length ? { selection: v.selection } : {}) }))
    }

    const tool = db.prepare('INSERT INTO tool_calls(id, run_id, message_id, name, status, input, output, started_at, ended_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const { id, v } of of(TOOL_KIND)) {
      const runId = to(RUN_KIND, v.run)
      if (!runId) continue
      const working = v.status === 'running'
      tool.run(map(TOOL_KIND, id), runId, to(MESSAGE_KIND, v.message), v.name, working ? 'failed' : v.status, v.input, v.output, v.started, working ? now : v.ended)
    }

    // an end is a shape (its id stays) or a chat row of this copy; a link to anything else is not copied
    const end = (e: { kind: string; id: string }) => (e.kind === 'element' ? e.id : END[e.kind] ? to(END[e.kind], e.id) : null)
    const link = db.prepare('INSERT INTO links(id, board_id, from_kind, from_id, to_kind, to_id, role, anchor, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const { id, v } of of(LINK_KIND)) {
      const [from, too] = [end(v.from), end(v.to)]
      if (from && too) link.run(map(LINK_KIND, id), boardId, v.from.kind, from, v.to.kind, too, v.role, v.anchor, v.at)
    }
    return { boardId, title, notebooks }
  })
}

const parse = (s: string | null): Record<string, unknown> => {
  try { const v = s === null ? null : JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { return {} }
}

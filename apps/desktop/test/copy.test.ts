// An offline link opened as a board of this account (reference 3.2, main/boards/copy.ts): every chat row gets a new id,
// every reference goes through the map, and nothing is marked as on the server. The source board's records are built
// the way sync sends them (collectChat), in the same friday.db, as when someone opens a link to their own board.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { encodeElement, encodeNotebook, Rev, ZKey, type StoredRecord } from '@friday/sync'
import { copyBoard } from '../src/main/boards/copy'
import { BoardStore } from '../src/main/boards/store'
import { collectChat } from '../src/main/sync/chat'

const dir = mkdtempSync(join(tmpdir(), 'friday-copy-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const SHA = 'a'.repeat(64)
const NB = 'b'.repeat(64)
const CHAT = ['answer_cards', 'sessions', 'runs', 'messages', 'tool_calls', 'links'] as const

/** A board with 3 shapes (one an image, one a scratch notebook), a coordinator thread, a subagent still running, and links. */
function source(store: BoardStore): { boardId: string; records: StoredRecord[] } {
  const board = store.create({ title: 'friday architecture', elements: [
    { id: 'box', type: 'rectangle' },
    { id: 'pic', type: 'image', fileId: SHA },
    { id: 'nb', type: 'notebook', notebookId: 'nbsource', path: '/Users/john/notes/latency.ipynb', title: 'latency' },
  ] })
  const b = board.id
  store.db.exec(`
    INSERT INTO answer_cards(id, board_id, anchor, created_at) VALUES('c1', '${b}', '["box"]', 1);
    INSERT INTO sessions(id, board_id, kind, title, created_at, updated_at) VALUES('s1', '${b}', 'coordinator', '', 1, 1);
    INSERT INTO sessions(id, board_id, kind, parent_session_id, title, created_at, updated_at) VALUES('s2', '${b}', 'run', 's1', 'helper', 2, 2);
    INSERT INTO runs(id, session_id, board_id, ordinal, kind, title, status, created_at, started_at, ended_at, card_id) VALUES('u1', 's1', '${b}', 1, 'turn', 'Explain', 'completed', 2, 2, 5, 'c1');
    INSERT INTO runs(id, session_id, parent_run_id, board_id, ordinal, kind, title, status, created_at, started_at) VALUES('u2', 's2', 'u1', '${b}', 1, 'subagent', 'Look', 'running', 3, 3);
    INSERT INTO messages(id, session_id, seq, role, run_id, created_at, content) VALUES('m1', 's1', 1, 'user', 'u1', 2, '{"text":"What is this?","selection":["box"]}');
    INSERT INTO messages(id, session_id, seq, role, run_id, created_at, content) VALUES('m2', 's1', 2, 'assistant', 'u1', 4, '{"text":"A box."}');
    INSERT INTO tool_calls(id, run_id, message_id, name, status, input, started_at) VALUES('t1', 'u2', 'm2', 'board_read', 'running', '{}', 3);
    INSERT INTO links(id, board_id, from_kind, from_id, to_kind, to_id, role, created_at) VALUES('l1', '${b}', 'message', 'm1', 'element', 'box', 'selection', 2);
    INSERT INTO links(id, board_id, from_kind, from_id, to_kind, to_id, role, created_at) VALUES('l2', '${b}', 'tool_call', 't1', 'run', 'u1', 'mentions', 3);
    INSERT INTO links(id, board_id, from_kind, from_id, to_kind, to_id, role, created_at) VALUES('l3', '${b}', 'run', 'u1', 'code_ref', 'k1', 'about', 3);
  `)
  let rev = 1
  const records: StoredRecord[] = [{ kind: 'board', id: 'title', rev: Rev.parse(rev++), deleted: false, data: JSON.stringify('friday architecture') }]
  for (const e of store.db.prepare('SELECT id, z, data FROM elements WHERE board_id = ?').all(b) as { id: string; z: string; data: string }[]) {
    records.push({ kind: 'el', id: e.id, rev: Rev.parse(rev++), deleted: false, data: encodeElement({ z: ZKey.parse(e.z), el: e.data }) })
  }
  records.push({ kind: 'el', id: 'gone', rev: Rev.parse(rev++), deleted: true, data: '' })
  records.push({ kind: 'nb', id: 'nbsource', rev: Rev.parse(rev++), deleted: false, data: encodeNotebook({ sha256: NB, title: 'latency' }) })
  store.tx(() => collectChat(store, b, (op) => { records.push({ ...op, rev: Rev.parse(rev++) }); return true }))
  return { boardId: b, records }
}

const rows = (store: BoardStore, table: string, boardId: string) => {
  const by: Record<string, string> = {
    answer_cards: 'board_id = ?', sessions: 'board_id = ?', runs: 'board_id = ?', links: 'board_id = ?',
    messages: 'session_id IN (SELECT id FROM sessions WHERE board_id = ?)', tool_calls: 'run_id IN (SELECT id FROM runs WHERE board_id = ?)',
  }
  return store.db.prepare(`SELECT * FROM ${table} WHERE ${by[table]}`).all(boardId) as Record<string, string | number | null>[]
}
const idsOf = (store: BoardStore, boardId: string) => new Set(CHAT.flatMap((t) => rows(store, t, boardId).map((r) => String(r.id))))

describe('copyBoard', () => {
  const store = new BoardStore(join(dir, 'friday.db'))
  const src = source(store)
  const sourceIds = idsOf(store, src.boardId)
  const a = copyBoard(store, { title: 'from the view', source: 'link:k7Qm2xVpR4ab', records: src.records })
  const b = copyBoard(store, { title: 'from the view', source: 'link:k7Qm2xVpR4ab', records: src.records })

  it('writes a new board with the shapes, the title and every chat row', () => {
    expect(a.boardId).not.toBe(src.boardId)
    expect(store.get(a.boardId)).toMatchObject({ title: 'friday architecture', elementCount: 3, rev: 1 })
    const els = store.db.prepare('SELECT id, data FROM elements WHERE board_id = ? AND deleted = 0 ORDER BY z').all(a.boardId) as { id: string; data: string }[]
    expect(els.map((e) => e.id), 'shape ids stay; a deleted one is not copied').toEqual(['box', 'pic', 'nb'])
    expect(JSON.parse(els[1].data).fileId, 'file names stay').toBe(SHA)
    for (const t of CHAT) expect(rows(store, t, a.boardId).length, t).toBe(t === 'links' ? 2 : rows(store, t, src.boardId).length)
  })

  it('leaves no source chat id, in a row or in a reference', () => {
    const text = JSON.stringify(CHAT.map((t) => rows(store, t, a.boardId)))
    for (const id of sourceIds) expect(text, id).not.toMatch(new RegExp(`"${id}"`))
    expect([...idsOf(store, a.boardId)].filter((id) => sourceIds.has(id))).toEqual([])
  })

  it('points every reference at a row of the copy', () => {
    const has = (table: string, id: unknown) => id === null || rows(store, table, a.boardId).some((r) => r.id === id)
    for (const s of rows(store, 'sessions', a.boardId)) expect(has('sessions', s.parent_session_id)).toBe(true)
    for (const r of rows(store, 'runs', a.boardId)) expect([has('sessions', r.session_id), has('runs', r.parent_run_id), has('answer_cards', r.card_id)]).toEqual([true, true, true])
    for (const m of rows(store, 'messages', a.boardId)) expect(has('runs', m.run_id)).toBe(true)
    for (const t of rows(store, 'tool_calls', a.boardId)) expect([has('runs', t.run_id), has('messages', t.message_id)]).toEqual([true, true])
    const table: Record<string, string> = { message: 'messages', run: 'runs', tool_call: 'tool_calls' }
    for (const l of rows(store, 'links', a.boardId)) for (const [kind, id] of [[l.from_kind, l.from_id], [l.to_kind, l.to_id]]) {
      expect(kind === 'element' ? ['box', 'pic', 'nb'].includes(String(id)) : has(table[String(kind)], id), kind + ' ' + id).toBe(true)
    }
    expect(rows(store, 'runs', a.boardId).filter((r) => r.parent_run_id !== null)).toHaveLength(1)
    expect(rows(store, 'sessions', a.boardId).filter((s) => s.parent_session_id !== null)).toHaveLength(1)
  })

  it('makes the runs this account\'s own, and a run that was working interrupted', () => {
    const runs = rows(store, 'runs', a.boardId)
    expect(runs.map((r) => [r.kind, r.status, r.remote])).toEqual(expect.arrayContaining([['turn', 'completed', 0], ['subagent', 'interrupted', 0]]))
    expect(runs.find((r) => r.status === 'interrupted')!.ended_at).not.toBeNull()
    expect(rows(store, 'tool_calls', a.boardId).map((t) => t.status)).toEqual(['failed'])
  })

  it('gives each copy its own ids: the same link opened twice is two boards that share nothing', () => {
    expect(b.boardId).not.toBe(a.boardId)
    expect([...idsOf(store, b.boardId)].filter((id) => idsOf(store, a.boardId).has(id))).toEqual([])
    expect(b.notebooks[0].notebookId).not.toBe(a.notebooks[0].notebookId)
  })

  it('gives a scratch notebook a new id, drops the owner\'s path, and names its content', () => {
    const nb = JSON.parse((store.db.prepare("SELECT data FROM elements WHERE board_id = ? AND id = 'nb'").get(a.boardId) as { data: string }).data)
    expect(nb.notebookId).not.toBe('nbsource')
    expect(nb.path).toBeUndefined()
    expect(a.notebooks).toEqual([{ notebookId: nb.notebookId, sha256: NB, title: 'latency' }])
  })

  it('marks a notebook whose file is not in the copy, and leaves one that came with its file as it is', () => {
    const proj = { id: 'proj', type: 'notebook', notebookId: 'nbproject', path: '/Users/john/code/app/explore.ipynb', title: 'explore' }
    const synced = { id: 'proj2', type: 'notebook', notebookId: 'nbproject2', path: '/Users/john/code/app/plots.ipynb', title: 'plots' }
    const records = [...src.records,
      { kind: 'el', id: 'proj', rev: Rev.parse(999), deleted: false, data: encodeElement({ z: ZKey.parse('z9'), el: JSON.stringify(proj) }) },
      { kind: 'el', id: 'proj2', rev: Rev.parse(1000), deleted: false, data: encodeElement({ z: ZKey.parse('z9a'), el: JSON.stringify(synced) }) },
      { kind: 'nb', id: 'nbproject2', rev: Rev.parse(1001), deleted: false, data: encodeNotebook({ sha256: NB, title: 'plots' }) }]
    const c = copyBoard(store, { title: 'from the view', source: 'link:k7Qm2xVpR4ab', records })
    const el = (id: string) => JSON.parse((store.db.prepare('SELECT data FROM elements WHERE board_id = ? AND id = ?').get(c.boardId, id) as { data: string }).data)
    expect(el('proj')).toMatchObject({ type: 'notebook', title: 'explore', notInCopy: true })
    expect(el('proj').path).toBeUndefined()
    expect(el('nb').notInCopy).toBeUndefined()
    expect(el('proj2').notInCopy, 'a project notebook that came with its file (#137)').toBeUndefined()
    expect(c.notebooks.map((n) => n.title).sort(), 'only notebooks with a file have one to write').toEqual(['latency', 'plots'])
  })

  it('writes no sync state, so the board uploads as this account\'s own', () => {
    for (const t of ['sync_rows', 'sync_records', 'sync_boards', 'sync_parked']) {
      expect((store.db.prepare(`SELECT count(*) AS n FROM ${t} WHERE board_id IN (?, ?)`).get(a.boardId, b.boardId) as { n: number }).n, t).toBe(0)
    }
    expect((store.db.prepare('SELECT count(*) AS n FROM elements WHERE board_id = ? AND synced_rev IS NOT rev').get(a.boardId) as { n: number }).n, 'every shape is unsent').toBe(3)
  })
})

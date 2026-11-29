// Chat sync end to end (docs/sync.md section 4): real BoardStores on temp files, rows written through the coordinator's
// own store (as the agent service writes them), the real BoardReplica behind the in-process Worker (sync-worker.ts).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { CHAT_LIMITS, cutMark, decodeChat, encodeChat, isChatKind, LIMITS, Rev } from '@friday/sync'
import { BoardStore } from '../src/main/boards/store'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { FileStore } from '../src/main/files/store'
import type { ChatTaken } from '../src/main/sync/chat'
import { position, take } from '../src/main/sync/state'
import { SyncEngine, type SyncStatus } from '../src/main/sync/engine'
import { FakeWorker, type Plan, type Seen } from './sync-worker'

const root = mkdtempSync(join(tmpdir(), 'friday-chat-sync-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let files = 0
const clock = { t: 1_000_000 }
const M = 'macbook-0001', S = 'station-0001'

interface Device { server: FakeWorker; token: string | null; path: string; store: BoardStore; chat: CoordinatorStore; engine: SyncEngine; taken: ChatTaken[]; statuses: SyncStatus[] }
function device(server: FakeWorker, token: string | null, path = join(root, `device-${++files}.db`)): Device {
  const store = new BoardStore(path, () => clock.t)
  const d: Device = { server, token, path, store, chat: new CoordinatorStore(() => store.db), engine: null!, taken: [], statuses: [] }
  d.engine = new SyncEngine({
    store, files: new FileStore(path + '.files'), api: 'http://friday.test', fetch: server.fetch, token: async () => d.token, scene: () => {}, conflict: () => {},
    listed: () => {}, file: () => {}, chat: (_, rows) => d.taken.push(rows), changed: (s) => d.statuses.push(s), now: () => clock.t, later: () => () => {},
  })
  d.engine.start()
  return d
}
/** A crash: the old engine is dropped where it stands, and a new store and engine open the same file. */
const restart = (d: Device) => {
  d.store.close()
  return device(d.server, d.token, d.path)
}
const tick = (d: Device) => d.engine.tick()
const round = async (...ds: Device[]) => {
  clock.t += 61_000
  for (const d of ds) await tick(d)
}
const when = (route: Seen['route'], token: string, plan: Plan, times = 1) => (r: Seen) => (r.route === route && r.token === token && times-- > 0 ? plan : undefined)
/** A board on both devices, synced: M made it, S adopted it. */
const shared = async (server: FakeWorker) => {
  const m = device(server, M), s = device(server, S)
  const b = m.store.create({ title: 'Plan', elements: [{ id: 'r1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }] })
  await tick(m)
  await round(s)
  return { m, s, id: b.id }
}

/** The board's chat as another device can read it: every synced column, by id. A message's seq is each device's own order. */
function view(d: Device, boardId: string) {
  const all = (sql: string) => d.store.db.prepare(sql).all(boardId) as Record<string, unknown>[]
  const byId = (rows: Record<string, unknown>[]) => Object.fromEntries(rows.map(({ id, ...r }) => [String(id), r]))
  return {
    sessions: byId(all('SELECT id, kind, parent_session_id, title, created_at FROM sessions WHERE board_id = ? ORDER BY id')),
    messages: byId(all('SELECT m.id, m.session_id, m.role, m.run_id, m.created_at, m.content FROM messages m JOIN sessions s ON s.id = m.session_id WHERE s.board_id = ? ORDER BY m.id')),
    runs: byId(all('SELECT r.id, r.session_id, r.parent_run_id, r.ordinal, r.kind, r.title, r.status, r.created_at, r.started_at, r.ended_at, r.result, r.card_id FROM runs r JOIN sessions s ON s.id = r.session_id WHERE s.board_id = ? ORDER BY r.id')),
    tools: byId(all('SELECT t.id, t.run_id, t.message_id, t.name, t.status, t.input, t.output, t.started_at, t.ended_at FROM tool_calls t JOIN runs r ON r.id = t.run_id JOIN sessions s ON s.id = r.session_id WHERE s.board_id = ? ORDER BY t.id')),
    cards: byId(all('SELECT id, anchor, x, y, w, h, scale, dismissed_at, created_at, name, named_turns FROM answer_cards WHERE board_id = ? ORDER BY id')),
    links: byId(all('SELECT id, from_kind, from_id, to_kind, to_id, role, anchor, created_at FROM links WHERE board_id = ? ORDER BY id')),
  }
}
const live = (server: FakeWorker, boardId: string) => server.records(boardId).filter((r) => isChatKind(r.kind) && !r.deleted)
const chatOps = (server: FakeWorker, token: string) => server.pushes(token).flatMap((p) => p.ops).filter((o) => isChatKind(o.kind))
const one = <T>(d: Device, sql: string, ...args: (string | number)[]) => d.store.db.prepare(sql).get(...args) as T
const text = (d: Device, id: string) => (JSON.parse(one<{ content: string }>(d, 'SELECT content FROM messages WHERE id = ?', id).content) as { text: string }).text

/** One turn on d: card, run, the question and a selection link, as CoordinatorService.send writes them. */
function ask(d: Device, boardId: string, question: string) {
  const session = d.chat.ensureSession(boardId).session
  const card = d.chat.addCard({ boardId, anchor: ['r1'] })
  const run = d.chat.addRun({ sessionId: session.id, boardId, kind: 'turn', baseRev: 7, title: question, cardId: card.id })
  const q = d.chat.addMessage({ sessionId: session.id, role: 'user', text: question, selection: ['r1'], runId: run.id })
  d.chat.addLink({ boardId, fromKind: 'message', fromId: q.id, toKind: 'element', toId: 'r1', role: 'selection', anchor: { type: 'rectangle', bounds: { x: 0, y: 0, w: 10, h: 10 }, text: null, rev: 3 } })
  d.chat.updateRun(run.id, { status: 'running', startedAt: clock.t })
  return { session: session.id, card: card.id, run: run.id, question: q.id }
}

describe('chat sync', () => {
  it('a chat with a run, tool calls and a card made on one device reads the same on the other; device-local columns stay home', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'What is missing?')
    m.chat.setSession(t.session, { status: 'running', cwd: '/Users/john/secret-folder', resume: { native: { kind: 'claude', sessionId: 'native-123' }, model: 'opus', permissionMode: 'full-access' } })
    m.chat.updateRun(t.run, { baseSha: 'abc123', providerRef: 'turn-native-9' })
    const call = m.chat.addToolCall({ runId: t.run, name: 'mcp__friday__board_read', input: { focus: 'r1' } })
    m.chat.finishToolCall(call.id, { status: 'completed', output: { shapes: 1 }, sceneRev: 9 })
    m.chat.addMessage({ sessionId: t.session, role: 'assistant', text: 'The arrow from r1.', runId: t.run })
    m.chat.updateRun(t.run, { status: 'completed', endedAt: clock.t, endRev: 12, model: 'claude-opus-5-5', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.01, durationMs: 900 } })
    await tick(m)
    await round(s)

    expect(view(s, id)).toEqual(view(m, id))
    expect(Object.keys(view(s, id).messages)).toHaveLength(2)
    expect(one(s, 'SELECT provider_resume, cwd, status, provider_binding_id FROM sessions WHERE id = ?', t.session)).toEqual({ provider_resume: null, cwd: null, status: 'idle', provider_binding_id: null })
    expect(one(s, 'SELECT base_rev, end_rev, base_sha, provider_ref, remote FROM runs WHERE id = ?', t.run)).toEqual({ base_rev: null, end_rev: null, base_sha: null, provider_ref: null, remote: 1 })
    expect(one(m, 'SELECT remote FROM runs WHERE id = ?', t.run)).toEqual({ remote: 0 })
    expect(one(s, 'SELECT scene_rev FROM tool_calls WHERE id = ?', call.id)).toEqual({ scene_rev: null })
    const sent = JSON.stringify(server.records(id))
    for (const local of ['secret-folder', 'native-123', 'abc123', 'turn-native-9']) expect(sent).not.toContain(local)
    expect(s.taken.flatMap((t) => t.put.map((p) => p.kind)).sort()).toEqual(['card', 'link', 'message', 'message', 'run', 'session', 'tool'])
    // nothing comes back: S took these rows, it did not write them
    await round(m, s)
    expect(chatOps(server, S)).toEqual([])
  })

  it('a run in progress on one device streams to the other, which never changes it', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'Draw the flow')
    const status = (d: Device) => one<{ status: string }>(d, 'SELECT status FROM runs WHERE id = ?', t.run).status
    await tick(m)
    await round(s)
    expect(status(s)).toBe('running')
    const call = m.chat.addToolCall({ runId: t.run, name: 'Bash', input: { command: 'ls' } })
    await tick(m)
    await round(s)
    expect(one(s, 'SELECT status FROM tool_calls WHERE id = ?', call.id)).toEqual({ status: 'running' })
    m.chat.finishToolCall(call.id, { status: 'completed', output: 'a b c' })
    m.chat.addMessage({ sessionId: t.session, role: 'assistant', text: 'Done.', runId: t.run })
    m.chat.updateRun(t.run, { status: 'completed', endedAt: clock.t })
    await tick(m)
    await round(s)
    expect([status(s), one(s, 'SELECT status FROM tool_calls WHERE id = ?', call.id)]).toEqual(['completed', { status: 'completed' }])
    expect(view(s, id)).toEqual(view(m, id))
    expect(chatOps(server, S)).toEqual([])
  })

  it("crash recovery on the other device leaves this device's running run alone, and ends only its own", async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const theirs = ask(m, id, 'Long task')
    const call = m.chat.addToolCall({ runId: theirs.run, name: 'Bash', input: {} })
    await tick(m)
    await round(s)
    const mine = ask(s, id, 'Mine')
    const myCall = s.chat.addToolCall({ runId: mine.run, name: 'Bash', input: {} })
    const s2 = restart(s)
    expect(s2.chat.recover()).toBe(1)
    const st = (d: Device, table: string, rid: string) => one<{ status: string }>(d, `SELECT status FROM ${table} WHERE id = ?`, rid).status
    expect([st(s2, 'runs', theirs.run), st(s2, 'tool_calls', call.id)]).toEqual(['running', 'running'])
    expect([st(s2, 'runs', mine.run), st(s2, 'tool_calls', myCall.id)]).toEqual(['interrupted', 'failed'])
    await tick(s2)
    await round(m)
    expect([st(m, 'runs', theirs.run), st(m, 'tool_calls', call.id), st(m, 'runs', mine.run)]).toEqual(['running', 'running', 'interrupted'])
    expect(chatOps(server, S).filter((o) => o.id === theirs.run || o.id === call.id)).toEqual([])
  })

  it("a stale copy of a run another device uploads after the cloud copy is replaced never overwrites the run on its own device", async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'Still going')
    await tick(m)
    await round(s)
    server.replace(id)
    // S opens the board, sees the new epoch on the pull, and uploads its copy again: M's run as S last saw it
    s.engine.open(id)
    await tick(s)
    await tick(s)
    expect(decodeChat('run', live(server, id).find((r) => r.id === t.run)!.data)?.status).toBe('running')
    // M finishes the run, then pulls first: it meets the new epoch and S's stale copy before it pushes
    m.chat.updateRun(t.run, { status: 'completed', endedAt: clock.t })
    m.engine.open(id)
    await tick(m)
    expect(one(m, 'SELECT status FROM runs WHERE id = ?', t.run)).toEqual({ status: 'completed' })
    await round(m)
    await round(m, s)
    for (const d of [m, s]) expect(one(d, 'SELECT status FROM runs WHERE id = ?', t.run)).toEqual({ status: 'completed' })
    expect(view(s, id)).toEqual(view(m, id))
  })

  it("another device's version of this device's own changed run never replaces it; the run goes again on the stored base", async () => {
    const server = new FakeWorker()
    const { m, id } = await shared(server)
    const t = ask(m, id, 'Mine')
    await tick(m)
    m.chat.updateRun(t.run, { status: 'completed', endedAt: clock.t })
    const run = m.chat.runs(t.session)[0]
    const stale = encodeChat('run', { session: t.session, parent: null, ordinal: run.ordinal, kind: 'turn', title: run.title, status: 'failed', at: run.createdAt, started: run.startedAt, ended: null, result: null, card: t.card })!
    const { epoch, cursor } = position(m.store, id)
    take(m.store, { boardId: id, epoch: epoch!, cursor, settle: false }, [{ kind: 'run', id: t.run, rev: Rev.parse(cursor + 5), deleted: false, data: stale.data }])
    expect(one(m, 'SELECT status FROM runs WHERE id = ?', t.run)).toEqual({ status: 'completed' })
    expect(one(m, "SELECT remote_rev, synced IS NOT ver AS dirty FROM sync_rows WHERE kind = 'run' AND id = ?", t.run)).toEqual({ remote_rev: cursor + 5, dirty: 1 })
  })

  it('a tool output too large for one record arrives cut with a marker, is reported, and does not stop the rest', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'Read the log')
    const output = { stdout: 'line "quoted"\n'.repeat(80_000) }
    const call = m.chat.addToolCall({ runId: t.run, name: 'Bash', input: { command: 'cat log' } })
    m.chat.finishToolCall(call.id, { status: 'completed', output })
    m.chat.addMessage({ sessionId: t.session, role: 'assistant', text: 'It is long.', runId: t.run })
    await tick(m)
    await round(s)
    const full = JSON.stringify(output)
    expect(one<{ output: string }>(m, 'SELECT output FROM tool_calls WHERE id = ?', call.id).output).toBe(full)
    const got = JSON.parse(one<{ output: string }>(s, 'SELECT output FROM tool_calls WHERE id = ?', call.id).output) as string
    expect(got.endsWith(cutMark(full.length))).toBe(true)
    expect(full.startsWith(got.slice(0, 10_000))).toBe(true)
    expect(Math.max(...server.records(id).map((r) => r.data.length))).toBeLessThanOrEqual(CHAT_LIMITS.record)
    expect(m.engine.status().problems).toEqual([{ boardId: id, problem: 'cut', count: 1 }])
    expect(Object.values(view(s, id).messages).map((x) => JSON.parse(String(x.content)).text).sort()).toEqual(['It is long.', 'Read the log'])
  })

  it('the same message id written on both devices keeps both texts on both devices', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'Hello')
    await tick(m)
    await round(s)
    m.chat.addMessage({ id: 'same-id', sessionId: t.session, role: 'user', text: 'written on M', runId: t.run })
    s.chat.addMessage({ id: 'same-id', sessionId: t.session, role: 'user', text: 'written on S', runId: t.run })
    await tick(m)
    await tick(s)
    await round(m, s)
    await round(m, s)
    const texts = (d: Device) => Object.values(view(d, id).messages).map((x) => JSON.parse(String(x.content)).text).sort()
    for (const d of [m, s]) expect(texts(d)).toEqual(['Hello', 'written on M', 'written on S'])
    expect([text(m, 'same-id'), text(s, 'same-id')]).toEqual(['written on M', 'written on M'])
    expect(live(server, id).filter((r) => r.kind === 'message').map((r) => decodeChat('message', r.data)!.text).sort()).toEqual(['Hello', 'written on M', 'written on S'])
    expect(view(s, id)).toEqual(view(m, id))
  })

  it('a first upload of thousands of messages goes in bounded pushes, survives a restart mid-way, and arrives parents first', async () => {
    const server = new FakeWorker()
    server.pageLength = 256 * 1024
    let m = device(server, M)
    const b = m.store.create({ title: 'Long chat' })
    const session = m.chat.ensureSession(b.id).session
    const N = 3000
    m.store.tx(() => {
      for (let i = 0; i < N; i++) {
        const run = i % 10 === 0 ? m.chat.addRun({ sessionId: session.id, boardId: b.id, kind: 'turn', title: 'turn ' + i }).id : null
        m.chat.addMessage({ sessionId: session.id, role: i % 2 ? 'assistant' : 'user', text: `message ${i} ` + 'x'.repeat(2000), runId: run })
      }
    })
    server.plan = when('push', M, 'lost', 2)
    await tick(m)
    await tick(m)
    m = restart(m)
    for (let i = 0; i < 4; i++) await round(m)
    const pushes = server.pushes(M).filter((p) => p.ops.some((o) => o.kind === 'message'))
    expect(new Set(pushes.map((p) => p.commandId)).size).toBeGreaterThan(1)
    for (const p of pushes) expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(LIMITS.pushBytes)
    expect(live(server, b.id).filter((r) => r.kind === 'message')).toHaveLength(N)
    // parents first: each message's session and run went in an earlier op, of the same push or an earlier one
    const order = chatOps(server, M).filter((o) => !o.deleted)
    const first = new Map<string, number>()
    order.forEach((o, i) => first.has(o.id) || first.set(o.id, i))
    const late = order.flatMap((o, i) => {
      const v = o.kind === 'message' ? decodeChat('message', o.data) : null
      return v && !(first.get(v.session)! < i && (!v.run || first.get(v.run)! < i)) ? [o.id] : []
    })
    expect([order.filter((o) => o.kind === 'message').length >= N, late]).toEqual([true, []])
    expect(m.store.db.prepare('SELECT count(*) AS n FROM sync_rows WHERE synced IS NOT ver').get()).toEqual({ n: 0 })

    const s = device(server, S)
    await round(s)
    expect(view(s, b.id)).toEqual(view(m, b.id))
    expect(Object.keys(view(s, b.id).messages)).toHaveLength(N)
    expect(server.seen.filter((r) => r.route === 'pull' && r.token === S).length).toBeGreaterThan(1)
  })

  it('a pulled row whose parent was deleted here loses the reference, or is dropped when it cannot be without it', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'Gone')
    m.chat.updateRun(t.run, { status: 'completed', endedAt: clock.t })
    await tick(m)
    await round(s)
    expect(s.chat.deleteCard(t.card)).not.toBeNull()
    // what another device wrote under the thread before it heard of the delete
    const msg = encodeChat('message', { session: t.session, seq: 99, role: 'assistant', run: t.run, at: clock.t, text: 'Late answer', selection: [] })!
    const call = encodeChat('tool', { run: t.run, message: null, name: 'Read', status: 'completed', input: '{}', output: null, started: clock.t, ended: clock.t })!
    const { epoch, cursor } = position(s.store, id)
    take(s.store, { boardId: id, epoch: epoch!, cursor, settle: false }, [
      { kind: 'message', id: 'late-message', rev: Rev.parse(cursor + 1), deleted: false, data: msg.data },
      { kind: 'tool', id: 'late-tool', rev: Rev.parse(cursor + 2), deleted: false, data: call.data },
    ])
    expect(one(s, 'SELECT run_id FROM messages WHERE id = ?', 'late-message')).toEqual({ run_id: null })
    expect(one(s, 'SELECT count(*) AS n FROM tool_calls WHERE id = ?', 'late-tool')).toEqual({ n: 0 })
    expect(one(s, 'SELECT count(*) AS n FROM sync_parked')).toEqual({ n: 0 })
  })

  it('a record this device already has never applies again over a change made here since', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'Where?')
    await tick(m)
    await round(s)
    const stored = server.records(id).find((r) => r.kind === 'card' && r.id === t.card)!
    s.chat.moveCard(t.card, [70, 80])
    const { epoch, cursor } = position(s.store, id)
    take(s.store, { boardId: id, epoch: epoch!, cursor, settle: false }, [stored])
    expect(s.chat.card(t.card)?.at).toEqual([70, 80])
  })

  it('a row this library refuses is skipped and logged, and the rest of the page still arrives', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    s.store.db.exec("CREATE TEMP TRIGGER refuse BEFORE INSERT ON tool_calls WHEN NEW.name = 'Refused' BEGIN SELECT RAISE(ABORT, 'refused here'); END")
    const t = ask(m, id, 'Two tools')
    m.chat.addToolCall({ runId: t.run, name: 'Refused', input: {} })
    const good = m.chat.addToolCall({ runId: t.run, name: 'Read', input: {} })
    m.chat.addMessage({ sessionId: t.session, role: 'assistant', text: 'After the tools', runId: t.run })
    await tick(m)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await round(s)
      expect(log.mock.calls.map((c) => c.map(String).join(' '))).toEqual(['[friday] sync: skipped a tool this library refused refused here'])
    } finally {
      log.mockRestore()
    }
    const [vs, vm] = [view(s, id), view(m, id)]
    expect(Object.keys(vs.tools)).toEqual([good.id])
    expect([vs.runs, vs.messages, vs.cards]).toEqual([vm.runs, vm.messages, vm.cards])
  })

  it('a link that touches a code ref stays on this device', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'Where is it in the code?')
    m.chat.addLink({ boardId: id, fromKind: 'run', fromId: t.run, toKind: 'code_ref', toId: 'ref-1', role: 'cites', anchor: null })
    const code = one<{ id: string }>(m, "SELECT id FROM links WHERE to_kind = 'code_ref'").id
    await tick(m)
    await round(s)
    expect(server.records(id).some((r) => r.id === code)).toBe(false)
    const { [code]: kept, ...rest } = view(m, id).links
    expect([kept?.to_kind, view(s, id).links]).toEqual(['code_ref', rest])
  })

  it('a chat row deleted before the server ever had it sends no delete', async () => {
    const server = new FakeWorker()
    const { m, id } = await shared(server)
    const keep = ask(m, id, 'Keep me')
    const t = ask(m, id, 'Delete me')
    m.chat.updateRun(t.run, { status: 'completed', endedAt: clock.t })
    // the first push of the thread is refused for good, so the server never has it; then the thread is deleted here
    server.plan = when('push', M, { status: 413, code: 'too-large' })
    await tick(m)
    const sent = chatOps(server, M).length
    expect(sent).toBeGreaterThan(0)
    expect(m.chat.deleteCard(t.card)).not.toBeNull()
    await round(m)
    await round(m)
    expect(chatOps(server, M).slice(sent).filter((o) => o.deleted)).toEqual([])
    const ids = live(server, id).map((r) => r.id)
    expect([ids.includes(keep.run), ids.includes(t.run)]).toEqual([true, false])
    expect(m.store.db.prepare('SELECT count(*) AS n FROM sync_rows WHERE synced IS NOT ver').get()).toEqual({ n: 0 })
  })

  it('a row whose parent changed later, so arrives in a later page, waits for it and keeps its reference', async () => {
    const server = new FakeWorker()
    server.pageLength = 1
    const m = device(server, M)
    const b = m.store.create({ title: 'Order' })
    const t = ask(m, b.id, 'First')
    const call = m.chat.addToolCall({ runId: t.run, name: 'Read', input: {} })
    await tick(m)
    // the card and the run change after their children: the server now has them at later revs than the message and tool call
    m.chat.moveCard(t.card, [1, 2])
    await tick(m)
    m.chat.updateRun(t.run, { status: 'completed', endedAt: clock.t })
    await tick(m)
    const s = device(server, S)
    await round(s)
    expect(view(s, b.id)).toEqual(view(m, b.id))
    expect(one(s, 'SELECT card_id, run_id FROM runs r JOIN tool_calls t ON t.run_id = r.id WHERE t.id = ?', call.id)).toEqual({ card_id: t.card, run_id: t.run })
    expect(s.store.db.prepare('SELECT count(*) AS n FROM sync_parked').get()).toEqual({ n: 0 })
  })

  it('an answer card made on one device shows on the other, and a move there comes back', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const t = ask(m, id, 'Why?')
    await tick(m)
    await round(s)
    expect(s.chat.cards(id)).toEqual(m.chat.cards(id))
    expect(s.taken.some((x) => x.put.some((p) => p.kind === 'card' && p.id === t.card))).toBe(true)
    s.chat.resizeCard(t.card, [40, 50], [300, 200], 1.5)
    await tick(s)
    await round(m)
    expect(m.chat.card(t.card)).toMatchObject({ at: [40, 50], size: [300, 200], scale: 1.5 })
    m.chat.dismissCard(t.card)
    await tick(m)
    await round(s)
    expect(s.chat.card(t.card)?.dismissed).toBe(true)
  })

  it('a deleted thread leaves the other device too: card, runs, subagent session, messages, tool calls and links', async () => {
    const server = new FakeWorker()
    const { m, s, id } = await shared(server)
    const keep = ask(m, id, 'Keep me')
    const t = ask(m, id, 'Delete me')
    const sub = m.chat.addRunSession({ boardId: id, parentSessionId: t.session, title: 'helper', bindingId: null, cwd: '/tmp/wt' })
    const subRun = m.chat.addRun({ sessionId: sub, boardId: id, kind: 'subagent', parentRunId: t.run, title: 'helper' })
    m.chat.addMessage({ sessionId: sub, role: 'assistant', text: 'sub says', runId: subRun.id })
    m.chat.addToolCall({ runId: subRun.id, name: 'Read', input: {} })
    for (const r of [t.run, subRun.id, keep.run]) m.chat.updateRun(r, { status: 'completed', endedAt: clock.t })
    for (const c of m.chat.toolCalls(t.session)) m.chat.finishToolCall(c.id, { status: 'completed', output: null })
    await tick(m)
    await round(s)
    expect(Object.keys(view(s, id).sessions)).toHaveLength(2)
    expect(m.chat.deleteCard(t.card)).not.toBeNull()
    await tick(m)
    await round(s)
    expect(view(s, id)).toEqual(view(m, id))
    const v = view(s, id)
    expect([Object.keys(v.cards), Object.keys(v.runs), Object.keys(v.sessions)]).toEqual([[keep.card], [keep.run], [keep.session]])
    expect(Object.values(v.messages).map((x) => JSON.parse(String(x.content)).text)).toEqual(['Keep me'])
    expect(v.links).toEqual(view(m, id).links)
    const del = s.taken.flatMap((x) => x.del)
    expect(del.filter((d) => d.kind === 'card').map((d) => d.id)).toEqual([t.card])
    expect(del.find((d) => d.id === t.run)).toEqual({ kind: 'run', id: t.run, card: t.card })
    await round(m, s)
    expect(chatOps(server, S)).toEqual([])
  })

  it('signed out: chat writes write nothing for sync, and nothing runs', async () => {
    const server = new FakeWorker()
    const d = device(server, null)
    const b = d.store.create({ title: 'Local' })
    const changes = () => (d.store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
    const before = changes()
    const t = ask(d, b.id, 'Offline question')
    d.chat.addMessage({ sessionId: t.session, role: 'assistant', text: 'answer', runId: t.run })
    d.chat.updateRun(t.run, { status: 'completed', endedAt: 1 })
    // the session, card, run, two messages, a link and the run's two updates: the rows themselves and nothing more
    expect(changes() - before).toBe(8)
    const after = changes()
    await tick(d)
    await round(d)
    expect([server.seen, changes() - after]).toEqual([[], 0])
    expect(d.store.db.prepare('SELECT count(*) AS n FROM sync_rows').get()).toEqual({ n: 0 })
  })

  it('a seeded random run of three devices with lost answers ends with every device and the server equal, and no text lost', async () => {
    let seed = 11
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const server = new FakeWorker()
    server.pageLength = 4000
    const tokens = [M, S, 'laptop-00001']
    const ds = tokens.map((t) => device(server, t))
    const b = ds[0].store.create({ title: 'Random', elements: [{ id: 'r1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }] })
    for (const d of ds) await round(d)
    const offline = new Set<string>()
    server.plan = (r) => (offline.has(r.token) ? 'offline' : rnd() < 0.1 ? 'lost' : undefined)
    const written = new Map<string, { text: string; run: string }>()
    let restarts = 0, deletes = 0
    for (let step = 0; step < 300; step++) {
      const i = Math.floor(rnd() * ds.length), d = ds[i], roll = rnd()
      const own = d.store.db.prepare("SELECT r.id, r.session_id FROM runs r WHERE r.remote = 0 AND r.status = 'running' AND r.board_id = ?").all(b.id) as { id: string; session_id: string }[]
      const cards = d.chat.cards(b.id)
      if (roll < 0.15) {
        const t = ask(d, b.id, `q${step}`)
        written.set(t.question, { text: `q${step}`, run: t.run })
      } else if (roll < 0.35 && own.length) {
        const r = own[Math.floor(rnd() * own.length)]
        const call = d.chat.addToolCall({ runId: r.id, name: 'Bash', input: { step } })
        d.chat.finishToolCall(call.id, { status: 'completed', output: 'out ' + step })
        const a = d.chat.addMessage({ sessionId: r.session_id, role: 'assistant', text: `a${step}`, runId: r.id })
        written.set(a.id, { text: `a${step}`, run: r.id })
        if (rnd() < 0.5) d.chat.updateRun(r.id, { status: 'completed', endedAt: clock.t })
      } else if (roll < 0.45 && cards.length) {
        const c = cards[Math.floor(rnd() * cards.length)]
        if (rnd() < 0.7) d.chat.moveCard(c.id, [step, i])
        else if (c.dismissed) d.chat.showCard(c.id)
        else d.chat.dismissCard(c.id)
      } else if (roll < 0.48 && cards.length) {
        if (d.chat.deleteCard(cards[Math.floor(rnd() * cards.length)].id)) deletes++
      } else if (roll < 0.53) void (offline.has(tokens[i]) ? offline.delete(tokens[i]) : offline.add(tokens[i]))
      else if (roll < 0.58) {
        ds[i] = restart(d)
        ds[i].chat.recover()
        restarts++
      } else {
        clock.t += Math.floor(rnd() * 70_000)
        await tick(d)
      }
    }
    server.plan = null
    for (let k = 0; k < 4; k++) await round(...ds)

    const want = view(ds[0], b.id)
    for (const d of ds) expect(view(d, b.id)).toEqual(want)
    const ids = (Object.keys(want) as (keyof typeof want)[]).flatMap((k) => Object.keys(want[k])).sort()
    expect(live(server, b.id).map((r) => r.id).sort()).toEqual(ids)
    for (const d of ds) expect(d.store.db.prepare('SELECT (SELECT count(*) FROM sync_rows WHERE synced IS NOT ver) + (SELECT count(*) FROM sync_parked) AS n').get()).toEqual({ n: 0 })
    // every text written is on the server, unless its thread was deleted (its run is not there any more)
    const texts = new Set(live(server, b.id).filter((r) => r.kind === 'message').map((r) => decodeChat('message', r.data)!.text))
    const runs = new Set(live(server, b.id).filter((r) => r.kind === 'run').map((r) => r.id))
    for (const w of written.values()) expect(texts.has(w.text) || !runs.has(w.run), `lost ${w.text}`).toBe(true)
    expect([...written.values()].filter((w) => texts.has(w.text)).length).toBeGreaterThan(20)
    expect([restarts > 5, deletes > 0, Object.keys(want.messages).length > 20]).toEqual([true, true, true])
  })
})

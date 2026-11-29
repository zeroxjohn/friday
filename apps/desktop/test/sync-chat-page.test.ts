// The page learns of chat rows from another device (docs/sync.md 4.9): the engine hands what it took to
// CoordinatorService.synced, whose ChatEvents the page's own reducer (renderer/agent/chat.ts) applies to the snapshot it
// already holds. The result is what a reload would show. Real BoardStores and the real BoardReplica (sync-worker.ts).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ChatEvent, ChatSnapshot } from '../src/bridge/types'
import { BoardStore } from '../src/main/boards/store'
import { BOARD_SERVER } from '../src/main/mcp/tools'
import { CoordinatorService } from '../src/main/coordinator/service'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { FileStore } from '../src/main/files/store'
import { SyncEngine } from '../src/main/sync/engine'
import { applyEvent, emptyChat, type ChatState } from '../src/renderer/agent/chat'
import { agentRows } from '../src/renderer/agent/card'
import { FakeWorker } from './sync-worker'

const root = mkdtempSync(join(tmpdir(), 'friday-chat-page-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const clock = { t: 1_000_000 }
let files = 0

function device(server: FakeWorker, token: string) {
  const path = join(root, `d${++files}.db`)
  const store = new BoardStore(path, () => clock.t)
  const coord = new CoordinatorStore(() => store.db)
  const events: ChatEvent[] = []
  const service = new CoordinatorService({
    boards: () => store, coord: () => coord, host: () => { throw new Error('no turn here') }, registry: () => ({ launch: async () => null }),
    cwd: () => root, emit: (e) => events.push(e), emitScene: () => {}, mcp: () => ({ name: BOARD_SERVER, url: 'http://127.0.0.1:1', headers: {} }),
  })
  const engine = new SyncEngine({
    store, files: new FileStore(path + '.files'), api: 'http://friday.test', fetch: server.fetch, token: async () => token, scene: () => {}, conflict: () => {},
    listed: () => {}, file: () => {}, chat: (boardId, rows) => service.synced(boardId, rows), changed: () => {}, now: () => clock.t, later: () => () => {},
  })
  engine.start()
  return { store, coord, service, engine, events }
}
const round = async (...ds: { engine: SyncEngine }[]) => {
  clock.t += 61_000
  for (const d of ds) await d.engine.tick()
}
/** What the page shows, as sets: the order of arrival is the page's own concern. */
const shown = (s: ChatSnapshot) => ({
  cards: [...s.cards].sort((a, b) => a.id.localeCompare(b.id)), messages: [...s.messages].sort((a, b) => a.id.localeCompare(b.id)),
  runs: [...s.runs].sort((a, b) => a.id.localeCompare(b.id)), toolCalls: [...s.toolCalls].sort((a, b) => a.id.localeCompare(b.id)),
  links: [...s.links].sort((a, b) => a.id.localeCompare(b.id)), usage: s.usage,
})
const page = (snap: ChatSnapshot, events: ChatEvent[]): ChatState => events.reduce<ChatState>((s, e) => applyEvent(s, e), { ...emptyChat(snap.boardId), snapshot: snap })

describe('the page and chat sync', () => {
  it('the open agent panel and answer cards take another device\'s chat as it arrives, the same as a reload, and show its run without Stop', async () => {
    const server = new FakeWorker()
    const m = device(server, 'macbook-0001'), s = device(server, 'station-0001')
    const b = m.store.create({ title: 'Plan', elements: [{ id: 'r1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }] })
    await m.engine.tick()
    await round(s)
    const before = s.service.open(b.id)
    expect(before.messages).toEqual([])

    const session = m.coord.ensureSession(b.id).session
    const card = m.coord.addCard({ boardId: b.id, anchor: ['r1'] })
    const run = m.coord.addRun({ sessionId: session.id, boardId: b.id, kind: 'turn', title: 'Why?', cardId: card.id })
    const q = m.coord.addMessage({ sessionId: session.id, role: 'user', text: 'Why?', selection: ['r1'], runId: run.id })
    m.coord.addLink({ boardId: b.id, fromKind: 'message', fromId: q.id, toKind: 'element', toId: 'r1', role: 'selection', anchor: null })
    m.coord.updateRun(run.id, { status: 'running', startedAt: clock.t })
    const call = m.coord.addToolCall({ runId: run.id, name: 'mcp__friday__board_read', input: {} })
    await m.engine.tick()
    await round(s)
    let state = page(before, s.events)
    expect(shown(state.snapshot!)).toEqual(shown(s.service.open(b.id)))
    const row = agentRows(state, clock.t).find((r) => r.id === run.id)!
    expect([row.status, row.remote]).toEqual(['working', true])

    m.coord.finishToolCall(call.id, { status: 'completed', output: { ok: 1 } })
    m.coord.addMessage({ sessionId: session.id, role: 'assistant', text: 'Because.', runId: run.id })
    m.coord.updateRun(run.id, { status: 'completed', endedAt: clock.t, usage: { inputTokens: 3, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5, durationMs: 10 } })
    m.coord.moveCard(card.id, [5, 6])
    const seen = s.events.length
    await m.engine.tick()
    await round(s)
    state = page(before, s.events)
    expect(shown(state.snapshot!)).toEqual(shown(s.service.open(b.id)))
    expect(state.snapshot!.usage?.costUsd).toBe(0.5)
    expect(s.events.slice(seen).map((e) => e.type).sort()).toEqual(['card', 'message', 'run', 'tool'])

    expect(m.coord.deleteCard(card.id)).not.toBeNull()
    await m.engine.tick()
    await round(s)
    state = page(before, s.events)
    // the page keeps a deleted thread's cost in the total until a reload, as it does for a thread deleted here
    expect({ ...shown(state.snapshot!), usage: null }).toEqual({ ...shown(s.service.open(b.id)), usage: null })
    expect(state.snapshot!.runs).toEqual([])
  })

  it('two devices that each started the board\'s chat before they synced both show both chats', async () => {
    const server = new FakeWorker()
    const m = device(server, 'macbook-0001'), s = device(server, 'station-0001')
    const b = m.store.create({ title: 'Plan' })
    await m.engine.tick()
    await round(s)
    for (const [d, text] of [[m, 'asked on M'], [s, 'asked on S']] as const) {
      const sid = d.coord.ensureSession(b.id).session.id
      d.coord.addMessage({ sessionId: sid, role: 'user', text })
    }
    await m.engine.tick()
    await s.engine.tick()
    await round(m, s)
    for (const d of [m, s]) expect(d.service.open(b.id).messages.map((x) => x.text).sort()).toEqual(['asked on M', 'asked on S'])
    expect(m.service.open(b.id).session?.id).toBe(s.service.open(b.id).session?.id)
  })
})

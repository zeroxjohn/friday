// The coordinator in the main process, end to end, with a replay harness (src/main/agents/fake.ts) instead of a CLI.
// What runs here is friday's own code: the service, the store, the board tools, the friday-board MCP server the fake
// harness calls them through, and the scene events the page receives.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatEvent, SceneEvent } from '../src/bridge/types'
import { fakeComplete, fakeFactory } from '../src/main/agents/fake'
import type { CompleteOptions, OpenOptions, ProviderSession, ProviderSessionFactory, SessionSink } from '../src/main/agents/protocol'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools } from '../src/main/coordinator/boardTools'
import { resolveSessionCwd } from '../src/main/coordinator/cwd'
import { classifyInk, compactScene } from '../src/main/coordinator/scene'
import { COORDINATOR_INSTRUCTIONS } from '../src/main/coordinator/instructions'
import { CoordinatorService, type AgentHostLike } from '../src/main/coordinator/service'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { startBoardMcp, type BoardMcp } from '../src/main/mcp/server'
import { BOARD_SERVER } from '../src/main/mcp/tools'

const dirs: string[] = []
const open = () => {
  const dir = mkdtempSync(join(tmpdir(), 'friday-coord-'))
  dirs.push(dir)
  const boards = new BoardStore(join(dir, 'friday.db'))
  const coord = new CoordinatorStore(() => boards.db)
  return { boards, coord, dir }
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const servers: BoardMcp[] = []
afterEach(async () => {
  for (const m of servers.splice(0)) await m.close()
})

/** friday's board server, routed to a service the way index.ts routes it: a session's calls go to runBoardTool. */
async function boardServer(route: () => CoordinatorService) {
  const m = await startBoardMcp({
    discoveryFile: null,
    dispatch: (c) => (c.sessionId ? route().runBoardTool(c.sessionId, c.name, c.args, c.callId) : Promise.resolve({ text: 'no session', isError: true })),
  })
  servers.push(m)
  return (sessionId: string) => ({ name: BOARD_SERVER, url: m.url, headers: m.headers(sessionId) })
}

const RECT = { id: 'consumer', type: 'rectangle', x: 0, y: 0, width: 160, height: 80, text: 'Consumer' }

/** The agent host, replaced: the adapter runs in this process and reports to the service exactly as host.ts does. */
class FakeHost implements AgentHostLike {
  private session: ProviderSession | null = null
  opened: OpenOptions[] = []
  turns: string[] = []
  constructor(private scenario: string, private sinkFor: (id: string) => SessionSink) {}
  private factory(): ProviderSessionFactory { return fakeFactory(this.scenario) }
  async open(o: OpenOptions) {
    this.opened.push(o)
    this.session = await this.factory().open(o, this.sinkFor(o.sessionId))
  }
  async turn(_id: string, input: { text: string; handoff: string | null }) { this.turns.push(input.text); await this.session!.turn(input) }
  async interrupt() { await this.session?.interrupt() }
  async setModel() {}
  async setPermissionMode() {}
  async close() { await this.session?.close(); this.session = null }
  async models() { return [{ id: null, label: 'Default', description: null }] }
}

/** A host that also names threads, with the fake namer (fake.ts fakeName); it keeps every prompt it was sent. */
class NamingHost extends FakeHost {
  prompts: string[] = []
  async complete(_p: unknown, o: CompleteOptions) { this.prompts.push(o.prompt); return fakeComplete(o) }
}

async function setup(scenario: string, o: { namer?: boolean } = {}) {
  const { boards, coord, dir } = open()
  const events: ChatEvent[] = []
  const scenes: SceneEvent[] = []
  let service!: CoordinatorService
  const host = new (o.namer ? NamingHost : FakeHost)(scenario, (sessionId) => ({
    event: (e) => service.onHostEvent(sessionId, e),
    approve: (r) => service.onHostApproval(sessionId, r),
  }))
  service = new CoordinatorService({
    boards: () => boards, coord: () => coord, host: () => host,
    registry: () => ({ launch: async () => ({ executable: '/fake/claude', env: {} }) }),
    cwd: (boardId) => resolveSessionCwd({ id: boardId }, dir),
    emit: (e) => events.push(e),
    emitScene: (e) => scenes.push(e),
    mcp: await boardServer(() => service),
  })
  const board = boards.create({ title: 'Queue design', elements: [RECT] })
  return { boards, coord, service, host, events, scenes, board, dir }
}

async function settled(service: CoordinatorService, boardId: string) {
  for (let i = 0; i < 200; i++) {
    const s = service.open(boardId)
    if (s.session && (s.session.status === 'idle' || s.session.status === 'error') && !s.approvals.length) return s
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('the turn did not finish')
}

describe('the board tools', () => {
  it('reads a compact scene with the geometry facts a model cannot measure', () => {
    const { boards, coord } = open()
    const board = boards.create({ title: 'b', elements: [RECT, { id: 'inner', type: 'text', x: 20, y: 20, width: 60, height: 20, text: 'inside' }] })
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
    return tools.run('board_read', { focus: ['consumer'] }, { boardId: board.id, runId: 'r', toolCallId: 't', messageId: null }).then((out) => {
      const scene = JSON.parse(out.text) as { rev: number; elements: { id: string; label: string | null; parent: string | null }[] }
      expect(scene.rev).toBe(board.rev)
      expect(scene.elements.find((e) => e.id === 'inner')?.parent).toBe('consumer')
      expect(scene.elements.find((e) => e.id === 'consumer')?.label).toBe('Consumer')
    })
  })

  it('answers a loop drawn around a box with enclosed ink, so a mark on a shape is not a guess', () => {
    const loop: [number, number][] = []
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2
      loop.push([50 + Math.cos(a) * 70, 30 + Math.sin(a) * 55])
    }
    const facts = compactScene(1, [
      { id: 'box', type: 'rectangle', x: 0, y: 0, width: 100, height: 60 },
      { id: 'ink', type: 'freedraw', x: 0, y: 0, width: 1, height: 1, points: loop },
    ])
    expect(classifyInk(loop).gesture).toBe('loop')
    const factsForBox = facts.marks[0].facts.shapes.find((s) => s.id === 'box')
    expect(factsForBox?.enclosed).toBeGreaterThan(0.8)
  })

  it('applies a patch through the same compare-and-set path, and reports a stale base as a conflict', async () => {
    const { boards, coord } = open()
    const board = boards.create({ title: 'b', elements: [RECT] })
    const scenes: SceneEvent[] = []
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: (e) => scenes.push(e) })
    const ctx = { boardId: board.id, runId: 'run1', toolCallId: 'call1', messageId: null }
    const out = await tools.run('board_apply_patch', { baseRev: board.rev, put: [{ id: 'consumer', width: 240 }], summary: 'Widened Consumer' }, ctx)
    expect(out.isError).toBe(false)
    expect(out.sceneRev).toBeGreaterThan(board.rev)
    expect(scenes).toHaveLength(1)
    expect(boards.open(board.id).elements).toContain('"width":240')
    // a person drew in between: the same base now conflicts, and the stored element comes back
    boards.patch({ id: board.id, baseRev: out.sceneRev!, put: [{ id: 'consumer', z: boards.open(board.id).z[0], el: { ...RECT, height: 90 } }], del: [] })
    // a new tool call (a retried command id would return its first result instead, which is the idempotency rule)
    const stale = await tools.run('board_apply_patch', { baseRev: out.sceneRev, put: [{ id: 'consumer', width: 300 }] }, { ...ctx, toolCallId: 'call2' })
    const body = JSON.parse(stale.text) as { conflicts: { id: string }[]; applied: { put: string[] } }
    expect(body.conflicts.map((c) => c.id)).toEqual(['consumer'])
    expect(body.applied.put).toEqual([])
  })

  it('adds a note and links it to the tool call that wrote it', async () => {
    const { boards, coord } = open()
    const board = boards.create({ title: 'b', elements: [RECT] })
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
    const out = await tools.run('board_add_note', { text: 'Retries: 3', near: 'consumer' }, { boardId: board.id, runId: 'run1', toolCallId: 'call1', messageId: null })
    const { id } = JSON.parse(out.text) as { id: string }
    const links = coord.links(board.id)
    expect(links.some((l) => l.fromKind === 'tool_call' && l.fromId === 'call1' && l.toId === id && l.role === 'created')).toBe(true)
    expect(links.find((l) => l.toId === id)?.anchor?.text).toBe('Retries: 3')
  })
})

describe('a turn', () => {
  it('stores the message, the run and its tool calls, and puts the answer on the board', async () => {
    const { service, coord, scenes, board } = await setup('greet')
    const { runId } = await service.send({ boardId: board.id, text: 'Why 3 retries?', selection: ['consumer'] })
    const snap = await settled(service, board.id)
    const run = snap.runs.find((r) => r.id === runId)!
    expect(run.status).toBe('completed')
    expect(run.endRev).toBeGreaterThan(run.baseRev ?? 0)
    expect(run.usage?.costUsd).toBeCloseTo(0.0042)
    const assistant = snap.messages.filter((m) => m.role === 'assistant')
    expect(assistant.map((m) => m.text).join(' ')).toContain('Done: the note is next to Consumer.')
    expect(snap.toolCalls.map((t) => t.label)).toEqual(['board.read', 'board.add_note'])
    expect(snap.links.some((l) => l.fromKind === 'message' && l.toId === 'consumer' && l.role === 'selection')).toBe(true)
    expect(snap.links.some((l) => l.fromKind === 'tool_call' && l.role === 'created')).toBe(true)
    expect(scenes.at(-1)?.put.some((p) => String(p.el.text).includes('Retries: 3'))).toBe(true)
    expect(coord.usage(snap.session!.id)?.outputTokens).toBe(180)
  })

  it('lets an outside agent edit the board through the same tools, and records no run for it', async () => {
    const { service, boards, scenes, board } = await setup('greet')
    const out = await service.runOutsideTool(board.id, 'board_add_note', { text: 'From Claude Code', near: 'consumer' })
    expect(out.isError).toBe(false)
    expect(scenes).toHaveLength(1)
    expect(scenes[0]).toMatchObject({ boardId: board.id, runId: null, label: 'Added a note' })
    const count = (table: string) => (boards.db.prepare('SELECT count(*) AS n FROM ' + table).get() as { n: number }).n
    expect([count('runs'), count('tool_calls')]).toEqual([0, 0])
    expect((boards.db.prepare('SELECT from_kind, role FROM links').all() as { from_kind: string; role: string }[]).map((l) => [l.from_kind, l.role])).toEqual([['element', 'beside']])
    expect((await service.runOutsideTool(board.id, 'link', { elementIds: ['consumer'] })).isError).toBe(true)
    expect((await service.runOutsideTool('nope', 'board_read', {})).isError).toBe(true)
  })

  it('keeps one tool row when the call reaches the board server without its id', async () => {
    const { service, board } = await setup('mcp')
    await service.send({ boardId: board.id, text: 'Read it' })
    const snap = await settled(service, board.id)
    expect(snap.toolCalls.map((t) => [t.label, t.status])).toEqual([['board.read', 'completed']])
  })

  it('runs each board in its own scratch folder, never in the folder that holds friday.db and the MCP token', async () => {
    const { service, boards, host, board, dir } = await setup('greet')
    writeFileSync(join(dir, 'board-mcp.json'), '{"token":"secret"}')
    await service.send({ boardId: board.id, text: 'hello' })
    await settled(service, board.id)
    const cwd = host.opened.at(-1)!.cwd
    expect(cwd).toBe(join(dir, 'scratch', board.id))
    expect(readdirSync(cwd)).toEqual([])

    const other = boards.create({ title: 'other', elements: [RECT] })
    await service.send({ boardId: other.id, text: 'hello' })
    await settled(service, other.id)
    expect(host.opened.at(-1)!.cwd).toBe(join(dir, 'scratch', other.id))
  })

  it('refuses a board id that is not one plain folder name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-cwd-'))
    dirs.push(dir)
    for (const id of ['', '.', '..', '../x', 'a/b', 'a\\b', '/abs']) expect(() => resolveSessionCwd({ id }, dir)).toThrow()
    expect(existsSync(join(dir, 'scratch'))).toBe(false)
  })

  it('shows the history after a restart, and resumes the native session instead of starting a new one', async () => {
    const { service, boards, coord, host, board, dir } = await setup('greet')
    await service.send({ boardId: board.id, text: 'Why 3 retries?' })
    const first = await settled(service, board.id)
    expect(first.session?.nativeRef).toBeTruthy()
    // a new launch: a new service over the same library
    const again: CoordinatorService = new CoordinatorService({
      boards: () => boards, coord: () => coord, host: () => host,
      registry: () => ({ launch: async () => ({ executable: '/fake/claude', env: {} }) }),
      // the same folder as before: the cwd is part of the native session's identity (a new one would start fresh)
      cwd: (id) => resolveSessionCwd({ id }, dir),
      emit: () => {},
      emitScene: () => {},
      mcp: await boardServer(() => again),
    })
    const snap = again.open(board.id)
    expect(snap.messages.length).toBeGreaterThanOrEqual(2)
    expect(snap.runs).toHaveLength(1)
    await again.send({ boardId: board.id, text: 'and again?' })
    await settled(again, board.id)
    expect(host.opened.at(-1)?.resume).toMatchObject({ kind: 'claude', sessionId: first.session?.nativeRef })
  })

  it('asks the person before a shell command, and remembers "always" for the session', async () => {
    const { service, events, board } = await setup('approval')
    await service.send({ boardId: board.id, text: 'run the tests' })
    let approval = events.find((e) => e.type === 'approval')
    for (let i = 0; i < 100 && !approval; i++) {
      await new Promise((r) => setTimeout(r, 10))
      approval = events.find((e) => e.type === 'approval')
    }
    expect(approval).toBeTruthy()
    const id = (approval as { approval: { id: string } }).approval.id
    expect(service.answer({ approvalId: id, decision: 'allow-session' })).toBe(true)
    await settled(service, board.id)
    // the next turn is not asked again
    events.length = 0
    await service.send({ boardId: board.id, text: 'run them again' })
    await settled(service, board.id)
    expect(events.some((e) => e.type === 'approval')).toBe(false)
  })

  it('makes a subagent a run of its own, nested under the turn', async () => {
    const { service, board } = await setup('subagent')
    const { runId } = await service.send({ boardId: board.id, text: 'check the config' })
    const snap = await settled(service, board.id)
    const sub = snap.runs.find((r) => r.kind === 'subagent')
    expect(sub?.parentRunId).toBe(runId)
    expect(sub?.title).toBe('Check the retry config')
    expect(snap.messages.some((m) => m.runId === sub?.id && m.text.includes('retries: 3'))).toBe(true)
  })

  it('denies every pending approval on interrupt', async () => {
    const { service, events, board } = await setup('approval')
    await service.send({ boardId: board.id, text: 'run the tests' })
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'approval'); i++) await new Promise((r) => setTimeout(r, 10))
    await service.interrupt(board.id)
    await settled(service, board.id)
    const denied = events.find((e) => e.type === 'approval.resolved')
    expect(denied).toMatchObject({ decision: 'deny' })
  })

  it('marks a run left running by a quit as interrupted, not still working', () => {
    const { coord, boards } = open()
    const board = boards.create({ title: 'b', elements: [] })
    const found = coord.ensureSession(board.id)
    const run = coord.addRun({ sessionId: found.session.id, boardId: board.id, kind: 'turn' })
    coord.updateRun(run.id, { status: 'running', startedAt: Date.now() })
    expect(coord.recover()).toBe(1)
    expect(coord.runs(found.session.id)[0].status).toBe('interrupted')
    expect(coord.session(board.id)!.session.status).toBe('idle')
  })
})

describe('AI step 1', () => {
  const step1 = (scenario: string) => setup(scenario)

  it('runs a board with no project in full access, with every built-in tool and no delegate', async () => {
    const { service, host, board, dir } = await step1('mcp')
    await service.send({ boardId: board.id, text: 'Read it' })
    await settled(service, board.id)
    const o = host.opened[0]
    expect(o.permissionMode).toBe('full-access')
    expect(o).not.toHaveProperty('tools')
    expect(o.disallowedTools).toEqual(['mcp__friday-board__delegate', 'mcp__friday-board__plan_submit', 'mcp__friday-board__board_layout'])
    expect(o.cwd).toBe(join(dir, 'scratch', board.id))
    expect(o.settingSources ?? []).toEqual([])
    expect(o.instructions).toBe(COORDINATOR_INSTRUCTIONS)
    expect(COORDINATOR_INSTRUCTIONS).toMatch(/WebSearch and WebFetch/)
    expect(COORDINATOR_INSTRUCTIONS).toMatch(/board_apply_patch/)
    expect(COORDINATOR_INSTRUCTIONS).toMatch(/fontFamily "normal"/)
  })

  it('opens a chat that an earlier build stored as "ask" in full access, since nothing in the page can answer a prompt', async () => {
    const { service, host, coord, board } = await step1('mcp')
    const { session } = coord.ensureSession(board.id)
    coord.setSession(session.id, { resume: { native: null, model: null, permissionMode: 'ask' } })
    await service.send({ boardId: board.id, text: 'Read it' })
    await settled(service, board.id)
    expect(host.opened[0].permissionMode).toBe('full-access')
    expect(coord.session(board.id)?.session.permissionMode).toBe('full-access')
  })

  it('has no tool allow-list: a board with no project can write a note, and delegate says it has no code folder', async () => {
    const { service, board } = await step1('greet')
    await service.send({ boardId: board.id, text: 'Why 3 retries?' })
    const snap = await settled(service, board.id)
    const sessionId = snap.session!.id
    expect((await service.runBoardTool(sessionId, 'board_read', {}, null)).isError).toBe(false)
    expect((await service.runBoardTool(sessionId, 'link', { elementIds: ['consumer'] }, null)).text).not.toContain('is not one of this chat')
    const delegate = await service.runBoardTool(sessionId, 'delegate', { task: 'x', title: 'x' }, null)
    expect(delegate).toMatchObject({ isError: true })
    expect(delegate.text).toContain('no project folder')
  })

  it('sends each selected element as a line: type, label and bounds', async () => {
    const { service, boards, host } = await step1('mcp')
    const board = boards.create({
      title: 'b',
      elements: [
        RECT,
        { id: 'db', type: 'ellipse', x: 240.4, y: -10, width: 120, height: 60 },
        { id: 'db-label', type: 'text', x: 260, y: 10, width: 80, height: 20, text: 'Jobs  DB', containerId: 'db' },
      ],
    })
    await service.send({ boardId: board.id, text: 'what are these?', selection: ['consumer', 'db', 'gone'] })
    await settled(service, board.id)
    expect(host.turns[0]).toBe([
      'what are these?',
      '',
      '(Selected on the board: consumer, db, gone)',
      '- consumer: rectangle "Consumer", x 0, y 0, 160 × 80',
      '- db: ellipse "Jobs DB", x 240, y -10, 120 × 60',
      '- gone: not on the board any more',
    ].join('\n'))
  })

  it("replays the 'step1' scenario: streamed text, one Task subagent with its own log, a box next to the selection", async () => {
    process.env.FRIDAY_AGENT_FAKE_DELAY_MS = '0'
    try {
      const { service, boards, events, board } = await step1('step1')
      const { runId } = await service.send({ boardId: board.id, text: 'what does this do?', selection: ['consumer'] })
      const snap = await settled(service, board.id)
      expect(snap.runs.find((r) => r.id === runId)?.status).toBe('completed')
      const subs = snap.runs.filter((r) => r.kind === 'subagent')
      expect(subs).toHaveLength(1)
      const sub = subs[0]
      expect(sub).toMatchObject({ parentRunId: runId, status: 'completed', title: 'Check what the consumer connects to' })
      expect(sub.endedAt).toBeGreaterThanOrEqual(sub.startedAt ?? Infinity)
      expect(snap.toolCalls.filter((t) => t.runId === sub.id).map((t) => [t.label, t.status])).toEqual([['board.read', 'completed'], ['board.read', 'completed']])
      expect(snap.messages.filter((m) => m.runId === sub.id).map((m) => m.text)).toEqual([
        'The consumer has no outgoing arrow yet.',
        'Nothing is connected to the consumer. A dead-letter queue would sit to its right.',
      ])
      expect(snap.toolCalls.filter((t) => t.runId === runId).map((t) => t.label)).toEqual(['board.read', 'Subagent', 'board.apply_patch'])
      expect(snap.toolCalls.every((t) => t.status === 'completed')).toBe(true)
      expect(events.filter((e) => e.type === 'delta').length).toBeGreaterThan(10)
      const els = JSON.parse(boards.open(board.id).elements) as { id: string; type: string; x: number; y: number; text?: string; containerId?: string }[]
      const box = els.find((e) => e.type === 'rectangle' && e.id !== 'consumer')
      expect(box).toMatchObject({ x: 200, y: 0 })
      expect(els.find((e) => e.containerId === box?.id)?.text).toBe('Dead-letter queue')
      expect(snap.messages.at(-1)?.text).toContain('Dead-letter queue')
    } finally {
      delete process.env.FRIDAY_AGENT_FAKE_DELAY_MS
    }
  })

  it('ends a Task subagent when its tool call finishes, or at the latest when the turn does', async () => {
    const { service, events, board } = await step1('approval')
    const { runId } = await service.send({ boardId: board.id, text: 'run the tests' })
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'approval'); i++) await new Promise((r) => setTimeout(r, 10))
    const sessionId = service.open(board.id).session!.id
    for (const callId of ['task_a', 'task_b']) {
      service.onHostEvent(sessionId, { type: 'tool.started', callId, name: 'Agent', input: { description: callId }, parentCallId: null })
      service.onHostEvent(sessionId, { type: 'subagent.started', callId, title: callId, parentCallId: null })
      service.onHostEvent(sessionId, { type: 'subagent.started', callId, title: callId, parentCallId: null })
    }
    service.onHostEvent(sessionId, { type: 'tool.finished', callId: 'task_a', output: 'done', status: 'completed' })
    const mid = service.open(board.id).runs.filter((r) => r.kind === 'subagent')
    expect(mid.map((r) => [r.title, r.status, r.parentRunId])).toEqual([['task_a', 'completed', runId], ['task_b', 'running', runId]])
    expect(mid[0].endedAt).toBeTruthy()
    const approval = events.find((e) => e.type === 'approval') as { approval: { id: string } }
    service.answer({ approvalId: approval.approval.id, decision: 'allow' })
    const snap = await settled(service, board.id)
    const subs = snap.runs.filter((r) => r.kind === 'subagent')
    expect(subs.map((r) => [r.title, r.status])).toEqual([['task_a', 'completed'], ['task_b', 'completed']])
    expect(subs.every((r) => r.endedAt)).toBe(true)
  })
})

describe('thread names (FRID-111)', () => {
  it('names a thread after its first reply, keeps the name while the topic holds, and renames it when it moves', async () => {
    const { service, events, board, host, coord } = await setup('greet', { namer: true })
    const ask = async (text: string, cardId?: string) => {
      const sent = await service.send({ boardId: board.id, text, cardId })
      await settled(service, board.id)
      await service.nameThread(sent.cardId)
      return sent.cardId
    }
    const card = await ask('Why three retries on the consumer?')
    expect(coord.card(card)?.name).toBe('Fake Why three retries')
    expect(events.at(-1)).toMatchObject({ type: 'card', card: { id: card, name: 'Fake Why three retries' } })
    await ask('would 5 be safer?', card)
    expect(coord.card(card)?.name).toBe('Fake Why three retries')
    expect((host as NamingHost).prompts[1]).toContain('named "Fake Why three retries"')
    expect((host as NamingHost).prompts[1]).toContain('New Q: would 5 be safer?')
    await ask('new topic: dead letter queues', card)
    expect(coord.card(card)?.name).toBe('Fake dead letter queues')
    expect(service.open(board.id).cards[0].name).toBe('Fake dead letter queues')
    // every reply is read once: naming again with no new reply makes no call
    await service.nameThread(card)
    expect((host as NamingHost).prompts).toHaveLength(3)
  })

  it('keeps the first question as the name when no namer is there', async () => {
    const { service, board, coord } = await setup('greet')
    const { cardId } = await service.send({ boardId: board.id, text: 'Why 3 retries?' })
    await settled(service, board.id)
    await service.nameThread(cardId)
    expect(coord.card(cardId)?.name).toBeNull()
  })
})

describe('answer cards', () => {
  it('a follow-up stacks in its card, in the same session, with the context it was sent with', async () => {
    const { service, events, board, host } = await setup('greet')
    const first = await service.send({ boardId: board.id, text: 'Why 3 retries?', selection: ['consumer'] })
    await settled(service, board.id)
    const next = await service.send({ boardId: board.id, text: 'would 5 be safer?', selection: ['consumer'], cardId: first.cardId })
    const snap = await settled(service, board.id)
    expect(next.cardId).toBe(first.cardId)
    expect(snap.cards).toHaveLength(1)
    expect(snap.runs.filter((r) => r.kind === 'turn').map((r) => r.cardId)).toEqual([first.cardId, first.cardId])
    expect(events.filter((e) => e.type === 'card')).toHaveLength(1)
    expect(host.opened).toHaveLength(1)
    expect(host.turns[1]).toContain('(Selected on the board: consumer)')
    await expect(service.send({ boardId: 'other', text: 'x', cardId: first.cardId })).rejects.toThrow()
  })

  it('a turn opens a card anchored to the selection; the card survives a relaunch, hidden (×) and shown again', async () => {
    const { service, boards, events, board, dir } = await setup('greet')
    const { runId, cardId } = await service.send({ boardId: board.id, text: 'Why 3 retries?', selection: ['consumer'] })
    const snap = await settled(service, board.id)
    expect(snap.cards.map((c) => [c.id, c.anchor, c.at, c.dismissed])).toEqual([[cardId, ['consumer'], null, false]])
    expect(snap.runs.find((r) => r.id === runId)?.cardId).toBe(cardId)
    expect(snap.messages.find((m) => m.role === 'user')?.runId).toBe(runId)
    expect(events.findIndex((e) => e.type === 'card')).toBeLessThan(events.findIndex((e) => e.type === 'message'))
    const whole = await service.send({ boardId: board.id, text: 'Summarize this board' })
    await settled(service, board.id)
    expect(service.open(board.id).cards.find((c) => c.id === whole.cardId)?.anchor).toEqual([])

    // a relaunch: a new library and service on the same file
    boards.close()
    const again = new BoardStore(join(dir, 'friday.db'))
    const later = new CoordinatorService({
      boards: () => again, coord: () => new CoordinatorStore(() => again.db), host: () => { throw new Error('no turn') },
      registry: () => ({ launch: async () => null }), cwd: (id) => resolveSessionCwd({ id }, dir), emit: (e) => events.push(e), emitScene: () => {},
      mcp: () => ({ name: BOARD_SERVER, url: 'http://127.0.0.1:1', headers: {} }),
    })
    expect(later.open(board.id).cards.map((c) => c.id)).toEqual([cardId, whole.cardId])
    expect(later.dismissCard(cardId)).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'card', card: { id: cardId, dismissed: true } })
    expect(later.open(board.id).cards.map((c) => [c.id, c.dismissed])).toEqual([[cardId, true], [whole.cardId, false]])
    expect(later.open(board.id).runs.find((r) => r.id === runId)?.cardId).toBe(cardId)
    expect(later.dismissCard('nope')).toBe(false)
    await expect(later.send({ boardId: board.id, text: 'more?', cardId })).rejects.toThrow('That answer card is closed.')
    // a click on its turn's row shows the hidden card again, with its turns, and it takes follow-ups again
    expect(later.showCard(cardId)).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'card', card: { id: cardId, dismissed: false } })
    expect(later.open(board.id).cards.map((c) => [c.id, c.dismissed])).toEqual([[cardId, false], [whole.cardId, false]])
    expect(later.showCard('nope')).toBe(false)
    again.close()
  })

  it('a card the person dragged keeps its spot in board units in friday.db, across a relaunch (FRID-55)', async () => {
    const { service, boards, events, board, dir } = await setup('greet')
    const { cardId } = await service.send({ boardId: board.id, text: 'Why 3 retries?', selection: ['consumer'] })
    await settled(service, board.id)
    const els = boards.db.prepare('SELECT count(*) AS n FROM elements').get() as { n: number }
    expect(service.moveCard({ cardId, at: [412.5, -96.25] })).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'card', card: { id: cardId, at: [412.5, -96.25] } })
    expect((boards.db.prepare('SELECT count(*) AS n FROM elements').get() as { n: number }).n).toBe(els.n)
    boards.close()
    const again = new BoardStore(join(dir, 'friday.db'))
    const later = new CoordinatorService({
      boards: () => again, coord: () => new CoordinatorStore(() => again.db), host: () => { throw new Error('no turn') },
      registry: () => ({ launch: async () => null }), cwd: (id) => resolveSessionCwd({ id }, dir), emit: (e) => events.push(e), emitScene: () => {},
      mcp: () => ({ name: BOARD_SERVER, url: 'http://127.0.0.1:1', headers: {} }),
    })
    expect(later.open(board.id).cards.map((c) => [c.id, c.at])).toEqual([[cardId, [412.5, -96.25]]])
    expect(later.moveCard({ cardId: 'nope', at: [0, 0] })).toBe(false)
    expect(later.dismissCard(cardId)).toBe(true)
    expect(later.moveCard({ cardId, at: [1, 2] })).toBe(false)
    again.close()
  })

  it('a new card keeps the content scale it was asked at; a follow-up does not change it', async () => {
    const { service, board } = await setup('greet')
    const { cardId } = await service.send({ boardId: board.id, text: 'Why 3 retries?', selection: ['consumer'], scale: 2.5 })
    await settled(service, board.id)
    expect(service.open(board.id).cards[0]).toMatchObject({ id: cardId, scale: 2.5, size: null })
    await service.send({ boardId: board.id, text: 'And 5?', cardId, scale: 0.75 })
    await settled(service, board.id)
    expect(service.open(board.id).cards.map((c) => c.scale)).toEqual([2.5])
  })

  it('a card the person resized keeps its size in board units in friday.db, across a relaunch and a drag', async () => {
    const { service, boards, events, board, dir } = await setup('greet')
    const { cardId } = await service.send({ boardId: board.id, text: 'Why 3 retries?', selection: ['consumer'] })
    await settled(service, board.id)
    expect(service.open(board.id).cards[0].size).toBeNull()
    expect(service.open(board.id).cards[0].scale).toBe(1)
    expect(service.resizeCard({ cardId, at: [40.5, -12], size: [420.25, 260], scale: 1.75 })).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'card', card: { id: cardId, at: [40.5, -12], size: [420.25, 260], scale: 1.75 } })
    boards.close()
    const again = new BoardStore(join(dir, 'friday.db'))
    const later = new CoordinatorService({
      boards: () => again, coord: () => new CoordinatorStore(() => again.db), host: () => { throw new Error('no turn') },
      registry: () => ({ launch: async () => null }), cwd: (id) => resolveSessionCwd({ id }, dir), emit: (e) => events.push(e), emitScene: () => {},
      mcp: () => ({ name: BOARD_SERVER, url: 'http://127.0.0.1:1', headers: {} }),
    })
    expect(later.open(board.id).cards.map((c) => [c.at, c.size, c.scale])).toEqual([[[40.5, -12], [420.25, 260], 1.75]])
    // a drag keeps its size
    expect(later.moveCard({ cardId, at: [5, 6] })).toBe(true)
    expect(later.open(board.id).cards[0].size).toEqual([420.25, 260])
    expect(later.resizeCard({ cardId: 'nope', at: [0, 0], size: [300, 200] })).toBe(false)
    expect(later.dismissCard(cardId)).toBe(true)
    expect(later.resizeCard({ cardId, at: [0, 0], size: [300, 200] })).toBe(false)
    // × hides it with its spot and size; its row in the agent card shows it again exactly there
    expect(later.open(board.id).cards.map((c) => [c.at, c.size, c.dismissed])).toEqual([[[5, 6], [420.25, 260], true]])
    expect(later.showCard(cardId)).toBe(true)
    expect(later.open(board.id).cards.map((c) => [c.at, c.size, c.scale, c.dismissed])).toEqual([[[5, 6], [420.25, 260], 1.75, false]])
    again.close()
  })
})


describe('deleting a thread', () => {
  const count = (db: { prepare(s: string): { get(...a: unknown[]): unknown } }, sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { n: number }).n

  it('removes the card, its turns and replies, their subagents, sessions, messages, tool calls and links, and keeps every other thread', async () => {
    const { service, boards, coord, events, board } = await setup('subagent')
    const a = await service.send({ boardId: board.id, text: 'check the config', selection: ['consumer'] })
    await settled(service, board.id)
    const reply = await service.send({ boardId: board.id, text: 'and the retries?', cardId: a.cardId })
    await settled(service, board.id)
    const b = await service.send({ boardId: board.id, text: 'another thread', selection: ['consumer'] })
    await settled(service, board.id)
    // a delegate-style subagent under the reply: its own session, a message, a tool call and the links they made
    const coordSession = coord.session(board.id)!.session.id
    const runSession = coord.addRunSession({ boardId: board.id, parentSessionId: coordSession, title: 'Sub', bindingId: null, cwd: '/tmp' })
    const sub = coord.addRun({ sessionId: runSession, boardId: board.id, kind: 'subagent', parentRunId: reply.runId, title: 'Sub' })
    coord.updateRun(sub.id, { status: 'completed', endedAt: Date.now() })
    coord.addMessage({ sessionId: runSession, role: 'assistant', text: 'done', runId: sub.id })
    const call = coord.addToolCall({ runId: sub.id, name: 'Read', input: {} })
    coord.addLink({ boardId: board.id, fromKind: 'tool_call', fromId: call.id, toKind: 'element', toId: 'consumer', role: 'created', anchor: null })
    coord.addLink({ boardId: board.id, fromKind: 'run', fromId: sub.id, toKind: 'element', toId: 'consumer', role: 'about', anchor: null })

    const db = boards.db
    const before = service.open(board.id)
    const gone = before.runs.filter((r) => r.cardId === a.cardId || r.parentRunId === a.runId || r.parentRunId === reply.runId).map((r) => r.id)
    const kept = before.runs.filter((r) => !gone.includes(r.id)).map((r) => r.id)
    expect(gone.length).toBeGreaterThanOrEqual(3)
    expect(kept).toContain(b.runId)
    const elements = count(db, 'SELECT count(*) AS n FROM elements WHERE board_id = ?', board.id)

    expect(service.deleteCard(a.cardId)).toBe(true)
    const e = events.at(-1)
    expect(e).toMatchObject({ type: 'card.deleted', boardId: board.id, cardId: a.cardId })
    expect(new Set((e as { runIds: string[] }).runIds)).toEqual(new Set([...gone, sub.id]))

    const ids = JSON.stringify([...gone, sub.id])
    expect(count(db, 'SELECT count(*) AS n FROM answer_cards WHERE id = ?', a.cardId)).toBe(0)
    expect(count(db, 'SELECT count(*) AS n FROM runs WHERE id IN (SELECT value FROM json_each(?)) OR card_id = ?', ids, a.cardId)).toBe(0)
    expect(count(db, 'SELECT count(*) AS n FROM messages WHERE run_id IN (SELECT value FROM json_each(?))', ids)).toBe(0)
    expect(count(db, 'SELECT count(*) AS n FROM tool_calls WHERE run_id IN (SELECT value FROM json_each(?))', ids)).toBe(0)
    expect(count(db, 'SELECT count(*) AS n FROM sessions WHERE id = ?', runSession)).toBe(0)
    expect(count(db, "SELECT count(*) AS n FROM links WHERE (from_kind = 'run' AND from_id IN (SELECT value FROM json_each(?))) OR (from_kind = 'tool_call' AND from_id = ?)", ids, call.id)).toBe(0)
    // the selection link of the deleted ask went with its message; the other thread's stays
    const after = service.open(board.id)
    expect(after.links.filter((l) => l.role === 'selection')).toHaveLength(1)
    // the board's coordinator session, the other thread and the board's shapes stay
    expect(after.session?.id).toBe(coordSession)
    expect(after.cards.map((c) => c.id)).toEqual([b.cardId])
    expect(after.runs.map((r) => r.id).sort()).toEqual(kept.sort())
    expect(after.messages.some((m) => m.runId === b.runId)).toBe(true)
    expect(count(db, 'SELECT count(*) AS n FROM elements WHERE board_id = ?', board.id)).toBe(elements)
    // a deleted card takes no replies, and a second delete finds nothing
    await expect(service.send({ boardId: board.id, text: 'more?', cardId: a.cardId })).rejects.toThrow('That answer card is closed.')
    expect(service.deleteCard(a.cardId)).toBe(false)
    expect(service.deleteCard('nope')).toBe(false)
  })

  it('refuses while one of its runs works, and changes nothing', async () => {
    const { service, coord, events, board } = await setup('greet')
    const { cardId, runId } = await service.send({ boardId: board.id, text: 'Why 3 retries?' })
    await settled(service, board.id)
    const sub = coord.addRun({ sessionId: coord.session(board.id)!.session.id, boardId: board.id, kind: 'subagent', parentRunId: runId, title: 'Sub' })
    coord.updateRun(sub.id, { status: 'running', startedAt: Date.now() })
    const n = events.length
    expect(service.deleteCard(cardId)).toBe(false)
    expect(events.length).toBe(n)
    expect(service.open(board.id).cards.map((c) => c.id)).toEqual([cardId])
    coord.updateRun(sub.id, { status: 'completed', endedAt: Date.now() })
    expect(service.deleteCard(cardId)).toBe(true)
    expect(service.open(board.id).runs).toEqual([])
  })
})


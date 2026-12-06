// Model roles: the defaults John chose, what a stored value can and cannot change, what the Claude adapter sends the SDK
// for a role, and that the coordinator runs on its role and records the model on its run.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeClaudeFactory, type ClaudeSdk } from '../src/main/agents/claude'
import { fakeFactory } from '../src/main/agents/fake'
import type { OpenOptions, ProviderEvent, ProviderSession } from '../src/main/agents/protocol'
import { BoardStore } from '../src/main/boards/store'
import { resolveSessionCwd } from '../src/main/coordinator/cwd'
import { CoordinatorService, ROLES_SETTING, type AgentHostLike } from '../src/main/coordinator/service'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { DEFAULT_ROLES, inferModelProvider, modelShort, normalizeRoles, roleKey, roleProvider } from '../src/shared/roles'
import { agentRows } from '../src/renderer/agent/card'
import { emptyChat } from '../src/renderer/agent/chat'
import type { ChatRun } from '../src/bridge/types'

describe('model roles', () => {
  it('defaults to John\'s picks: Opus low coordinator, Opus medium fast planner, Sonnet drawer, Haiku fixes', () => {
    expect(normalizeRoles(null)).toEqual({
      coordinator: { model: 'claude-opus-5-5', effort: 'low', fast: false },
      planner: { model: 'claude-opus-5-5', effort: 'medium', fast: true },
      drawer: { model: 'claude-sonnet-5-5', effort: null, fast: false },
      fixer: { model: 'claude-haiku-5-5', effort: null, fast: false },
    })
  })

  it('keeps a stored change, fills gaps with defaults, and drops what is not valid', () => {
    const r = normalizeRoles(JSON.stringify({ coordinator: { model: 'claude-sonnet-5-5', effort: 'high' }, planner: { effort: 'extreme' }, drawer: 'x' }))
    expect(r.coordinator).toEqual({ model: 'claude-sonnet-5-5', effort: 'high', fast: false })
    expect(r.planner).toEqual(DEFAULT_ROLES.planner)
    expect(r.drawer).toEqual(DEFAULT_ROLES.drawer)
    expect(normalizeRoles('{not json').coordinator).toEqual(DEFAULT_ROLES.coordinator)
  })

  it('turns fast mode off for a model that has none', () => {
    expect(normalizeRoles({ drawer: { model: 'claude-haiku-5-5', fast: true } }).drawer.fast).toBe(false)
    expect(normalizeRoles({ coordinator: { model: 'claude-opus-5-5', effort: 'low', fast: true } }).coordinator.fast).toBe(true)
  })

  it('names a model by its family for the agent card', () => {
    expect(modelShort('claude-opus-5-5')).toBe('Opus')
    expect(modelShort('claude-sonnet-5-5[1m]')).toBe('Sonnet')
    expect(modelShort('claude-haiku-4-5-20251001')).toBe('Haiku')
    expect(modelShort('gemini-4-neon')).toBe('Neon')
    expect(modelShort('gemini-3.5-pro')).toBe('Gemini')
    expect(modelShort(null)).toBeNull()
  })

  it('normalizes Antigravity models cleanly while keeping Claude defaults backwards compatible', () => {
    const r = normalizeRoles({
      coordinator: { model: 'gemini-4-neon', effort: 'high', fast: true },
      planner: { model: 'custom-agy-model', provider: 'antigravity', effort: 'medium', fast: true },
      drawer: { model: 'claude-sonnet-5-5', effort: null, fast: false },
    })
    expect(r.coordinator).toEqual({ model: 'gemini-4-neon', effort: 'high', fast: false, provider: 'antigravity' })
    expect(r.planner).toEqual({ model: 'custom-agy-model', effort: 'medium', fast: false, provider: 'antigravity' })
    expect(r.drawer).toEqual({ model: 'claude-sonnet-5-5', effort: null, fast: false })
    expect(r.fixer).toEqual(DEFAULT_ROLES.fixer)
    expect(inferModelProvider('gemini-4-neon')).toBe('antigravity')
    expect(inferModelProvider('claude-opus-5-5')).toBe('claude')
    expect(roleProvider(r.coordinator)).toBe('antigravity')
    expect(roleProvider(r.drawer)).toBe('claude')
    expect(roleKey(r.coordinator)).toBe('gemini-4-neon|high||antigravity')
    expect(roleKey(r.drawer)).toBe('claude-sonnet-5-5||')
  })
})

/** A query() that records its options and answers each turn with an init and a result. */
function fakeSdk(initModel: string) {
  const options: Record<string, unknown>[] = []
  const sdk: ClaudeSdk = {
    query({ prompt, options: o }) {
      options.push(o)
      const it = (prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]()
      async function* gen() {
        for (;;) {
          const n = await it.next()
          if (n.done) return
          yield { type: 'system', subtype: 'init', session_id: 'native-1', model: initModel }
          yield { type: 'result', subtype: 'success', uuid: 'r1', usage: {}, total_cost_usd: 0.01 }
        }
      }
      return Object.assign(gen(), { async interrupt() {} })
    },
  }
  return { sdk, options }
}

const openOptions = (over: Partial<OpenOptions>): OpenOptions => ({
  sessionId: 's1', provider: 'claude', executable: '/x/claude', env: {}, cwd: '/tmp/friday', resume: null, model: null,
  permissionMode: 'full-access', instructions: '', mcp: { name: 'friday-board', url: 'http://127.0.0.1:1/mcp', headers: {} }, ...over,
})

describe('the Claude adapter and a role', () => {
  it('sends the model, effort and fast mode the way t3code does, and reports the model the CLI ran', async () => {
    const { sdk, options } = fakeSdk('claude-opus-5-5')
    const events: ProviderEvent[] = []
    const s = await makeClaudeFactory(async () => sdk).open(openOptions({ model: 'claude-opus-5-5', effort: 'medium', fast: true }), { event: (e) => events.push(e), approve: async () => 'allow' })
    await s.turn({ text: 'plan it', handoff: null })
    expect(options[0].model).toBe('claude-opus-5-5')
    expect(options[0].effort).toBe('medium')
    expect(options[0].settings).toEqual({ fastMode: true })
    const done = events.find((e) => e.type === 'turn.finished') as Extract<ProviderEvent, { type: 'turn.finished' }>
    expect(done.model).toBe('claude-opus-5-5')
    await s.close()
  })

  it('records the CLI\'s own model when friday asked for none, instead of null', async () => {
    const { sdk, options } = fakeSdk('claude-sonnet-5-5')
    const events: ProviderEvent[] = []
    const s = await makeClaudeFactory(async () => sdk).open(openOptions({}), { event: (e) => events.push(e), approve: async () => 'allow' })
    await s.turn({ text: 'hi', handoff: null })
    expect(options[0].effort).toBeUndefined()
    expect(options[0].settings).toBeUndefined()
    expect((events.find((e) => e.type === 'turn.finished') as { model: string }).model).toBe('claude-sonnet-5-5')
    await s.close()
  })
})

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

class Host implements AgentHostLike {
  opened: OpenOptions[] = []
  closed = 0
  private session: ProviderSession | null = null
  constructor(private sink: (id: string) => { event(e: ProviderEvent): void; approve(): Promise<'allow'> }) {}
  async open(o: OpenOptions) { this.opened.push(o); this.session = await fakeFactory('plain').open(o, this.sink(o.sessionId)) }
  async turn(_: string, input: { text: string; handoff: string | null }) { await this.session!.turn(input) }
  async interrupt() {}
  async setModel() {}
  async setPermissionMode() {}
  async close() { this.closed++; await this.session?.close(); this.session = null }
  async models() { return [] }
}

async function coordinator() {
  const dir = mkdtempSync(join(tmpdir(), 'friday-roles-'))
  dirs.push(dir)
  const boards = new BoardStore(join(dir, 'friday.db'))
  const coord = new CoordinatorStore(() => boards.db)
  let service!: CoordinatorService
  const host = new Host((id) => ({ event: (e) => service.onHostEvent(id, e), approve: async () => 'allow' as const }))
  service = new CoordinatorService({
    boards: () => boards, coord: () => coord, host: () => host,
    registry: () => ({ launch: async () => ({ executable: '/fake/claude', env: {} }) }),
    cwd: (boardId) => resolveSessionCwd({ id: boardId }, dir), emit: () => {}, emitScene: () => {},
    mcp: () => ({ name: 'friday-board', url: 'http://127.0.0.1:1/mcp', headers: {} }),
  })
  const board = boards.create({ title: 'b', elements: [] })
  const settle = async () => {
    for (let i = 0; i < 200; i++) {
      const s = service.open(board.id)
      if (s.session?.status === 'idle' || s.session?.status === 'error') return s
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error('the turn did not finish')
  }
  return { boards, service, host, board, settle }
}

describe('the coordinator on its role', () => {
  it('opens Claude Code on the coordinator role and records role, model, effort on the run', async () => {
    const { service, host, board, settle } = await coordinator()
    const { runId } = await service.send({ boardId: board.id, text: 'what is this board?' })
    const snap = await settle()
    expect(host.opened[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'low', fast: false })
    const run = snap.runs.find((r) => r.id === runId)!
    expect(run).toMatchObject({ role: 'coordinator', effort: 'low', fast: false })
    expect(run.model).toBeTruthy()
  })

  it('reopens the native session, resumed, when the role changes between turns', async () => {
    const { service, host, board, boards, settle } = await coordinator()
    await service.send({ boardId: board.id, text: 'one' })
    await settle()
    service.setRoles({ coordinator: { model: 'claude-sonnet-5-5', effort: 'high', fast: false } })
    expect(JSON.parse(boards.getSetting(ROLES_SETTING)!).coordinator.model).toBe('claude-sonnet-5-5')
    await service.send({ boardId: board.id, text: 'two' })
    await settle()
    expect(host.opened).toHaveLength(2)
    expect(host.opened[1]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high' })
    expect(host.opened[1].resume).not.toBeNull()
    expect(roleKey(service.roles().coordinator)).toBe('claude-sonnet-5-5|high|')
  })

  it('routes the coordinator to Antigravity when configured with an Antigravity model and hands off across providers', async () => {
    const { service, host, board, settle } = await coordinator()
    await service.send({ boardId: board.id, text: 'first on claude' })
    await settle()
    expect(host.opened[0]).toMatchObject({ provider: 'claude', model: 'claude-opus-5-5', effort: 'low' })

    service.setRoles({ coordinator: { model: 'gemini-4-neon', effort: 'high', fast: false, provider: 'antigravity' } })
    const { runId } = await service.send({ boardId: board.id, text: 'second on antigravity' })
    const snap = await settle()
    expect(host.opened).toHaveLength(2)
    expect(host.opened[1]).toMatchObject({ provider: 'antigravity', model: 'gemini-4-neon', effort: 'high', resume: null })
    const run = snap.runs.find((r) => r.id === runId)!
    expect(run).toMatchObject({ role: 'coordinator', effort: 'high', fast: false })
  })
})

describe('the agent card steps', () => {
  const run = (over: Partial<ChatRun>): ChatRun => ({
    id: 'turn', sessionId: 's', parentRunId: null, ordinal: 1, kind: 'turn', title: 'draw a graph', status: 'completed', providerRef: null, baseRev: 0, endRev: null,
    createdAt: 1000, startedAt: 1000, endedAt: 9000, model: 'claude-opus-5-5', usage: null, error: null, worktreeId: null, baseSha: null, endSha: null, cardId: null, ...over,
  })
  it('names each drawing step by its role and model: "Planned · Opus", "Drew · Sonnet", "Fixing · Haiku"', () => {
    const rows = agentRows({ ...emptyChat('b'), snapshot: {
      boardId: 'b', cards: [], session: null, messages: [], toolCalls: [], links: [], approvals: [], usage: null,
      runs: [
        run({ role: 'coordinator' }),
        run({ id: 'p', kind: 'subagent', parentRunId: 'turn', ordinal: 2, title: '4-node graph', role: 'planner', startedAt: 2000 }),
        run({ id: 'd', kind: 'subagent', parentRunId: 'turn', ordinal: 3, title: '4-node graph', role: 'drawer', model: 'claude-sonnet-5-5', startedAt: 3000 }),
        run({ id: 'f', kind: 'subagent', parentRunId: 'turn', ordinal: 4, title: '4-node graph', role: 'fixer', model: 'claude-haiku-5-5', status: 'running', endedAt: null, startedAt: 4000 }),
      ],
    } }, 10_000)
    expect(rows.map((r) => r.title)).toEqual(['Fixing · Haiku', 'Drew · Sonnet', 'Planned · Opus', 'draw a graph'])
    expect(rows.find((r) => r.id === 'p')?.preview).toBe('4-node graph')
  })
})

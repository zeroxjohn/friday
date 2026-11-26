// draw: the coordinator hands diagram work to the planner, drawer and fixer steps, each on its model role. The harness
// is the replay fake (main/agents/fake.ts), picked per step by its instructions; friday's own service, store, board
// tools, MCP server and layout engine run unchanged.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fakeFactory } from '../src/main/agents/fake'
import type { OpenOptions, ProviderSession, SessionSink } from '../src/main/agents/protocol'
import { BoardStore } from '../src/main/boards/store'
import { resolveSessionCwd } from '../src/main/coordinator/cwd'
import { readScene } from '../src/main/coordinator/elements'
import { CoordinatorService, type AgentHostLike } from '../src/main/coordinator/service'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { startBoardMcp, type BoardMcp } from '../src/main/mcp/server'
import { BOARD_SERVER } from '../src/main/mcp/tools'
import { afterRound, fixRound } from '../src/main/diagram/rounds'

const dirs: string[] = []
const servers: BoardMcp[] = []
afterEach(async () => {
  for (const m of servers.splice(0)) await m.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** One fake session per friday session id, as the agent host keeps them. */
class Host implements AgentHostLike {
  opened: OpenOptions[] = []
  private sessions = new Map<string, ProviderSession>()
  constructor(private scenario: string, private sinkFor: (id: string) => SessionSink) {}
  async open(o: OpenOptions) { this.opened.push(o); this.sessions.set(o.sessionId, await fakeFactory(this.scenario).open(o, this.sinkFor(o.sessionId))) }
  async turn(id: string, input: { text: string; handoff: string | null }) { await this.sessions.get(id)!.turn(input) }
  async interrupt(id: string) { await this.sessions.get(id)?.interrupt() }
  async setModel() {}
  async setPermissionMode() {}
  async close(id: string) { await this.sessions.get(id)?.close(); this.sessions.delete(id) }
  async models() { return [] }
}

export async function drawSetup(scenario: string) {
  const dir = mkdtempSync(join(tmpdir(), 'friday-draw-'))
  dirs.push(dir)
  const boards = new BoardStore(join(dir, 'friday.db'))
  const coord = new CoordinatorStore(() => boards.db)
  let service!: CoordinatorService
  const host = new Host(scenario, (id) => ({ event: (e) => service.onHostEvent(id, e), approve: (r) => service.onHostApproval(id, r) }))
  const mcp = await startBoardMcp({ discoveryFile: null, dispatch: (c) => (c.sessionId ? service.runBoardTool(c.sessionId, c.name, c.args, c.callId) : Promise.resolve({ text: 'no session', isError: true })) })
  servers.push(mcp)
  service = new CoordinatorService({
    boards: () => boards, coord: () => coord, host: () => host,
    registry: () => ({ launch: async () => ({ executable: '/fake/claude', env: {} }) }),
    cwd: (boardId) => resolveSessionCwd({ id: boardId }, dir), emit: () => {}, emitScene: () => {},
    mcp: (sessionId) => ({ name: BOARD_SERVER, url: mcp.url, headers: mcp.headers(sessionId) }),
  })
  const board = boards.create({ title: 'b', elements: [{ id: 'mine', type: 'rectangle', x: 0, y: 0, width: 200, height: 100 }] })
  const settle = async () => {
    for (let i = 0; i < 400; i++) {
      const s = service.open(board.id)
      if (s.session?.status === 'idle' || s.session?.status === 'error') return s
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error('the turn did not finish')
  }
  return { boards, coord, service, host, board, settle }
}

describe('draw', () => {
  it('runs the planner on its role (Opus, medium, fast) with only board_read and plan_submit, and draws its plan', async () => {
    const { service, host, board, boards, settle } = await drawSetup('draw')
    const { runId } = await service.send({ boardId: board.id, text: 'draw a 4-node fully connected graph' })
    const snap = await settle()
    const planner = host.opened.find((o) => o.instructions.startsWith('You are the planner'))!
    expect(planner).toMatchObject({ model: 'claude-opus-5-5', effort: 'medium', fast: true, builtinTools: ['WebSearch', 'WebFetch'], onlyBoardMcp: true })
    expect(planner.disallowedTools).not.toContain('mcp__friday-board__plan_submit')
    expect(planner.disallowedTools).toContain('mcp__friday-board__board_apply_patch')
    expect(planner.disallowedTools).toContain('mcp__friday-board__draw')
    const coordinator = host.opened.find((o) => o.instructions.startsWith('You are the chat'))!
    expect(coordinator.disallowedTools).toEqual(expect.arrayContaining(['mcp__friday-board__plan_submit', 'mcp__friday-board__board_layout']))
    expect(coordinator.instructions).toContain('Real diagram work goes to draw')
    const step = snap.runs.find((r) => r.role === 'planner')!
    expect(step).toMatchObject({ kind: 'subagent', parentRunId: runId, status: 'completed', model: 'claude-opus-5-5', effort: 'medium', fast: true })
    const plan = snap.toolCalls.filter((t) => t.name.endsWith('plan_submit'))
    expect(plan.map((t) => t.status)).toEqual(['failed', 'completed'])
    const els = readScene(boards, board.id).rows.map((r) => r.el)
    expect(els.filter((e) => e.type === 'rectangle')).toHaveLength(5)
    expect(els.filter((e) => e.type === 'arrow' && e.endArrowhead === null)).toHaveLength(6)
    const draw = snap.toolCalls.find((t) => t.name.endsWith('__draw'))!
    expect(draw.status).toBe('completed')
  })

  it('runs the drawer on Sonnet with board_layout; a clean check needs no fixer, and draw answers with the check', async () => {
    const { service, host, settle, board } = await drawSetup('draw')
    await service.send({ boardId: board.id, text: 'draw a 4-node fully connected graph' })
    const snap = await settle()
    const drawer = host.opened.find((o) => o.instructions.startsWith('You are the drawer'))!
    expect(drawer).toMatchObject({ model: 'claude-sonnet-5-5', effort: null, fast: false, builtinTools: [] })
    expect(drawer.disallowedTools).not.toContain('mcp__friday-board__board_layout')
    expect(host.opened.some((o) => o.instructions.startsWith('You are the fixer'))).toBe(false)
    expect(snap.runs.filter((r) => r.kind === 'subagent').map((r) => r.role)).toEqual(['planner', 'drawer'])
    const draw = snap.toolCalls.find((t) => t.name.endsWith('__draw'))!
    const answer = JSON.parse(String(draw.output)) as { layoutCheck: { afterDraw: number; left: unknown[] }; steps: { role: string; model: string }[]; boxes: Record<string, string> }
    expect(answer.layoutCheck).toEqual({ afterDraw: 0, left: [] })
    expect(answer.steps.map((s) => s.role + ' · ' + s.model)).toEqual(['planner · claude-opus-5-5', 'drawer · claude-sonnet-5-5'])
    expect(Object.keys(answer.boxes)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('caps the fixer at 2 rounds in code: the third patch is refused, and what is left comes back', async () => {
    const { service, host, settle, board, boards } = await drawSetup('draw-fix')
    await service.send({ boardId: board.id, text: 'draw two boxes' })
    const snap = await settle()
    const fixer = host.opened.find((o) => o.instructions.startsWith('You are the fixer'))!
    expect(fixer).toMatchObject({ model: 'claude-haiku-5-5', builtinTools: [] })
    const fixRun = snap.runs.find((r) => r.role === 'fixer')!
    const patches = snap.toolCalls.filter((t) => t.runId === fixRun.id && t.name.endsWith('board_apply_patch'))
    expect(patches.map((t) => t.status)).toEqual(['completed', 'completed', 'failed'])
    expect(String(patches[1].output)).toContain('fix round 2 of 2, the last. Stop now')
    expect(String(patches[2].output)).toContain('Refused: the 2 fix rounds are used')
    // the refused patch changed nothing: B is still where round 2 left it
    const b = readScene(boards, board.id).rows.map((r) => r.el).find((e) => String(e.id).endsWith('_b'))!
    expect([b.x, b.y]).toEqual([14, 14])
    const draw = JSON.parse(String(snap.toolCalls.find((t) => t.name.endsWith('__draw'))!.output)) as { layoutCheck: { afterDraw: number; fixRounds: number; afterFix: number; left: { rule: string }[] } }
    expect(draw.layoutCheck.fixRounds).toBe(2)
    expect(draw.layoutCheck.afterDraw).toBeGreaterThan(0)
    expect(draw.layoutCheck.afterFix).toBeGreaterThan(0)
    expect(draw.layoutCheck.left.map((p) => p.rule)).toContain('overlap')
  })
})

describe('the fix-round cap', () => {
  it('allows rounds 1 and 2, refuses the third, and tells the model to stop after the last', () => {
    expect(fixRound(0, 2)).toEqual({ allowed: true, round: 1 })
    expect(fixRound(1, 2)).toEqual({ allowed: true, round: 2 })
    const third = fixRound(2, 2)
    expect(third.allowed).toBe(false)
    if (!third.allowed) expect(third.message).toMatch(/^Refused: the 2 fix rounds are used\. Do not patch again/)
    expect(afterRound(1, 2)).toContain('one more board_apply_patch')
    expect(afterRound(2, 2)).toContain('Stop now: do not patch again')
  })
})

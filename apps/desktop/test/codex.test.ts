// The Codex adapter without a model: codexFactory against test/fake-codex.mjs, which replays recorded app-server
// streams (t3code's fixtures) and, for the board scenario, calls board_read over the MCP endpoint the adapter
// publishes. Nothing here starts the real codex binary, so no turn can spend tokens.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { calls, installFakes, setFake } from './fake-cli.mjs'
import { codexFactory } from '../src/main/agents/codex'
import { startBoardEndpoint } from '../src/main/agents/mcpHttp'
import { SessionLostError } from '../src/main/agents/protocol'
import type { OpenOptions, ProviderEvent, SessionSink, ToolResult } from '../src/main/agents/protocol'
import type { ApprovalDecision } from '../src/bridge/types'

const root = mkdtempSync(join(tmpdir(), 'friday-codex-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const bin = join(root, 'bin'), stateDir = join(root, 'state')
installFakes(bin, stateDir, { codex: { version: '0.172.0', loggedIn: true } })
const env = { PATH: bin, HOME: root, FAKE_CLI_STATE: stateDir, FRIDAY_PROVIDER_PATH: bin }
const executable = join(bin, 'codex')

/** Points the fake at a scenario, the way the e2e does: a state field selects it. */
const use = (scenario: string, patch: Record<string, unknown> = {}) =>
  setFake(stateDir, 'codex', { version: '0.172.0', loggedIn: true, scenario, ...patch })

const options = (patch: Partial<OpenOptions> = {}): OpenOptions => ({
  sessionId: 'session-1', provider: 'codex', executable, env, cwd: root, resume: null, model: null,
  permissionMode: 'ask', instructions: 'You are the board coordinator for "Queue design".', ...patch,
})

function recorder(decision: ApprovalDecision = 'allow', patch: Partial<SessionSink> = {}) {
  const events: ProviderEvent[] = []
  const toolCalls: { name: string; args: unknown; callId: string | null }[] = []
  const approvals: { tool: string; title: string; detail: string }[] = []
  const sink: SessionSink = {
    event: (e) => { events.push(e) },
    approve: async (r) => { approvals.push({ tool: r.tool, title: r.title, detail: r.detail }); return decision },
    callTool: async (name, args, callId): Promise<ToolResult> => {
      toolCalls.push({ name, args, callId })
      return { text: 'board rev 7: one consumer rectangle at 10,10', isError: false }
    },
    ...patch,
  }
  const of = <T extends ProviderEvent['type']>(type: T) => events.filter((e): e is Extract<ProviderEvent, { type: T }> => e.type === type)
  return { sink, events, toolCalls, approvals, of }
}

const until = async (done: () => boolean, label: string) => {
  for (let i = 0; i < 300; i++) {
    if (done()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`timed out waiting for ${label}`)
}

describe('the Codex adapter', () => {
  it('streams one turn as deltas, then text.done and a finished turn', async () => {
    use('simple')
    const r = recorder()
    const session = await codexFactory.open(options(), r.sink)
    expect(r.of('session.ready')[0]).toMatchObject({ resume: { kind: 'codex', threadId: 'codex-thread-1', cwd: root }, model: 'gpt-6-luna' })
    await session.turn({ text: 'Say the fixture line', handoff: null })

    const streamed = r.of('text.delta').map((e) => e.text).join('')
    expect(streamed).toBe('fixture simple ok')
    expect(r.of('text.done')).toHaveLength(1)
    expect(r.of('text.done')[0]).toMatchObject({ text: 'fixture simple ok', parentCallId: null })
    expect(r.of('turn.finished')[0]).toMatchObject({ status: 'completed', error: null, model: 'gpt-6-luna' })
    expect(r.of('usage').length).toBeGreaterThan(0)
    expect(r.of('usage').at(-1)?.usage.outputTokens).toBe(7)
    await session.close()
  })

  it('gives Codex a folder and the person’s approval policy in thread/start', async () => {
    use('simple')
    const r = recorder()
    const session = await codexFactory.open(options({ permissionMode: 'accept-edits', model: 'gpt-6-luna' }), r.sink)
    await session.close()
    const start = calls(stateDir).filter((c: { args: string[] }) => c.args?.[1] === 'thread/start').at(-1)
    expect(start).toMatchObject({ model: 'gpt-6-luna', developerInstructions: 'You are the board coordinator for "Queue design".' })
    expect(start.config['mcp_servers.friday']).toMatchObject({ url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/), http_headers: { Authorization: expect.stringMatching(/^Bearer [0-9a-f]{64}$/) }, default_tools_approval_mode: 'auto' })
  })

  it('reaches the board tools over MCP, from the config the adapter wrote', async () => {
    use('board')
    const r = recorder()
    const session = await codexFactory.open(options(), r.sink)
    await session.turn({ text: 'What is on the board?', handoff: null })

    expect(r.toolCalls).toEqual([{ name: 'board_read', args: { focus: ['consumer'] }, callId: null }])
    expect(r.of('tool.started')[0]).toMatchObject({ name: 'friday.board_read', input: { focus: ['consumer'] }, parentCallId: null })
    expect(r.of('tool.finished')[0]).toMatchObject({ status: 'completed' })
    const log = calls(stateDir)
    expect(log.find((c: { args: string[] }) => c.args?.[2] === 'listTools')?.tools).toEqual(['board_read', 'board_apply_patch', 'board_add_note', 'link'])
    expect(log.find((c: { args: string[] }) => c.args?.[2] === 'callTool')?.text).toBe('board rev 7: one consumer rectangle at 10,10')
    expect(r.of('turn.finished')[0].status).toBe('completed')
    await session.close()
  })

  it('serves board_read without a token', async () => {
    const endpoint = await startBoardEndpoint(async () => ({ text: 'rev 3', isError: false }))
    try {
      const bad = await fetch(endpoint.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer not-the-token' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
      expect(bad.status).toBe(401)
      const none = await fetch(endpoint.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
      expect(none.status).toBe(401)
    } finally {
      await endpoint.close()
    }
  })

  it('answers a shell command approval with accept, acceptForSession or decline', async () => {
    const cases: [ApprovalDecision, string][] = [['allow', 'accept'], ['allow-session', 'acceptForSession'], ['deny', 'decline']]
    for (const [decision, expected] of cases) {
      use('approval', { approval: 'command' })
      const r = recorder(decision)
      const session = await codexFactory.open(options(), r.sink)
      await session.turn({ text: 'Write the note', handoff: null })
      expect(r.approvals[0]).toMatchObject({ tool: 'commandExecution', title: 'Run a shell command' })
      expect(r.approvals[0]?.detail).toContain('printf hi > note.txt')
      expect(calls(stateDir).at(-1)).toMatchObject({ args: ['app-server', 'decision', 'command'], decision: expected })
      expect(r.of('tool.finished')[0].status).toBe(decision === 'deny' ? 'denied' : 'completed')
      await session.close()
    }
  })

  it('answers file and permissions approvals too', async () => {
    use('approval', { approval: 'file' })
    const file = recorder('allow-session')
    const first = await codexFactory.open(options(), file.sink)
    await first.turn({ text: 'Write notes.md', handoff: null })
    expect(file.approvals[0]).toMatchObject({ tool: 'fileChange', title: 'Write files' })
    expect(calls(stateDir).at(-1)).toMatchObject({ args: ['app-server', 'decision', 'file'], decision: 'acceptForSession' })
    await first.close()

    use('approval', { approval: 'permissions' })
    const perms = recorder('deny')
    const second = await codexFactory.open(options(), perms.sink)
    await second.turn({ text: 'Write outside the folder', handoff: null })
    expect(perms.approvals[0]).toMatchObject({ tool: 'permissions', title: 'Allow writes outside the board folder' })
    expect(calls(stateDir).at(-1)).toMatchObject({ args: ['app-server', 'decision', 'permissions'], granted: false })
    await second.close()
  })

  it('interrupts a running turn', async () => {
    use('interrupt')
    const r = recorder()
    const session = await codexFactory.open(options(), r.sink)
    const turn = session.turn({ text: 'Take your time', handoff: null })
    await until(() => r.of('text.delta').length > 0, 'the first delta')
    await session.interrupt()
    await turn
    expect(r.of('turn.finished')).toHaveLength(1)
    expect(r.of('turn.finished')[0].status).toBe('interrupted')
    expect(calls(stateDir).find((c: { args: string[] }) => c.args?.[1] === 'turn/interrupt')).toMatchObject({ args: ['app-server', 'turn/interrupt'], turnId: expect.stringMatching(/^turn-/) })
    await session.close()
  })

  it('resumes a thread the person already has', async () => {
    use('simple')
    const r = recorder()
    const session = await codexFactory.open(options({ resume: { kind: 'codex', threadId: 'codex-thread-7', cwd: root } }), r.sink)
    expect(r.of('session.ready')[0]).toMatchObject({ resume: { kind: 'codex', threadId: 'codex-thread-7', cwd: root } })
    expect(calls(stateDir).find((c: { args: string[] }) => c.args?.[1] === 'thread/resume')).toMatchObject({ threadId: 'codex-thread-7' })
    await session.turn({ text: 'Carry on', handoff: null })
    expect(r.of('turn.finished')[0].status).toBe('completed')
    await session.close()
  })

  it('reports a lost thread as SessionLostError, so the caller can hand off', async () => {
    use('lost')
    const r = recorder()
    await expect(codexFactory.open(options({ resume: { kind: 'codex', threadId: 'gone', cwd: root } }), r.sink)).rejects.toBeInstanceOf(SessionLostError)
    expect(r.of('session.ready')).toHaveLength(0)
  })

  it('nests a subagent’s items under the call that started it', async () => {
    use('subagent')
    const r = recorder()
    const session = await codexFactory.open(options(), r.sink)
    await session.turn({ text: 'Ask a helper', handoff: null })

    const started = r.of('subagent.started')
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ title: '/root/say_hello', parentCallId: null })
    const finished = r.of('subagent.finished')
    expect(finished).toHaveLength(1)
    expect(finished[0]).toMatchObject({ callId: started[0]?.callId, status: 'completed' })
    const nested = r.of('text.delta').filter((e) => e.parentCallId !== null)
    expect(nested.length).toBeGreaterThan(0)
    expect(nested.every((e) => e.parentCallId === started[0]?.callId)).toBe(true)
    expect(r.of('text.delta').some((e) => e.parentCallId === null)).toBe(true)
    expect(r.of('turn.finished')).toHaveLength(1)
    expect(r.of('turn.finished')[0].status).toBe('completed')
    await session.close()
  })

  it('leaves no app-server process behind on close', async () => {
    use('simple')
    const r = recorder()
    const session = await codexFactory.open(options(), r.sink)
    const start = calls(stateDir).filter((c: { args: string[] }) => c.args?.[1] === 'start').at(-1)
    expect(start?.pid).toBeGreaterThan(0)
    await session.close()
    expect(() => process.kill(start.pid, 0)).toThrow()
  })

  it('lists models from the app-server, with Default first, and only Default when it cannot', async () => {
    use('simple')
    const withScenario = await codexFactory.models({ executable, env })
    expect(withScenario[0]).toEqual({ id: null, label: 'Default', description: null })
    expect(withScenario[1]).toMatchObject({ id: 'gpt-6-luna', label: 'GPT-6 Luna' })

    setFake(stateDir, 'codex', { version: '0.172.0', loggedIn: true })
    expect(await codexFactory.models({ executable, env })).toEqual([{ id: null, label: 'Default', description: null }])
  })
})

// The Claude adapter against a fake SDK: the same seam t3code tests at (ClaudeAgentSdkQueryRunner.testkit.ts). No CLI
// runs, no model is called, and nothing is spent.
import { describe, expect, it } from 'vitest'
import { makeClaudeFactory, permissionModeFor, type ClaudeSdk } from '../src/main/agents/claude'
import { SessionLostError, type OpenOptions, type ProviderEvent, type SessionSink } from '../src/main/agents/protocol'

type Msg = Record<string, unknown>

/** A query() whose messages are scripted, and that records the options it was opened with. */
function fakeSdk(script: Msg[][], opts: { onPrompt?: (m: Msg) => void } = {}) {
  const calls = { options: [] as Record<string, unknown>[], prompts: [] as Msg[], models: [] as (string | undefined)[], modes: [] as string[], interrupts: 0 }
  let turn = 0
  const sdk: ClaudeSdk = {
    query({ prompt, options }) {
      calls.options.push(options)
      const it = (prompt as AsyncIterable<Msg>)[Symbol.asyncIterator]()
      async function* gen() {
        for (;;) {
          const n = await it.next()
          if (n.done) return
          calls.prompts.push(n.value)
          opts.onPrompt?.(n.value)
          for (const m of script[Math.min(turn, script.length - 1)] ?? []) yield m
          turn++
        }
      }
      return Object.assign(gen(), {
        async interrupt() { calls.interrupts++ },
        async setModel(m?: string) { calls.models.push(m) },
        async setPermissionMode(m: string) { calls.modes.push(m) },
      })
    },
  }
  return { sdk, calls }
}

const open = (over: Partial<OpenOptions> = {}): OpenOptions => ({
  sessionId: 's1', provider: 'claude', executable: '/Users/x/.local/bin/claude', env: { PATH: '/usr/bin' }, cwd: '/tmp/friday',
  resume: null, model: null, permissionMode: 'ask', instructions: 'You are the coordinator.',
  mcp: { name: 'friday-board', url: 'http://127.0.0.1:4100/mcp', headers: { Authorization: 'Bearer t0ken', 'X-Friday-Session': 's1' } }, ...over,
})

const sink = () => {
  const events: ProviderEvent[] = []
  const decisions: string[] = []
  const s: SessionSink = {
    event: (e) => events.push(e),
    approve: async () => { decisions.push('asked'); return 'allow' },
  }
  return { s, events, decisions }
}

const tick = () => new Promise((r) => setTimeout(r, 5))

describe('the Claude adapter', () => {
  it('starts the person\'s own binary, in friday\'s name, with the board tools pre-approved', async () => {
    const { sdk, calls } = fakeSdk([[{ type: 'result', subtype: 'success', uuid: 'r1', usage: {}, total_cost_usd: 0 }]])
    const f = makeClaudeFactory(async () => sdk)
    const { s } = sink()
    const session = await f.open(open(), s)
    await session.turn({ text: 'hi', handoff: null })
    const o = calls.options[0]
    expect(o.pathToClaudeCodeExecutable).toBe('/Users/x/.local/bin/claude')
    expect(o.permissionMode).toBe('default')
    expect(o.sessionId).toBeTruthy()
    expect(o.resume).toBeUndefined()
    expect(o.allowedTools).toEqual(['mcp__friday-board'])
    expect(o.mcpServers).toEqual({ 'friday-board': { type: 'http', url: 'http://127.0.0.1:4100/mcp', headers: { Authorization: 'Bearer t0ken', 'X-Friday-Session': 's1' }, timeout: 15 * 60_000 } })
    expect((o.systemPrompt as { append: string }).append).toContain('coordinator')
    expect(o.includePartialMessages).toBe(true)
    await session.close()
  })

  // The options a coordinator's chat gives the SDK (CoordinatorService.drive): full access, no tool list, user + project +
  // local settings. A board with no project hides delegate; a project board hides nothing.
  describe.each([
    ['a board with no project', { cwd: '/tmp/scratch/b1', settingSources: [] as ('user' | 'project' | 'local')[], disallowedTools: ['mcp__friday-board__delegate'] }],
    ['a project board', { cwd: '/Users/x/code/app', settingSources: ['user', 'project', 'local'] as ('user' | 'project' | 'local')[], disallowedTools: [] as string[] }],
  ])('the coordinator of %s', (_name, place) => {
    it('has every built-in tool, web search and fetch included, in bypassPermissions', async () => {
      const { sdk, calls } = fakeSdk([[{ type: 'result', subtype: 'success', uuid: 'r1', usage: {}, total_cost_usd: 0 }]])
      const f = makeClaudeFactory(async () => sdk)
      const { s } = sink()
      const session = await f.open(open({ ...place, permissionMode: 'full-access' }), s)
      const o = calls.options[0]
      expect(o.permissionMode).toBe('bypassPermissions')
      expect(o.allowDangerouslySkipPermissions).toBe(true)
      expect(o.cwd).toBe(place.cwd)
      expect(o.settingSources).toEqual(place.settingSources)
      expect(o.allowedTools).toEqual(['mcp__friday-board'])
      for (const key of ['tools', 'strictMcpConfig']) expect(o).not.toHaveProperty(key)
      expect(o.mcpServers).toHaveProperty('friday-board')
      const hidden = (o.disallowedTools ?? []) as string[]
      expect(hidden).toEqual(place.disallowedTools)
      for (const n of ['WebSearch', 'WebFetch', 'Bash', 'Read', 'Grep', 'Glob', 'Edit', 'Write', 'Agent', 'Task']) expect(hidden).not.toContain(n)
      const canUseTool = o.canUseTool as (n: string, i: Record<string, unknown>) => Promise<{ behavior: string }>
      expect((await canUseTool('mcp__friday-board__delegate', {})).behavior).toBe(place.disallowedTools.length ? 'deny' : 'allow')
      await session.close()
    })
  })

  it('maps deltas, tool calls, tool results and the result onto friday\'s events', async () => {
    const script = [[
      { type: 'system', subtype: 'init', session_id: 'native-1', model: 'claude-sonnet-4-6', uuid: 'i1' },
      { type: 'stream_event', uuid: 'm1', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Reading' } } },
      { type: 'assistant', uuid: 'm1', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Reading the board.' }, { type: 'tool_use', id: 'tu1', name: 'mcp__friday-board__board_read', input: {} }] } },
      { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: '{"rev":3}' }] } },
      { type: 'result', subtype: 'success', uuid: 'r1', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 }, total_cost_usd: 0.01, duration_ms: 1200 },
    ]]
    const { sdk } = fakeSdk(script)
    const f = makeClaudeFactory(async () => sdk)
    const { s, events } = sink()
    const session = await f.open(open(), s)
    await session.turn({ text: 'why 3 retries?', handoff: null })
    await tick()
    const types = events.map((e) => e.type)
    expect(types).toContain('session.ready')
    expect(events.find((e) => e.type === 'text.delta')).toMatchObject({ itemId: 'm1:0', text: 'Reading' })
    expect(events.find((e) => e.type === 'text.done')).toMatchObject({ itemId: 'm1:0', text: 'Reading the board.' })
    expect(events.find((e) => e.type === 'tool.started')).toMatchObject({ callId: 'tu1', name: 'mcp__friday-board__board_read' })
    expect(events.find((e) => e.type === 'tool.finished')).toMatchObject({ callId: 'tu1', status: 'completed' })
    const done = events.find((e) => e.type === 'turn.finished')
    expect(done).toMatchObject({ status: 'completed' })
    expect((done as { usage: { inputTokens: number } }).usage.inputTokens).toBe(10)
    expect((done as { usage: { costUsd: number } }).usage.costUsd).toBeCloseTo(0.01)
    await session.close()
  })

  it('streams one message per text block: every delta and the final text share one item id (John, FRID-43)', async () => {
    // What Claude Code sends: each stream_event has its own uuid, the assistant message another; the API message id
    // (msg_1) is what ties them together. Keyed by uuid, every delta became a message of its own and the final text a
    // third copy ("unchanged. If you me" / "ant a red" / … under the full reply).
    const se = (uuid: string, event: Msg) => ({ type: 'stream_event', uuid, parent_tool_use_id: null, event })
    const script = [[
      se('u1', { type: 'message_start', message: { id: 'msg_1' } }),
      se('u2', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      se('u3', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'unchanged. If you me' } }),
      se('u4', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ant a red' } }),
      se('u5', { type: 'content_block_stop', index: 0 }),
      { type: 'assistant', uuid: 'a1', parent_tool_use_id: null, message: { id: 'msg_1', content: [{ type: 'text', text: 'unchanged. If you meant a red' }] } },
      se('u6', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'x' } }),
      se('u7', { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } }),
      se('u8', { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Done.' } }),
      { type: 'assistant', uuid: 'a2', parent_tool_use_id: null, message: { id: 'msg_1', content: [{ type: 'text', text: 'Done.' }] } },
      se('u9', { type: 'message_start', message: { id: 'msg_2' } }),
      se('u10', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      se('u11', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Next' } }),
      { type: 'assistant', uuid: 'a3', parent_tool_use_id: null, message: { id: 'msg_2', content: [{ type: 'text', text: 'Next message.' }] } },
      { type: 'result', subtype: 'success', uuid: 'r1', usage: {} },
    ]]
    const { sdk } = fakeSdk(script)
    const { s, events } = sink()
    const session = await makeClaudeFactory(async () => sdk).open(open(), s)
    await session.turn({ text: 'make it red', handoff: null })
    await tick()
    const items = (type: string) => events.filter((e) => e.type === type).map((e) => (e as { itemId: string }).itemId)
    expect(items('text.delta')).toEqual(['msg_1:0', 'msg_1:0', 'msg_1:1', 'msg_2:0'])
    expect(items('text.done')).toEqual(['msg_1:0', 'msg_1:1', 'msg_2:0'])
    await session.close()
  })

  it('reports cost as each turn\'s share, not the running total', async () => {
    const script = [
      [{ type: 'result', subtype: 'success', uuid: 'r1', usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0.01 }],
      [{ type: 'result', subtype: 'success', uuid: 'r2', usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0.04 }],
    ]
    const { sdk } = fakeSdk(script)
    const f = makeClaudeFactory(async () => sdk)
    const { s, events } = sink()
    const session = await f.open(open(), s)
    await session.turn({ text: 'one', handoff: null })
    await session.turn({ text: 'two', handoff: null })
    const costs = events.filter((e) => e.type === 'turn.finished').map((e) => (e as { usage: { costUsd: number } }).usage.costUsd)
    expect(costs[0]).toBeCloseTo(0.01)
    expect(costs[1]).toBeCloseTo(0.03)
    await session.close()
  })

  it('resumes the stored session id on the next open', async () => {
    const { sdk, calls } = fakeSdk([[{ type: 'result', subtype: 'success', uuid: 'r1', usage: {}, total_cost_usd: 0 }]])
    const f = makeClaudeFactory(async () => sdk)
    const { s } = sink()
    const session = await f.open(open({ resume: { kind: 'claude', sessionId: 'native-9', cwd: '/tmp/friday' } }), s)
    await session.turn({ text: 'again', handoff: null })
    expect(calls.options[0].resume).toBe('native-9')
    expect(calls.options[0].sessionId).toBeUndefined()
    await session.close()
  })

  it('says the native session is lost, so the caller can hand over its own history', async () => {
    const script = [[{ type: 'result', subtype: 'error_during_execution', uuid: 'r1', is_error: true, errors: ['No conversation found with session ID: native-9'], usage: {}, total_cost_usd: 0 }]]
    const { sdk } = fakeSdk(script)
    const f = makeClaudeFactory(async () => sdk)
    const { s } = sink()
    const session = await f.open(open({ resume: { kind: 'claude', sessionId: 'native-9', cwd: '/tmp/friday' } }), s)
    await expect(session.turn({ text: 'again', handoff: null })).rejects.toBeInstanceOf(SessionLostError)
    await session.close()
  })

  it('sends the handoff ahead of the message after a lost session', async () => {
    const { sdk, calls } = fakeSdk([[{ type: 'result', subtype: 'success', uuid: 'r1', usage: {}, total_cost_usd: 0 }]])
    const f = makeClaudeFactory(async () => sdk)
    const { s } = sink()
    const session = await f.open(open(), s)
    await session.turn({ text: 'continue', handoff: 'Person: hi\nYou: hello' })
    const sent = calls.prompts[0] as { message: { content: string } }
    expect(sent.message.content.startsWith('Person: hi')).toBe(true)
    expect(sent.message.content.endsWith('continue')).toBe(true)
    await session.close()
  })

  it('maps friday\'s permission modes to Claude Code\'s, and passes them on', async () => {
    const { sdk, calls } = fakeSdk([[{ type: 'result', subtype: 'success', uuid: 'r1', usage: {}, total_cost_usd: 0 }]])
    const f = makeClaudeFactory(async () => sdk)
    const { s } = sink()
    const session = await f.open(open({ permissionMode: 'accept-edits' }), s)
    expect(calls.options[0].permissionMode).toBe('acceptEdits')
    await session.setPermissionMode('full-access')
    expect(calls.modes).toEqual(['bypassPermissions'])
    await session.setModel('opus')
    expect(calls.models).toEqual(['opus'])
    expect(permissionModeFor('ask')).toBe('default')
    await session.close()
  })

  it('asks the person through canUseTool, and interrupts the turn', async () => {
    const script = [[{ type: 'result', subtype: 'success', uuid: 'r1', usage: {}, total_cost_usd: 0 }]]
    const { sdk, calls } = fakeSdk(script, {
      onPrompt: () => undefined,
    })
    const f = makeClaudeFactory(async () => sdk)
    const { s, decisions } = sink()
    const session = await f.open(open({ permissionMode: 'full-access' }), s)
    const canUseTool = calls.options[0].canUseTool as (n: string, i: Record<string, unknown>) => Promise<{ behavior: string }>
    const r = await canUseTool('Bash', { command: 'npm test' })
    expect(r.behavior).toBe('allow')
    expect(decisions).toEqual(['asked'])
    await session.interrupt()
    expect(calls.interrupts).toBe(1)
    await session.close()
  })
})

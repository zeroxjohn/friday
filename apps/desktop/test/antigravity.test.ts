// Unit tests for the Antigravity ACP adapter (antigravity.ts + antigravityProtocol.ts) against a fake ACP child
// process speaking line-delimited JSON-RPC 2.0 over stdio. Never spawns the real `agy` binary or spends tokens.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { makeAntigravityFactory } from '../src/main/agents/antigravity'
import {
  ANTIGRAVITY_FALLBACK_MODELS,
  antigravityAppendsSystemPrompt,
  antigravityMcpServers,
  antigravityPermissionOutcome,
  extractToolName,
  isAntigravityBoardMcpRequest,
  isAntigravitySubagentCall,
  mapEffortToThoughtLevel,
} from '../src/main/agents/antigravityProtocol'
import { SessionLostError, type OpenOptions, type ProviderEvent, type SessionSink } from '../src/main/agents/protocol'
import type { ApprovalDecision } from '../src/bridge/types'

const root = mkdtempSync(join(tmpdir(), 'friday-antigravity-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const logFile = join(root, 'rpc.log')
const fakeBin = join(root, 'fake-agy')

// A minimal fake `agy acp` server controlled via FAKE_AGY_SCENARIO env var.
const fakeScript = `#!${process.execPath}
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const logPath = process.env.FAKE_AGY_LOG
const scenario = process.env.FAKE_AGY_SCENARIO || 'simple'
const log = (entry) => appendFileSync(logPath, JSON.stringify(entry) + '\\n')
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n')

const rl = createInterface({ input: process.stdin })
let currentModel = 'gemini-3.5-pro'
let currentThought = 'medium'
let pendingPromptId = null
let cancelTimer = null

const configOptions = () => [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    currentValue: currentModel,
    options: [
      { value: 'gemini-4-neon', name: 'Gemini 4 Neon', description: 'Flagship' },
      { value: 'gemini-3.5-pro', name: 'Gemini 3.5 Pro', description: 'Balanced' },
    ],
  },
  {
    id: 'thought_level',
    category: 'thought_level',
    type: 'select',
    currentValue: currentThought,
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  },
]

rl.on('line', (raw) => {
  if (!raw.trim()) return
  const m = JSON.parse(raw)
  log({ method: m.method ?? null, id: m.id ?? null, params: m.params ?? null, result: m.result ?? null })

  if (m.method === 'initialize') {
    if (scenario === 'models-fail') {
      send({ id: m.id, error: { code: -32603, message: 'broken runtime' } })
      return
    }
    const appendCap = scenario !== 'no-system-prompt-append'
    send({
      id: m.id,
      result: {
        protocolVersion: 2,
        agentInfo: { name: 'antigravity-acp', version: '1.5.8' },
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true },
          ...(appendCap ? { _meta: { antigravity: { systemPrompt: { append: true } } } } : {}),
        },
      },
    })
    return
  }

  if (m.method === 'authenticate') {
    if (scenario === 'unauthenticated') {
      send({ id: m.id, error: { code: -32000, message: 'Authentication required' } })
      return
    }
    send({ id: m.id, result: {} })
    return
  }

  if (m.method === 'session/new') {
    send({
      id: m.id,
      result: {
        sessionId: 'agy-sess-1',
        configOptions: configOptions(),
      },
    })
    return
  }

  if (m.method === 'session/load') {
    if (scenario === 'lost') {
      send({ id: m.id, error: { code: -32602, message: 'Session not found' } })
      return
    }
    send({
      id: m.id,
      result: {
        sessionId: m.params.sessionId,
        configOptions: configOptions(),
      },
    })
    return
  }

  if (m.method === 'session/set_config_option') {
    if (m.params.configId === 'model') currentModel = m.params.value
    if (m.params.configId === 'thought_level') currentThought = m.params.value
    send({ id: m.id, result: { configOptions: configOptions() } })
    return
  }

  if (m.method === 'session/cancel') {
    if (cancelTimer) clearTimeout(cancelTimer)
    if (pendingPromptId !== null) {
      const id = pendingPromptId
      pendingPromptId = null
      send({ id, result: { stopReason: 'cancelled' } })
    }
    return
  }

  if (m.method === 'session/prompt') {
    const sid = m.params.sessionId
    if (scenario === 'interrupt') {
      pendingPromptId = m.id
      send({
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'working...' } } },
      })
      cancelTimer = setTimeout(() => {
        if (pendingPromptId !== null) {
          send({ id: pendingPromptId, result: { stopReason: 'end_turn' } })
          pendingPromptId = null
        }
      }, 5000)
      return
    }

    if (scenario === 'approval') {
      pendingPromptId = m.id
      send({
        id: 900,
        method: 'session/request_permission',
        params: {
          sessionId: sid,
          toolCall: { toolCallId: 'tc-perm', title: 'Run run_command?', rawInput: { CommandLine: 'ls -la' } },
          options: [
            { optionId: 'opt-once', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'opt-always', kind: 'allow_always', name: 'Allow always' },
            { optionId: 'opt-deny', kind: 'reject_once', name: 'Deny' },
          ],
        },
      })
      return
    }

    if (scenario === 'tools-and-subagent') {
      send({
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Checking board. ' } } },
      })
      send({
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-board',
            title: 'Run mcp_friday-board_board_read',
            kind: 'other',
            status: 'in_progress',
            rawInput: { focus: ['box-1'], toolSummary: 'Read board' },
          },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-board',
            status: 'completed',
            rawOutput: '{"rev":4}',
          },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-sub',
            title: 'Running invoke_subagent',
            kind: 'other',
            status: 'in_progress',
            rawInput: { Role: 'Code Researcher', Prompt: 'Inspect architecture' },
          },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-sub', status: 'completed', rawOutput: 'Found 3 modules' },
        },
      })
      send({
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'usage_update', used: 1200, size: 1000000, cost: { amount: 0.012, currency: 'USD' } } },
      })
      send({
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: 'All done.' } } },
      })
      send({ id: m.id, result: { stopReason: 'end_turn', turnId: 'turn-42' } })
      return
    }

    // default 'simple' / 'no-system-prompt-append'
    send({
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hello ' } } },
    })
    send({
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'from Antigravity' } } },
    })
    send({ id: m.id, result: { stopReason: 'end_turn' } })
    return
  }

  // Response to our server->client permission request
  if (m.id === 900 && pendingPromptId !== null) {
    const id = pendingPromptId
    pendingPromptId = null
    send({ id, result: { stopReason: 'end_turn' } })
  }
})
`
writeFileSync(fakeBin, fakeScript)
chmodSync(fakeBin, 0o755)

const factory = makeAntigravityFactory({ startupTimeoutMs: 5000 })

function readLog() {
  try {
    return readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { method: string | null; id: number | null; params: Record<string, unknown> | null; result: Record<string, unknown> | null })
  } catch {
    return []
  }
}

function opts(scenario: string, over: Partial<OpenOptions> = {}): OpenOptions {
  return {
    sessionId: 'sess-test',
    provider: 'antigravity',
    executable: fakeBin,
    env: { PATH: process.env.PATH ?? '', FAKE_AGY_SCENARIO: scenario, FAKE_AGY_LOG: logFile },
    cwd: root,
    resume: null,
    model: 'gemini-4-neon',
    effort: 'high',
    permissionMode: 'full-access',
    instructions: 'You are the friday board coordinator.',
    mcp: { name: 'friday-board', url: 'http://127.0.0.1:41234/mcp', headers: { Authorization: 'Bearer tok', 'X-Friday-Session': 'sess-test' } },
    ...over,
  }
}

function recorder(decision: ApprovalDecision = 'allow') {
  const events: ProviderEvent[] = []
  const approvals: { tool: string; title: string }[] = []
  const sink: SessionSink = {
    event: (e) => events.push(e),
    approve: async (r) => {
      approvals.push({ tool: r.tool, title: r.title })
      return decision
    },
  }
  const of = <T extends ProviderEvent['type']>(type: T) => events.filter((e): e is Extract<ProviderEvent, { type: T }> => e.type === type)
  return { sink, events, approvals, of }
}

describe('antigravityProtocol helpers', () => {
  it('maps effort to thought_level against advertised options and fallbacks', () => {
    const threeLevels = { id: 'thought_level', category: 'thought_level', currentValue: 'medium', options: [{ value: 'low', name: 'Low', description: null }, { value: 'medium', name: 'Medium', description: null }, { value: 'high', name: 'High', description: null }] }
    expect(mapEffortToThoughtLevel('low', threeLevels)).toBe('low')
    expect(mapEffortToThoughtLevel('medium', threeLevels)).toBe('medium')
    expect(mapEffortToThoughtLevel('high', threeLevels)).toBe('high')
    // xhigh and max fall back to high when only low/medium/high exist
    expect(mapEffortToThoughtLevel('xhigh', threeLevels)).toBe('high')
    expect(mapEffortToThoughtLevel('max', threeLevels)).toBe('high')
    expect(mapEffortToThoughtLevel(null, threeLevels)).toBeNull()

    const fourLevels = { ...threeLevels, options: [...threeLevels.options, { value: 'xhigh', name: 'Extra High', description: null }] }
    expect(mapEffortToThoughtLevel('xhigh', fourLevels)).toBe('xhigh')
    expect(mapEffortToThoughtLevel('max', fourLevels)).toBe('xhigh')
  })

  it('formats friday-board MCP server for ACP HTTP transport and recognizes board permission requests', () => {
    const servers = antigravityMcpServers({ name: 'friday-board', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer x' } })
    expect(servers).toEqual([{ type: 'http', name: 'friday-board', url: 'http://127.0.0.1:9/mcp', headers: [{ name: 'Authorization', value: 'Bearer x' }] }])
    expect(isAntigravityBoardMcpRequest({ toolCall: { title: 'Run mcp_friday-board_board_read?' } }, 'friday-board')).toBe(true)
    expect(isAntigravityBoardMcpRequest({ toolCall: { title: 'MCP Tool board_read?', rawInput: { ServerName: 'friday-board', ToolName: 'board_read' } } }, 'friday-board')).toBe(true)
    expect(isAntigravityBoardMcpRequest({ toolCall: { title: 'Run run_command?', rawInput: { CommandLine: 'rm -rf /' } } }, 'friday-board')).toBe(false)
    expect(extractToolName({ title: 'Run mcp_friday-board_board_read' }, 'friday-board')).toBe('friday-board.board_read')
    expect(isAntigravitySubagentCall('Running invoke_subagent', 'other', {})).toBe(true)
    expect(isAntigravitySubagentCall('Running invoke_subagent', 'other', { is_mcp_tool_call: true })).toBe(false)
    expect(antigravityAppendsSystemPrompt({ agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } })).toBe(true)
    expect(antigravityAppendsSystemPrompt({ agentCapabilities: {} })).toBe(false)
  })

  it('maps approval decisions to ACP permission optionIds', () => {
    const req = {
      options: [
        { optionId: 'o1', kind: 'allow_once' },
        { optionId: 'o2', kind: 'allow_always' },
        { optionId: 'o3', kind: 'reject_once' },
      ],
    }
    expect(antigravityPermissionOutcome(req, 'allow')).toEqual({ outcome: { outcome: 'selected', optionId: 'o1' } })
    expect(antigravityPermissionOutcome(req, 'allow-session')).toEqual({ outcome: { outcome: 'selected', optionId: 'o2' } })
    expect(antigravityPermissionOutcome(req, 'deny')).toEqual({ outcome: { outcome: 'selected', optionId: 'o3' } })
  })
})

describe('antigravityFactory ACP adapter', () => {
  it('runs initialize -> authenticate -> session/new (with mcpServers & systemPrompt append) -> set_config_option -> session/prompt', async () => {
    const before = readLog().length
    const r = recorder()
    const session = await factory.open(opts('simple'), r.sink)
    expect(r.of('session.ready')[0]).toEqual({
      type: 'session.ready',
      resume: { kind: 'antigravity', sessionId: 'agy-sess-1', cwd: root },
      model: 'gemini-4-neon',
    })

    await session.turn({ text: 'Hi there', handoff: null })
    expect(r.of('text.delta').map((e) => e.text).join('')).toBe('Hello from Antigravity')
    expect(r.of('text.done')).toHaveLength(1)
    expect(r.of('text.done')[0]).toMatchObject({ text: 'Hello from Antigravity', parentCallId: null })
    expect(r.of('turn.finished')[0]).toMatchObject({ status: 'completed', model: 'gemini-4-neon', error: null })
    await session.close()

    const frames = readLog().slice(before)
    const sessionNew = frames.find((f) => f.method === 'session/new')!
    expect(sessionNew.params?.mcpServers).toEqual([
      {
        type: 'http',
        name: 'friday-board',
        url: 'http://127.0.0.1:41234/mcp',
        headers: [
          { name: 'Authorization', value: 'Bearer tok' },
          { name: 'X-Friday-Session', value: 'sess-test' },
        ],
      },
    ])
    expect(sessionNew.params?._meta).toEqual({ antigravity: { systemPrompt: { append: 'You are the friday board coordinator.' } } })
    const configSets = frames.filter((f) => f.method === 'session/set_config_option')
    expect(configSets.map((c) => [c.params?.configId, c.params?.value])).toEqual([
      ['model', 'gemini-4-neon'],
      ['thought_level', 'high'],
    ])
    const prompt = frames.find((f) => f.method === 'session/prompt')!
    expect((prompt.params?.prompt as { text: string }[] | undefined)?.[0]?.text).toBe('Hi there')
  })

  it('prepends instructions to the first turn when runtime does not advertise systemPrompt.append', async () => {
    const before = readLog().length
    const r = recorder()
    const session = await factory.open(opts('no-system-prompt-append'), r.sink)
    await session.turn({ text: 'First question', handoff: null })
    await session.turn({ text: 'Second question', handoff: null })
    await session.close()

    const frames = readLog().slice(before)
    expect(frames.find((f) => f.method === 'session/new')?.params?._meta).toBeUndefined()
    const prompts = frames.filter((f) => f.method === 'session/prompt')
    expect((prompts[0].params?.prompt as { text: string }[] | undefined)?.[0]?.text).toBe('You are the friday board coordinator.\n\nFirst question')
    expect((prompts[1].params?.prompt as { text: string }[] | undefined)?.[0]?.text).toBe('Second question')
  })

  it('translates tool calls, subagent activity, and usage updates into ProviderEvents', async () => {
    const r = recorder()
    const session = await factory.open(opts('tools-and-subagent'), r.sink)
    await session.turn({ text: 'Inspect board', handoff: null })
    await session.close()

    expect(r.of('text.done').map((e) => e.text)).toEqual(['Checking board. ', 'All done.'])
    expect(r.of('tool.started')[0]).toMatchObject({ callId: 'tc-board', name: 'friday-board.board_read', input: { focus: ['box-1'] } })
    expect(r.of('tool.finished')[0]).toMatchObject({ callId: 'tc-board', status: 'completed', output: '{"rev":4}' })
    expect(r.of('subagent.started')[0]).toMatchObject({ callId: 'tc-sub', title: 'Code Researcher', parentCallId: null })
    expect(r.of('subagent.finished')[0]).toMatchObject({ callId: 'tc-sub', status: 'completed' })
    expect(r.of('usage')[0]?.usage).toMatchObject({ inputTokens: 1200, costUsd: 0.012 })
    expect(r.of('turn.finished')[0]).toMatchObject({ status: 'completed', providerRef: 'turn-42' })
  })

  it('handles permission requests: asks in ask mode and auto-allows in full-access', async () => {
    const before = readLog().length
    const rAsk = recorder('allow-session')
    const sAsk = await factory.open(opts('approval', { permissionMode: 'ask' }), rAsk.sink)
    await sAsk.turn({ text: 'run ls', handoff: null })
    await sAsk.close()
    expect(rAsk.approvals).toHaveLength(1)
    expect(rAsk.approvals[0]?.tool).toBe('run_command')
    const askReply = readLog().slice(before).find((f) => f.id === 900 && f.result)
    expect(askReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'opt-always' } })

    const beforeFull = readLog().length
    const rFull = recorder('deny')
    const sFull = await factory.open(opts('approval', { permissionMode: 'full-access' }), rFull.sink)
    await sFull.turn({ text: 'run ls', handoff: null })
    await sFull.close()
    expect(rFull.approvals).toHaveLength(0)
    const fullReply = readLog().slice(beforeFull).find((f) => f.id === 900 && f.result)
    expect(fullReply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'opt-once' } })
  })

  it('cancels a running turn via session/cancel', async () => {
    const r = recorder()
    const session = await factory.open(opts('interrupt'), r.sink)
    const turn = session.turn({ text: 'Take forever', handoff: null })
    await expect.poll(() => r.of('text.delta').length).toBeGreaterThan(0)
    await session.interrupt()
    await turn
    expect(r.of('turn.finished')[0]?.status).toBe('interrupted')
    await session.close()
  })

  it('resumes via session/load and throws SessionLostError when the session is gone', async () => {
    const r = recorder()
    const resumed = await factory.open(opts('simple', { resume: { kind: 'antigravity', sessionId: 'agy-old-9', cwd: root } }), r.sink)
    expect(r.of('session.ready')[0]).toMatchObject({ resume: { kind: 'antigravity', sessionId: 'agy-old-9', cwd: root } })
    await resumed.close()

    const rLost = recorder()
    await expect(
      factory.open(opts('lost', { resume: { kind: 'antigravity', sessionId: 'agy-gone', cwd: root } }), rLost.sink),
    ).rejects.toBeInstanceOf(SessionLostError)
    expect(rLost.of('session.ready')).toHaveLength(0)
  })

  it('lists models dynamically from session/new configOptions and falls back when probe fails', async () => {
    const live = await factory.models({
      executable: fakeBin,
      env: { PATH: process.env.PATH ?? '', FAKE_AGY_SCENARIO: 'simple', FAKE_AGY_LOG: logFile },
    })
    expect(live).toEqual([
      { id: null, label: 'Default', description: null },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', description: 'Flagship' },
      { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro', description: 'Balanced' },
    ])

    const fallback = await factory.models({
      executable: fakeBin,
      env: { PATH: process.env.PATH ?? '', FAKE_AGY_SCENARIO: 'models-fail', FAKE_AGY_LOG: logFile },
    })
    expect(fallback).toEqual(ANTIGRAVITY_FALLBACK_MODELS)
  })
})

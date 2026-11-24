// Fake `codex app-server` for the coordinator tests. It speaks the JSON-RPC the real app-server 0.172 does —
// initialize/initialized, thread/start, thread/resume, turn/start, turn/interrupt, model/list, and Codex's three
// approval requests — and streams a recorded turn from test/fixtures/codex/ where one exists. Nothing here runs a
// model: fake-cli.mjs hands the app-server branch over only when its state names a `scenario`.
//
// Scenarios (state.scenario, in $FAKE_CLI_STATE/codex.json):
//   simple     one text-only turn                      (fixtures/codex/simple.ndjson)
//   command    a shell command inside a turn            (fixtures/codex/command.ndjson)
//   subagent   a collab subagent with nested text       (fixtures/codex/subagent.ndjson)
//   board      a real MCP client calling board_read through the friday-board server friday put in the thread config
//   approval   Codex asks for approval; which one from state.approval: command | file | permissions
//   interrupt  a turn that waits for turn/interrupt, then ends interrupted
//   lost       thread/resume fails, the way Codex answers a thread it no longer has
//
// The recorded frames come from t3code (apps/server/src/orchestration-v2/testkit/fixtures, MIT, commit ccf6ef55) and
// keep their shape; the fake only rewrites thread and turn ids to the ones it handed out.
import { appendFileSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'codex')
const SCENARIOS = ['simple', 'command', 'subagent', 'board', 'approval', 'interrupt', 'lost']
const breakdown = (n) => ({ totalTokens: n, inputTokens: n - 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0 })

/** Runs the fake app-server for one child process. Never returns: it owns stdin until the client closes it. */
export function runAppServer({ dir, state }) {
  const log = (entry) => appendFileSync(join(dir, 'calls.log'), JSON.stringify({ name: 'codex', ...entry }) + '\n')
  const fail = (message) => {
    log({ args: ['app-server', state.scenario ?? '', message], forbidden: true })
    process.stderr.write('fake codex: ' + message + '\n')
    process.exitCode = 3
  }
  if (!SCENARIOS.includes(state.scenario)) return fail(`no scenario named ${state.scenario}`)
  log({ args: ['app-server', 'start'], scenario: state.scenario, pid: process.pid })

  const out = (frame) => { if (!process.stdout.destroyed) process.stdout.write(JSON.stringify(frame) + '\n') }
  const answers = new Map()
  let askId = 100
  let threadId = null
  let threadConfig = {}
  let model = null
  let turnId = null
  let interruptTurn = null
  let interruptNow = null
  let exited = false

  /** Sends a request to the client and waits for its answer, the way a real approval request works. */
  const ask = (method, params) => new Promise((resolve) => {
    const id = askId++
    answers.set(id, resolve)
    out({ id, method, params })
  })

  const turnObject = (id, status) => ({ id, rootTurnId: id, items: [], itemsView: 'notLoaded', status, error: null, startedAt: null, completedAt: null, durationMs: null })
  const threadStarted = (cwd) => { out({ method: 'thread/started', params: { thread: { id: threadId, sessionId: threadId, parentThreadId: null, cwd, model, turns: [], ephemeral: false, preview: '' } } }) }

  /** The recorded frames, with the fixture's ids swapped for the ones this run handed out. */
  const recorded = (name) => {
    const frames = readFileSync(join(FIXTURES, name), 'utf8').split('\n')
      .filter((line) => line.trim() && !line.startsWith('#'))
      .map((line) => JSON.parse(line))
    const rootThread = frames[0]?.params?.threadId
    const rootTurn = frames[0]?.params?.turn?.id ?? frames[0]?.params?.turnId
    const threads = new Map()
    const turns = new Map()
    for (const f of frames) {
      const p = f.params ?? {}
      if (typeof p.threadId === 'string' && p.threadId !== rootThread && !threads.has(p.threadId)) threads.set(p.threadId, `agent-thread-${threads.size + 1}`)
      const t = p.turn?.id ?? p.turnId
      if (typeof t === 'string' && t !== rootTurn && !turns.has(t)) turns.set(t, `${turnId}-${turns.size + 1}`)
    }
    const swap = (value) => (value === rootThread ? threadId : value === rootTurn ? turnId : threads.get(value) ?? turns.get(value) ?? value)
    const walk = (value) => Array.isArray(value) ? value.map(walk) : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)])) : typeof value === 'string' ? swap(value) : value
    return frames.map(walk)
  }

  const emitAll = async (frames) => {
    for (const frame of frames) {
      out(frame)
      if (frame.id !== undefined && frame.method !== undefined) await new Promise((resolve) => answers.set(frame.id, resolve))
      else await new Promise((resolve) => setImmediate(resolve))
    }
  }

  const userItem = (dedupe = 'user') => {
    const item = { type: 'userMessage', id: `${dedupe}-${turnId}`, clientId: null, content: [] }
    out({ method: 'item/started', params: { item, threadId, turnId } })
    out({ method: 'item/completed', params: { item, threadId, turnId } })
  }

  const say = async (text) => {
    const id = `msg-${turnId}`
    out({ method: 'item/started', params: { item: { type: 'agentMessage', id, text: '', phase: null, memoryCitation: null, delivery: null, questions: null, moderation: null }, threadId, turnId } })
    for (const piece of [text.slice(0, 12), text.slice(12)]) out({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: id, delta: piece } })
    out({ method: 'item/completed', params: { item: { type: 'agentMessage', id, text, phase: 'final_answer', memoryCitation: null, delivery: null, questions: null, moderation: null }, threadId, turnId } })
    const usage = breakdown(900)
    out({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { total: usage, last: usage, modelContextWindow: null } } })
    out({ method: 'turn/completed', params: { threadId, turn: turnObject(turnId, 'completed') } })
  }

  /** Codex calls the board tools over the MCP endpoint friday configured, as a real MCP client would. */
  const callBoard = async () => {
    const server = threadConfig['mcp_servers.friday-board'] ?? threadConfig['mcp_servers']?.['friday-board']
    if (!server) return fail('the thread config has no mcp_servers.friday-board')
    const client = new Client({ name: 'fake-codex', version: '0.172.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.http_headers } }))
    try {
      const listed = await client.listTools()
      log({ args: ['app-server', 'mcp', 'listTools'], tools: listed.tools.map((t) => t.name) })
      const callId = `call-${turnId}-board`
      const args = { focus: ['consumer'] }
      out({ method: 'item/started', params: { item: { type: 'mcpToolCall', id: callId, server: 'friday-board', tool: 'board_read', status: 'inProgress', arguments: args, result: null, error: null, durationMs: null }, threadId, turnId } })
      const result = await client.callTool({ name: 'board_read', arguments: args })
      const text = result.content?.find((c) => c.type === 'text')?.text ?? ''
      log({ args: ['app-server', 'mcp', 'callTool', 'board_read'], isError: result.isError === true, text })
      out({
        method: 'item/completed',
        params: {
          item: {
            type: 'mcpToolCall', id: callId, server: 'friday-board', tool: 'board_read',
            status: result.isError ? 'failed' : 'completed', arguments: args,
            result: result.isError ? null : { content: result.content, structuredContent: null, _meta: null },
            error: result.isError ? { message: text } : null, durationMs: 5,
          },
          threadId, turnId,
        },
      })
    } finally {
      await client.close()
    }
  }

  const askApproval = async () => {
    const kind = state.approval ?? 'command'
    if (kind === 'command') {
      const itemId = `exec-${turnId}`
      const item = { type: 'commandExecution', id: itemId, pluginId: null, scriptPath: null, command: 'printf hi > note.txt', cwd: '/board', processId: '1', source: 'unifiedExecStartup', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null }
      out({ method: 'item/started', params: { item, threadId, turnId } })
      const answer = await ask('item/commandExecution/requestApproval', { kind: 'command', threadId, turnId, itemId, startedAtMs: 0, environmentId: 'local', command: item.command, cwd: item.cwd, commandActions: [], availableDecisions: ['accept', 'acceptForSession', 'cancel', 'decline'] })
      const decision = answer.result?.decision
      log({ args: ['app-server', 'decision', 'command'], decision })
      out({ method: 'item/completed', params: { item: { ...item, status: decision === 'decline' || decision === 'cancel' ? 'declined' : 'completed', aggregatedOutput: 'hi', exitCode: decision === 'decline' || decision === 'cancel' ? null : 0 }, threadId, turnId } })
    } else if (kind === 'file') {
      const itemId = `patch-${turnId}`
      const item = { type: 'fileChange', id: itemId, changes: [{ path: 'notes.md', kind: 'add', diff: '+ hi' }], status: 'inProgress' }
      out({ method: 'item/started', params: { item, threadId, turnId } })
      const answer = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId, startedAtMs: 0, reason: 'Write notes.md in the board folder', grantRoot: null })
      const decision = answer.result?.decision
      log({ args: ['app-server', 'decision', 'file'], decision })
      out({ method: 'item/completed', params: { item: { ...item, status: decision === 'decline' || decision === 'cancel' ? 'declined' : 'completed' }, threadId, turnId } })
    } else if (kind === 'permissions') {
      const itemId = `perm-${turnId}`
      out({ method: 'item/started', params: { item: { type: 'fileChange', id: itemId, changes: [], status: 'inProgress' }, threadId, turnId } })
      const permissions = { network: null, fileSystem: { entries: [{ access: 'write', path: '/etc/friday.conf' }] } }
      const answer = await ask('item/permissions/requestApproval', { threadId, turnId, itemId, environmentId: 'local', startedAtMs: 0, cwd: '/board', reason: 'Write outside the board folder', permissions })
      log({ args: ['app-server', 'decision', 'permissions'], decision: answer.result?.scope ?? null, granted: Object.keys(answer.result?.permissions ?? {}).length > 0 })
      out({ method: 'item/completed', params: { item: { type: 'fileChange', id: itemId, changes: [], status: 'completed' }, threadId, turnId } })
    } else {
      return fail(`no approval kind named ${kind}`)
    }
    await say('Approval handled.')
  }

  const runTurn = async () => {
    try {
      if (state.scenario === 'simple') return await emitAll(recorded('simple.ndjson'))
      if (state.scenario === 'command') return await emitAll(recorded('command.ndjson'))
      if (state.scenario === 'subagent') return await emitAll(recorded('subagent.ndjson'))
      if (state.scenario === 'board') {
        out({ method: 'turn/started', params: { threadId, turn: turnObject(turnId, 'inProgress') } })
        userItem('user')
        await callBoard()
        return await say('The board has one consumer box.')
      }
      if (state.scenario === 'approval') {
        out({ method: 'turn/started', params: { threadId, turn: turnObject(turnId, 'inProgress') } })
        userItem('user')
        return await askApproval()
      }
      if (state.scenario === 'interrupt') {
        out({ method: 'turn/started', params: { threadId, turn: turnObject(turnId, 'inProgress') } })
        userItem('user')
        out({ method: 'item/started', params: { item: { type: 'agentMessage', id: `msg-${turnId}`, text: '', phase: null }, threadId, turnId } })
        out({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: `msg-${turnId}`, delta: 'Working on it…' } })
        interruptTurn = turnId
        await new Promise((resolve) => { interruptNow = resolve })
        out({ method: 'turn/completed', params: { threadId, turn: turnObject(turnId, 'interrupted') } })
        return
      }
      fail(`scenario ${state.scenario} has no turn`)
    } catch (e) {
      log({ args: ['app-server', 'script-failed'], error: String(e?.stack ?? e) })
      process.exitCode = 2
    }
  }

  const handle = (message) => {
    const reply = (result) => out({ id: message.id, result })
    const refuse = (why) => { log({ args: ['app-server', message.method], forbidden: true }); out({ id: message.id, error: { code: -32601, message: 'fake codex: refused ' + why } }) }
    if (message.method === undefined) {
      const answer = answers.get(message.id)
      answers.delete(message.id)
      answer?.(message)
      return
    }
    switch (message.method) {
      case 'initialize':
        return reply({ userAgent: 'fake-codex/0.172.0 (macOS; arm64)', codexHome: process.env.CODEX_HOME ?? join(process.env.HOME ?? '/', '.codex'), platformFamily: 'unix', platformOs: 'macos' })
      case 'initialized':
        return
      case 'account/read':
        return reply({ account: state.loggedIn === false ? null : { type: 'chatgpt', email: state.email ?? 'jo@acme.com', planType: 'pro', workspaceName: null }, userId: null, requiresOpenaiAuth: true })
      case 'model/list':
        return reply({ data: state.models ?? [{ id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6 Luna', description: 'The fake default', hidden: false, isDefault: true }], nextCursor: null })
      case 'thread/start': {
        log({ args: ['app-server', 'thread/start'], config: message.params?.config ?? {}, developerInstructions: message.params?.developerInstructions ?? null, model: message.params?.model ?? null })
        threadId = 'codex-thread-1'
        threadConfig = message.params?.config ?? {}
        model = message.params?.model ?? 'gpt-6-luna'
        const cwd = message.params?.cwd ?? '/board'
        threadStarted(cwd)
        return reply({ thread: { id: threadId, sessionId: threadId, parentThreadId: null, cwd, model, preview: '', ephemeral: false, turns: [] }, model, modelProvider: 'openai', cwd, reasoningEffort: null })
      }
      case 'thread/resume': {
        log({ args: ['app-server', 'thread/resume'], threadId: message.params?.threadId ?? null })
        threadConfig = message.params?.config ?? {}
        model = message.params?.model ?? 'gpt-6-luna'
        if (state.scenario === 'lost') return out({ id: message.id, error: { code: -32000, message: `no rollout found for thread id ${message.params?.threadId}` } })
        threadId = message.params?.threadId
        const cwd = message.params?.cwd ?? '/board'
        threadStarted(cwd)
        return reply({ thread: { id: threadId, sessionId: threadId, parentThreadId: null, cwd, model, preview: '', ephemeral: false, turns: [] }, model, modelProvider: 'openai', cwd, reasoningEffort: null })
      }
      case 'turn/start': {
        log({ args: ['app-server', 'turn/start'], input: message.params?.input ?? [], model: message.params?.model ?? null, approvalPolicy: message.params?.approvalPolicy ?? null, sandboxPolicy: message.params?.sandboxPolicy ?? null })
        turnId = `turn-${(runTurn.count = (runTurn.count ?? 0) + 1)}`
        reply({ turn: turnObject(turnId, 'inProgress') })
        void runTurn()
        return
      }
      case 'turn/interrupt': {
        log({ args: ['app-server', 'turn/interrupt'], threadId: message.params?.threadId ?? null, turnId: message.params?.turnId ?? null })
        reply({})
        if (interruptNow && interruptTurn === message.params?.turnId) {
          const resolve = interruptNow
          interruptNow = null
          resolve()
        }
        return
      }
      default:
        return refuse(message.method)
    }
  }

  const rl = createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    const text = line.trim()
    if (!text) return
    try { handle(JSON.parse(text)) } catch (e) { fail('bad line: ' + String(e?.message ?? e)) }
  })
  rl.on('close', () => { exited = true; process.exit(0) })
  return exited
}

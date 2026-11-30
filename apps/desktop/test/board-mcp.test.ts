// The friday-board MCP server over real HTTP, with the MCP SDK's own client: the tool list, each tool through the real
// BoardStore compare-and-set path, the token and loopback checks, attribution headers and the discovery file.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools } from '../src/main/coordinator/boardTools'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { startBoardMcp, type BoardDispatch, type BoardMcp } from '../src/main/mcp/server'
import { BOARD_SERVER, boardToolName } from '../src/main/mcp/tools'

const RECT = { id: 'consumer', type: 'rectangle', x: 0, y: 0, width: 160, height: 80, text: 'Consumer' }

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f()
})

type Call = Parameters<BoardDispatch>[0]

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'friday-board-mcp-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const boards = new BoardStore(join(dir, 'friday.db'))
  cleanup.push(() => boards.close())
  const coord = new CoordinatorStore(() => boards.db)
  const board = boards.create({ title: 'Queue design', elements: [RECT] })
  const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
  const calls: Call[] = []
  let n = 0
  const dispatch: BoardDispatch = async (call) => {
    calls.push(call)
    const out = await tools.run(call.name, call.args, {
      boardId: call.boardId ?? board.id, runId: 'mcp-test', toolCallId: call.callId ?? 'mcp-call-' + ++n, messageId: null,
    })
    return { text: out.text, isError: out.isError }
  }
  const discoveryFile = join(dir, 'board-mcp.json')
  const mcp = await startBoardMcp({ dispatch, discoveryFile })
  cleanup.push(() => mcp.close())
  return { dir, boards, coord, board, calls, mcp, discoveryFile }
}

async function connect(mcp: BoardMcp, headers: Record<string, string> = mcp.headers()) {
  const client = new Client({ name: 'board-mcp-test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers } }))
  cleanup.push(() => client.close())
  return client
}

const text = (r: unknown) => ((r as { content: { type: string; text: string }[] }).content[0].text)

/** A raw POST, so the test can set Host and Authorization exactly (fetch does not allow a custom Host). */
function rawPost(url: string, headers: Record<string, string>) {
  const u = new URL(url)
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({
      host: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-length': Buffer.byteLength(body), ...headers },
    }, (res) => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => { data += c })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

describe('the friday-board MCP server', () => {
  it('lists exactly the outside-agent board tools with their input schemas', async () => {
    const { mcp } = await setup()
    const client = await connect(mcp)
    expect(client.getServerVersion()?.name).toBe(BOARD_SERVER)
    const { tools } = await client.listTools()
    // an outside client (no X-Friday-Session) never sees delegate: it starts friday sessions
    expect(tools.map((t) => t.name).sort()).toEqual(['board_add_files', 'board_add_note', 'board_apply_patch', 'board_create', 'board_file', 'board_graph', 'board_image', 'board_layout', 'board_matrix', 'board_read', 'board_snapshot', 'link', 'notebook_add_cell', 'notebook_create', 'notebook_edit', 'notebook_read', 'notebook_run', 'project_board_create'])
    const by = Object.fromEntries(tools.map((t) => [t.name, t]))
    expect(Object.keys(by.board_read.inputSchema.properties ?? {})).toEqual(['boardId', 'focus'])
    expect(Object.keys(by.board_apply_patch.inputSchema.properties ?? {}).sort()).toEqual(['baseRev', 'boardId', 'del', 'put', 'summary'])
    expect(by.board_apply_patch.inputSchema.required).toEqual(['baseRev'])
    expect(Object.keys(by.board_add_note.inputSchema.properties ?? {}).sort()).toEqual(['boardId', 'code', 'near', 'text', 'x', 'y'])
    expect(Object.keys(by.link.inputSchema.properties ?? {}).sort()).toEqual(['elementIds', 'role'])
    expect(Object.keys(by.board_create.inputSchema.properties ?? {})).toEqual(['title'])
    expect(Object.keys(by.project_board_create.inputSchema.properties ?? {}).sort()).toEqual(['path', 'title'])
    expect(by.project_board_create.inputSchema.required).toEqual(['path'])
    expect(by.board_read.annotations?.readOnlyHint).toBe(true)
    expect(by.board_apply_patch.annotations?.readOnlyHint).toBe(false)
    expect(by.board_read.title).toBe('Read the board')
  })

  it('runs each tool through the compare-and-set path', async () => {
    const { mcp, boards, coord, board } = await setup()
    const client = await connect(mcp)

    const read = JSON.parse(text(await client.callTool({ name: 'board_read', arguments: {} }))) as { rev: number; elements: { id: string }[] }
    expect(read.rev).toBe(board.rev)
    expect(read.elements.map((e) => e.id)).toContain('consumer')

    const patched = await client.callTool({ name: 'board_apply_patch', arguments: { baseRev: read.rev, put: [{ id: 'consumer', width: 240 }], summary: 'Widened' } })
    expect(patched.isError).toBe(false)
    const applied = JSON.parse(text(patched)) as { rev: number; applied: { put: string[] }; conflicts: unknown[] }
    expect(applied.applied.put).toEqual(['consumer'])
    expect(applied.conflicts).toEqual([])
    expect(boards.open(board.id).elements).toContain('"width":240')

    // a person changes Consumer after that rev: the stale base is refused, the current element comes back, nothing changes
    boards.patch({ id: board.id, baseRev: applied.rev, put: [{ id: 'consumer', z: boards.open(board.id).z[0], el: { ...RECT, width: 240, height: 90 } }], del: [] })
    const before = boards.open(board.id)
    const stale = JSON.parse(text(await client.callTool({ name: 'board_apply_patch', arguments: { baseRev: applied.rev, put: [{ id: 'consumer', width: 300 }] } }))) as {
      rev: number; applied: { put: string[] }; conflicts: { id: string; current: { height: number; width: number } }[]
    }
    expect(stale.applied.put).toEqual([])
    expect(stale.conflicts.map((c) => c.id)).toEqual(['consumer'])
    expect(stale.conflicts[0].current.height).toBe(90)
    expect(boards.open(board.id).rev).toBe(before.rev)
    expect(boards.open(board.id).elements).toBe(before.elements)

    const note = JSON.parse(text(await client.callTool({ name: 'board_add_note', arguments: { text: 'Retries: 3', near: 'consumer' } }))) as { id: string; rev: number }
    const after = boards.open(board.id)
    expect(after.rev).toBe(note.rev)
    expect(after.elements).toContain('Retries: 3')
    expect(JSON.parse(after.elements).find((e: { id: string }) => e.id === note.id)?.type).toBe('text')

    const linked = JSON.parse(text(await client.callTool({ name: 'link', arguments: { elementIds: ['consumer', 'nope'] } }))) as { linked: string[]; missing: string[] }
    expect(linked).toEqual({ linked: ['consumer'], missing: ['nope'] })
    expect(coord.links(board.id).some((l) => l.fromKind === 'run' && l.toId === 'consumer' && l.role === 'mentions')).toBe(true)
  })

  it('draws a graph and a matrix, says what is wrong with a bad spec, and keeps the place and sliders on a change', async () => {
    const { mcp, boards, board } = await setup()
    const client = await connect(mcp)
    const els = () => JSON.parse(boards.open(board.id).elements) as Record<string, unknown>[]
    const spec = { title: 'Sigmoid', x: [-6, 6], y: [-0.2, 1.2], params: [{ name: 'k', min: 0.5, max: 3, value: 1 }], plots: [{ kind: 'function', id: 'f', y: '1 / (1 + e^(-k*x))', derivative: true }] }

    const badRef = await client.callTool({ name: 'board_graph', arguments: { spec: { ...spec, points: [{ x: 1, on: 'g' }] } } })
    expect(badRef.isError).toBe(true)
    expect(text(badRef)).toContain('points.0')
    const badExpr = await client.callTool({ name: 'board_graph', arguments: { spec: { ...spec, plots: [{ kind: 'function', y: 'eval(\'1\')' }] } } })
    expect(badExpr.isError).toBe(true)
    expect(els().some((e) => e.type === 'graph')).toBe(false)

    const drawn = JSON.parse(text(await client.callTool({ name: 'board_graph', arguments: { spec, near: 'consumer' } }))) as { id: string; region: { x: number } }
    const graph = els().find((e) => e.id === drawn.id)!
    expect(graph.type).toBe('graph')
    const consumer = els().find((e) => e.id === 'consumer')!
    expect(graph.x).toBeGreaterThan(Number(consumer.x) + Number(consumer.width))
    expect(drawn.region.x).toBe(Math.round(Number(graph.x)))

    const moved = await client.callTool({ name: 'board_apply_patch', arguments: { baseRev: boards.open(board.id).rev, put: [{ id: drawn.id, x: 900, state: { params: { k: 2.5 } } }] } })
    expect(moved.isError).toBe(false)
    const changed = await client.callTool({ name: 'board_graph', arguments: { id: drawn.id, spec: { ...spec, title: 'Sigmoid, steeper' } } })
    expect(changed.isError).toBe(false)
    const after = els().find((e) => e.id === drawn.id)!
    expect(after.x).toBe(900)
    expect(after.state).toEqual({ params: { k: 2.5 } })
    expect((after.spec as { title: string }).title).toBe('Sigmoid, steeper')
    expect((await client.callTool({ name: 'board_matrix', arguments: { id: drawn.id, spec: { values: [[1]] } } })).isError).toBe(true)

    const ragged = await client.callTool({ name: 'board_matrix', arguments: { spec: { values: [[1, 0], [0]], rows: ['a', 'b'] } } })
    expect(ragged.isError).toBe(true)
    expect(text(ragged)).toContain('values.1: every row needs 2 values')
    const m = JSON.parse(text(await client.callTool({ name: 'board_matrix', arguments: { spec: { values: [[0.9, 0.1], [0.3, 0.7]], rows: ['cat', 'sat'], cols: ['cat', 'sat'] }, x: 0, y: 500 } }))) as { id: string }
    expect(els().find((e) => e.id === m.id)).toMatchObject({ type: 'matrix', x: 0, y: 500 })
  })

  it('rejects input that breaks the schema before it reaches dispatch', async () => {
    const { mcp, calls } = await setup()
    const client = await connect(mcp)
    const bad = await client.callTool({ name: 'board_apply_patch', arguments: { baseRev: -1 } })
    expect(bad.isError).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('answers 401 to a missing or wrong token, without reaching MCP', async () => {
    const { mcp, calls } = await setup()
    const missing = await rawPost(mcp.url, {})
    expect(missing.status).toBe(401)
    const wrong = await rawPost(mcp.url, { authorization: 'Bearer ' + 'x'.repeat(mcp.token.length) })
    expect(wrong.status).toBe(401)
    const short = await rawPost(mcp.url, { authorization: 'Bearer x' })
    expect(short.status).toBe(401)
    await expect(connect(mcp, { Authorization: 'Bearer nope' })).rejects.toThrow()
    expect(calls).toHaveLength(0)
    const ok = await rawPost(mcp.url, mcp.headers())
    expect(ok.status).toBe(200)
  })

  it('refuses a non-loopback Host or Origin (DNS rebinding)', async () => {
    const { mcp } = await setup()
    const port = new URL(mcp.url).port
    expect((await rawPost(mcp.url, { ...mcp.headers(), host: 'evil.example:' + port })).status).toBe(403)
    expect((await rawPost(mcp.url, { ...mcp.headers(), origin: 'http://evil.example' })).status).toBe(403)
    expect((await rawPost(mcp.url, { ...mcp.headers(), host: 'localhost:' + port, origin: 'http://localhost:3000' })).status).toBe(200)
  })

  it('passes X-Friday-Session, X-Friday-Board and the tool-use id to dispatch', async () => {
    const { mcp, calls, boards } = await setup()
    const other = boards.create({ title: 'Other', elements: [] })
    const client = await connect(mcp, { ...mcp.headers('sess-1'), 'X-Friday-Board': other.id })
    const out = JSON.parse(text(await client.callTool({ name: 'board_read', arguments: { focus: [] }, _meta: { 'claudecode/toolUseId': 'toolu_01' } }))) as { rev: number; elements: unknown[] }
    expect(out.elements).toEqual([])
    expect(calls.at(-1)).toEqual({ name: 'board_read', args: { focus: [] }, sessionId: 'sess-1', boardId: other.id, callId: 'toolu_01' })

    const plain = await connect(mcp)
    await plain.callTool({ name: 'board_read', arguments: {} })
    expect(calls.at(-1)).toMatchObject({ sessionId: null, boardId: null, callId: null })
  })

  it('writes the discovery file with mode 0600 and removes it on close', async () => {
    const { mcp, discoveryFile } = await setup()
    expect(statSync(discoveryFile).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(discoveryFile, 'utf8'))).toEqual({ url: mcp.url, token: mcp.token, pid: process.pid })
    expect(mcp.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(new URL(mcp.url).hostname).toBe('127.0.0.1')
    await mcp.close()
    expect(existsSync(discoveryFile)).toBe(false)
  })

  it('maps every client spelling of a tool name to the bare name', () => {
    for (const n of ['board_read', 'mcp__friday-board__board_read', 'friday-board.board_read', 'friday-board/board_read', 'mcp__friday__board_read', 'friday.board_read']) {
      expect(boardToolName(n)).toBe('board_read')
    }
    expect(boardToolName('mcp__other__board_read')).toBeNull()
    expect(boardToolName('Bash')).toBeNull()
  })
})

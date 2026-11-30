// The stdio shim outside agents run. The test bundles src/main/mcp/shim.ts with esbuild exactly as scripts/build.mjs
// does (so it needs no prior build), points it at a running test server's discovery file, and talks to it over stdio
// with the MCP SDK's StdioClientTransport.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools } from '../src/main/coordinator/boardTools'
import { CoordinatorStore } from '../src/main/coordinator/store'
import { startBoardMcp, type BoardDispatch, type BoardMcp } from '../src/main/mcp/server'

const RECT = { id: 'consumer', type: 'rectangle', x: 0, y: 0, width: 160, height: 80, text: 'Consumer' }

let dir = ''
let shim = ''
let boards: BoardStore
let mcp: BoardMcp
let boardRev = 0
const calls: Parameters<BoardDispatch>[0][] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'friday-board-shim-'))
  shim = join(dir, 'board-mcp.mjs')
  await build({
    entryPoints: [join(import.meta.dirname, '../src/main/mcp/shim.ts')],
    outfile: shim, bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'warning',
    banner: { js: "import { createRequire as __cr3 } from 'node:module'; const require = __cr3(import.meta.url);" },
  })
  boards = new BoardStore(join(dir, 'friday.db'))
  const coord = new CoordinatorStore(() => boards.db)
  const board = boards.create({ title: 'Queue design', elements: [RECT] })
  boardRev = board.rev
  const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
  mcp = await startBoardMcp({
    discoveryFile: join(dir, 'userdata', 'board-mcp.json'),
    dispatch: async (call) => {
      calls.push(call)
      const out = await tools.run(call.name, call.args, { boardId: call.boardId ?? board.id, runId: 'shim', toolCallId: call.callId ?? 'c' + calls.length, messageId: null })
      return { text: out.text, isError: out.isError }
    },
  })
})

afterAll(async () => {
  await mcp?.close()
  boards?.close()
  rmSync(dir, { recursive: true, force: true })
})

/** Runs the shim to exit. Async on purpose: the test server lives in this process, so a blocking spawn would deadlock. */
function runShim(args: string[]) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [shim, ...args], { env: env() })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c: Buffer) => { stdout += c })
    child.stderr.on('data', (c: Buffer) => { stderr += c })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end()
  })
}

const env = () => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && e[0] !== 'FRIDAY_USER_DATA' && e[0] !== 'FRIDAY_BOARD'))

describe('the friday-board stdio shim', () => {
  it('lists the tools and reads the board over stdio', async () => {
    const client = new Client({ name: 'shim-test', version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [shim, '--user-data', join(dir, 'userdata')], env: env(), stderr: 'pipe' }))
    try {
      expect(client.getServerVersion()?.name).toBe('friday-board')
      const { tools } = await client.listTools()
      expect(tools.map((t) => t.name).sort()).toEqual(['board_add_files', 'board_add_note', 'board_apply_patch', 'board_create', 'board_file', 'board_graph', 'board_image', 'board_layout', 'board_matrix', 'board_read', 'board_snapshot', 'link', 'notebook_add_cell', 'notebook_create', 'notebook_edit', 'notebook_read', 'notebook_run', 'project_board_create'])
      const out = await client.callTool({ name: 'board_read', arguments: {} })
      const scene = JSON.parse((out.content as { text: string }[])[0].text) as { rev: number; elements: { id: string }[] }
      expect(scene.rev).toBe(boardRev)
      expect(scene.elements.map((e) => e.id)).toContain('consumer')
      expect(calls.at(-1)).toMatchObject({ name: 'board_read', sessionId: null, boardId: null })
    } finally {
      await client.close()
    }
  })

  it('finds the discovery file through FRIDAY_USER_DATA and sends --board as X-Friday-Board', async () => {
    const client = new Client({ name: 'shim-test', version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [shim, '--board', 'b-42'], env: { ...env(), FRIDAY_USER_DATA: join(dir, 'userdata') }, stderr: 'pipe' }))
    try {
      await client.callTool({ name: 'link', arguments: { elementIds: ['x'] } })
      expect(calls.at(-1)).toMatchObject({ name: 'link', boardId: 'b-42' })
    } finally {
      await client.close()
    }
  })

  it('exits non-zero with one line when friday is not running', async () => {
    const empty = mkdtempSync(join(dir, 'none-'))
    const r = await runShim(['--user-data', empty])
    expect(r.status).toBe(1)
    expect(r.stdout).toBe('')
    expect(r.stderr.trim().split('\n')).toHaveLength(1)
    expect(r.stderr).toMatch(/^friday-board: friday is not running/)
  })

  it('exits non-zero with one line when the discovery file is stale', async () => {
    const stale = mkdtempSync(join(dir, 'stale-'))
    writeFileSync(join(stale, 'board-mcp.json'), JSON.stringify({ url: 'http://127.0.0.1:9/mcp', token: 'old', pid: 1 }))
    const r = await runShim(['--user-data', stale])
    expect(r.status).toBe(1)
    expect(r.stderr.trim().split('\n')).toHaveLength(1)
    expect(r.stderr).toMatch(/friday is not running \(nothing answers/)

    writeFileSync(join(stale, 'board-mcp.json'), JSON.stringify({ url: mcp.url, token: 'old', pid: 1 }))
    const refused = await runShim(['--user-data', stale])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(/refused the token/)
  })
})

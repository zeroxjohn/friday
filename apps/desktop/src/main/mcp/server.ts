// The friday-board MCP server: the official MCP SDK's McpServer over streamable HTTP, on node:http, bound to 127.0.0.1.
// One implementation for every client. friday's own sessions connect to the URL with the token (and X-Friday-Session);
// outside agents start the stdio shim (shim.ts), which reads the discovery file and relays to this URL.
//
//   client --POST /mcp, Authorization: Bearer <token>--> host/origin check --> token check --> McpServer --> dispatch
//
// Stateless: each POST gets a new McpServer and transport (no Mcp-Session-Id), so there is no session table to keep or
// expire. GET (a server-to-client SSE stream) answers 405, which the spec allows; the tools never notify. The server
// holds no board logic: dispatch (wired by index.ts) decides which board and which session a call acts on.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { parseDiscovery, type Discovery } from './discovery'
import { BOARD_SERVER, BOARD_TOOLS, type BoardToolName } from './tools'

export type BoardDispatch = (call: {
  name: BoardToolName
  args: Record<string, unknown>
  /** X-Friday-Session: set by friday's own coordinator session; null for an outside agent. */
  sessionId: string | null
  /** X-Friday-Board: the board the client targets; null means the caller decides (the board open in friday). */
  boardId: string | null
  /** The client's tool-call id (Claude Code sends _meta['claudecode/toolUseId']), else null. */
  callId: string | null
}) => Promise<{ text: string; isError?: boolean; images?: { data: string; mimeType: string }[] }>

export interface BoardMcp {
  url: string
  token: string
  /** The headers a client needs: the bearer token, and X-Friday-Session when a session id is given. */
  headers(sessionId?: string): Record<string, string>
  close(): Promise<void>
}

export const SESSION_HEADER = 'x-friday-session'
export const BOARD_HEADER = 'x-friday-board'
const TOOL_USE_ID_META = 'claudecode/toolUseId'
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

const sha = (s: string) => createHash('sha256').update(s).digest()

const header = (req: IncomingMessage, name: string) => {
  const v = req.headers[name]
  const s = (Array.isArray(v) ? v[0] : v)?.trim()
  return s ? s : null
}

/** A loopback Host (any port) and, when the client sends one, a loopback http Origin: refuses DNS rebinding. */
function loopbackRequest(req: IncomingMessage): boolean {
  const host = header(req, 'host')
  if (!host) return false
  try {
    if (!LOOPBACK.has(new URL('http://' + host).hostname)) return false
  } catch {
    return false
  }
  const origin = header(req, 'origin')
  if (origin === null) return true
  try {
    const o = new URL(origin)
    return o.protocol === 'http:' && LOOPBACK.has(o.hostname)
  } catch {
    return false
  }
}

const jsonError = (res: ServerResponse, status: number, code: number, message: string, extra: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...extra })
  res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }))
}

function writeDiscovery(file: string, d: Discovery) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(d) + '\n', { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

/** Removes the discovery file only while it is still ours: a second friday may have written its own since. */
function removeDiscovery(file: string, token: string) {
  try {
    if (parseDiscovery(readFileSync(file, 'utf8'))?.token === token) rmSync(file, { force: true })
  } catch {
    // already gone
  }
}

export async function startBoardMcp(o: {
  dispatch: BoardDispatch
  discoveryFile: string | null
  host?: '127.0.0.1'
  port?: number
}): Promise<BoardMcp> {
  const token = randomBytes(32).toString('base64url')
  const expected = sha('Bearer ' + token)
  const authorized = (req: IncomingMessage) => timingSafeEqual(sha(header(req, 'authorization') ?? ''), expected)

  const server = createServer(async (req, res) => {
    if (!loopbackRequest(req)) return jsonError(res, 403, -32000, 'Forbidden: friday-board answers loopback requests only')
    if (new URL(req.url ?? '/', 'http://127.0.0.1').pathname !== '/mcp') return jsonError(res, 404, -32000, 'Not found: the endpoint is /mcp')
    if (!authorized(req)) return jsonError(res, 401, -32001, 'Unauthorized', { 'www-authenticate': 'Bearer' })
    if (req.method !== 'POST') return jsonError(res, 405, -32000, 'Method not allowed: friday-board is stateless and answers POST only', { allow: 'POST' })

    const sessionId = header(req, SESSION_HEADER)
    const boardId = header(req, BOARD_HEADER)
    const mcp = new McpServer({ name: BOARD_SERVER, version: '1.0.0' })
    for (const [name, tool] of Object.entries(BOARD_TOOLS)) {
      // delegate starts friday sessions: only friday's own coordinator sessions see it, never an outside agent
      if ('sessionOnly' in tool && tool.sessionOnly && !sessionId) continue
      // the tools that make a board are for outside agents: a friday chat already has its board
      if ('outsideOnly' in tool && tool.outsideOnly && sessionId) continue
      mcp.registerTool(name, {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.shape,
        annotations: { title: tool.title, readOnlyHint: tool.readOnly, destructiveHint: !tool.readOnly, openWorldHint: false },
      }, async (args: Record<string, unknown>, extra: { _meta?: Record<string, unknown> }) => {
        const callId = extra._meta?.[TOOL_USE_ID_META]
        const result = await o.dispatch({
          name: name as BoardToolName, args, sessionId, boardId, callId: typeof callId === 'string' && callId ? callId : null,
        })
        const images = (result.images ?? []).map((i) => ({ type: 'image' as const, data: i.data, mimeType: i.mimeType }))
        return { content: [{ type: 'text' as const, text: result.text }, ...images], isError: result.isError ?? false }
      })
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => { void transport.close(); void mcp.close() })
    try {
      await mcp.connect(transport)
      await transport.handleRequest(req, res)
    } catch (err) {
      if (!res.headersSent) jsonError(res, 500, -32603, 'Internal error: ' + (err instanceof Error ? err.message : String(err)))
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(o.port ?? 0, o.host ?? '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  const { port } = server.address() as AddressInfo
  const url = `http://127.0.0.1:${port}/mcp`

  const discoveryFile = o.discoveryFile
  const onExit = () => { if (discoveryFile) removeDiscovery(discoveryFile, token) }
  if (discoveryFile) {
    writeDiscovery(discoveryFile, { url, token, pid: process.pid })
    process.once('exit', onExit)
  }

  let closed: Promise<void> | null = null
  return {
    url,
    token,
    headers: (sessionId) => ({ Authorization: 'Bearer ' + token, ...(sessionId ? { 'X-Friday-Session': sessionId } : {}) }),
    close: () => closed ??= new Promise<void>((resolve) => {
      process.off('exit', onExit)
      onExit()
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}

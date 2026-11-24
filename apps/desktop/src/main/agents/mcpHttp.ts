// The board tools as a local MCP endpoint, so Codex can reach them: streamable HTTP on 127.0.0.1, a random port and a
// per-session bearer token. Codex takes `mcp_servers.friday = { url, http_headers }` in its thread config, the way
// t3code hands Codex its own tools (CodexAdapterV2.ts:1700-1750). Claude gets the same definitions in-process through
// the Agent SDK, so both harnesses see one set of tools (boardTools.ts).
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { BOARD_SERVER, BOARD_TOOLS, type BoardToolName } from './boardTools'
import type { ToolResult } from './protocol'

export interface BoardEndpoint {
  url: string
  /** The Authorization header value Codex gets in its thread config, and nothing else may use. */
  authorization: string
  close(): Promise<void>
}

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })

const unauthorized = (req: IncomingMessage, expected: string) =>
  req.headers.authorization !== expected

/** Starts the endpoint. Every tool call goes to callTool (the main process, through the agent host). */
export async function startBoardEndpoint(callTool: (name: BoardToolName, args: unknown) => Promise<ToolResult>): Promise<BoardEndpoint> {
  const authorization = `Bearer ${randomBytes(32).toString('hex')}`

  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.method !== 'POST') return reply(405, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Only POST is served here' } })
    if (unauthorized(req, authorization)) return reply(401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized' } })
    let body: unknown
    try { body = JSON.parse(await readBody(req)) } catch { return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) }

    const mcp = new McpServer({ name: BOARD_SERVER, version: '1.0.0' })
    for (const [name, tool] of Object.entries(BOARD_TOOLS)) {
      mcp.registerTool(name, {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.shape,
        // annotations tell the client which board tools only read; the adapter's thread config is what decides
        // whether Codex asks before calling them (see codex.ts).
        annotations: { title: tool.title, readOnlyHint: tool.readOnly, destructiveHint: !tool.readOnly, openWorldHint: false },
      }, async (args: unknown) => {
        const result = await callTool(name as BoardToolName, args)
        return { content: [{ type: 'text' as const, text: result.text }], isError: result.isError }
      })
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => { void transport.close(); void mcp.close() })
    await mcp.connect(transport)
    await transport.handleRequest(req, res, body)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    authorization,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

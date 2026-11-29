// The friday-board stdio shim, built to dist/board-mcp.mjs. Outside agents (Claude Code, Codex, Cursor) start it as a
// stdio MCP server with a command that never changes; it reads the discovery file friday writes at launch (url, token)
// and relays every JSON-RPC message to friday's HTTP endpoint and back. It holds no tools of its own, so tools/list
// is whatever friday serves.
//
//   agent <--stdio--> board-mcp.mjs <--HTTP + Bearer token--> friday (main process) /mcp
//
// Runs under plain node or Electron as node: ELECTRON_RUN_AS_NODE=1 <friday binary> <path>/board-mcp.mjs
//   --user-data <dir>   friday's userData folder (default: FRIDAY_USER_DATA, else appData/friday, or appData/friday-dev
//                       when this file is a dev build's dist/board-mcp.mjs rather than the packaged app's)
//   --board <id>        act on this board (X-Friday-Board) instead of the board open in friday (or FRIDAY_BOARD)
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { isJSONRPCRequest, isJSONRPCResultResponse, type JSONRPCMessage, type RequestId } from '@modelcontextprotocol/sdk/types.js'
import { defaultUserDataDir, DISCOVERY_FILE_NAME, parseDiscovery } from './discovery'

const fail = (line: string): never => {
  process.stderr.write('friday-board: ' + line + '\n')
  process.exit(1)
}

const argv = process.argv.slice(2)
const flag = (name: string) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

// the packaged app runs this file from app.asar.unpacked; a dev build runs it from apps/desktop/dist
const packaged = /\.asar(\.unpacked)?[\\/]/.test(fileURLToPath(import.meta.url))
const file = join(flag('--user-data') ?? defaultUserDataDir(packaged), DISCOVERY_FILE_NAME)
let text = ''
try {
  text = readFileSync(file, 'utf8')
} catch {
  fail(`friday is not running (no ${file}). Open friday, then start this server again.`)
}
const found = parseDiscovery(text) ?? fail(`${file} is not a friday-board discovery file. Quit and reopen friday.`)
const board = flag('--board') ?? process.env.FRIDAY_BOARD
const headers: Record<string, string> = { Authorization: 'Bearer ' + found.token, ...(board ? { 'X-Friday-Board': board } : {}) }

// Fail now, with one line, when friday quit without removing the file or the token is from an older launch.
const probe = await fetch(found.url, { method: 'GET', headers }).catch(() => null)
if (!probe) fail(`friday is not running (nothing answers at ${found.url}). Open friday, then start this server again.`)
if (probe!.status === 401) fail(`friday refused the token in ${file}. Quit and reopen friday.`)

const http = new StreamableHTTPClientTransport(new URL(found.url), { requestInit: { headers } })
const stdio = new StdioServerTransport()
const initializeIds = new Set<RequestId>()

http.onmessage = (msg: JSONRPCMessage) => {
  if (isJSONRPCResultResponse(msg) && initializeIds.delete(msg.id)) {
    const version = (msg.result as { protocolVersion?: unknown }).protocolVersion
    if (typeof version === 'string') http.setProtocolVersion(version)
  }
  void stdio.send(msg)
}
http.onerror = (err) => process.stderr.write('friday-board: ' + err.message + '\n')

stdio.onmessage = (msg: JSONRPCMessage) => {
  if (isJSONRPCRequest(msg) && msg.method === 'initialize') initializeIds.add(msg.id)
  http.send(msg).catch((err: Error) => {
    process.stderr.write('friday-board: ' + err.message + '\n')
    if (isJSONRPCRequest(msg)) void stdio.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'friday-board: ' + err.message } })
  })
}

const stop = () => { void http.close().finally(() => process.exit(0)) }
stdio.onclose = stop
process.stdin.on('end', stop)

await http.start()
await stdio.start()

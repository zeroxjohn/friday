# The friday-board MCP server

friday serves one MCP server, **friday-board**. It gives an agent four tools to read and change the board that a
person draws on. friday's own Claude and Codex sessions use it. Outside agents (Claude Code, Codex, Cursor) use it too.

## 1. Example

A person draws a box "Consumer" on the board. In a terminal, Claude Code calls `board_read`. The server
returns `rev: 12` and the box. Claude Code then calls `board_apply_patch` with `baseRev: 12` and
`put: [{ id: "consumer", width: 240 }]`. The box becomes wider on the person's screen, and the change is one
undo step.

## 2. Parts

```
 friday's own session ───────── HTTP + token + X-Friday-Session ─┐
                                                                  ▼
 Claude Code / Codex / Cursor ─stdio─► board-mcp.mjs ─HTTP + token─► friday main process
                                        (the shim)                  127.0.0.1:<port>/mcp
                                                                    McpServer ─► dispatch ─► board
```

| Part | File | What it does |
| --- | --- | --- |
| Tool list | `apps/desktop/src/main/mcp/tools.ts` | The four tools: names, titles, descriptions, input schemas. The one list. |
| Server | `apps/desktop/src/main/mcp/server.ts` | The MCP SDK `McpServer` over streamable HTTP, in the main process. |
| Shim | `apps/desktop/src/main/mcp/shim.ts` → `dist/board-mcp.mjs` | A stdio MCP server that relays to the HTTP server. For outside agents. |
| Discovery | `apps/desktop/src/main/mcp/discovery.ts` | Where the shim finds the URL and the token. |

The server has no board logic. It checks the request, then gives each tool call to `dispatch`. The main
process (`index.ts`) connects `dispatch` to the coordinator for friday's sessions, and to the board tools on
the open board for outside agents. All changes go through the same compare-and-set path as the page
(`BoardStore.patch`, see board-model.md).

## 3. The tools

`tools/list` on the server is the source of truth. This table is a copy.

| Tool | Reads only | Input | Result (JSON text) |
| --- | --- | --- | --- |
| `board_read` | yes | `focus?: string[]` (up to 200 element ids to put first) | The compact scene: `rev`, elements with id, type, label, geometry, parent, arrow connections, and facts about freehand marks. |
| `board_apply_patch` | no | `baseRev: integer ≥ 0` (required); `put?: Element[]` (up to 500); `del?: string[]` (up to 500 ids); `summary?: string` (up to 200 characters) | `{ rev, applied: { put, del }, conflicts: [{ id, current }], hint? }` |
| `board_add_note` | no | `text: string` (1 to 2000 characters); `near?: string` (an element id); `x?: number`; `y?: number` | `{ id, rev }` of the new text element. |
| `link` | no | `elementIds: string[]` (1 to 100); `role?: "mentions" \| "about"` | `{ linked, missing? }` |

`Element` is an object with `id` (required, 1 to 128 characters) and these optional fields: `type` (one of
rectangle, ellipse, diamond, arrow, line, freedraw, text; required for a new element), `x`, `y`, `width`,
`height`, `text` (up to 4000 characters), `containerId` (for a text: the shape it is the label of; it wraps to
that shape, centres in it, and moves and deletes with it), `points` (up to 2000 `[x, y]` pairs, relative to x and y),
`strokeColor`, `backgroundColor`. Other fields are also accepted. An existing id updates only the fields you
give. A new id creates an element.

**Compare-and-set.** Give the `rev` from your last `board_read` as `baseRev`. If a person changed an element
after that rev, the server does not apply your change to that element. It returns the element under `conflicts`
with its current value. Read the board again and send the patch again with the new rev.

The server checks each input against its schema. An input that does not agree with the schema gets an error result,
and the call does not reach `dispatch`.

Clients show the names in different forms. friday accepts all of them: `board_read`,
`mcp__friday-board__board_read` (Claude), `friday-board.board_read` (Codex), and the old server name
`mcp__friday__board_read`.

## 4. Transport

The server uses **streamable HTTP** in the main process. This is the one implementation. friday's own sessions
connect to it directly.

Outside agents need a command that does not change. The HTTP port and the token change at each launch. Thus friday
also builds a **stdio shim**, `dist/board-mcp.mjs`. The agent starts the shim. The shim reads the discovery file,
connects to the HTTP server with the token, and sends each JSON-RPC message in the two directions. The shim has no
tools of its own.

The server is **stateless**. Each POST gets a new `McpServer` and transport, and the response is JSON (no
`Mcp-Session-Id`). A GET gets 405, which the MCP specification permits. The tools send no notifications, so the
server does not need a stream to the client.

Facts:

- Address: `http://127.0.0.1:<port>/mcp`. The port is random (port 0) unless the caller gives one.
- The server listens on 127.0.0.1 only.

## 5. Token and discovery file

At each launch, friday makes a new random token (32 bytes, base64url). Each request must have the header
`Authorization: Bearer <token>`. If the token is missing or wrong, the server sends 401. The request does not
reach MCP. The server compares the tokens in constant time.

friday writes the discovery file at launch:

- macOS: `~/Library/Application Support/friday/board-mcp.json`
- Linux: `~/.config/friday/board-mcp.json`
- Windows: `%APPDATA%\friday\board-mcp.json`
- If `FRIDAY_USER_DATA` is set: `$FRIDAY_USER_DATA/board-mcp.json`

The content is `{ "url": "http://127.0.0.1:<port>/mcp", "token": "<token>", "pid": <friday pid> }`. The
file mode is 0600 (only your user can read it). friday removes the file when it quits, and when its process exits. It
removes the file only if the file still holds its own token.

The shim finds the file in friday's user data folder. To use a different folder, give `--user-data <dir>` or
set `FRIDAY_USER_DATA`.

If friday is not running, the shim writes one line to stderr and exits with code 1:

```
friday-board: friday is not running (no ~/Library/Application Support/friday/board-mcp.json). Open friday, then start this server again.
```

It does the same when the file is old (nothing answers at the URL) or friday refuses the token.

## 6. Headers

| Header | Who sends it | Meaning |
| --- | --- | --- |
| `Authorization: Bearer <token>` | every client | Required. |
| `X-Friday-Session: <sessionId>` | friday's own coordinator session | The call comes from that session. It is recorded on that session's run. |
| `X-Friday-Board: <boardId>` | any client (the shim sends it for `--board`) | The board that the call acts on. |

The server also takes the tool-call id from `params._meta["claudecode/toolUseId"]` when the client sends it
(Claude Code does).

**Which board an outside call acts on.** If the request has `X-Friday-Board`, the call acts on that board.
If not, the call acts on the board that is open in friday. To set the board for the shim, give
`--board <boardId>` or set `FRIDAY_BOARD`.

## 7. Connect an outside agent

Use an absolute path. Start friday before the agent.

### Claude Code

Development build (after `pnpm --filter @friday/desktop build`):

```sh
claude mcp add friday-board -- node <abs path>/apps/desktop/dist/board-mcp.mjs
```

Packaged app (no Node.js necessary; friday's own binary runs the shim as Node.js):

```sh
claude mcp add friday-board --env ELECTRON_RUN_AS_NODE=1 --   /Applications/friday.app/Contents/MacOS/friday   /Applications/friday.app/Contents/Resources/app.asar.unpacked/dist/board-mcp.mjs
```

To allow the four tools without a prompt, add the permission rule `mcp__friday-board` (all tools of the server)
to `permissions.allow` in your Claude Code settings.

### Codex

In `~/.codex/config.toml`:

```toml
[mcp_servers.friday-board]
command = "node"
args = ["<abs path>/apps/desktop/dist/board-mcp.mjs"]

# packaged app:
# command = "/Applications/friday.app/Contents/MacOS/friday"
# args = ["/Applications/friday.app/Contents/Resources/app.asar.unpacked/dist/board-mcp.mjs"]
# env = { ELECTRON_RUN_AS_NODE = "1" }
```

### Cursor

In `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "friday-board": {
      "command": "node",
      "args": ["<abs path>/apps/desktop/dist/board-mcp.mjs"]
    }
  }
}
```

For the packaged app, set `command` to the friday binary, `args` to the unpacked `board-mcp.mjs`, and
`"env": { "ELECTRON_RUN_AS_NODE": "1" }`.

## 8. friday's own sessions

friday's sessions connect to the HTTP URL directly, without the shim. The Claude Agent SDK takes an `http` server
with headers:

```ts
mcpServers: {
  'friday-board': { type: 'http', url: mcp.url, headers: mcp.headers(sessionId) },
},
allowedTools: ['mcp__friday-board'],
```

Codex takes `mcp_servers.friday-board = { url, http_headers }` in its thread config.

## 9. Security

- The server listens on 127.0.0.1 only. Other computers cannot connect.
- Each request must have the token. A different user on the same computer cannot read the discovery file (mode
  0600), so that user cannot get the token.
- The server refuses a request with a Host header that is not 127.0.0.1, localhost or [::1] (403). It also refuses an
  `Origin` header that is not a loopback http origin (403). This stops DNS rebinding from a web page.
- The token changes at each launch. An old token gets 401.
- Any process that runs as your user can read the discovery file and change your boards. This is the same trust as
  your other files. Do not run agents that you do not trust as your user.
- The tools change only the board. They cannot read or write files, and they cannot run commands.

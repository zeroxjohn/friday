# The friday-board MCP server

friday serves one MCP server, **friday-board**. It gives an agent tools to read and change the board that a person
draws on. friday's own Claude and Codex sessions use it. Outside agents (Claude Code, Codex, Cursor) use it too, and
they have two more tools that make a new board (section 3.1).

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
| Tool list | `apps/desktop/src/main/mcp/tools.ts` | The tools: names, titles, descriptions, input schemas. The one list. |
| Server | `apps/desktop/src/main/mcp/server.ts` | The MCP SDK `McpServer` over streamable HTTP, in the main process. |
| Shim | `apps/desktop/src/main/mcp/shim.ts` → `dist/board-mcp.mjs` | A stdio MCP server that relays to the HTTP server. For outside agents. |
| Discovery | `apps/desktop/src/main/mcp/discovery.ts` | Where the shim finds the URL and the token. |

The server has no board logic. It checks the request, then gives each tool call to `dispatch`. The main
process (`index.ts`) connects `dispatch` to the coordinator for friday's sessions, and to the board tools on
the open board (or the board an outside agent names) for outside agents. All changes go through the same compare-and-set path as the page
(`BoardStore.patch`, see board-model.md).

## 3. The tools

`tools/list` on the server is the source of truth. This table is a copy.

| Tool | Reads only | Input | Result (JSON text) |
| --- | --- | --- | --- |
| `board_read` | yes | `boardId?: string`; `focus?: string[]` (up to 200 element ids to put first) | The compact scene: `rev`, elements with id, type, label, geometry, parent, arrow connections, and facts about freehand marks. |
| `board_snapshot` | yes | `boardId?: string`; `ids?: string[]` (up to 200); or `x`, `y`, `width`, `height` | `{ region, pixels, scale }` and one PNG image of that region, at most 800 px on its long side. Without ids or a region: the whole board. |
| `board_apply_patch` | no | `boardId?: string`; `baseRev: integer ≥ 0` (required); `put?: Element[]` (up to 500); `del?: string[]` (up to 500 ids); `summary?: string` (up to 200 characters) | `{ rev, applied: { put, del }, conflicts: [{ id, current }], hint?, layout? }` |
| `board_add_note` | no | `boardId?: string`; `text: string` (1 to 2000 characters); `near?: string` (an element id); `x?: number`; `y?: number` | `{ id, rev }` of the new text element. |
| `board_add_files` | no | `boardId?: string`; `paths: string[]` (1 to 20: absolute, `~/`, or relative to the board's project folder); `near?: string`; `x?: number`; `y?: number` | `{ rev, added: [{ path, id, type, fileId?, notebookId?, pages?, previews? }], skipped: [{ path, reason }] }`. Each file goes through the page's import, the one a drop uses (`renderer/boards/agentImport.ts`): documents become file cards with page previews, images image elements, `.ipynb` files notebook cards opened in place. Only readable regular files up to 200 MB. One row, in free space at the view's centre unless near or x, y is given; one undo step. An error when nothing was added. |
| `link` | no | `elementIds: string[]` (1 to 100); `role?: "mentions" \| "about"` | `{ linked, missing? }` |

`Element` is an object with `id` (required, 1 to 128 characters) and these optional fields: `type` (one of
rectangle, ellipse, diamond, arrow, line, freedraw, text; required for a new element), `x`, `y`, `width`,
`height`, `text` (up to 4000 characters), `containerId` (for a text: the shape it is the label of; it wraps to
that shape, centres in it, and moves and deletes with it), `points` (up to 2000 `[x, y]` pairs, relative to x and y),
`strokeColor`, `backgroundColor`, `startBinding` and `endBinding` (for an arrow, see below), `groupIds`. Other
fields are also accepted. An existing id updates only the fields you give. A new id creates an element.

What friday keeps and checks in a patch:

- **Bindings.** An arrow end is bound to a shape with `{ elementId, fixedPoint: [fx, fy], mode: "orbit" | "inside" }`.
  `fixedPoint` is the focus point as a fraction of the shape's box. The bound end follows the shape when a person
  moves it. A binding is kept only when `elementId` is a rectangle, diamond, ellipse or text that is on the board
  after the patch (a shape in the same patch counts). Any other binding (the id is missing, deleted, an arrow, or the
  arrow itself) is dropped, and the end is free. `null` frees an end. If a patch does not give a binding, the
  stored one stays. A bound `orbit` end is placed where the canvas places it: on the line toward the other end, a
  small gap outside the shape's outline (`coordinator/arrows.ts`). So points may run centre to centre, and an arrow
  bound to a shape the patch moves is placed again.
- **Layout check.** When a patch puts elements, the result has `layout`: `{ ok: true }`, or `{ ok: false, problems,
  next }`. Each problem has `rule`, the `ids` it is between, `what`, `distance` and `min` where they apply, and a
  `fix`. The rules are the seed builder's (`renderer/boards/seeds/layoutCheck.ts`): `overlap`, `gap` (40 units
  between parts), `inset` (24 from text to its box edge), `overflow` (text bigger than its box), `covered` (an arrow
  over a box's label), `clear` (an arrow over or within 24 units of a shape it does not join), `heads` (two
  arrowheads within 20 units), `label`, `line` and `unbound`. Only problems that involve what the patch touched are
  reported, at most 12. A new drawing (3 or more new shapes), or one with problems, also gets `snapshot`: a request
  to look once with `board_snapshot`.
- **Groups.** `groupIds` is a list of up to 32 strings, from the outermost group to the innermost. Elements with the
  same id move and select together. A patch that does not give `groupIds` keeps the stored list.
- **Text size.** A text keeps the `width` and `height` you give. The main process has no fonts, so it estimates
  a size only for a text that has none (a new text, or an edited text with no size in the patch). The page measures
  every text with its own fonts when it opens a board and when an agent changes it, so a person sees the real size.
  For text that must sit exactly (a label centred in a card), give `width` and `height` that you measured, or
  put the text in a shape with `containerId`.
- **Seed.** `seed` (a number) sets the hand-drawn jitter. Give the stored `seed` to make a copy that is drawn the same.

### 3.1 Make a board (outside agents)

`board_create` and `project_board_create` make a new board. friday's own chats do not have them: a chat already
has its board. A call needs no board, so it works when no board is open in friday.

| Tool | Input | Result (JSON text) |
| --- | --- | --- |
| `board_create` | `title?: string` (up to 800 characters, cut to 200; default "Untitled") | `{ board: { id, title, rev, projectId } }`. `projectId` is null. |
| `project_board_create` | `path: string` (the absolute path of an existing folder, up to 4096 characters); `title?: string` (default: the folder name) | `{ board, project: { id, title, rootPath, git, branch, repoKey } }` |

`project_board_create` runs the same code as "New project board…" in friday (`projects/createBoard.ts`). The project for
a folder is made the first time and found again after that, so a second board in the same folder joins the same
project. The board's activity line is "Project board in <path>". A path that is relative, missing or a file gives an
error result, and nothing is made.

A new board is not opened in friday, so the person's open board does not change. The sidebar lists it at once. To draw
on it, pass its `id` as `boardId` to `board_read`, `board_apply_patch` and `board_add_note`. Without `boardId` a
call acts on the board named by `X-Friday-Board`, else on the board open in friday (section 6). friday's own chats
ignore `boardId`.

```
board_create { title: "Queue" }                    -> { board: { id: "0mwv…", rev: 0 } }
board_apply_patch { boardId: "0mwv…", baseRev: 0, put: [ … ] }
```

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

The shim finds the file in friday's user data folder: `friday` for the installed app, `friday-dev` when the shim is a dev
build's `dist/board-mcp.mjs` (dev runs keep their own data). To use a different folder, give `--user-data <dir>` or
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

**Which board an outside call acts on.** If the tool call has `boardId`, the call acts on that board. If not and the
request has `X-Friday-Board`, the call acts on that board. If neither, the call acts on the board that is open in
friday. To set the board for the shim, give
`--board <boardId>` or set `FRIDAY_BOARD`.

## 7. Connect an outside agent

Use an absolute path. Start friday before the agent.

### Claude Code

Development build (after `bun run --filter @friday/desktop build`):

```sh
claude mcp add friday-board -- node <abs path>/apps/desktop/dist/board-mcp.mjs
```

Packaged app (no Node.js necessary; friday's own binary runs the shim as Node.js):

```sh
claude mcp add friday-board --env ELECTRON_RUN_AS_NODE=1 --   /Applications/friday.app/Contents/MacOS/friday   /Applications/friday.app/Contents/Resources/app.asar.unpacked/dist/board-mcp.mjs
```

To allow the tools without a prompt, add the permission rule `mcp__friday-board` (all tools of the server)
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
- The tools change boards. They cannot read or write files, and they cannot run commands.
- `project_board_create` makes a project row for a folder, and so friday reads that folder's git settings (origin URL
  and first commit). It does not write to the folder. Any process that has the token can name any folder of your user.

# The coordinator: one agent session per board, on the person's own harness

Status: backend only, on `feat/coordinator` (FRID-22). friday has no AI UI: the app looks and works like main. The backend is here for a future UI, which calls the internal API in §3.
Code: `apps/desktop/src/main/agents/` (adapters, agent host), `apps/desktop/src/main/coordinator/` (store, service, board tools), `apps/desktop/src/main/mcp/` (the friday-board MCP server, docs/board-mcp.md), `apps/desktop/src/main/providers/` (the registry).

## 1. Start with one turn

John has the board "Queue design" open. A future UI calls the service: "Why does this retry 3 times? Put a note next to it.", with the "Consumer" rectangle selected.

1. The caller calls `CoordinatorService.send({ boardId, text, selection: ['consumer'] })`.
2. Main finds (or creates) the board's coordinator session: a `sessions` row, kind `coordinator`, tied to the board. It writes the user message (`messages`), a turn (`runs`, kind `turn`, `base_rev` = the board's rev) and a link from the message to the selected rectangle (`links`, role `selection`).
3. Main asks the agent host (a utility process) to run the turn. The host owns one live harness session per board: for Claude, an Agent SDK `query()` with streaming input, pointed at John's own `claude` binary (`pathToClaudeCodeExecutable`), so John's own login and plan are used. The session's options name one MCP server, `friday-board`: its URL, the per-launch token and an `X-Friday-Session` header with the session id.
4. Claude lists the server's tools and calls `mcp__friday-board__board_read`. The claude binary sends the call over HTTP to friday's board server in main. The session header tells main that the call is from this session, so main records it as a tool call of the run. Main reads the scene and answers with a compact scene plus geometry facts.
5. Claude calls `board_add_note`. Main writes a text element through `BoardStore.patch`, the same compare-and-set path the page uses, with actor `agent`. Main sends the patch to the page on `boards.external`, and the page applies it as its own undo step. Main records the tool call (`tool_calls`, `scene_rev`) and a link from the tool call to the new note (role `created`).
6. Text streams back as deltas. Main coalesces them and stores the assistant message.
7. The `result` message ends the turn: main sets the run's `end_rev`, status and usage (tokens, cost).

```mermaid
sequenceDiagram
  participant U as Caller (a future UI)
  participant M as Main (service, board server, friday.db)
  participant H as Agent host (utility process)
  participant C as claude binary (John's login)
  participant P as Page (canvas)
  U->>M: CoordinatorService.send
  M->>M: session, user message, run (base_rev), selection links
  M->>H: turn (mcp: url, token, X-Friday-Session)
  H->>C: SDK query (stream-json over stdio)
  C->>M: HTTP tools/call board_add_note (friday-board)
  M->>M: BoardStore.patch (CAS), tool_call, link
  M-->>P: boards.external (one undo step)
  M-->>C: tool result
  C-->>H: deltas, result
  H-->>M: events
  M-->>U: ChatEvent (deps.emit)
```

An outside agent (Claude Code in a terminal, Codex, Cursor) uses the same server through a stdio shim, with no session header. Its call edits the board on the same path and records no run (docs/board-mcp.md).

## 2. Parts and who owns what

| Part | File | Job |
| --- | --- | --- |
| Contract | `main/agents/protocol.ts` | `ProviderSessionFactory`, `ProviderSession`, `ProviderEvent`, `SessionSink`, `BoardMcpAccess`, host messages |
| Board MCP server | `main/mcp/server.ts`, `main/mcp/tools.ts`, `main/mcp/shim.ts` | the tools, their schemas, the HTTP transport, token, discovery file, stdio shim |
| Claude adapter | `main/agents/claude.ts` | Agent SDK, t3code's ClaudeAdapterV2 options, `mcpServers: { 'friday-board': { type: 'http' } }` |
| Codex adapter | `main/agents/codex.ts` | `codex app-server` JSON-RPC; `mcp_servers.friday-board` in the thread config. Off unless `FRIDAY_ENABLE_CODEX=1`: with the flag unset nothing detects, lists or spawns codex |
| Agent host | `main/agents/host.ts` | utility process entry; one ProviderSession per board |
| Store | `main/coordinator/store.ts` | sessions, messages, runs, tool_calls, links rows |
| Service | `main/coordinator/service.ts` | turns, approvals, board tool calls, recovery on boot, events |
| Board tools (work) | `main/coordinator/boardTools.ts`, `shared/geometry.ts` | board_read scene + facts, apply_patch, add_note, link |
| Provider registry | `main/providers/registry.ts` | detect, status, sign in, sign out |

## 3. The internal API

Bridge version 8 (features `['boards', 'providers', 'projects', 'coordinator']`) gives the page `window.fridayDesktop.coordinator` for AI step 1: `open(boardId)` → `ChatSnapshot`, `send({ boardId, text, selection? })` → `{ runId }`, `interrupt(boardId)`, and `onEvent(fn)` for every board's `ChatEvent`s (filter by `boardId`). Main wires it in `coordinator/ipc.ts`; `ServiceDeps.emit` sends on `CHANNELS.coordinator.event`. The page also keeps `boards.onExternalChange`, which applies an edit from an agent to the canvas. The bridge calls these two typed objects in main (`src/main/index.ts` makes both, lazily):

| Object | Calls | Events |
| --- | --- | --- |
| `CoordinatorService` (`agent()`) | `open(boardId)` → `ChatSnapshot`; `send({ boardId, text, selection? })`; `interrupt(boardId)`; `answer({ approvalId, decision })`; `configure({ boardId, provider?, model?, permissionMode? })`; `models(provider)`; `settings()` / `setSettings()`; `close(boardId)` | `deps.emit(ChatEvent)` (no listener today), `deps.emitScene(SceneEvent)` (sent to the page on `boards.external`) |
| `ProviderRegistry` (`registry()`) | `list()`, `check(id)`, `login(id)`, `logout(id)`, `launch(id)` | `changed`, `terminalData`, `terminalExit` hooks (no listener today) |

The types (`ChatEvent`, `ChatSnapshot`, `ProviderStatus`, `ApprovalDecision` and the rest) stay in `src/bridge/types.d.ts`, so a UI can use them without a change. Approvals use a callback: the harness's `canUseTool` reaches `onHostApproval`, which waits for `answer()`.

### Step 1: the tool set

A board's coordinator has `COORDINATOR_TOOLS` (`coordinator/service.ts`): `board_read`, `board_apply_patch` and Claude's `Agent` (Task) tool. No shell, file or web tools. The Claude adapter gets them as `OpenOptions.tools`: `allowedTools` lists exactly the two MCP tools and `Agent`, `tools: ['Agent']` is the whole built-in set (a Task subagent inherits it), `disallowedTools` hides the other friday-board tools, `strictMcpConfig` ignores other MCP servers, and `canUseTool` denies anything else. `runBoardTool` refuses any other board tool from a coordinator session with an error. `ServiceDeps.coordinatorTools: null` restores every board tool (the project-board tests use it for `delegate`, a later step).

- The prompt is `COORDINATOR_INSTRUCTIONS` (`coordinator/instructions.ts`): answer about the selection, or change the board with one patch, drawn by the friday-diagramming rules.
- `send` appends the selection: the ids, then one line per element: `- consumer: rectangle "Consumer", x 0, y 0, 160 × 80`.
- A Task subagent is one run (kind `subagent`, `parentRunId` = the turn) per call id, though Claude reports it twice. It ends when its tool call finishes, or at the latest when the turn does.
- `FRIDAY_AGENT_FAKE=step1` replays a full step-1 turn for the panel's e2e; `FRIDAY_AGENT_FAKE_DELAY_MS` sets its pace (0: at once).

## 4. Rules

- friday's own tables are the truth. friday never reads `~/.claude/projects` or `~/.codex/sessions` at run time.
- `sessions.provider_resume` holds `{ native: NativeResume, model, permissionMode }`. Only the adapter reads `native`.
- A run that was running when friday quit is marked `interrupted` at the next launch (t3code `ProviderRuntimeRecoveryService.ts`).
- Default permission mode `ask`: board tools and read-only tools run; shell commands and file writes ask the caller (allow once, always for this session, deny).
- The board tools have one implementation: the friday-board server. The adapters list them from the server; nothing else lists them.
- `CLAUDE_CODE_ENTRYPOINT` is unset unless the setting is on.
- Tests never run a model: fake binaries and the fake adapter replay recorded streams.

## 5. What t3code's code gave us, file by file

Every t3code line below is at `ccf6ef55` (MIT), read against this implementation.

| Idea we took | t3code | friday |
| --- | --- | --- |
| The SDK points at the person's own binary | `ClaudeAdapterV2.ts:1221`, `:2624` (`pathToClaudeCodeExecutable`) | `agents/claude.ts`: `options.pathToClaudeCodeExecutable = OpenOptions.executable` |
| Streaming input keeps one CLI alive per session | `ClaudeAdapterV2.ts:2012-2050` (`setModel`, `setPermissionMode`), `:2174` (`interrupt`) | `agents/claude.ts`: one `query()` over a message queue; `turn`/`interrupt`/`setModel`/`setPermissionMode` |
| friday makes the session id, resume by id | `:14776` (`allocateSessionId`), `:14809` (`resumeThread`), `:2516-2524` (`{ sessionId }` new vs `{ resume }`) | `openClaude`: `sessionId = resume?.sessionId ?? randomUUID()`, and `resume` vs `sessionId` in the options |
| Permission modes as a table | `:3639-3660` | `permissionModeFor()`: ask → `default`, accept-edits → `acceptEdits`, full-access → `bypassPermissions` + `allowDangerouslySkipPermissions` |
| `canUseTool` installed in every mode | `:1600-1601` | `options.canUseTool` always, answered by `sink.approve` |
| Board tools as an MCP server, pre-approved | `:2782-2806` (`allowedTools`, `mcpServers`) | the friday-board HTTP server, `allowedTools: ['mcp__friday-board']` |
| System prompt preset plus our instructions | `:2628` | `systemPrompt: { type: 'preset', preset: 'claude_code', append }` |
| A lost native session starts fresh with a handoff | `:410`, `:1945-1965`; `ProviderTurnStartService.ts:1788-1800`, `:1372` (`full_thread_summary`) | `SessionLostError`, the retry in `CoordinatorService.drive`, `handoff()` |
| A run orphaned by a restart is interrupted | `ProviderRuntimeRecoveryService.ts` | `CoordinatorStore.recover()`, called at launch |
| Codex as `codex app-server` JSON-RPC | `CodexAdapterV2.ts:2218`, `:8270`, `:8329`, `:7892`, `:3304` | `agents/codex.ts` |
| Codex gets the same tools over MCP | `:1700-1750` (`mcp_servers.<name> = { url, http_headers }`) | the same friday-board server, in `mcp_servers.friday-board` |
| Runtime policy → approval + sandbox | `:850-900` | `agents/codex.ts` `policyFor()` |

## 6. What differs, and why

- **The adapter lives in a utility process, not a backend server.** t3code spawns a whole Node server from Electron (`DesktopBackendConfiguration.ts:570-580`); friday has no server, so `agents/host.ts` runs under `utilityProcess.fork`. Same reason (an adapter must not share the window's thread), much less machinery.
- **One board server for every harness.** t3code gives Claude an in-process SDK server and Codex an HTTP one. friday has one HTTP server in main, so friday's own session, Codex and outside agents call the same code.
- **friday's own tables are the only store.** t3code keeps a projection database plus a 24-hour event log; friday already has `sessions/messages/runs/tool_calls/links` (docs/board-model.md §6) and writes straight into them.
- **A board revision is the checkpoint.** t3code uses hidden git refs (`GitVcsDriver.ts:1201`) to undo a run. A friday board has its own `rev`, so `runs.base_rev`/`end_rev` and the scene log already say what a run changed, and the page applies the agent's patch as one undo step.
- **One app-server child per session.** t3code shares one Codex app-server across threads; friday keeps one session per board, so per-process `initialize` keeps `SessionLostError` and `close()` simple.
- **Tests double the adapter, not the binary.** friday's `agents/fake.ts` replays turns at the adapter seam and calls the real board server over HTTP, so the service, the database, the server and the board tools all run in the unit tests and nothing is spent.
- **No steering or rollback yet.** t3code's steer/rollback/fork have no friday caller; interrupt is the one that exists.

# The coordinator: one chat per board, on the person's own harness

Status: in progress on `feat/coordinator` (FRID-22), stacked on `feat/providers` (#8).
Code: `apps/desktop/src/main/agents/` (adapters, agent host), `apps/desktop/src/main/coordinator/` (store, service, board tools), `apps/desktop/src/renderer/chat/` (the panel).

## 1. Start with one turn

John has the board "Queue design" open. He selects the "Consumer" rectangle and types in the chat panel on the right: "Why does this retry 3 times? Put a note next to it."

1. The page calls `coordinator.send({ boardId, text, selection: ['consumer'] })`.
2. Main finds (or creates) the board's coordinator session: a `sessions` row, kind `coordinator`, tied to the board. It writes the user message (`messages`), a turn (`runs`, kind `turn`, `base_rev` = the board's rev) and a link from the message to the selected rectangle (`links`, role `selection`).
3. Main asks the agent host (a utility process) to run the turn. The host owns one live harness session per chat: for Claude, an Agent SDK `query()` with streaming input, pointed at John's own `claude` binary (`pathToClaudeCodeExecutable`), so John's own login and plan are used.
4. Claude calls `mcp__friday__board_read`. The SDK routes the call to the in-process MCP server (`createSdkMcpServer`) in the host; the host asks main; main reads the scene and answers with a compact scene plus geometry facts.
5. Claude calls `board_add_note`. Main writes a text element through `BoardStore.patch`, the same compare-and-set path the page uses, with actor `agent`. Main sends the patch to the page, which applies it as its own undo step. Main records the tool call (`tool_calls`, `scene_rev`) and a link from the tool call to the new note (role `created`).
6. Text streams back as deltas. Main coalesces them and stores the assistant message.
7. The `result` message ends the turn: main sets the run's `end_rev`, status and usage (tokens, cost).

```mermaid
sequenceDiagram
  participant P as Page (chat panel, canvas)
  participant M as Main (coordinator service, friday.db)
  participant H as Agent host (utility process)
  participant C as claude binary (John's login)
  P->>M: coordinator.send
  M->>M: session, user message, run (base_rev), selection links
  M->>H: turn
  H->>C: SDK query (stream-json over stdio)
  C-->>H: mcp_message tools/call board_add_note
  H->>M: tool
  M->>M: BoardStore.patch (CAS), tool_call, link
  M-->>P: scene event (one undo step)
  M-->>H: tool answer
  C-->>H: deltas, result
  H-->>M: events
  M-->>P: chat events
```

## 2. Parts and who owns what

| Part | File | Job |
| --- | --- | --- |
| Contract | `main/agents/protocol.ts` | `ProviderSessionFactory`, `ProviderSession`, `ProviderEvent`, `SessionSink`, host messages |
| Board tool definitions | `main/agents/boardTools.ts` | names, descriptions, zod input shapes, shared by both harnesses |
| Claude adapter | `main/agents/claude.ts` | Agent SDK, t3code's ClaudeAdapterV2 options |
| Codex adapter | `main/agents/codex.ts`, `main/agents/mcpHttp.ts` | `codex app-server` JSON-RPC; board tools over a local MCP endpoint. Off unless `FRIDAY_ENABLE_CODEX=1`: friday ships Claude Code only, and with the flag unset nothing detects, lists or spawns codex |
| Agent host | `main/agents/host.ts` | utility process entry; one ProviderSession per chat |
| Store | `main/coordinator/store.ts` | sessions, messages, runs, tool_calls, links rows |
| Service | `main/coordinator/service.ts` | turns, approvals, recovery on boot, events to the page |
| Board tools (work) | `main/coordinator/boardTools.ts`, `shared/geometry.ts` | board.read scene + facts, apply_patch, add_note, link |
| Panel | `renderer/chat/*` | the chat panel, picker, approvals, hover highlight |

## 3. Rules

- friday's own tables are the truth. friday never reads `~/.claude/projects` or `~/.codex/sessions` at run time.
- `sessions.provider_resume` holds `{ native: NativeResume, model, permissionMode }`. Only the adapter reads `native`.
- A run that was running when friday quit is marked `interrupted` at the next launch (t3code `ProviderRuntimeRecoveryService.ts`).
- Default permission mode `ask`: board tools and read-only tools run; shell commands and file writes ask the person (allow once, always for this session, deny).
- `CLAUDE_CODE_ENTRYPOINT` is unset unless the person turns on the setting.
- Tests never run a model: fake binaries replay recorded streams.

## 4. What t3code's code gave us, file by file

Every t3code line below is at `ccf6ef55` (MIT), read against this implementation.

| Idea we took | t3code | friday |
| --- | --- | --- |
| The SDK points at the person's own binary | `ClaudeAdapterV2.ts:1221`, `:2624` (`pathToClaudeCodeExecutable`) | `agents/claude.ts`: `options.pathToClaudeCodeExecutable = OpenOptions.executable` |
| Streaming input keeps one CLI alive per chat | `ClaudeAdapterV2.ts:2012-2050` (`setModel`, `setPermissionMode`), `:2174` (`interrupt`) | `agents/claude.ts`: one `query()` over a message queue; `turn`/`interrupt`/`setModel`/`setPermissionMode` |
| friday makes the session id, resume by id | `:14776` (`allocateSessionId`), `:14809` (`resumeThread`), `:2516-2524` (`{ sessionId }` new vs `{ resume }`) | `openClaude`: `sessionId = resume?.sessionId ?? randomUUID()`, and `resume` vs `sessionId` in the options |
| Permission modes as a table | `:3639-3660` | `permissionModeFor()`: ask → `default`, accept-edits → `acceptEdits`, full-access → `bypassPermissions` + `allowDangerouslySkipPermissions` |
| `canUseTool` installed in every mode | `:1600-1601` | `options.canUseTool` always, answered by `sink.approve` |
| Board tools as an in-process MCP server, pre-approved | `:2782-2806` (`allowedTools`, `mcpServers`) | `agents/boardTools.ts` + `createSdkMcpServer`, `allowedTools: mcp__friday__*` |
| System prompt preset plus our instructions | `:2628` | `systemPrompt: { type: 'preset', preset: 'claude_code', append }` |
| A lost native session starts fresh with a handoff | `:410`, `:1945-1965`; `ProviderTurnStartService.ts:1788-1800`, `:1372` (`full_thread_summary`) | `SessionLostError`, the retry in `CoordinatorService.drive`, `handoff()` |
| A run orphaned by a restart is interrupted | `ProviderRuntimeRecoveryService.ts` | `CoordinatorStore.recover()`, called at launch |
| Codex as `codex app-server` JSON-RPC | `CodexAdapterV2.ts:2218`, `:8270`, `:8329`, `:7892`, `:3304` | `agents/codex.ts` (Subagent 1; its citations are in the report) |
| Codex gets the same tools over MCP | `:1700-1750` (`mcp_servers.<name> = { url, http_headers }`) | `agents/mcpHttp.ts`: a token-guarded local endpoint |
| Runtime policy → approval + sandbox | `:850-900` | `agents/codex.ts` `policyFor()` |

## 5. What differs, and why

- **The adapter lives in a utility process, not a backend server.** t3code spawns a whole Node server from Electron (`DesktopBackendConfiguration.ts:570-580`); friday has no server, so `agents/host.ts` runs under `utilityProcess.fork`. Same reason (an adapter must not share the window's thread), much less machinery.
- **friday's own tables are the only store.** t3code keeps a projection database plus a 24-hour event log; friday already has `sessions/messages/runs/tool_calls/links` (docs/board-model.md §6) and writes straight into them. No projections, no outbox: a turn is a handful of short writes.
- **A board revision is the checkpoint.** t3code uses hidden git refs (`GitVcsDriver.ts:1201`) to undo a run. A friday board has its own `rev`, so `runs.base_rev`/`end_rev` and the scene log already say what a run changed, and the page applies the agent's patch as one undo step.
- **One app-server child per chat.** t3code shares one Codex app-server across threads; friday keeps one session per board, so per-process `initialize` keeps `SessionLostError` and `close()` simple.
- **Tests double the adapter, not the binary.** t3code records real streams and replays them through its query runner; friday's `agents/fake.ts` is selected with `FRIDAY_AGENT_FAKE` and replays turns at the same seam, so the host, the service, the database, the board tools, the canvas and the panel all run in the e2e and nothing is spent.
- **No steering or rollback yet.** t3code's steer/rollback/fork have no friday UI to drive them; interrupt is the one that does.

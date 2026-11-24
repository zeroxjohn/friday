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
| Codex adapter | `main/agents/codex.ts`, `main/agents/mcpHttp.ts` | `codex app-server` JSON-RPC; board tools over a local MCP endpoint |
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

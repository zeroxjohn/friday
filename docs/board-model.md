# The friday board model

Status: implemented for the drawing (storage, the boards sidebar). The AI tables exist and are empty.
Code: `apps/desktop/src/main/boards/` (schema, store, IPC), `apps/desktop/src/renderer/boards/sync.ts`, `apps/desktop/src/shared/zorder.ts`.

## 1. Start with one board

John has a board, "Queue design". It has 42 shapes. One rectangle says "Consumer". An arrow goes from "Producer" to "Consumer", and the arrow is bound to both shapes.

Later, the board also has a chat with a coordinator (the "captain"):

1. John selects the "Consumer" rectangle and writes: "Why does this retry 3 times?"
2. The captain reads the board and answers. Its answer points at the same rectangle.
3. The captain starts a subagent, "Check the retry config". The subagent runs in John's own Claude Code, with John's own login.
4. The subagent calls a tool, `board.patch`. The tool adds a note next to the rectangle: "Retries: 3, from config/queue.ts".
5. The note points back to the run that made it. John clicks the note and sees the run and the tool call.

Then John deletes the rectangle. The message from step 1 must still say what it pointed at. If John presses undo, the link must work again.

So a board is two things that refer to each other:

- **a drawing**: elements, their order, and a revision number;
- **a session**: messages, runs (the crew), tool calls, and the harness that ran them.

This document says how friday stores both, and why.

## 2. What must be true

These requirements come from the example, from the Ramp Glass whiteboard model (blueprint D30) and from FRID-6 (one Durable Object per board, R2 snapshots).

| # | Requirement | Why |
| --- | --- | --- |
| R1 | A crash or a power cut never loses more than the last few hundred ms of drawing. | The board saves itself. There is no "Save" to forget. |
| R2 | A 2,000-element board opens and switches in well under 100 ms. | Boards are tools, not documents you wait for. |
| R3 | A change is a small patch against a revision. Two writers merge per element. | Agents will edit the board while John draws (D30). |
| R4 | A link from a message to a shape survives the shape's deletion, and works again after undo. | Step 5 and the delete in section 1. |
| R5 | A session can belong to one board, or to no board. | AI work is "tied to a board or independent of it". |
| R6 | The history is a log that can be cut into a snapshot plus later events. | A Durable Object replays events after a snapshot; R2 stores snapshots. |
| R7 | One board can leave the machine as one file. | Share, export, back up. |
| R8 | friday stores no provider secret. The CLI owns its login. | "Bring your own harness / subscription." |

## 3. The entities

| Entity | What it is | Key fields |
| --- | --- | --- |
| **Board** | The unit John sees in the sidebar. | id, title, created/updated time, `rev`, element count, last activity line, viewport, thumbnail, `deleted_at` (trash) |
| **Scene** | The board's drawing at a revision: the live elements in z-order. Not a table: it is the rows of `elements` where `deleted = 0`, plus `boards.rev`. | rev |
| **Element** | One shape, in friday's own model (`canvas/types.ts`), stored as JSON. Arrow bindings, text, points: all fields pass through unchanged. | (board_id, id), `z` key, `rev` of its last change, `deleted` |
| **Board event** | One entry of the append-only log: a scene patch, a rename, a create, a trash. | global `seq`, board_id, `rev`, type, actor, command_id |
| **Session** (thread) | A conversation. `coordinator` is the board's captain chat. `run` is a subagent's own conversation. `board_id` NULL = independent. | id, board_id?, kind, parent_session_id, provider binding, provider resume cursor |
| **Message** | One chat message, in order. | session_id, seq, role, content (JSON), run_id |
| **Run** | One unit of AI work: a coordinator turn or a subagent. `parent_run_id` makes the crew tree. Records the scene rev at start and end. | session_id, parent_run_id, ordinal, kind, status, `base_rev`, `end_rev`, provider_ref |
| **ToolCall** | One tool call in a run, with input and output. A board tool records the `scene_rev` it produced. | run_id, message_id, name, input, output, status, scene_rev |
| **Link** (anchor) | A typed edge between a message, run or tool call and an element (either direction). The anchor keeps a copy of what the target looked like. | from (kind, id), to (kind, id), role, anchor {bounds, type, text excerpt, rev} |
| **ProviderBinding** | A configured harness: "Claude Code at /opt/homebrew/bin/claude, config dir ~/.claude". No secrets. | provider, label, executable, config_dir, settings |

```mermaid
erDiagram
  BOARD ||--o{ ELEMENT : "scene (rows, tombstones kept)"
  BOARD ||--o{ BOARD_EVENT : "append-only log"
  BOARD |o--o{ SESSION : "coordinator, or none (independent)"
  SESSION ||--o{ MESSAGE : "in seq order"
  SESSION ||--o{ RUN : "turns and subagents"
  RUN |o--o{ RUN : "parent_run_id (crew tree)"
  RUN ||--o{ TOOL_CALL : "calls"
  PROVIDER_BINDING |o--o{ SESSION : "runs on"
  PROVIDER_BINDING |o--o{ RUN : "runs on"
  BOARD ||--o{ LINK : "scoped to"
  LINK }o--|| ELEMENT : "to or from (by id)"
  LINK }o--o| MESSAGE : "from or to"
  LINK }o--o| RUN : "from or to"
  LINK }o--o| TOOL_CALL : "from or to"
```

## 4. Three ways to store it

All three options use SQLite in WAL mode for whatever is a database. SQLite ships inside Electron 45 as `node:sqlite` (SQLite 3.54.1, FTS5 included), so there is no native module to rebuild. t3code made the same choice (`apps/server/src/persistence/Sqlite.ts`).

**A. One library database for every board.** `userData/friday.db`. Every row has `board_id`. A board is a partition of the database.

**B. One package per board.** Each board is its own SQLite file (or a folder with `scene.sqlite` and `chat.sqlite`), plus a small index database for the sidebar. The index is a cache: friday can rebuild it by scanning the board files.

**C. Files plus an index.** Each board is a JSON snapshot (`board.json`) plus an append-only `ops.jsonl`. A small index file or database lists the boards.

Each option has two variants for the drawing:

- **event-sourced**: the log is the truth. The current scene is a projection that friday can rebuild from the log.
- **snapshot plus log**: the current scene (one row per element) is the truth. The log is a journal for replay, sync and audit, and friday prunes it after a snapshot covers it.

### Comparison

| | A. one library DB | B. one SQLite package per board | C. JSON files + index |
| --- | --- | --- | --- |
| **Crash safety** | Good. One transaction writes the patch, the element rows, the event and the board row. WAL with `synchronous=NORMAL`: an app crash loses nothing; a power cut can lose the last commits, without corruption. | Good, same as A per file. But a change that touches a board and the index (rename, delete) is two transactions in two files. The index can drift; friday must repair it. | Weak. Each write needs a temp file, fsync and rename. A snapshot and the log can disagree after a crash. friday must write that recovery code itself. |
| **Large boards** | Good. A patch writes only the changed rows. Open reads 2,000 rows by an index in about 2 ms (measured, section 8). | Same as A. Opening a board also opens a file (about 1 ms). | Poor for snapshots: one changed shape rewrites the whole JSON, or the log grows until a compaction rewrites it. Open must replay the log. |
| **Export, share, portability** | Needs an export step: copy one board's rows into a new file. friday needs that step anyway, to strip local paths and private chat before a share. | Best. The board file is the board. But a raw copy also carries the chat and the provider paths, so a safe share still needs an export step. Raw SQLite files in iCloud or Dropbox folders can corrupt with WAL. | Good for the snapshot. The log and the chat make it more than one file. |
| **Sync to a Durable Object** | Good. The DO for board X takes `board_events WHERE board_id = X` after a cursor. The DO's own SQLite can use the same table shapes. | Very good: one file maps to one DO. | Good: the ops file is already a log. |
| **Chat, crew and tool history** | Best. Sessions, runs, tool calls and links are tables in the same database. A session with `board_id = NULL` is independent (R5). One transaction can write a tool call, its scene patch and its link. | Workable. A tied session lives in the board file. An independent session needs a second home (the index database). Moving a session between the two is a copy between files. | Poor. Chat history needs its own files, or a database next to the files. Queries across them need code. |
| **Cross-links stay valid** | Best. A link and its element are in one database. Elements are tombstoned, never deleted, so a link always resolves. A link to another board's element is a normal row. | Inside one board: as A. Across boards: the link holds a board id, and friday must open the other file to resolve it. | Every resolve reads a file. A deleted shape is gone from the snapshot unless the format keeps tombstones. |
| **Sidebar list (500 boards)** | One indexed query. | One query on the index (if it is current). | Read the index; repair it from 500 files if it is missing. |
| **Blast radius of damage** | One damaged file damages every board. Mitigation: periodic `VACUUM INTO` backups (not built). | One board. | One board. |
| **"A board is a user-visible file"** | No. Boards live in the library; export makes a file. | Yes, if the files go in ~/Documents. | Yes. |

### The choice: A, with snapshot plus log

friday stores every board in **one SQLite library** (`friday.db` in Electron's userData). The **scene is the current state, one row per element** (the snapshot). Next to it, **`board_events` is an append-only log** of every change, with a global `seq` and a per-board `rev`.

Why A:

1. **Links and sessions need one transaction space** (R4, R5). In the example, a tool call, its scene patch and the link from the new note to the run must commit together. In A this is one transaction. In B it is two files when the session is independent.
2. **t3code made the same call after two generations** (section 9). One database, rows keyed by a parent id, payload JSON beside indexed columns.
3. **Sync wants a per-board stream, not a per-board file** (R6). `board_events` already is that stream. The DO for a board is "events for board X after seq N" plus a snapshot.
4. **Portability is an export, in every option** (R7). Even with B, a share must strip private chat and local paths. So the board-file advantage of B is smaller than it looks.
5. **One schema, one migration path.** B needs the same migration run over hundreds of files, and a second schema for the index.

Why snapshot plus log, not pure event sourcing:

- Opening a board must not replay thousands of freehand strokes. The element rows are already the answer.
- Pure event sourcing makes the log permanent. A drawing log grows fast: one drawing session writes hundreds of patches. friday keeps the last 500 scene events per board and prunes older ones; the element rows are the snapshot they fold into.
- t3code keeps its projections as the durable state and its log as a 24-hour window (`apps/server/src/orchestration-v2/ProjectionMaintenance.ts:44`). friday keeps a longer window, because a board's log is also its sync and audit trail.

What A costs, and what friday does about it:

- **One file holds everything.** Add a periodic `VACUUM INTO` backup before AI data lands (not built yet).
- **A board is not a file John can see.** Export (⇧⌘S) writes a `.friday` file. This is a decision for John (section 11).

## 5. The drawing

### 5.1 Order: fractional keys

Each element row has a `z` key, a base-62 string. The board draws elements in key order. A key always fits between two others (`shared/zorder.ts`, after rocicorp/fractional-indexing and Excalidraw's `index`).

- Moving one shape to the front changes one key, not 2,000 positions. So two writers who reorder different shapes merge cleanly.
- Appends keep keys short: a 2,000-element board has 3-character keys, and 2,000 more appends keep them at 3.
- The editor does not know about keys. The sync layer compares the editor's array with the stored keys. The elements that kept their relative order (the longest increasing run) keep their keys; only the others get new keys.

### 5.2 The write path

The editor stays the only owner of the scene in the page. Elements are immutable, so a changed element is a new object. `BoardSync` compares the scene with what the library has, by object identity, and writes the difference.

```mermaid
sequenceDiagram
  participant E as Editor (page)
  participant S as BoardSync (page)
  participant M as main: boards IPC
  participant DB as friday.db
  E->>S: scene.version changed (emit, or 1 s tick)
  Note over S: wait 400 ms of quiet, at most 2 s
  S->>S: diff by identity: put (changed or re-keyed), del (gone)
  S->>M: boards.patch {id, baseRev, put, del, activity, commandId}
  Note over M: sender + origin check, then validate every element
  M->>DB: BEGIN IMMEDIATE
  M->>DB: upsert elements (rev = next), tombstone deletes
  M->>DB: insert board_events (scene.patched), update boards (rev, count, activity)
  M->>DB: COMMIT
  M-->>S: {rev, updatedAt, elementCount, activity, conflicts}
  S-->>E: (only on conflicts) take the stored elements
```

- **Debounce:** 400 ms after the last change, and at most 2 s while John keeps drawing.
- **Flush points:** before a board switch, an export, a duplicate, a delete, when the window hides, and before quit. Main asks the page to flush and waits up to 1 s (`before-quit` in `main/index.ts`).
- **Text being typed** is committed before a switch (`editor.commitText()`), so a half-typed label is saved.
- **An outside change** (an agent's board tool, applied in main and sent on `boards.external`) adopts the stored state only for the elements it put or deleted. The person's unsaved edits stay pending, so the next debounced write still sends them. Text being typed is committed first, unless the change deletes it.
- **View state** (scroll, zoom, thumbnail) is not part of the scene. It never bumps `rev` or writes an event.

### 5.3 Compare-and-set and per-element merge

`boards.patch` carries `baseRev`, the revision the writer last saw.

1. If `baseRev` equals the board's `rev`, every op applies. `rev` goes up by one.
2. If another writer moved the board on, friday checks each op. An element that nobody changed after `baseRev` (its row `rev <= baseRev`) takes the op. An element changed after `baseRev` refuses the op.
3. Refused ops come back as `conflicts`, with the stored element. The writer rebases: the page takes the stored element and redraws.
4. A retried `commandId` returns the first result and writes nothing (idempotency, as t3code's command receipts).

Today the person is the only writer, so conflicts do not happen. The rules exist so that an agent's `board.patch` tool can use the same path later. `test/boards.test.ts` proves them.

### 5.4 Deletes are tombstones

A deleted element keeps its row: `deleted = 1`, with its last data. This gives three things:

- A link to it still resolves: "this message pointed at a rectangle, which John deleted at rev 41".
- Undo brings back the same id. The link works again with no repair.
- A sync replica learns about the delete as a normal row change.

A later compaction can purge tombstones that no link references. It is not built.

## 6. The chat side (schema only)

These tables exist now and stay empty. No UI uses them.

- **Session** has `provider_resume`: the opaque resume cursor of the CLI session (Claude Code's session id, Codex's thread id). This is t3code's `provider_session_runtime.resume_cursor_json` idea.
- **Message** has its full content. friday keeps its own copy of the transcript. It does not read history back from `~/.claude/projects` or `~/.codex/sessions` at runtime (t3code section 5).
- **Run** has `base_rev` and `end_rev`: the scene revision when the run started and ended. That is a cheap checkpoint. "Show me what this run changed" is the events between the two revisions. Undo of a whole run uses the same events.
- **ToolCall** has `scene_rev`: the revision its board patch produced.
- **Link** has `anchor`: a JSON copy of the target (type, bounds, a text excerpt, rev). The link reads well even when the target is gone.
- **ProviderBinding** names a CLI and its config directory. It has no token, key or password column. Two accounts = two bindings with two config dirs (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), as t3code does.

Cascades: purging a board deletes its elements, events, links, and its tied sessions with their runs, messages and tool calls. An independent session (`board_id` NULL) is not touched. A duplicate copies the drawing only: the chat describes the original's history.

## 7. Board lifecycle

| Action | What happens |
| --- | --- |
| First run | friday creates `friday.db` and runs the migrations (`PRAGMA user_version`). The page adds the **friday architecture** board (below) and opens it. |
| Built-in boards | Once per library: the setting `seed:architecture` records that the library got the board, in the same transaction that creates it. A library without it (a new one, or a migrated one) gets the board added and opened at the next launch. A board added by an earlier build is shown once and marked. After the person deletes it, it never comes back; the ⋯ menu can still add one. Each built-in board has a version (`src/shared/seeds.ts`); the settings `seed:architecture:version` and `seed:architecture:rev` record the version the library got and the board's rev just after. When the version is newer, a copy still at that rev with its title unchanged is replaced in place (`BoardStore.reseed`, one scene event); an edited or renamed copy stays and the new one is added as "friday architecture (v2)". |
| Where | `~/Library/Application Support/friday/` for dev and packaged builds alike. Dev builds used to get `…/@friday/desktop` from the package name; at launch, friday copies that folder's `friday.db` (with `VACUUM INTO`, so what is still in the WAL comes along), its `Local Storage` (v0's autosave) and `prefs.json`/`window-state.json` across, only where the new folder has nothing yet. The old folder is left as it was (`src/main/userdata.ts`). Tests use `FRIDAY_USER_DATA`, and main refuses to start an e2e run (`FRIDAY_E2E`) without it; perf runs use `…/friday-perf`. Dev runs (`bun run dev`, `bun run start`) launch a clone of Electron.app named friday (`scripts/electron-app.mjs`), so the macOS menu bar says friday. |
| First run after v0 | The page finds v0's autosave in localStorage (`friday:board`). `boards.importAutosave` writes the board and the flag `autosave_imported` in one transaction, so a crash cannot import it twice. The page then moves the key to `friday:board:v0-backup`. |
| Create | ⌘N or + . A new empty board opens. |
| List | One query, newest first, with title, updated time, last activity, element count and a 72 px WebP thumbnail. |
| Open | The page flushes the current board, reads the new one as one JSON array (main joins the rows without parsing them), and loads it. The last open board reopens at launch. |
| Rename | Double-click the title, F2, or the context menu. 1–200 characters; whitespace is collapsed. |
| Duplicate | ⌘D on a row, or the context menu. One `INSERT … SELECT` copies the live elements with their keys. |
| Delete | Moves the board to the trash (`deleted_at`). A toast offers Undo. The Trash group in the sidebar can restore or delete forever. The trash empties itself after 30 days. |
| Import | ⌘O or a dropped file. A `.friday` or `.excalidraw` file becomes a new board. Nothing is replaced. |
| Export | ⇧⌘S writes the active board as a `.friday` v1 file. ⌘S saves now (the board saves itself anyway). |
| Architecture board | The sidebar's ⋯ menu → Add friday architecture board. |

### The friday architecture board

The board is not stored JSON. `src/renderer/boards/seeds/architecture.ts` draws it with a small layout builder (`seeds/diagram.ts`): `fit`, `box`, `frame`, `text` and `arrow(from, to)`. Every call makes ordinary friday elements: shapes with grouped labels, text in the hand font measured with the editor's own fonts, frames as rectangles (as Excalidraw frames import), and arrows bound at both ends. The board is built each time it is added, so when the architecture changes, edit that file and bump its version in `src/shared/seeds.ts`. It tells one story: you draw on the canvas, agents work through the friday-board MCP server, and both write compare-and-set patches to the board library; dashed parts are not built yet. `seeds/layoutCheck.ts` is the layout rule: at least 40 canvas units between boxes, between a text and a box it is not in, and between an arrow label and anything but its own arrow; 24 between a text and its box's edges; no monospace text; every arrow bound at both ends and at least 24 clear of every box it is not bound to. `test/layout-check.test.ts` proves each rule fails when broken; `test/boards-e2e.mjs` runs it on the board with the real fonts, and checks the upgrade of an unedited and an edited older copy. `node test/architecture-renders.mjs <dir> [dpr]` takes light and dark screenshots and prints any violation. Colours are friday's canvas palette plus Square Blue for the MCP server.

## 8. Measured

jxhn-station (Apple M4 Mac mini), `bun run --filter @friday/desktop perf`, dpr 1, 1920×1050 viewport.

Boards phase (two 2,000-element boards):

| Step | Time |
|---|---|
| Create (IPC + SQLite insert) | 24.8 ms, 23.3 ms |
| Open (IPC + SQLite read) | p50 3.1 ms, p95 4.5 ms |
| First open to first frame | 57.1 ms |
| Switch to first frame | p50 16.3 ms, p95 54.4 ms (n 20) |
| Save one changed element | 1.5 ms |
| Save 2,000 moved elements | 23.1 ms |

Canvas, back to back on the same machine (main 014f952, this branch, main again):

| Metric | main | branch | main |
|---|---|---|---|
| Median first frame | 315 ms | 321 ms | 316 ms |
| Idle memory, empty board | 412.6 MB | 418.7 MB | 411.9 MB |
| Idle memory, 2,000 elements | 463.7 MB | 469.3 MB | 463.5 MB |

Pan, draw and hover times did not change (render p50 1.5 ms with all 2,000 drawn; frame interval p50 10 ms). The cost is about 6 MB in the renderer, for the sidebar and the boards code, and a first frame within run-to-run noise.

## 9. What t3code does (commit 337e8f0)

t3code ("T3 Code") is a Node server that drives the person's own Claude Code and Codex CLIs, with web, desktop and mobile clients. Its storage is the closest precedent for friday's AI side.

- **One SQLite database, `node:sqlite`, WAL.** `~/.t3/userdata/statev2.sqlite` (`apps/server/src/config.ts:149-153`). Pragmas at `apps/server/src/persistence/Sqlite.ts:67-98`: `synchronous=NORMAL`, `busy_timeout=5000`, `foreign_keys=ON`. Reads and writes run on worker threads. Big blobs (attachments) are files next to it.
- **Numbered migrations, one transaction each** (`apps/server/src/persistence/Migrations.ts`, 111 of them). Most tables have a few indexed columns plus `payload_json` with the whole record.
- **Event log plus projections, written in one transaction.** `orchestration_events` has a global `sequence` and a per-stream `stream_version` (`persistence/Migrations/001_OrchestrationEvents.ts`). `EventSink.ts` commits events, projections, command receipts and outbox rows together, then publishes.
- **The projections are the truth; the log is a window.** The log keeps one day (`orchestration-v2/ProjectionMaintenance.ts:44-46`). docs/internals/01_architecture.md says projections cannot be rebuilt from scratch.
- **Idempotency by command id** (`orchestration_command_receipts`, `persistence/Migrations/002_OrchestrationCommandReceipts.ts`).
- **Side effects through an outbox** (`orchestration_v2_effect_outbox`, drained by `EffectWorker.ts` after commit). On boot, `ProviderRuntimeRecoveryService.ts` marks orphaned runs as interrupted and retires effects tied to dead processes.
- **Domain:** Project → Thread → Run (one user message to completion) → RunAttempt, and an ExecutionNode tree where tool calls and subagents are nodes (`packages/contracts/src/orchestrationV2.ts:819, 878, 907`). Messages and TurnItems (tool calls, file changes) hang off the thread.
- **Provider adapters** (`ProviderAdapterV2`): `openSession` returns a runtime (start, resume, steer, interrupt, rollback, fork) and one typed event stream. Codex runs as `codex app-server` over JSON-RPC. Claude runs through the Agent SDK pointed at the person's own `claude` binary. The login is the CLI's. `CLAUDE_CONFIG_DIR` and `CODEX_HOME` give several accounts.
- **Own copy versus provider files.** t3code stores the full transcript and tool input and output itself. It keeps the provider's resume cursor (`provider_session_runtime`, `persistence/Migrations/004_ProviderSessionRuntime.ts`; `ProviderThread.nativeThreadRef`). It reads `~/.claude/projects` and `~/.codex/sessions` only to import old sessions once (`apps/server/src/project/AgentSessionScanner.ts`) and to detect drift. If the native session is gone, it starts a new one and hands over its own history.
- **Clients get a snapshot at sequence N, then events after N**, and `snapshot-required` when the cursor is too old (`packages/contracts/src/orchestrationV2.ts:2580+`).
- **Checkpoints are hidden git refs** (`refs/t3/orchestration-v2/checkpoints/…`, `apps/server/src/vcs/GitVcsDriver.ts:1201`). The database holds only their metadata.

What friday takes:

| t3code | friday |
| --- | --- |
| One DB, rows keyed by parent id | One library DB, rows keyed by `board_id` |
| `node:sqlite`, WAL, NORMAL | Same (Electron 45 ships it) |
| Log + projections in one transaction | `board_events` + element rows in one transaction |
| Global `sequence` + per-stream version | Global `seq` + per-board `rev` |
| Command receipts | `command_id UNIQUE` on the event |
| Own transcript + resume cursor; CLI files for import only | `messages` + `sessions.provider_resume`; same rule |
| Tool calls and subagents in one tree | `runs.parent_run_id` + `tool_calls` |
| Hidden git refs for checkpoints | `runs.base_rev` / `end_rev`: the board's own revisions |
| Log kept 1 day | Scene log kept 500 events per board (sync and audit trail) |
| Reader and writer worker threads | Not yet: writes take a few ms on the main process. Move the store to a utility process when AI writes arrive. |

## 10. Later: sync and sharing

- **Durable Object per board (FRID-6).** The DO holds the same `elements` and `board_events` shapes in its SQLite. The desktop pushes events after the last acknowledged `seq` and pulls the DO's events after its cursor. A stale cursor gets a snapshot (t3code's `snapshot-required`). CAS and per-element merge run in the DO with the same rules as section 5.3.
- **R2 snapshot links.** A share is an export of one board (elements, and optionally the chat with local paths removed) as a `.friday` v2 file. The same export serves "send me the board".

## 11. Decisions for John

Each has a default that is built now.

1. **Where boards live.** Default: `~/Library/Application Support/friday/friday.db` (Electron userData, the same folder for dev and packaged builds), not visible in Finder. The alternative is a library folder in ~/Documents.
2. **Is a board a user-visible file?** Default: no. ⇧⌘S exports a `.friday` file; ⌘O and drag-and-drop import one as a new board. Opening the same file twice makes two boards.
3. **Trash.** Default: 30 days, then the board is deleted for good. The sidebar shows the trash as a collapsed group.
4. **Duplicate copies the drawing only**, not the chat.
5. **Thumbnails** are copied from the visible canvas: the part the elements cover, padded and fitted into a square. A board that was never opened in this session keeps its old thumbnail (or none). No second render, except a board with images: its thumbnail is rendered again at 72 px as two squares (light, and dark with the images in their own colours; `canvas/layers.ts`), because the sidebar's dark filter would invert the images; can change.
6. **The scene log keeps 500 events per board.** Enough for sync catch-up and "what did this run change". Raise it if runs grow longer.

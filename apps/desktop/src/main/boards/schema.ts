// friday's library database: every board, its scene, its event log, and (empty for now) the AI entities that
// attach to a board. docs/board-model.md explains the model. Migrations are append-only: add a new entry, never
// edit one that shipped. PRAGMA user_version records how many have run.
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE boards (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    rev INTEGER NOT NULL DEFAULT 0,
    element_count INTEGER NOT NULL DEFAULT 0,
    activity TEXT NOT NULL DEFAULT '',
    viewport TEXT,
    thumbnail BLOB,
    source TEXT NOT NULL DEFAULT 'new',
    deleted_at INTEGER
  );
  CREATE INDEX boards_recent ON boards(deleted_at, updated_at DESC);

  -- the scene: one row per element. Deleted elements stay as tombstones (deleted = 1, last data kept), so a link
  -- to a deleted shape still resolves and an undo brings the same id back.
  CREATE TABLE elements (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    z TEXT NOT NULL,
    rev INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL,
    PRIMARY KEY (board_id, id)
  ) WITHOUT ROWID;
  CREATE INDEX elements_order ON elements(board_id, deleted, z);

  -- append-only log, one stream per board. seq is the global cursor; rev is the board's scene revision after the
  -- event. Scene patches keep their full payload for replay and sync; old ones are pruned once a snapshot covers them.
  CREATE TABLE board_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    rev INTEGER NOT NULL,
    type TEXT NOT NULL,
    actor TEXT NOT NULL,
    at INTEGER NOT NULL,
    command_id TEXT UNIQUE,
    payload TEXT NOT NULL
  );
  CREATE INDEX board_events_stream ON board_events(board_id, rev);

  -- ---------- AI entities: in the schema now, empty until the provider layer lands ----------
  -- a configured harness: the person's own Claude Code or Codex CLI and login. No secrets: the CLI owns its login.
  CREATE TABLE provider_bindings (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    executable TEXT,
    config_dir TEXT,
    settings TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- a conversation. kind 'coordinator' is the board's captain chat; board_id NULL means independent of any board.
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    board_id TEXT REFERENCES boards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('coordinator', 'run')),
    parent_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'idle',
    provider_binding_id TEXT REFERENCES provider_bindings(id) ON DELETE SET NULL,
    provider_resume TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_board ON sessions(board_id, kind);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    content TEXT NOT NULL,
    UNIQUE (session_id, seq)
  );

  -- one unit of AI work: a coordinator turn or a subagent. parent_run_id makes the crew tree.
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    parent_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
    board_id TEXT REFERENCES boards(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('turn', 'subagent')),
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'queued',
    provider_binding_id TEXT REFERENCES provider_bindings(id) ON DELETE SET NULL,
    provider_ref TEXT,
    base_rev INTEGER,
    end_rev INTEGER,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    result TEXT
  );
  CREATE INDEX runs_session ON runs(session_id, ordinal);

  CREATE TABLE tool_calls (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    input TEXT NOT NULL DEFAULT '{}',
    output TEXT,
    scene_rev INTEGER,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
  );
  CREATE INDEX tool_calls_run ON tool_calls(run_id, started_at);

  -- a typed edge between a chat or run object and board elements. The anchor keeps what the target looked like
  -- (bounds, type, a text excerpt, the rev) so the link still reads when the element is gone.
  CREATE TABLE links (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    from_kind TEXT NOT NULL CHECK (from_kind IN ('message', 'run', 'tool_call', 'element')),
    from_id TEXT NOT NULL,
    to_kind TEXT NOT NULL CHECK (to_kind IN ('message', 'run', 'tool_call', 'element')),
    to_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'mentions',
    anchor TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX links_from ON links(from_kind, from_id);
  CREATE INDEX links_to ON links(board_id, to_kind, to_id);

  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // 2: project boards (docs/project-boards.md). A project is a folder on this machine, git optional. A board with a
  // project_id runs its agents in that folder; a writing subagent gets its own git worktree; a code_ref is a place in the
  // code that a link can point at. links is rebuilt because SQLite cannot widen a CHECK in place.
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    root_path TEXT NOT NULL,
    repo_key TEXT,
    root_commit TEXT,
    settings TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    missing_at INTEGER,
    archived_at INTEGER
  );
  CREATE UNIQUE INDEX projects_root ON projects(root_path) WHERE archived_at IS NULL;

  CREATE TABLE project_folders (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    PRIMARY KEY (project_id, path)
  ) WITHOUT ROWID;

  ALTER TABLE boards ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
  CREATE INDEX boards_project ON boards(project_id, deleted_at, updated_at DESC);

  ALTER TABLE sessions ADD COLUMN cwd TEXT;

  -- a writing subagent's checkout. board_id stays when the board is deleted (SET NULL): the worktree holds unmerged work
  -- until someone merges or discards it, or the cleanup keeps it as a branch.
  CREATE TABLE worktrees (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    board_id TEXT REFERENCES boards(id) ON DELETE SET NULL,
    title TEXT NOT NULL DEFAULT '',
    repo_path TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    branch TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    end_sha TEXT,
    target_branch TEXT,
    merge_sha TEXT,
    pr_url TEXT,
    pr_state TEXT CHECK (pr_state IN ('open', 'merged', 'closed')),
    pre_merge_sha TEXT,
    conflict TEXT,
    status TEXT NOT NULL CHECK (status IN ('creating', 'ready', 'merged', 'discarded', 'removed', 'missing')),
    created_at INTEGER NOT NULL,
    used_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE INDEX worktrees_project ON worktrees(project_id, status);

  ALTER TABLE runs ADD COLUMN worktree_id TEXT REFERENCES worktrees(id) ON DELETE SET NULL;
  ALTER TABLE runs ADD COLUMN base_sha TEXT;
  ALTER TABLE runs ADD COLUMN end_sha TEXT;

  CREATE TABLE code_refs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('file', 'range', 'symbol', 'diff')),
    path TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    commit_sha TEXT,
    start_line INTEGER,
    end_line INTEGER,
    symbol TEXT,
    run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
    excerpt TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX code_refs_project ON code_refs(project_id, path);

  CREATE TABLE links_v2 (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    from_kind TEXT NOT NULL CHECK (from_kind IN ('message', 'run', 'tool_call', 'element', 'code_ref')),
    from_id TEXT NOT NULL,
    to_kind TEXT NOT NULL CHECK (to_kind IN ('message', 'run', 'tool_call', 'element', 'code_ref')),
    to_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'mentions',
    anchor TEXT,
    created_at INTEGER NOT NULL
  );
  INSERT INTO links_v2 SELECT id, board_id, from_kind, from_id, to_kind, to_id, role, anchor, created_at FROM links;
  DROP TABLE links;
  ALTER TABLE links_v2 RENAME TO links;
  CREATE INDEX links_from ON links(from_kind, from_id);
  CREATE INDEX links_to ON links(board_id, to_kind, to_id);
  `,
  // answer cards (FRID-47): a card is a view of the coordinator turns asked about the same shapes. anchor is the element
  // ids it was asked about (empty: the whole board); note_id is the note it was pinned as; a dismissed card stays hidden.
  `
  CREATE TABLE answer_cards (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    anchor TEXT NOT NULL DEFAULT '[]',
    note_id TEXT,
    dismissed_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX answer_cards_board ON answer_cards(board_id, created_at);
  ALTER TABLE runs ADD COLUMN card_id TEXT REFERENCES answer_cards(id) ON DELETE SET NULL;
  `,
  // a card the person placed (FRID-55): x, y are its top-left in board units, set when they drag or pin it; null while
  // friday places it beside its shapes
  `
  ALTER TABLE answer_cards ADD COLUMN x REAL;
  ALTER TABLE answer_cards ADD COLUMN y REAL;
  `,
  // a card the person resized: w, h are its size in board units; null while its answer sets its size
  `
  ALTER TABLE answer_cards ADD COLUMN w REAL;
  ALTER TABLE answer_cards ADD COLUMN h REAL;
  `,
  // a card the person scaled from a corner (FRID-63): its content's scale, fonts included; null is 1
  `
  ALTER TABLE answer_cards ADD COLUMN scale REAL;
  `,
  // a thread's name (FRID-111): what the namer (coordinator/naming.ts) called the card, null before it names it, and how
  // many replies it had read then
  `
  ALTER TABLE answer_cards ADD COLUMN name TEXT;
  ALTER TABLE answer_cards ADD COLUMN named_turns INTEGER NOT NULL DEFAULT 0;
  `,
  // sync (docs/sync.md, src/main/sync): what the cloud copy of each board has. No writer changes: every scene write
  // already bumps the row's rev, so a row is dirty (synced_rev IS NOT rev) by construction. remote_rev is the server
  // rev the row is based on, 0 when the server never had it. A shape deleted before the first sync is never uploaded.
  `
  ALTER TABLE elements ADD COLUMN synced_rev INTEGER;
  ALTER TABLE elements ADD COLUMN remote_rev INTEGER NOT NULL DEFAULT 0;
  UPDATE elements SET synced_rev = rev WHERE deleted = 1;
  CREATE INDEX elements_dirty ON elements(board_id) WHERE synced_rev IS NOT rev;
  -- pending: the push in flight ({commandId, body, items}), resent as it is until it has an answer
  CREATE TABLE sync_boards (
    board_id TEXT PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
    epoch TEXT,
    cursor INTEGER NOT NULL DEFAULT 0,
    pending TEXT,
    conflicts_seen INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  -- the board's own registers (kind board: title, trash, created): what the server has, and its rev
  CREATE TABLE sync_records (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    remote_rev INTEGER NOT NULL DEFAULT 0,
    synced TEXT,
    PRIMARY KEY (board_id, kind, id)
  ) WITHOUT ROWID;
  `,
  // file sync (docs/sync.md 3.1, src/main/sync/files.ts): what this device knows about each file a live element names,
  // beyond its own attachments folder. No row: nothing known yet. held: the server has it (sent from here, or got from
  // there). too-large: the server refused it as too large. later: a 404 or a refusal; not tried again before retry_at.
  `
  CREATE TABLE sync_files (
    file_id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('held', 'too-large', 'later')),
    wait INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  `,
  // chat sync (docs/sync.md section 4, src/main/sync/chat.ts): the chats, runs, tool calls, answer cards and links of a
  // board travel as records. sync_rows holds what the server has of each row; a row with no entry was never sent. The
  // triggers bump ver only for a row that has an entry, so a write to a row the server never had writes nothing more,
  // and no writer has to remember sync. runs.remote: 1 for a run that came from another device; this device shows it and
  // never drives it (crash recovery and Stop leave it alone). sync_parked holds a pulled row until its parent is here. A build before this one skipped these kinds, so every board
  // is pulled again from 0 once.
  `
  ALTER TABLE runs ADD COLUMN remote INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE sync_rows (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    ver INTEGER NOT NULL DEFAULT 0,
    synced INTEGER,
    remote_rev INTEGER NOT NULL DEFAULT 0,
    cut INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, id)
  ) WITHOUT ROWID;
  CREATE INDEX sync_rows_dirty ON sync_rows(board_id) WHERE synced IS NOT ver;
  -- a record from another device whose parent has not arrived yet (the parent changed later, so it is pulled later)
  CREATE TABLE sync_parked (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    rev INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (kind, id)
  ) WITHOUT ROWID;
  CREATE TRIGGER sync_session_in AFTER INSERT ON sessions BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'session' AND id = NEW.id; END;
  CREATE TRIGGER sync_session_up AFTER UPDATE OF board_id, kind, parent_session_id, title, created_at ON sessions BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'session' AND id = NEW.id; END;
  CREATE TRIGGER sync_session_out AFTER DELETE ON sessions BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'session' AND id = OLD.id; END;
  CREATE TRIGGER sync_message_in AFTER INSERT ON messages BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'message' AND id = NEW.id; END;
  CREATE TRIGGER sync_message_up AFTER UPDATE OF session_id, seq, role, run_id, created_at, content ON messages BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'message' AND id = NEW.id; END;
  CREATE TRIGGER sync_message_out AFTER DELETE ON messages BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'message' AND id = OLD.id; END;
  CREATE TRIGGER sync_run_in AFTER INSERT ON runs BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'run' AND id = NEW.id; END;
  CREATE TRIGGER sync_run_up AFTER UPDATE OF session_id, parent_run_id, ordinal, kind, title, status, created_at, started_at, ended_at, result, card_id ON runs BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'run' AND id = NEW.id; END;
  CREATE TRIGGER sync_run_out AFTER DELETE ON runs BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'run' AND id = OLD.id; END;
  CREATE TRIGGER sync_tool_in AFTER INSERT ON tool_calls BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'tool' AND id = NEW.id; END;
  CREATE TRIGGER sync_tool_up AFTER UPDATE OF run_id, message_id, name, status, input, output, started_at, ended_at ON tool_calls BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'tool' AND id = NEW.id; END;
  CREATE TRIGGER sync_tool_out AFTER DELETE ON tool_calls BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'tool' AND id = OLD.id; END;
  CREATE TRIGGER sync_card_in AFTER INSERT ON answer_cards BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'card' AND id = NEW.id; END;
  CREATE TRIGGER sync_card_up AFTER UPDATE OF anchor, dismissed_at, created_at, x, y, w, h, scale, name, named_turns ON answer_cards BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'card' AND id = NEW.id; END;
  CREATE TRIGGER sync_card_out AFTER DELETE ON answer_cards BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'card' AND id = OLD.id; END;
  CREATE TRIGGER sync_link_in AFTER INSERT ON links BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'link' AND id = NEW.id; END;
  CREATE TRIGGER sync_link_up AFTER UPDATE OF from_kind, from_id, to_kind, to_id, role, anchor, created_at ON links BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'link' AND id = NEW.id; END;
  CREATE TRIGGER sync_link_out AFTER DELETE ON links BEGIN UPDATE sync_rows SET ver = ver + 1 WHERE kind = 'link' AND id = OLD.id; END;
  UPDATE sync_boards SET cursor = 0;
  `,
  // notebook sync (docs/sync.md 3.2): a build before this one skipped the nb records and moved its cursor past them, so
  // every board is pulled again from 0 once. What is already here is skipped.
  'UPDATE sync_boards SET cursor = 0;',
  // presigned uploads (docs/sync.md 3.1): a build before this one never sent a file over 100 MB and stored it as
  // too-large. Uploads go straight to R2 now, so those files are sent at the next tick; one over the new cap is counted again.
  "DELETE FROM sync_files WHERE state = 'too-large';",
  // sharing v2 (docs/share-v2.md): boards.shared is the account library's BoardShared as JSON, null for a board only this
  // account has. author: the account that wrote a chat row that came through sync (StoredRecord.by), null for a row
  // written on this device and for one stored before sharing. sync_parked keeps it for a row that waits for its parent.
  `
  ALTER TABLE boards ADD COLUMN shared TEXT;
  ALTER TABLE messages ADD COLUMN author TEXT;
  ALTER TABLE runs ADD COLUMN author TEXT;
  ALTER TABLE sync_parked ADD COLUMN author TEXT;
  `,
]

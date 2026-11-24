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
]

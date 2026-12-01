-- Snapshot links (docs/share.md): one row per live link. R2 (FILES) holds the frozen copy under s/<id>/: scene.json and
-- f/<file name>. Revoking deletes the row first, so the link stops at once, then the objects.
create table snapshot (
  id text not null primary key,
  user_id text not null references "user" (id) on delete cascade,
  board_id text not null,
  title text not null,
  rev integer not null,
  frozen_at integer not null,
  expires_at integer,
  allow_import integer not null default 1,
  created_at integer not null
);
create index snapshot_board_idx on snapshot (user_id, board_id);

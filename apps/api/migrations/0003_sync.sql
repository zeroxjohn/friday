-- The account's board index for sync (docs/sync.md). Each board's Durable Object writes its own row from an alarm a few
-- seconds after a push. 0002's board table was never written, so it is dropped, not migrated.
drop table board;

create table board (
  user_id text not null references "user" (id) on delete cascade,
  id text not null,
  title text not null,
  created_at integer not null,
  updated_at integer not null,
  deleted_at integer,
  rev integer not null,
  primary key (user_id, id)
);
create index board_user_idx on board (user_id, updated_at);

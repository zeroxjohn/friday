-- Sharing v2 (docs/share-v2.md).

-- A board that is shared. The board's Durable Object keeps its name, <owner_id>/<board_id>; this row is how the Worker
-- finds the owner when another person asks for the board. board_id is the key, so a board id names one owner's board
-- for everyone: the first account to share an id keeps it. join_by_link 1: "Anyone with the link can join" is on, so a
-- signed-in person who opens /b/<board_id> becomes a member. The row stays while the board has a member, an open
-- invite or join_by_link 1.
create table board_share (
  board_id text not null primary key,
  owner_id text not null references "user" (id) on delete cascade,
  created_at integer not null,
  join_by_link integer not null default 0
);
create index board_share_owner_idx on board_share (owner_id);

-- Who is on a shared board, the owner excepted. email is trimmed and lower case. user_id is null until an account with
-- that email reads its library: an open invite. Times are unix milliseconds.
create table board_member (
  board_id text not null references board_share (board_id) on delete cascade,
  email text not null,
  user_id text references "user" (id) on delete cascade,
  invited_at integer not null,
  joined_at integer,
  primary key (board_id, email)
);
create index board_member_user_idx on board_member (user_id);

-- An offline link. live 1: the link gives the board as it is when someone opens it, read from the board's Durable
-- Object and the owner's files; nothing is kept under s/<id>/ in R2. live 0: a link made by friday 0.20.0, which keeps
-- giving its stored copy until its owner makes it live.
alter table snapshot add column live integer not null default 0;

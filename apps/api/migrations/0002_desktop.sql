-- friday's own tables. Better Auth owns 0001. Times are unix milliseconds.

-- One row per app install that signed in. id is the UUID the app makes at first launch (userData/device-id).
create table device (
  user_id text not null references "user" (id) on delete cascade,
  id text not null,
  name text not null,
  platform text not null,
  created_at integer not null,
  last_seen_at integer not null,
  primary key (user_id, id)
);

-- One live session per device. Revoking it ends the device's refresh; its access token dies within 10 minutes.
create table desktop_session (
  id text not null primary key,
  user_id text not null references "user" (id) on delete cascade,
  device_id text not null,
  created_at integer not null,
  last_seen_at integer not null,
  expires_at integer not null,
  revoked_at integer
);
create index desktop_session_user_idx on desktop_session (user_id, device_id);

-- Every refresh token a session has had, by sha256. Only the newest has rotated_at null. An old one coming back
-- means it was copied, so the session is revoked.
create table refresh_token (
  hash text not null primary key,
  session_id text not null references desktop_session (id) on delete cascade,
  created_at integer not null,
  rotated_at integer
);
create index refresh_token_session_idx on refresh_token (session_id);

-- The one-time code the sign-in page hands to friday:// (PKCE: the app proves it with the verifier). By sha256.
create table desktop_code (
  hash text not null primary key,
  user_id text not null references "user" (id) on delete cascade,
  challenge text not null,
  device_id text not null,
  expires_at integer not null,
  used_at integer
);

-- The board index for sync (FRID-86). Empty until sync lands; the boards themselves live in one Durable Object each.
create table board (
  id text not null primary key,
  user_id text not null references "user" (id) on delete cascade,
  title text not null,
  created_at integer not null,
  updated_at integer not null,
  deleted_at integer
);
create index board_user_idx on board (user_id, updated_at);

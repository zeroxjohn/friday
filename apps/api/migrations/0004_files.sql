-- The user's synced files (docs/sync.md 2.6): one row per file in R2 (FILES, key u/<user_id>/f/<name>). A row is written
-- only after R2 has the object, so check and get never name a file the bucket lacks. Usage is the sum of size.
create table file (
  user_id text not null references "user" (id) on delete cascade,
  name text not null,
  size integer not null,
  created_at integer not null,
  primary key (user_id, name)
);

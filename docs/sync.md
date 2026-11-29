# friday sync: the protocol and the server rules

Status: the wire protocol, the server's rules and the server are built and tested. The desktop engine is not built yet.
Code: `packages/sync/src/protocol.ts` (wire shapes), `records.ts` (what a record's data holds), `replica.ts` (`BoardReplica`);
`apps/api/src/sync/` (the Worker routes and the `BoardDO` Durable Object).

## Short version

- friday.db stays the main copy of every board. The cloud copy of one board is one Durable Object.
- Everything on a board is a **record**: a register named by `(kind, id)` that holds `{rev, deleted, data}`.
  An element is a record. The board's title, trash state and creation time are three more records.
- A device **pushes** ops. An op is a record's whole new state plus `base`: the server rev of the version the edit
  was made on. 0 means the server never had it.
- The server applies an op only when the stored record did not change after `base` (`stored.rev <= base`).
  Else it refuses the op and sends back the stored record. So the first push to reach the server wins.
- One push that applies anything is one new board rev. A push sent again with the same `commandId` gets the first
  answer and writes nothing.
- A device **pulls** every record newer than its cursor, in whole revs. Deletes stay as tombstones, so a delete is
  pulled like any other change.
- The server never reads `data`, except the three board records it reads for the account's board list.

## 1. An example

The MacBook (M) and the station (S) both have board B. The element "box" has server rev 30.

1. S renames the box and pushes `{kind el, id box, base 30}`. The stored box has rev 30, and 30 <= 30, so the op applies at rev 42.
2. M is offline. It moved the box and added an arrow. The box is based on rev 30. The arrow is new, so its base is 0.
3. M pushes `[{el box, base 30}, {el arrow, base 0}]` as command c1.
4. The stored box has rev 42, and 42 > 30, so the box op is refused. The arrow is new, so it applies at rev 43.
   The answer is `{prev 42, rev 43, applied [arrow], refused [box at rev 42]}`.
5. M keeps the stored box (S's rename) and keeps its own version in history, with a Restore toast.
6. M pulls after its cursor 41. It gets box at 42 and arrow at 43. It already has both. Its cursor is now 43.
7. S pulls after 42 and gets the arrow at 43.
8. If the answer in step 4 is lost, M sends c1 again. The server finds the receipt for c1 and sends the same answer.
   Nothing is written twice.

`packages/sync/test/replica.test.ts` runs these eight steps against a real `BoardReplica`.

```
rev     30      42              43
box     Box  -> Renamed (S)
arrow                           arrow (M)

S  box base 30                 -> applied at 42
M  c1: box base 30, arrow base 0 -> box refused (42 > 30), arrow applied at 43
```

## 2. Reference

### 2.1 Requests

The Worker routes (`apps/api`, section 2.5) are `POST /v1/boards/:id/push`, `GET /v1/boards/:id/pull?after=` and
`GET /v1/library`. Every request sends its protocol version (`PROTOCOL`, now 1) in the `x-friday-protocol` header.

| Shape | Fields |
| --- | --- |
| `Op` | `kind`, `id`, `base`, `deleted`, `data` |
| `PushRequest` | `commandId`, `ops` (1 to `LIMITS.pushOps`) |
| `PushResponse` | `epoch`, `prev`, `rev`, `applied` (`{kind, id}` list), `refused` (stored records) |
| `PullResponse` | `epoch`, `rev`, `next`, `more`, `records` |
| `StoredRecord` | `kind`, `id`, `rev`, `deleted`, `data` |
| `LibraryResponse` | `userId`, `boards` (`id`, `rev`, `title`, `createdAt`, `updatedAt`, `deletedAt`) |

A push body has no device id. The Worker takes the device from the access token and passes it to
`BoardReplica.push(req, deviceId)`, so the two can never disagree.

Both sides parse what they receive with the zod schemas in `protocol.ts`. The limits are shared, so a device never
builds a push the server would refuse:

| Limit | Value | Why |
| --- | --- | --- |
| `dataLength` | 1 MiB of UTF-16 code units per record | A Durable Object's SQLite refuses a row over 2 MB. |
| `pushBytes` | 4 MiB per push body | One push is one transaction. The Worker checks it on the raw body. |
| `pushOps` | 5,000 ops per push | Keeps one transaction short. |
| `pullPageLength` | 2 MiB of data per pull page | A page can go past it by one rev, never more. |

### 2.2 Record data

| Kind | id | data |
| --- | --- | --- |
| `el` | the element id | `{"z":<draw-order key>,"el":<element JSON>}` |
| `board` | `title` | the title as JSON: a string of 1 to 200 characters |
| `board` | `trash` | when the board went to the trash, epoch ms, as JSON; `null` when it is not in the trash |
| `board` | `created` | when the board was made, epoch ms, as JSON |

`encodeElement` puts the element JSON into the record as it is. It does not parse it. `decodeElement` returns the
same string, byte for byte, so two devices can compare elements by string equality. `decodeElement` returns null
for data that `encodeElement` did not make. The board registers are separate records, so a rename on one device and
a trash on another both land. A device skips kinds it does not know.

### 2.3 The server: `BoardReplica`

`BoardReplica` holds the rules. It uses only a small SQL interface, so the Durable Object passes its own storage and
the tests pass `node:sqlite`:

```ts
interface ReplicaDeps { sql: Sql; tx<T>(fn: () => T): T; now(): number; newEpoch(): string }
class BoardReplica {
  push(req: PushRequest, deviceId: DeviceId): PushResponse
  pull(after: Rev, pageLength?: number): PullResponse
  index(): BoardIndex | null
}
```

It keeps three tables. `records` holds one row per `(kind, id)`. `receipts` holds one row per push that applied
something. `meta` holds `epoch`, `rev` and `updated_at`.

**push**, in one transaction:

1. A receipt for `commandId` exists: send `prev = receipt.rev - 1`, `rev = receipt.rev` and the receipt's
   `applied` list. For each refused record, send the version that is stored now. So a resend after another device
   changed that record gets the new version.
2. When one push names the same `(kind, id)` twice, the last op counts.
3. For each op: if `stored.rev > op.base`, refuse it. Else apply it. A delete of a record the server never had is
   applied, but it writes nothing.
4. Nothing to write: send `prev = rev = the board rev`. No receipt is kept. A resend gets the same answer.
5. Else write every applied record at `next = rev + 1`, keep a receipt, and set `rev = next` and `updated_at = now`.
6. Drop receipts that are both 500 or more revs old and older than 30 days. Records are never dropped.

**pull(after, pageLength)**: every record with `rev > after`, ordered by `(rev, kind, id)`. A page holds whole revs
only. It stops after the first rev that takes the page's data past `pageLength`. `next` is the last rev in the page,
or the board rev when nothing is newer than `after`. `more` is `next < rev`. A record changed twice is pulled once,
at its latest state.

**index()**: the board's row in the account's board list. It is null until a title record exists. `title`,
`deletedAt` and `createdAt` come from the `board` records. `rev` and `updatedAt` come from the last push that
applied something. A refused push does not change `updatedAt`.

**epoch**: a random id the replica makes once, when its database is new. It stays the same for the life of the
database. A device that sees a different epoch knows the cloud copy was replaced, and starts that board over.

### 2.4 Tests

`packages/sync/test` runs `BoardReplica` on an in-memory `node:sqlite` database (`test/sqlite.ts`). The tests use
only `push`, `pull` and `index`, never the tables. One test runs 800 random pushes and pulls from three devices, with
a seeded generator. It checks each answer against a model of the rule, checks that no page skips or repeats a record,
and checks that every device ends with the server's records.

```
cd packages/sync && bun run test && bun run typecheck
```

### 2.5 The server: `apps/api`

The Worker checks every request, and the Durable Object trusts what the Worker sends. All three routes need a
bearer access token. The token gives the user and the device; the body never does.

| Route | Answers |
| --- | --- |
| `POST /v1/boards/:id/push` | `PushResponse` |
| `GET /v1/boards/:id/pull?after=<rev>` | `PullResponse`, one page |
| `GET /v1/library` | `LibraryResponse`: this user's boards from D1, trash included |

The Worker checks in this order. The first check that fails gives the answer:

| Check | Status | `error.code` |
| --- | --- | --- |
| No access token, or a bad one | 401 | `unauthorized` |
| `x-friday-protocol` missing, or lower than `PROTOCOL` | 426 | `upgrade-required` |
| `x-friday-protocol` higher than `PROTOCOL`, or not a number | 400 | `bad-request` |
| The board id does not parse as `BoardId`, or `after` is not a `Rev` | 400 | `bad-request` |
| The push body is over `LIMITS.pushBytes` bytes (the Worker stops reading there) | 413 | `too-large` |
| The push body is not UTF-8 JSON, or not a `PushRequest` | 400 | `bad-request` |

Every error body is a `SyncError`, `{ error: { code, message } }`. Every answer has `cache-control: no-store`.
A rejected request writes nothing.

**One Durable Object per board.** `BoardDO` (`apps/api/src/sync/board.ts`) is named `userId + '/' + boardId`, from the
authenticated user and the board id in the path. So a user reaches only their own boards, and two users with the same
board id have two separate objects. The object runs `BoardReplica` on its own SQLite storage. Its RPC methods are
`push(owner, req, deviceId)` and `pull(owner, after)`. The first call stores the owner `{userId, boardId}` in the
object, for the index.

**The index.** D1 table `board(user_id, id, title, created_at, updated_at, deleted_at, rev)` (migration 0003) holds one
row per board. The Durable Object writes it, not the Worker:

1. A push that applies something sets an alarm 5 s out, if no alarm is set. So a burst of pushes gives one D1 write.
2. The alarm reads `BoardReplica.index()` and upserts the board's row. A board with no title record gets no row.
3. If the D1 write fails, the alarm catches the error and sets itself again 60 s out. It retries until D1 answers.

So `/v1/library` can be about 5 s behind the boards. A device compares a board's library `rev` with its cursor to see
which boards to pull. The index is never the truth: the Durable Object is.

`apps/api/test/sync.test.ts` drives all of this through `worker.fetch` with real access tokens, in workerd.

```
cd apps/api && bun run test && bun run typecheck
```

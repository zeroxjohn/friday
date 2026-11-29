# friday sync: the protocol and the server rules

Status: the wire protocol, the server's rules, the server (file routes included) and the desktop engine are built and
tested. The desktop half of file sync is not built yet. The page shows sync's status in Settings, a Restore toast after a
conflict, and the board list as other devices change it (section 3).
Code: `packages/sync/src/protocol.ts` (wire shapes), `records.ts` (what a record's data holds), `replica.ts` (`BoardReplica`),
`files.ts` (file names and the files check); `apps/api/src/sync/` (the Worker routes, the `BoardDO` Durable Object and the
file routes on R2); `apps/desktop/src/main/sync` (the desktop engine, section 3).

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
- The files on a board (images, documents and the copies made from them) sync apart from the records, by name, to
  R2 (section 2.6). A user's files are theirs alone, with a 5 GB quota.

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

The Worker routes (`apps/api`, sections 2.5 and 2.6) are `POST /v1/boards/:id/push`, `GET /v1/boards/:id/pull?after=`,
`GET /v1/library`, `POST /v1/files/check`, `PUT /v1/files/:name` and `GET /v1/files/:name`. Every request sends its protocol version (`PROTOCOL`, now 1) in the `x-friday-protocol` header.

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
| `fileBytes` | 200 MiB per file | The desktop's own import cap (`MAX_IMAGE_BYTES`, `MAX_DOC_BYTES`). See 2.6 for the 100 MB edge limit. |
| `quotaBytes` | 5 GiB per user | The free plan: the sum of the sizes of the user's files. |
| `checkNames` | 1,000 names per files check | Keeps one D1 read small. |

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

The Worker checks every request, and the Durable Object trusts what the Worker sends. Every route needs a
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

### 2.6 Files

A board's image element holds `fileId`, the sha256 of the image's bytes. The bytes stay in `userData/attachments` on
each device. Another device needs them to show the image, so a device sends each file once to R2, and gets the files
it lacks from there.

**An example.** The MacBook drops `plan.png` (sha256 `9f2c…`) on board B and pushes the element. Then:

1. The MacBook sends `POST /v1/files/check {names: ["9f2c….png", "9f2c…-render.webp"]}`. The answer is
   `{missing: [{name: "9f2c….png", url, method: "PUT"}, {name: "9f2c…-render.webp", url, method: "PUT"}], usedBytes: 0, quotaBytes: 5368709120}`.
2. It sends each missing file to its `url` with its `method`. Today the url is `https://friday.jxhn.xyz/v1/files/<name>`.
3. The station pulls B and gets the element with `fileId 9f2c…`. It does not have `9f2c….png`, so it sends
   `GET /v1/files/9f2c….png` and writes the bytes to its own `attachments`.

```
device                      Worker                         D1 file            R2 FILES
check [names]  ---------->  rows of this user  <---------  (user, name, size)
               <----------  missing + url, usage
PUT url, bytes ---------->  checks, then streams --------------------------->  u/<user>/f/<name>
                            row after R2 has it  -------->  insert
GET name       ---------->  row?  then object  <---------------------------
```

**Names.** A file name is one of these, and nothing else (`FileName` in `packages/sync/src/files.ts`):

| Name | What | Bytes checked against the name |
| --- | --- | --- |
| `<sha256>.<ext>` | The original, as imported. `ext` is one of png, jpg, gif, webp, avif, svg, heic, bmp, ico, tiff, docx, pptx, xlsx, pdf, and ipynb (a notebook version, section 3.2) | Yes: R2 refuses bytes whose sha256 is not the one in the name |
| `<sha256>-render.webp` | The render copy of a large image (docs/images.md) | No |
| `<sha256>-p<N>.png` | Page N of a document (N from 1, no leading zero) | No |
| `<sha256>-pages.json` | The page list of a document (docs/files.md) | No |

`sha256` is 64 lowercase hex characters. A derived file is made from the original by each device, so two devices can
have different bytes for one name. The first upload wins, and any device's copy will do. The extracted text
(`<sha256>-text.txt`) does not sync: it is cheap to make again. Because a name cannot hold `/` or `..`, the R2 key
`u/<userId>/f/<name>` can never leave the user's prefix.

**Per user, never across users.** The user id comes from the access token, as on every route. Two users with the same
bytes have two objects and two rows, and each pays for their own. One user never sees, gets or pays for another's file.

| Route | Answers |
| --- | --- |
| `POST /v1/files/check` | `FilesCheckResponse`: the names this user does not have, each once in request order, with `url` and `method`; `usedBytes` and `quotaBytes` |
| `PUT /v1/files/:name` | `FileStored` `{name, size}`. A name the user has already answers the same and reads and writes nothing |
| `GET /v1/files/:name` | The bytes, streamed, with `content-length` and the content type of the name |

After the checks of 2.5 (401, 426, 400 for the protocol), these give the answer:

| Check | Status | `error.code` |
| --- | --- | --- |
| The name does not parse as `FileName`, in the path or in the check body | 400 | `bad-request` |
| The check body is over `LIMITS.checkNames * 128` bytes | 413 | `too-large` |
| The check body is not UTF-8 JSON, or not a `FilesCheckRequest` (at most `LIMITS.checkNames` names) | 400 | `bad-request` |
| PUT without a `content-length` (a chunked body) | 411 | `bad-request` |
| PUT with `content-length: 0` | 400 | `bad-request` |
| PUT over `LIMITS.fileBytes` | 413 | `too-large` |
| PUT that would take the user's files over `LIMITS.quotaBytes` | 413 | `quota` |
| PUT of an original whose bytes do not hash to its name | 400 | `bad-request` |
| PUT whose body is shorter or longer than its `content-length` | 400 | `bad-request` |
| GET of a name this user has no row for | 404 | `not-found` |

Every refusal of a PUT except the last two comes before the Worker reads the body. The body streams to R2 through a
`FixedLengthStream`, so the Worker never holds a file in memory and R2 gets exactly `content-length` bytes.

**One source of truth.** D1 table `file(user_id, name, size, created_at)` (migration 0004) has one row per file the user
has. Usage is the sum of `size` over the user's rows; there is no counter to drift. A PUT writes the row only after R2
has the object, in one statement that checks the quota again, so two uploads at once cannot both take the last free
bytes. A GET reads the row first, so check and GET always agree. So every step is safe to run twice, and after a crash:

| What happened | State | What the next step does |
| --- | --- | --- |
| The upload was cut off mid-body | R2 refused the put; no object, no row | check reports it missing; the device sends it again |
| R2 has the object, the D1 write failed | Object, no row | check reports it missing; the next PUT writes the object again and then the row |
| Two uploads of one name at once | One row | Both answer 200 |
| An upload lost a quota race | Object, no row | It is not reachable and not counted. The next PUT of that name stores it if it fits |

An object without a row costs storage but is never counted and never served. Deleting a user removes their rows
(`on delete cascade`) but not their objects; a sweep of `u/<userId>/` is a later step, as is deleting unused files.

**The 100 MB limit.** Cloudflare limits the request body of a Worker on a custom domain by the zone's plan: 100 MB on
Free and Pro, 200 MB on Business, up to 5 GB on Enterprise ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/#request-and-response-limits)).
A larger body gets Cloudflare's own `413 Request entity too large` before the Worker runs, so it is not a `SyncError`.
`LIMITS.fileBytes` stays 200 MiB, the desktop's cap, and the Worker's `too-large` message says so. So on a Free or
Pro zone, a file from 100 MB to 200 MiB does not sync until uploads go to R2 directly. The desktop must treat any 413
on an upload as too large.

**Why uploads pass through the Worker today.** A presigned R2 URL is signed with an R2 S3 API key, and only John can
make one. So for now the device sends the bytes to the Worker, and the Worker streams them to R2. The check answer
already says where to send each file (`url`, `method`), so presigned URLs change only the server: check signs a
`PUT` URL per missing file, with the size and the sha256 in the signature, and the device sends the file there, with
no bearer token. R2 checks the bytes. The device then tells the Worker, which reads the object with `head` before it
writes the row. The request body limit no longer applies. The device sends its bearer token only to a url on the API's own origin.

`apps/api/test/files.test.ts` drives the three routes through `worker.fetch` with real access tokens, on a local R2.

## 3. The desktop engine

`apps/desktop/src/main/sync` runs in main, only while the person is signed in. friday.db stays the main copy and
works offline as before; sync only adds.

- **What the server lacks.** Migration 8 gives each element row `synced_rev` (the local rev the server has) and
  `remote_rev` (the server rev the row is based on). A row is dirty when `synced_rev IS NOT rev`. Every local write
  already bumps `rev`, so no writer changed. The board's title, trash state and creation time are dirty when their
  value differs from `sync_records.synced`.
- **One cycle per board**, in this order: resend the push in flight (`sync_boards.pending`), or build one from the
  dirty rows under `LIMITS` and write it as pending; send it; settle the answer; then pull while there is more.
  Settle and each pull page are one transaction (`BoardStore.takeRemote`). A board pulls only once its push has
  an answer.
- **A refused op** takes the stored record. If the local row had changes the server never got, the local version goes
  into a `scene.conflict` event, and `BoardStore.restoreConflict` puts it back as a normal edit. The same content on
  both sides is not a conflict.
- **The loop** runs every 3 s: each board with dirty rows or a push in flight, and each board whose server rev (from
  the library or an answer) is not its cursor. Every 60 s it reads `/v1/library`: the first answer binds friday.db
  to the account (`settings account:user_id`; another account blocks sync), and a board this device does not have is
  added (`source 'sync'`) unless it is in the trash. Opening a board pulls it.
- **Errors**: offline, a 5xx or a 429 keep the push and back off from 2 s to 5 min. A 401 asks for a new token once,
  then sync turns off. upgrade-required blocks sync. Any other refusal drops the push (its rows stay dirty) and names
  the board in the status. Another epoch resets the board (cursor 0, every row dirty with base 0) and uploads it again.

- **What the person sees** (`src/renderer/boards/syncPage.ts`, `ui/Account.tsx`):
  - A take that keeps losers returns its `scene.conflict` seq and count, and the engine passes them to main. Main offers
    them to the page (`sync.conflict`) when the board is open, else when it is next opened: `takeConflicts` returns the
    events above `sync_boards.conflicts_seen` and moves it, so each is offered once, also across a restart. The toast
    says "N shapes were changed on another device" with Restore, which runs `restoreConflict` and a sync pass.
  - A pulled change (`SceneEvent.from: 'sync'`) that replaces a shape the page holds an unsaved edit for gets the same
    toast; Restore puts the page's version back as a normal edit. One toast counts both kinds while it shows.
  - An adopted board, and another device's rename, trash or restore, send `projects.changed`, so the page reloads its
    board list. When the open board went to the trash, the page opens another one, as after a local trash.
  - Settings -> Account shows one Sync row while signed in: the engine state, then one line per board problem.
  - Window focus reads the library at once, at most every 10 s. The server's board list lags a push by about 5 s
    (`INDEX_DELAY_MS`), so a change on another device can need one more read.

Tests: `apps/desktop/test/sync.test.ts` runs real BoardStores against the real `BoardReplica` behind an in-process
Worker (`test/sync-worker.ts`), including crashes between steps and a seeded random run of three devices.

## 4. The two-instance check

`apps/desktop/test/sync-e2e.mjs` runs two real apps (separate profiles, one test account) against the real Worker under
`wrangler dev --env dev`. It is not in the `e2e` list in package.json, because it needs wrangler (like `auth-e2e.mjs`). It never calls the live site.

```
cd apps/desktop && node scripts/build.mjs && node test/sync-e2e.mjs /tmp/sync-shots
```

Each app talks to the Worker through a small HTTP proxy of the script's own, one port per device. A proxy has three modes: `pass`,
`offline` (the connection is refused) and `lose-answer` (the Worker gets a push and answers it, and the proxy drops the answer; other
requests pass, so the engine still gets to push). So the script gets a real offline device and a real lost answer without
touching the app. The script signs in with a real browser and an email code read from the Worker's log, draws and drags with
real input, reads each device's `friday.db` and page, and reads the server with the device's own token.

It checks what each device holds and what the person sees. Data: signed-out apps send no `/v1/` request; a board drawn on A reaches B, and a drag on B
shows on A's open board without a reload; an unsaved edit on A survives B's change arriving; two moves of one shape while B is offline give A's
position on both devices, with B's version stored as a `scene.conflict` event; an offline edit goes out when B is back; a push whose answer was lost
is sent again with the same command after a restart, and the server's board rev moves once; a profile signed in as another account sees none of
the first account's boards, and a profile bound to one account is blocked (`other-account`) when another signs in. Page, in B's window:
the board list shows a board A made, A's rename and A's trash (the open board is left, the trash counts 1, and a toast says so); after a lost conflict
the toast reads "1 shape was changed on another device" and a real click on Restore puts B's version back on B's page, on A's page and database, and on
the server; a conflict on a board that is not open gives no toast until its row is clicked, then once, also across a restart; an unsaved edit of B's
that loses to A's change on the same shape gets the same toast and Restore; Settings shows no sync row when signed out, and idle ("Synced just now"),
offline ("Offline. Trying again at ...") and blocked (the library belongs to another account) as the engine goes through them. It ends by checking that no
page raised an error and that every process it started is gone. It runs in about 2 minutes and leaves screenshots of both devices, of the toast and
of the status row (light and dark) in the directory it is given.

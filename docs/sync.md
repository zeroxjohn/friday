# friday sync: the protocol and the server rules

Status: the wire protocol, the server's rules, the server (file routes included) and the desktop engine (file sync
included, section 3.1) are built and tested; scratch notebook sync (section 3.2) is built and tested. The page shows sync's status in Settings, a Restore toast after a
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
- A scratch notebook syncs as a file named by its hash, `<sha256>.ipynb`, plus one `nb` record that says which
  version is current (section 3.2). A notebook in a project folder never syncs: git carries it.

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
`GET /v1/library`, `POST /v1/files/check`, `PUT /v1/files/:name`, `POST /v1/files/:name` and `GET /v1/files/:name`. Every request sends its protocol version (`PROTOCOL`, now 1) in the `x-friday-protocol` header.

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
| `fileBytes` | 200 MiB per file | The desktop's own import cap (`MAX_IMAGE_BYTES`, `MAX_DOC_BYTES`), so every file friday can import syncs. A presigned R2 PUT takes up to 5 GB in one request (2.6). |
| `quotaBytes` | 5 GiB per user | The free plan: the sum of the sizes of the user's files. |
| `checkNames` | 1,000 names per files check | Keeps one D1 read small. |

### 2.2 Record data

| Kind | id | data |
| --- | --- | --- |
| `el` | the element id | `{"z":<draw-order key>,"el":<element JSON>}` |
| `board` | `title` | the title as JSON: a string of 1 to 200 characters |
| `board` | `trash` | when the board went to the trash, epoch ms, as JSON; `null` when it is not in the trash |
| `board` | `created` | when the board was made, epoch ms, as JSON |
| `nb` | the notebookId | `{"sha256":<64 hex>,"title":<1 to 200 characters>}`: the notebook's current version (section 3.2) |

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

1. The MacBook sends `POST /v1/files/check {files: [{name: "9f2c…-render.webp", size: 912000}, {name: "9f2c….png", size: 3000000}]}`.
   The answer is `{missing: [{name, url, method: "PUT", headers}, …], usedBytes: 0, quotaBytes: 5368709120}`. Each `url` is
   a presigned R2 url, good for 15 minutes; `headers` are the ones it signs: `content-length` and, for the original,
   `x-amz-checksum-sha256`.
2. It sends each missing file to its `url`, streamed from disk, with exactly those headers and no token. R2 checks the
   signature, the length and the sha256. Then `POST /v1/files/<name>` with the token: the Worker checks the object and
   writes the row.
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
| `POST /v1/files/:name` | `FileStored`, after a PUT to a presigned url: the Worker checks the object R2 has and writes the row. A name the user has already answers the same |
| `GET /v1/files/:name` | The bytes, streamed, with `content-length` and the content type of the name |

After the checks of 2.5 (401, 426, 400 for the protocol), these give the answer:

| Check | Status | `error.code` |
| --- | --- | --- |
| The name does not parse as `FileName`, in the path or in the check body | 400 | `bad-request` |
| The check body is over `LIMITS.checkNames * 160` bytes | 413 | `too-large` |
| The check body is not UTF-8 JSON, or not a `FilesCheckRequest` (exactly one of `names` and `files`, at most `LIMITS.checkNames`, each size 1 to `LIMITS.fileBytes`) | 400 | `bad-request` |
| PUT without a `content-length` (a chunked body) | 411 | `bad-request` |
| PUT with `content-length: 0` | 400 | `bad-request` |
| PUT over `LIMITS.fileBytes` | 413 | `too-large` |
| PUT that would take the user's files over `LIMITS.quotaBytes` | 413 | `quota` |
| PUT of an original whose bytes do not hash to its name | 400 | `bad-request` |
| PUT whose body is shorter or longer than its `content-length` | 400 | `bad-request` |
| POST of a name R2 has no object for | 404 | `not-found` |
| POST of an object over `LIMITS.fileBytes` (the object is deleted) | 413 | `too-large` |
| POST of an original whose bytes do not hash to its name (the object is deleted) | 400 | `bad-request` |
| POST that would take the user's files over `LIMITS.quotaBytes` (the object stays, unreachable) | 413 | `quota` |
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

**Why uploads go to R2 directly.** Cloudflare limits the request body of a Worker on a custom domain by the zone's plan:
100 MB on Free and Pro, 200 MB on Business ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/#request-and-response-limits)).
A larger body gets Cloudflare's own `413 Request entity too large` before the Worker runs. A PUT to R2's S3 endpoint
has no such limit: one PutObject takes up to 5 GB. So a check in the `files` form (a name and a size each) answers a
presigned url per missing file (`src/sync/s3.ts`, AWS Signature V4 with the R2 API key, path style,
`<endpoint>/<bucket>/u/<userId>/f/<name>`). The url signs:

| Signed | So R2 refuses |
| --- | --- |
| The key, `u/<userId>/f/<name>` | a PUT to any other key, so a user writes only under their own prefix |
| `content-length` | a body of another length (403) |
| `x-amz-checksum-sha256`, for an original | bytes that do not hash to the name (400) |
| `X-Amz-Expires` = 900 s | a url older than 15 minutes (403); S3 checks it when the PUT starts, so a slow upload still ends |

The commit (`POST /v1/files/:name`) does what the Worker's own PUT does after R2 has the body: it reads the object
with `head`, holds it to `LIMITS.fileBytes`, checks an original's sha256 (the checksum R2 kept, or a hash of the
object as it streams through a `DigestStream` when there is none), and writes the row in the quota statement. An object
that fails the size or the hash is deleted. Until the commit the object is not the user's: check lists it, GET
answers 404, usage does not count it.

**Why one PUT and no multipart.** No file over `LIMITS.fileBytes` (200 MiB) can be in a library: the desktop refuses
to import one. R2 takes 5 GB in one PUT. Multipart buys parts that can be sent again alone after a cut-off upload, at
the price of three more routes (create, sign a part, complete) and an upload id to keep across restarts. That trade is
worth it when the import cap rises past about 1 GB; until then a cut-off upload sends the whole file again.

**Which path.** The `names` form (a build before this one) gets the Worker's own `PUT /v1/files/:name` as before,
and so does the `files` form when the Worker has no R2 key. A target with `headers` is presigned; one without is the
Worker's. The device sends its token only to the API's own origin and never to a presigned url.

**Keys.** `R2_S3_ENDPOINT` and `R2_BUCKET` are vars in `wrangler.jsonc`; `R2_ACCESS_KEY_ID` and
`R2_SECRET_ACCESS_KEY` are Worker secrets (`wrangler secret put`), an R2 API token with Object Read & Write on
`friday-files`. **In `wrangler dev` the Worker stands in for R2**: env.dev sets `R2_S3_ENDPOINT` to its own
`http://localhost:8787/__r2` and a dev-only key pair that signs nothing outside it. `PUT /__r2/<bucket>/<key>` checks
what R2 checks for these urls (signature, expiry, length, sha256) and writes the local bucket. Production answers 404
there. So the presigned path runs end to end on one machine, a dev machine holds no real R2 key, no `.dev.vars` is
needed, and a local run never writes to the real bucket. What it cannot show is R2's own behaviour; the production
run of sync-e2e (5.1) checks that once per change.

`apps/api/test/files.test.ts` drives the four routes and the stand-in through `worker.fetch` with real access tokens, on a local R2, and checks the signer against the presigned GET example of the AWS SigV4 docs.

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
  - A pulled change is no undo step on the page (`History.take`). The undo steps made here forget the shapes it wrote,
    so undo and redo never write over another device's change. An agent's edit stays one undo step.
  - An adopted board, and another device's rename, trash or restore, send `projects.changed`, so the page reloads its
    board list. When the open board went to the trash, the page opens another one, as after a local trash.
  - Settings -> Account shows one Sync row while signed in: the engine state, then one line per board problem.
  - Window focus reads the library at once, at most every 10 s. The server's board list lags a push by about 5 s
    (`INDEX_DELAY_MS`), so a change on another device can need one more read.

Tests: `apps/desktop/test/sync.test.ts` runs real BoardStores against the real `BoardReplica` behind an in-process
Worker (`test/sync-worker.ts`), including crashes between steps and a seeded random run of three devices.

### 3.1 Files

The MacBook (M) drops `plan.png` (sha256 `9f2c…`, 3 MB, with a render copy) on board B. The station (S) has B open.

1. M's next tick pushes the image element as usual. It does not wait for the file.
2. In the same tick, after the board cycles, `FileSync` sees a live element that names `9f2c…`. friday.db has no
   `sync_files` row for it, so M asks `POST /v1/files/check [9f2c…-render.webp, 9f2c….png]`, puts each missing name to the
   url in the answer (derived files first, the original last), and writes the row `9f2c… held`.
3. S pulls the element and draws what it draws today for a missing file. In the same tick, `FileSync` sees a live
   element whose file S lacks. It gets `9f2c….png` into a `.part` file and checks that the bytes hash to `9f2c…`. It gets
   `9f2c…-render.webp`, renames it into place, then renames the original into place, and writes `9f2c… held`.
4. S tells the page the file is here (`sync.file` with `9f2c…`). The page forgets its failed load of that file and draws
   again. The board does not change: no scene event, no undo step, no board_events row. An image and a document card's
   page 1 come through the same image cache, so both redraw, on the open board or on one opened later.

```
M  push element ──────────────▶ server ──────────▶ pull element   S  (placeholder)
M  check, PUT derived, PUT original ─▶ R2 ◀─ GET original (.part, hash), GET derived, rename   S  (image)
```

**What a file is.** One sha256 and its names: the original `<sha256>.<ext>` and the derived files this device has
(`-render.webp`; a document's `-pages.json` and `-p<N>.png`). The extension comes from the element's `mimeType`.
Before a document goes up, `FileStore.docPreview` makes its page list, so its pages travel with it.

**Order makes the server's state readable.** A device uploads the derived files before the original. So when the
server has an original, it has every derived file the uploader had. A downloader asks for the original first: 404 means
"not uploaded yet". Then it asks for the derived files: 404 means "there is none". A document's `-pages.json` names
its page images, so no page is guessed.

**State** (local migration 9). The rest is derived each tick from the live elements and the attachments folder.

```sql
CREATE TABLE sync_files (
  file_id TEXT PRIMARY KEY,   -- the sha256 a live element names
  state TEXT NOT NULL,        -- held: the server has it (sent, or got from there). too-large: a 413 refused it.
                              -- later: a 404 or a refusal; do not try before retry_at
  wait INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
```

Each tick, per file a live element names:

| This device has it | Row | Step |
| --- | --- | --- |
| yes | `held` | nothing |
| yes, over `FILE_CAP` (200 MiB) | any | none; the board's status counts it (`file-too-large`) |
| yes | `too-large` | none; counted as `file-too-large` |
| yes | none, or `later` and due | upload |
| no | `later`, not due | wait |
| no | anything else | download |

**Upload.** One check in the `files` form (name and size) for up to `LIMITS.checkNames` names, then one file at a
time (`sendFile` in `files.ts`). A presigned target (one with `headers`): a PUT to its url with exactly those headers
and no token, then `POST /v1/files/<name>` with the token. A target without headers (a server with no R2 key): the
Worker's own PUT, as before.

- **Memory.** The presigned PUT goes through Node's `http`/`https` in main (`src/main/sync/upload.ts`), with the file
  piped from disk and the signed content-length. Not `net.fetch`: it reads any request body into one buffer before it
  sends it (a 90 MB upload took about 330 MB more in main, Electron 45), and it sends a stream only chunked, which a
  presigned PutObject refuses. Measured on jxhn-station, a streamed PUT raised the process's RSS by 51, 61, 103, 84 and
  78 MiB for files of 50, 200, 400, 1,024 and 2,048 MiB (chunks the GC has not taken yet), and a body read into memory by
  285 MiB for 200 MiB. `test/sync-upload.test.ts` holds a 512 MiB upload under half the file's size. R2 is not on the
  API's origin, so the TLS filter some networks put on `*.jxhn.xyz` (FRID-126) does not reach this request.
- **The cap.** `FILE_CAP` is `LIMITS.fileBytes`, 200 MiB, the import cap: every file friday can import syncs. A file over
  it (only one copied into the attachments folder by hand) is never sent and is counted. A 413 from the commit or from R2
  gives the row `too-large`. A target without headers never gets a file over 100 MB: the row is `later`, so the file
  goes when the server has its R2 key.
- **Local migration 12** deletes every `too-large` row. A build before this one stored a file over 100 MB that way and
  never tried it again; now it is sent at the next tick.
- **Quota.** A file that does not fit in `quotaBytes - usedBytes` from the last check is not sent, and nor is any
  file after a 413 `quota`. Usage changes only when a file is added or deleted, so uploads stop and the check is asked
  again 10 minutes later, not every tick. The board's status counts the files that wait (`quota`).

**Download.** GET to `<name>.<pid>.part`, streamed, then rename. An original whose bytes do not hash to its name is
deleted and not stored. Derived files go into place first and the original last, because the original is what says
"this device has the file". A crash leaves only `.part` files, which `FileStore.sweepPartial` removes at launch; the
next tick sees the file is still missing and starts again. A 404 or a refusal writes `later` with a wait of
2 s doubling to 5 min.

**Errors** are the engine's: `FileSync.pass` sends through the engine's `call`, and returns offline, 401 or 426 to the
engine, which backs off, signs out or blocks as for a board. Signed out, nothing runs. Nothing deletes a file, here or
on the server. `apps/desktop/test/files-sync.test.ts` runs two devices against the in-process Worker.

### 3.2 Notebooks

The MacBook (M) makes a notebook "Fit" on scratch board B, adds one code cell `print(2 + 2)` and runs it. The station (S)
has B open.

1. M's next tick pushes the notebook element as usual. The element names the notebook (`notebookId`), its title and
   M's path; the cells are not in it.
2. The file saves 400 ms after each change. `NotebookSync` hashes the file each tick. When the same sha256 (`7c1e…`)
   has stood for 30 s and the store holds no unsaved change, M cuts a version: it sends `7c1e….ipynb` through the file
   routes (check, then PUT), then pushes the record `{kind nb, id <notebookId>, base 0, data {"sha256":"7c1e…","title":"Fit"}}`
   to board B.
3. S pulls B and gets the element and the record in one page. The card asks main for the notebook; S has no file yet,
   so the card shows its error for a moment.
4. In the same tick, `NotebookSync` on S sees a record whose version S lacks. It gets `7c1e….ipynb` (sha256 checked),
   writes the bytes as they are to `userData/attachments/notebooks/Fit.ipynb`, adds the file to
   `userData/notebook/index.json` and sends the page the doc (`notebook.onEvent`, type `doc`). The card shows the
   cell and its saved output `4`.

```
M  push element ─────────────▶ server ─────────────▶ pull element + nb record   S (card: no file yet)
M  idle 30 s: PUT 7c1e….ipynb ▶ R2 ◀────────────── GET 7c1e….ipynb, write Fit.ipynb   S (card: cells)
M  push nb {sha256 7c1e…} ───▶ server (after the PUT, so a record never names content the server lacks)
```

**Which notebooks sync.** A notebook syncs when a live element of type `notebook` names it on a board that has no
project (`boards.project_id IS NULL`) and is not in the trash, and this device's file for it is in the scratch folder
(`userData/attachments/notebooks`, `NotebookService.scratchFolder()`), or this device has no file for it yet. A
notebook in a project folder never syncs: git carries it (decision D22). Both tests are needed, because
`NotebookService.open` moves a notebook when its card is pasted on another board:

| Move | File after the move | Syncs |
| --- | --- | --- |
| Scratch board to project board | `<project>/notebooks` (moved when the card opens there) | No: the board has a project, and then the file is in the project |
| Project board to scratch board | Stays in the project folder (it is the person's file) | No: the file is not in the scratch folder |

Project links do not sync, so each device decides with its own links. A project board made on M is a plain board on
S, but M never pushes a record for its notebooks, so S has nothing to fetch.

**The record** (`packages/sync/src/records.ts`):

| Kind | id | data |
| --- | --- | --- |
| `nb` | the notebookId | `NotebookVersion`: `{"sha256": <64 hex>, "title": <1 to 200 characters>}` |

The record lives in the Durable Object of the board that shows the notebook, so compare-and-set gives the conflict rule
with no new server code: the first push wins. The content is the file `<sha256>.ipynb` (`ipynb` is an original in
`FileName`, content type `application/x-ipynb+json`): immutable, checked against its name by the Worker, and under the
same quota and cap (`FILE_CAP`, 200 MiB) as every file. A record is never deleted.

**Local state.** No new table. One `sync_records` row per synced notebook: `kind 'nb'`, `id` the notebookId,
`remote_rev` the rev of the newest record this device knows, `synced` the JSON `NotebookRow`:

```ts
interface NotebookRow {
  server: NotebookVersion   // the record at remote_rev: what the server has
  base: string | null       // the sha256 this device's file last matched a server version at; null: never
}
```

A pulled or refused `nb` record replaces `server` and keeps `base`, in the same transaction as the page (or the
settle) that brought it. A push that applied writes `{server: what was sent, base: its sha256}`. `sync_files` keeps
its meaning for the content: `held` once the server has `<sha256>.ipynb`, `later` with the 2 s to 5 min wait after a
404 or a refusal, `too-large` after a 413.

**Each tick**, after the board cycles and before the files, per notebook (`h`: the sha256 of this device's file;
`S`: `server.sha256`):

| This device's file | Row | Step |
| --- | --- | --- |
| none | none | nothing (the record has not come) |
| none | any | **take**: get `S`, write it as a new file |
| `h = S` | `base ≠ S` | mark `base = S` |
| `h = base` | `S ≠ base` | **take**: get `S`, write it over the file |
| `h` is neither | `S ≠ base` | **fork**: keep `h` as a copy, then take `S` |
| `h ≠ base`, idle 30 s, at most `FILE_CAP` | none, or `S = base` | **send**: `h` to its target if the server lacks it, then push the record with `base = remote_rev` |
| `h ≠ base`, over `FILE_CAP` | none, or `S = base` | nothing; the board's status counts it (`file-too-large`) |

A take waits while `sync_files` says `later` for `S`. A refused push brings the stored record, so the next tick
finds `S ≠ base` and `h` neither: a fork. So the loser's side runs one code path whether it lost a push or pulled a
newer version.

**When a version is cut.** Only when the file's content has stood still for 30 s (`IDLE_MS`, measured from the first
tick that saw this sha256) and the store holds nothing for it: no save waits, none runs, no 'changed' choice is open.
Closing a card needs no rule (the notebook goes idle), and quit flushes the file, so its version is cut 30 s after the
next launch. Nothing deletes a version yet (a delete and GC route is in the backlog). The cost is at most one version
per 30 s of editing followed by 30 s of rest: at most 120 versions an hour, each the whole file. A guess at typical
use: a 200 KB notebook with a few plots, 20 pauses in an hour of work, is 4 MB an hour; the 5 GB quota holds about
1,250 such hours. A file that goes back to an earlier version costs nothing: the name is the hash.

**A version arrives on a device that has the notebook.** `NotebookStore.receive` writes the bytes as they are, the
same way git or another editor changes the file, and then runs the store's own outside-change path (`checkDisk`):
with no unsaved change the doc reloads and the page gets a `doc` event (the card marks the changed cells, as for an
agent's edit); with unsaved changes the card goes to 'changed', and the person picks Reload or Keep mine. Keep mine
writes their version, which is cut and pushed as any edit and wins (its base is the newer rev). No second path exists.

**The conflict copy (fork).** Both devices edited the same version. The first push won. On the device that lost:

1. Its file (version `h`) becomes a new notebook beside the original: same folder, title `<title> (<device name>)`
   (`"Fit (station)"`; a Finder-style `2` when the name is taken, `freePath`), a new notebookId.
2. A card for it goes on the board, right of the original's card, as a normal board edit, so it syncs to every device
   (and its notebook after its own 30 s).
3. Then the original takes `S`.

The copy's notebookId and element id are made from the notebookId and `h`, so a crash between the steps makes the
same copy again, never a second one. The person learns of it from a toast on the open board, "“Fit” was changed on
another device. Your version is beside it." (`SceneEvent.kept`, shown by `renderer/boards/syncPage.ts`), and from the
card itself on a board opened later. Nothing is lost: the winner is the notebook, the loser is the copy, and both
versions stay in R2.

**Rename.** A rename on M renames M's file and changes the content (`metadata.friday.title`), so it is a new version
with the new title in the record. S writes the bytes and renames its file to the new title when that name is free in
its folder; else the file keeps its name. The element's title comes with the element, as today.

**Delete and trash.** Deleting a card is a board edit and syncs as one. Neither device deletes the notebook's file (as
today, so undo brings the card back), and nothing is deleted on the server. A deleted card's notebook stops syncing;
undo starts it again with the record as it was. A board in the trash stops its notebooks syncing until it is restored.
Purging a board removes its `sync_records` rows with it.

**Errors** are FileSync's and the engine's. `NotebookSync.pass` sends through the engine's `call` and returns
offline, 401 or 426 to the engine's `halt`. Its push is written to `sync_boards.pending` first (only when the board
has none), so a crash before the answer is resent by the board's own cycle and settled by `settle`. A 404 on content
is "not sent yet": `later`, 2 s doubling to 5 min. A server older than this one answers 400 to a name ending in
`.ipynb`; that is `later` too, so the device asks again at most every 5 minutes and pushes no record until the
content is up. A 413 `quota` waits with the same backoff and counts as `quota`. Signed out, nothing runs.

**What stays on each device.** The kernel, outputs in memory, the scratch env (`.venv`, installed packages) and
running state. Outputs saved in the `.ipynb` travel, since they are part of the file.

**Left out.** Deleting old versions (the delete and GC route). Cell-level merge: a fork keeps two whole notebooks, it
does not merge cells. Notebooks of project boards (git). A version cut at quit (it waits for the next launch). Telling
the card "this notebook is on its way" instead of the error it shows until the file arrives.

Tests: `apps/desktop/test/notebook-sync.test.ts` runs two devices, each a real `BoardStore` and `NotebookStore`, against
the in-process Worker; `test/notebook-sync-page.test.ts` checks the toast. A run of two real app profiles against local
`wrangler dev --env dev` made a notebook on A, ran its cell in a real kernel, and B's board showed the same cell and output.

## 4. Chat and runs

Status: built in three steps (records, desktop, page), and checked with two real apps against local `wrangler dev`. Code: `packages/sync/src/records.ts` (the chat
kinds), `apps/desktop/src/main/sync/chat.ts` (collect, take and settle for them), migration 10 in
`src/main/boards/schema.ts`.

### Short version

- A board's chat travels with the board, in the same Durable Object, as six more record kinds: `session`, `message`,
  `run`, `tool`, `card` and `link`. The server and the protocol do not change: they treat every kind the same.
- Only what another device can use travels. A CLI's session handle, a folder path, a worktree, a provider binding and
  the local scene revs stay on the device that made them.
- `sync_rows` holds what the server has of each chat row. A row with no entry was never sent. Triggers count each
  change to a row that has an entry. So no writer changes, and a library that never signed in writes nothing.
- A run belongs to the device that runs it. Another device shows it read-only: it never stops it, answers it or marks it
  interrupted. `runs.remote` says which runs came from another device.
- A field too large for one record is cut, with a marker that says so. The row still syncs, so nothing waits behind it.
- When two devices change one row, the first push wins, as for shapes. A message is never overwritten: the losing
  version is kept as a new message. A run's own device always wins for that run.

### 4.1 An example

The MacBook (M) and the station (S) both have board B. S has B open.

1. On M, the person asks "What is missing?" about two shapes. M writes: card c1, a turn run r1 (status `running`,
   card c1), the user message m1 (run r1) and two links (m1 to each shape). The board's coordinator session s1 is
   new, so M writes it too.
2. M's next tick finds these rows: none has a `sync_rows` entry. M pushes one command, in parent-first order:
   `card c1, session s1, run r1, message m1, link l1, link l2`, each with base 0. All apply at rev 51.
3. The harness reads the board and answers. M writes tool call t1 (`board.read`, `running`), then its output, the
   assistant message m2, and r1 `completed` with its usage. Each update of a row with an entry bumps its `ver`.
4. M's ticks push t1 (base 0), then t1 and r1 again (base 52 and 51), then m2 (base 0).
5. S reads the library, sees rev 54 > its cursor 50, and pulls. One transaction takes c1, s1, r1 (with `remote = 1`), m1,
   the links, t1 and m2, and moves the cursor. After the commit, main sends S's page one `ChatEvent` per row. The card
   appears on the board and the turn in the agent panel, without a reload.
6. While r1 runs on M, S's agent panel shows it as working, without a Stop button. If S quits and starts again, its crash
   recovery leaves r1 alone: r1 is not S's run.

```
M  writes rows ── tick: push [c1 s1 r1 m1 l1 l2] ──▶ server rev 51 ── t1, r1, m2 ──▶ rev 54
S                                  library rev 54 > cursor ── pull ──▶ take (one tx) ──▶ ChatEvents ──▶ panel, card
```

### 4.2 What syncs, table by table

A column syncs when another device can use its value. A column that names something on this machine (a folder, a
process, a CLI's own session, a binding to a locally signed-in CLI) or counts something local (the board's scene rev on
this device) does not. A device-local column keeps its own value on each device; a row taken from another device gets
NULL there, and the code that reads it already copes with NULL.

| Table | Syncs | Stays on the device, and why |
| --- | --- | --- |
| `sessions` (board_id set) | id, kind, parent_session_id, title, created_at | `provider_resume`: the CLI's own session id and its model and mode; another device cannot resume it. `cwd`: an absolute path. `provider_binding_id`: a binding to a CLI signed in here. `status`: what this device's harness is doing now. `updated_at`: moves with status. A session with no board does not sync: it has no Durable Object. |
| `messages` | id, session_id, seq, role, run_id, created_at, content (text and selection) | Nothing. `seq` is the order on the writer; a reader that has another message at that seq puts it at the end (4.4). |
| `runs` | id, session_id, parent_run_id, ordinal, kind, title, status, created_at, started_at, ended_at, result, card_id | `base_rev`, `end_rev`: this device's scene revs. `provider_binding_id`, `provider_ref`: the harness here. `worktree_id`, `base_sha`, `end_sha`: a worktree on this machine. `remote` (new): local by definition. `board_id` is the session's board on every device. |
| `tool_calls` | id, run_id, message_id, name, status, input, output, started_at, ended_at | `scene_rev`: this device's scene rev. |
| `answer_cards` | id, anchor (element ids; elements sync, so the ids mean the same shapes), x, y, w, h, scale, dismissed_at, name, named_turns, created_at | `note_id`: unused since bridge v14. |
| `links` | id, from_kind, from_id, to_kind, to_id, role, anchor, created_at | A link from or to a `code_ref` does not sync, as `code_refs` do not. The anchor's `rev` is the writer's scene rev; it only labels the anchor. |
| `code_refs` | nothing | Each row names a project and a repository path on this machine. Projects do not sync. |
| `provider_bindings` | nothing | A binding is a CLI and a login on this machine. |

### 4.3 Record kinds and their data

The data of each kind is a JSON object, checked by a zod schema in `packages/sync/src/records.ts` next to the element
codec. `encodeChat(kind, row)` builds it from a row, always the same way, so two devices compare a row by string
equality. `decodeChat(kind, data)` returns null for data it cannot read; the record is then skipped, like an unknown
kind. The record id is the row's id. A row whose id, or an id it names, is longer than `RecordId` (128) cannot be a
record: it stays on the device and is counted as too large.

| Kind | data |
| --- | --- |
| `session` | `{kind: 'coordinator' \| 'run', parent: id \| null, title, at}` |
| `message` | `{session, seq, role: 'user' \| 'assistant' \| 'system', run: id \| null, at, text, selection: id[]}` |
| `run` | `{session, parent: id \| null, ordinal, kind: 'turn' \| 'subagent', title, status, at, started, ended, result: JSON text \| null, card: id \| null}` |
| `tool` | `{run, message: id \| null, name, status, input: JSON text, output: JSON text \| null, started, ended}` |
| `card` | `{anchor: id[], x, y, w, h, scale, dismissed: ms \| null, at, name, named}` |
| `link` | `{from: {kind, id}, to: {kind, id}, role, anchor: JSON text \| null, at}` |

`status` is any short string, not an enum, so a status a later build adds still syncs. `role` and `kind` are enums,
because friday.db has a CHECK on them.

**Limits** (`CHAT_LIMITS`, in UTF-16 code units of the encoded JSON):

| Limit | Value | Why |
| --- | --- | --- |
| `record` | 256 Ki | The data of one chat record. JSON escapes it once more in a push body, at most 6 bytes a unit, so one op is under 1.5 MiB and always fits `LIMITS.pushBytes` (4 MiB) alone. Well under `LIMITS.dataLength`. |
| `text` | 192 Ki | A message's text. |
| `output` | 160 Ki | A tool call's output. |
| `input` | 64 Ki | A tool call's input. |
| `result` | 16 Ki | A run's result (usage, model, error). |
| `anchor` | 16 Ki | A link's anchor. |
| `title` | 200 | A session, run or tool name, a card's name: the app already keeps them shorter. |
| `ids` | 1,000 | A card's anchor and a message's selection: the app keeps 200. |

### 4.4 Which rows the server lacks

Elements have a `rev` that every write bumps (section 3). The chat tables have none, and their writers are many
(`coordinator/store.ts`). So a separate table holds sync's view, and triggers keep it current:

```sql
CREATE TABLE sync_rows (
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, id TEXT NOT NULL,
  ver INTEGER NOT NULL DEFAULT 0,          -- bumped by a trigger on every change to a synced column, and on delete
  synced INTEGER,                          -- the ver the server has. Dirty: synced IS NOT ver
  remote_rev INTEGER NOT NULL DEFAULT 0,   -- the server rev the row is based on; 0: never on the server
  cut INTEGER NOT NULL DEFAULT 0,          -- the last push cut a field of this row (4.7)
  PRIMARY KEY (kind, id)) WITHOUT ROWID;
CREATE INDEX sync_rows_dirty ON sync_rows(board_id) WHERE synced IS NOT ver;
-- per table: AFTER INSERT, AFTER UPDATE OF <the synced columns>, AFTER DELETE:
--   UPDATE sync_rows SET ver = ver + 1 WHERE kind = '<kind>' AND id = <the row's id>;
```

- **A new row** has no entry, so it is dirty. A tick finds new rows with one anti-join per table (the board comes from the
  row, its session or its run's session). Collect writes the entry (`ver 0, synced NULL`) in the transaction that
  writes the push as pending, so a change made while the push is in flight bumps `ver` and stays dirty after settle.
- **A changed row** has an entry with `synced IS NOT ver`, found through the partial index.
- **A deleted row** with an entry has `ver` bumped and no row: collect sends a tombstone. A row deleted before it was
  ever collected has no entry, so nothing is sent. One with an entry but `remote_rev 0` is marked synced unsent.
- **A take** writes the row, which may fire a trigger, and then sets `synced = ver` and `remote_rev`, in the same
  transaction. A change a take causes by cascade (a deleted card sets `runs.card_id` to NULL) is a real change to
  another row and syncs.
- **The triggers write only to existing entries.** A library that never signed in has none, so a chat write writes
  nothing more. After the first sign-in, a change to a row the server has bumps its counter even while signed out, so
  the change uploads at the next sign-in. Signed out, the engine does not run at all.

**Cost**, measured with `node:sqlite` on jxhn-station (scratch bench, 20,000 writes in one transaction, median of 5):

| Write | No trigger | With triggers | Cost |
| --- | --- | --- | --- |
| Insert a message, no entry (every new row) | 2.09 µs | 2.40 µs | +0.3 µs |
| Update a run, no entry (never synced) | 0.77 µs | 1.58 µs | +0.8 µs |
| Update a run that has an entry | 0.77 µs | 2.47 µs | +1.7 µs |

A turn writes tens of rows, so the triggers add microseconds per turn. **The per-tick query** that finds boards with
dirty chat rows (the partial index, then one anti-join per table) takes 6.4 ms median, 9.3 ms p90, on a library of 50
boards with 5,000 messages, 2,500 runs, 5,000 tool calls, 2,500 cards and 2,000 links, all synced (a second run after
sync_parked was added: 5.5 ms median, 5.9 ms p90). It runs once every 3 s while signed in. Every table but `tool_calls`
is read through an index; `tool_calls` has no board column, so the query scans it, and its cost grows with the library.

Why not a `rev` column per table, as for elements: every writer would have to bump it, or a trigger would update the
row it is updating; and a hard delete (`deleteCard`) would take the column with it, so deletes need a side table
anyway. Why not INSERT triggers that write an entry: a library that never signs in would pay a write per row.

**Order.** Collect sends parents first: cards, sessions, runs (oldest first, so a parent run comes before its
subagents), messages, tool calls, links; then tombstones, children first. So a parent is never on the server after
its child. But a pull is state-based: a parent changed later (a card moved, a run that finished) is stored at a later
rev than its children, so a new device can pull the child first. Section 4.8 says what the take does then.

### 4.5 One row changed on two devices

The rule stays: the first push to reach the server wins. A refused op, and a pulled record that meets a dirty local
row, go through one take. Per kind, when the local row is dirty and its data differs:

| Kind | What happens | Why |
| --- | --- | --- |
| `message` | The local version is kept as a new message (new id, same session, run, time and text; seq at the end). The stored one takes the id. | A message is what a person or an agent wrote. Messages never change after they are written, so this happens only when two devices made the same id. Both texts end up on both devices. |
| `run`, `tool` on this device's own run | The local row stays. Its `remote_rev` becomes the stored rev, so the next push wins. | Only the device that runs a turn writes it. Another device changes it only by a cascade (its card deleted), or by an epoch upload of a stale copy. The owner's state is the truth. |
| `run`, `tool` from another device, `session`, `card`, `link` | The stored record replaces the local row. | Layout (a card moved on two devices) and device bookkeeping. No Restore toast for chat rows. |

The same data on both sides is not a conflict. A message whose (session, seq) is taken here by another message is stored
at the end of its session; the panel orders by time, so both devices show the same order.

### 4.6 Who owns a run

A run belongs to the device whose harness runs it: the device that wrote it. A take that inserts a run sets
`runs.remote = 1`; a local write never sets it.

- **Crash recovery** (`CoordinatorStore.recover`, run at launch) marks interrupted only `queued` and `running` runs with
  `remote = 0`, and fails only the running tool calls of those runs. Another device's working run stays as it is.
- **Stop** in the agent card shows only for a working run with `remote = 0` (`ChatRun.remote`). Interrupt, approvals and
  failing a run act only on this device's live turns (`CoordinatorService.live`), which never hold a remote run.
- **Approvals** never sync: they live in memory on the device that asks.
- **Delete** of a thread is refused while any of its runs works, on any device, as today.
- A device can send a follow-up in a card made elsewhere. That turn is its own run, in the same card and session. Each
  device keeps its own native CLI session under a shared chat session (`provider_resume` does not sync).

### 4.7 Size

A row never waits on its size. `encodeChat` cuts each long field to its limit (4.3) and ends it with
`[cut to sync: N characters on the device that wrote it]`. A tool call's input and output are JSON text: a cut one
becomes a JSON string holding the start of the text and the marker, so the page shows text where it showed a value.
The device that wrote the row keeps it whole. `sync_rows.cut` marks the row, and the board's status counts the cut
rows (`cut`), as it counts shapes that are too large. A row that cannot be a record at all (an id over 128 characters)
stays on the device and counts as `too-large`.

### 4.8 Order and volume

A first upload of a library with thousands of messages goes in pushes under `LIMITS.pushOps` and `pushBytes`; collect's
`more` loops, as for elements. Each push is pending in friday.db first, so a restart resends it and then continues.
Within one page the take writes parents first. A child can still come before its parent, in an earlier page, when the
parent changed after it (4.4). The take tells the two cases apart by the parent's `sync_rows` entry:

| The parent | What the take does with the child |
| --- | --- |
| is here | writes it |
| has an entry and no row: it was deleted here | writes it with that reference NULL (a card, a parent run, a message); drops it when it cannot be without it (a run's or message's session, a tool call's run), as the delete's cascade would have |
| has no entry: not here yet | keeps the record in `sync_parked` and writes nothing. After every take, the parked records are tried again until a pass places none |

So a row never lands with a reference lost to arrival order, and the page never sees a message without its session.
Each record is written under its own savepoint, so a row friday.db refuses is logged and skipped and never stops the
page. An epoch reset clears `sync_parked`; the pull from 0 brings those records again.

A partial arrival never breaks the page: a run shows before its messages arrive, and the page already shows a run with
no messages. A card whose shapes have not arrived yet is placed like a whole-board card until they do.

A build before this one skipped the chat kinds and moved its cursor past them. Migration 10 sets every board's cursor to
0, so each board is pulled once more; the shapes in it are already here and are skipped.

### 4.9 How the page learns

After the take commits, the engine passes the chat rows it wrote to `CoordinatorService.synced(boardId, rows)`, which
reads each row as the page knows it and sends the existing `ChatEvent`s: `card`, `run` (with its usage when it
arrives finished), `message`, `tool`, `link`, and `card.deleted` for a thread deleted elsewhere. The page's reducer
already upserts each one, so the agent panel and the answer cards update without a reload. No bridge member changes.

Two devices can each start a chat session for one board before they sync. The panel reads every coordinator session
of the board, ordered by time, so neither chat hides the other. A new turn goes to the oldest session.

### 4.10 Left out, on purpose

- **Streaming text.** Text deltas are not rows. Another device sees a message once it is whole, and a run's status as it
  changes. When it sees them depends on when it pulls: on open, on focus (at most every 10 s), and when the library
  (read every 60 s) shows a new rev. A live feed needs a socket on the Durable Object: a server change.
- **Projects and code.** `code_refs`, worktrees, a run's shas and links to code stay on the device. They name folders.
- **Approvals, harness state and model choice per chat.** All device-local.
- **A run whose device never comes back** stays `running` on the others. Only its own device can recover it.
- **Chats not on a board** (a session with no board) do not sync: there is no Durable Object for them.
- **Purge** of a board does not reach the server (section 6 of DESIGN.md), so its chat stays there too.

## 5. The two-instance check

`apps/desktop/test/sync-e2e.mjs` runs two real apps (separate profiles, one test account) against the real Worker under
`wrangler dev --env dev`. It is not in the `e2e` list in package.json, because it needs wrangler (like `auth-e2e.mjs`). It never calls the live site.

```
cd apps/desktop && node scripts/build.mjs && node test/sync-e2e.mjs /tmp/sync-shots
```

Each app talks to the Worker through a small HTTP proxy of the script's own, one port per device. A proxy has three modes: `pass`,
`offline` (the connection is refused) and `lose-answer` (the Worker gets a push and answers it, and the proxy drops the answer; other
requests pass, so the engine still gets to push). A proxy can also refuse `/v1/files` alone, and it rewrites the upload urls in a files check
to its own address, as the API's own origin would be. So the script gets a real offline device, a real lost answer and a file upload that
fails without touching the app. The script signs in with a real browser and an email code read from the Worker's log, draws and drags with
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
offline ("Offline. Trying again at ...") and blocked (the library belongs to another account) as the engine goes through them.

Files (section 3.1): a PNG and a two-page PDF are dropped on A as Finder drops them. B holds the original, the render copy, the page list and
the page images, byte for byte (sha256) as on A, and its page draws them; the Worker saw each file once as a PUT from A and once as a GET from B,
derived files first. With A's file uploads refused, an image added on A reaches B's open board as an element without its file; when the upload
works the picture shows without a reload, no `board_events` row comes with the file, and one Cmd+Z on B takes away B's own rectangle and not
the image. The same image on a second board makes no check and no PUT from A and no GET from B. An image added while B is offline arrives
when B is back. Each upload is a PUT to a presigned url (the dev Worker's `/__r2`, 2.6) with no token, then a commit with the token. A file
of 100,000,001 bytes (a PDF padded after its `%%EOF`, written at run time, inserted through the e2e picker) goes up in one PUT of its size,
A's main process grows by less than 100 MB while it sends it (sampled every 100 ms), and B gets it byte for byte. A url signed for some bytes
refuses other bytes of the same length, the commit then finds nothing, and the right bytes go in. Signed out, no file request is sent.

Scratch notebooks (section 3.2): A makes a notebook with one code cell on a board with no project (no kernel run: a cell with no output is
enough to prove the sync). After the 30 s rest A sends `<sha256>.ipynb` and the `nb` record; B writes the same bytes into its scratch folder, and B's
open board shows the notebook card with the cell. The check runs next to the files section, so the 30 s overlap with it. Opening the board on B writes
a late card update; the check waits for B to push it before it takes the first account's library, or that library would still be moving.

It ends by checking that the only failed page loads are pictures asked for before their file arrived, that no page raised an error, and that every
process it started is gone. It runs in about 3 minutes and leaves screenshots of both devices, of the toast and of the status row (light and
dark) in the directory it is given.

### 5.1 Direct mode: the same check against an API that already runs

Short version: set `FRIDAY_SYNC_E2E_BASE` to an API origin and the script drives two apps against that API with one account, instead of starting
its own Worker. Without the variable nothing changes.

```
cd apps/desktop && node scripts/build.mjs
FRIDAY_SYNC_E2E_BASE=https://friday.jxhn.xyz FRIDAY_SYNC_E2E_EMAIL=<the test account> FRIDAY_SYNC_E2E_D1=remote node test/sync-e2e.mjs /tmp/sync-shots
```

What it does differently:

- No `wrangler dev` and no proxies: each app gets `FRIDAY_API_URL=<BASE>`. The script never calls the API itself; it reads the server through the
  app's main process (`net.fetch` with the device's own token). The sign-in page runs in the script's Chrome.
- One account (`FRIDAY_SYNC_E2E_EMAIL`). A and B each sign in once, so a run sends **2 sign-in emails**. The code is read from D1: the newest row
  of `verification` with the identifier `sign-in-otp-<email>` (its value is `<code>:<attempts>`; a new request deletes the old row and writes a
  new one, so a new row id is a new code). `FRIDAY_SYNC_E2E_D1=remote` reads the production D1 with `wrangler d1 execute DB --remote` (wrangler must be
  logged in); `FRIDAY_SYNC_E2E_PERSIST=<dir>` reads a local `wrangler dev --persist-to <dir>` state instead. The script reads D1 once before it
  launches anything, so a wrangler or D1 problem stops it before any email is sent.
- Offline is a dead proxy set on one app's session (`setProxy` to 127.0.0.1:9, loopback not bypassed), which fails every request of the
  engine and is removed again with `{ mode: 'system' }`. Electron's `enableNetworkEmulation({ offline: true })` is not used: it does not stop `net.fetch`
  (checked against a local Worker and example.com: still 200). The offline, conflict and restart checks all run.
- Skipped, and printed as `SKIP <name>  <reason>`: the checks that read a proxy's log (signed out sends no `/v1/` request, A's push carries A's token, the first push wins
  by the push's answer, each file is a PUT from A and a GET from B, derived files first, each upload is a presigned PUT then a commit, the
  file over 100 MB went to a presigned url, no second upload or download of a known file, an upload refused leaves B without the file); the three
  checks of a push whose answer is lost; and the six checks of a second account. The file over 100 MB still goes up, through production R2, and
  reaches B byte for byte, with A's memory sampled, and the signed-bytes check runs against R2 itself.
- The sign-in page is tried up to 3 times when Chrome reports a network error (`net::ERR_...`), with a `NOTE` line per failed try. A network
  that filters TLS by server name can break one connection to the live site; the first run against production stopped that way. Nothing else
  is tried again.
- The last line is `N/M passed, K skipped in S s (direct mode against <BASE>)`; the exit code is 1 on any FAIL.
- Run on 2026-11-29 against https://friday.jxhn.xyz (main e0a4d48): 59/59 passed, 18 skipped in 175 s. The test account's rows in D1 and its 9
  objects in R2 were deleted by hand afterwards; a board's Durable Object cannot be deleted yet.
- Before it ends the script prints `CLEANUP {"userId", "boards": [...], "files": [...]}`: the ids of the boards and the names of the files (under
  `u/<userId>/f/` in R2) that the run made, for the person to delete. The script deletes nothing.

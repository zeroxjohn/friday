# Sharing v2: the contracts

This file says what the parts of sharing v2 agree on: the routes, the shapes on the wire, the tables, the bridge and the live socket. The shapes are in `packages/sync/src/share.ts`, `live.ts` and `protocol.ts`. The first release of these contracts builds none of the behaviour: every new route answers 501 until its part lands, and the Share dialog is still the one of [share.md](share.md).

## Example

John has the board "friday architecture".

- **Shared board.** John invites `maya@lumen.co`. Maya's friday shows the board in her sidebar, and both edit it. A change by one is on the other's screen in under a second. John can also turn on **Anyone with the link can join**: then a signed-in person who opens the join link `friday.jxhn.xyz/b/<board id>#k=<key>` is on the board. **Reset link** gives a new key: the old join link stops working, and nobody on the board is removed.
- **Offline link.** John copies the link `friday.jxhn.xyz/s/k7Qm2xVpR4ab`. Leo opens it and gets the board as it is at that moment, as a board of his own, with the agent chat. Nothing syncs after that, in either direction.

```mermaid
flowchart LR
  J["John's friday"] <-- "push / pull" --> DO["The board's Durable Object<br/>named owner/board"]
  M["Maya's friday (member)"] <-- "push / pull" --> DO
  DO -- "bell: rev, presence" --> J
  DO -- "bell: rev, presence" --> M
  DO -- "read only" --> B["Browser: /b/id, people on the board"]
  DO -- "read at open time" --> S["Offline link /s/id: Leo's own copy"]
```

## 1. Who is on a board

There is one Durable Object per board, named `<owner id>/<board id>`. It never changes its name, and no data moves when a board is shared. D1 says who may reach it (`migrations/0006_sharing.sql`):

| Table | Meaning |
|---|---|
| `board_share` | One row per shared board: `board_id` (the key), `owner_id`, `join_by_link`, `join_key` (migration 0007). A board with no row is private: its owner is whoever asks. |
| `board_member` | One row per person, the owner excepted: `email` (trimmed, lower case), `user_id`. `user_id` is null for an open invite. |

**The join link** is `<BASE_URL>/b/<board id>#k=<join key>`. The key is 22 base62 characters (`JoinKey`, about 131 random bits), made with `crypto.getRandomValues`. It is in the fragment, so it never reaches a server log or a Referer header: the page at `/b/<id>` reads it and sends it in the join call's body. The server makes the key when the switch turns on and the board has none, and makes a new one on **Reset link** (`SetPeople.resetJoinKey`). Turning the switch off keeps the key, so turning it on again brings back the same link; reset it to end that link. The plain board link `/b/<board id>` opens the preview for the people on the board and lets nobody in.

A board is shared from its first invite, or from the first time its owner turns the switch on. The `board_share` row then stays, also when the last person is removed and the switch is off: so the board id stays the owner's, and a removed person's next push or pull answers 404 (with no row, `access()` would give that person an empty board of their own under the same id).

`access(env, userId, boardId)` (`apps/api/src/share/access.ts`) answers in one D1 read: `{ ownerId, role }`, or null. Every route that touches a board calls it. Null is answered as 404, so the answer does not say that the board exists. An open invite is not access.

**Roles.** Everyone on a board can edit it. Only the owner invites, removes, sets the switch, trashes the board and makes its offline link. A member can leave.

**Open invites.** An invite is stored by email. It becomes a membership when an account whose **verified** email is that address reads its library, or calls the join route. There is no accept step. A person with no friday account gets the invite mail, signs in at `/b/<id>` with an email code (this makes the account), and sees the preview with **Get friday**. When that person later signs in to friday with the same email, the board is in the Shared section.

## 2. Routes

Every route under `/v1/boards/` takes the app's access token and the protocol header, as the sync routes do. A route marked *viewer* also takes a browser's session cookie (`requireViewer`); a cookie call that changes something must come from friday's own origin (`handleViewer`).

| Route | Who | Answer |
|---|---|---|
| `GET /v1/boards/<id>/people` | on the board | `BoardPeople`: role, owner, members, invites, `url` (the board link), `joinByLink`, `joinUrl` (the join link: the owner's, while the switch is on; else null) |
| `PUT /v1/boards/<id>/people` with `SetPeople` | owner | `BoardPeople`. `joinByLink` sets "Anyone with the link can join"; off removes nobody. `resetJoinKey: true` makes a new join key: every older join link answers 404, and nobody is removed. |
| `PUT /v1/boards/<id>/people/<email>` | owner | `BoardPeople`. Invites; a second invite of the same email changes nothing. Sends the invite mail. |
| `DELETE /v1/boards/<id>/people/<email>` | owner | `BoardPeople`. Removes a member or an open invite, and closes that person's live sockets. |
| `DELETE /v1/boards/<id>/people/me` | member | 204. Leaves. |
| `POST /v1/b/<id>/join` with `JoinBoard` (`{ key? }`) | viewer | 204 when the caller is on the board after the call: already on it, or an open invite has the caller's verified email, or `joinByLink` is on and `key` is the board's join key (compared in constant time). Else 404, also for a wrong or missing key. |
| `GET /v1/b/<id>`, `GET /v1/b/<id>/f/<name>` | viewer, on the board | `SharedBoardView`; a file the board draws. The page is `/b/<id>`. |
| `GET /v1/boards/<id>/files/<name>`, `POST /v1/boards/<id>/files/check` | on the board | A file the board draws, from whoever on the board has it; which names nobody on the board has. |
| `GET /v1/boards/<id>/link` | owner | `BoardLink`: the offline link, or null |
| `PUT /v1/boards/<id>/link` | owner | `BoardLink`. Makes the link, or makes a 0.20.0 link live, or returns the link that is there. |
| `DELETE /v1/boards/<id>/link` | owner | `BoardLink` with null. Every link of the board answers "not found" from now on. |
| `GET /v1/s/<id>/card` | anyone | `LinkCard`: the title and the owner's name, for the sign-in card |
| `GET /v1/s/<id>`, `GET /v1/s/<id>/f/<name>` | viewer | `LinkView`; a file the board draws. The page is `/s/<id>`. |
| `GET /v1/s/<id>/pull?after=<rev>` | viewer | `PullResponse` without `by`: every record of the board, chat included, for the app to open the copy. A live link only. |
| `GET /v1/boards/<id>/live` | on the board | The live socket (section 4) |

Errors are `SyncError`. Two codes are new: `forbidden` (403: the caller is on the board but may not do this) and `rate-limited` (429). A full board (`SHARE_LIMITS.members`, 20 people, open invites counted) answers `quota`.

**Push and pull on a shared board** are the routes of [sync.md](sync.md), found through `access()`. The server stamps each stored version with the account that pushed it: `StoredRecord.by`. A client never sends it. A version stored before this has no `by`.

**Files stay per person.** A file is uploaded to the space of the person who added it and counts against that person's quota. `boardFile(env, ownerId, boardId, name)` (`access.ts`) serves a file to a reader of the board only while the board draws it (`BoardDO.draws`), from the owner's space or a member's.

**One reader for every view.** `readBoard(env, ownerId, boardId)` (`apps/api/src/share/view.ts`) gives the title, the rev, the live shapes in draw order and the names of the files they draw. The offline link, the browser preview and a 0.20.0 snapshot all use it.

## 3. The offline link is always the latest board

A link has no stored copy. When someone opens it, the server reads the board's Durable Object and the files at that moment (`snapshot.live = 1`). So the Share card has two actions, **Copy link** and **Stop link**, and no "update".

- A reader must be signed in. A signed-out visitor sees the title and the owner's name, and nothing of the board.
- The app opens a link as a new board of the reader, with new ids for the chat rows. That board then syncs to the reader's own account only.
- **A link made by friday 0.20.0** (`live = 0`, `ShareLink.kind` `'stored'`) keeps its URL and keeps giving the copy that was frozen then, now behind sign-in. It still ends at its expiry. "Allow Import a copy" is no longer read: the copy can be opened in friday. When its owner presses Copy link in the new app, the link becomes live and its stored copy is deleted.

## 4. The live socket

One WebSocket per open shared board, from the app or a preview page to the board's Durable Object. It carries no board data: the server rings, and the client pulls over HTTP. So push and pull stay the only way data moves, and a client whose socket is down loses nothing.

```mermaid
sequenceDiagram
  participant C as Client
  participant W as Worker
  participant D as Board DO
  C->>W: GET /v1/boards/id/live (Upgrade, friday.live.v1, bearer.token)
  W->>D: the upgrade, with the account
  D-->>C: 101 friday.live.v1
  C->>D: hello {protocol}
  D-->>C: bell {epoch, rev, presence}
  Note over D: a push applies, or a person comes or leaves
  D-->>C: bell {epoch, rev, presence}
  C->>W: GET /v1/boards/id/pull?after=cursor
```

- **Sign-in.** The app offers two subprotocols: `friday.live.v1` and `bearer.<access token>` (a WebSocket cannot send an Authorization header). A page offers `friday.live.v1` alone and is signed in by its session cookie and its origin. The server answers `friday.live.v1`.
- **Refusals are close codes**, because a client cannot read the HTTP status of a failed upgrade. The server accepts the socket and closes it: 4401 unauthorized, 4403 removed (also: not on the board), 4426 upgrade required, 4429 full (100 sockets a board), 4400 bad message, 4408 expired (a socket older than 60 minutes). `afterClose(code)` says what the client does: retry, get a fresh token and retry, or stop.
- **Frames.** Client: `LiveHello` first, and again whenever it wants the board's state now (after sleep). Server: `LiveBell` as the answer to a hello, after each applied push, and when the set of people changes. `presence` lists each account with a socket on the board once.
- **Keep-alive.** The client sends the text `ping` every 30 s. The server answers `pong` with `setWebSocketAutoResponse`, which does not wake the Durable Object. A client that got no frame for 75 s closes the socket and reconnects.
- **Hibernation.** The Durable Object accepts sockets with `ctx.acceptWebSocket` and keeps the account in the socket's attachment. It holds no list and no timer of its own, so an idle board costs nothing.
- **Reconnect.** Wait `retryDelay(attempt)`: 1, 2, 5, 15, then 30 s, each spread by 20%. `attempt` counts from the last bell, so a server that accepts and drops is still backed off from.
- **Fallback.** While the socket is not up, the client pulls the open shared board every 3 s (`LIVE.pollMs`). With the socket up it pulls only when a bell's rev is past its cursor, and it pushes a local change after 250 ms (`LIVE.pushAfterMs`).

In the app, `main/sync/live.ts` is the seam between the socket and the sync engine: the engine calls `watch(boardId)` and reads `bell(boardId)`; null means "poll". The page reads presence with `sync.presence` and `sync.onPresence`.

## 5. The bridge (v28)

`share.people`, `invite`, `remove`, `leave`, `setJoinByLink`, `resetBoardLink` (Reset link), `link`, `makeLink`, `stopLink`; `sync.presence`; and `BoardSummary.shared` (the people of a shared board, null for a private one). Each `share` call answers a `ShareResult`, whose error is a sentence the card shows as it is. Three events tell the page what happened: `share.onOpened` (a copy from an offline link is a board of this account now), `sync.onRemoved` (this account is no longer on a shared board) and `sync.onPresence`. The four members of 0.20.0 (`list`, `create`, `update`, `revoke`) stay until the Share card stops calling them.

## 6. Limits

| Limit | Value |
|---|---|
| People on one board, the owner not counted (members and open invites) | 20 |
| Invites one account sends in an hour | 30 |
| Live sockets on one board | 100 |

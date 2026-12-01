# Sharing a board

Short version: the Share button at the top right (just left of the agents toggle) opens the Share dialog. **Snapshot link** freezes the board into a link, `friday.jxhn.xyz/s/<id>`, that anyone can open in a browser without an account. The page is view only: pan, zoom, and "Import a copy" into friday. The link does not follow later edits. **Update link** freezes the board again behind the same link, and **Revoke** stops it at once. The **Live board** tab is marked Soon and is not built yet.

## Example

John shares "Launch plan", a board with two shapes and one notebook.

1. Share → Create link. The app flushes sync (`syncEngine.tick`), so the cloud copy has his last edit, then calls `POST /v1/snapshots { boardId }`.
2. friday-api reads the board from its Durable Object, copies the elements to R2 at `s/qs2ZWdqwmvnr/scene.json` and each file the elements draw to `s/qs2ZWdqwmvnr/f/<name>`, and adds a `snapshot` row in D1. The notebook's `path` is removed.
3. The dialog shows `https://friday.jxhn.xyz/s/qs2ZWdqwmvnr` and "1 notebook is frozen".
4. Anyone opens the link. The Worker serves the viewer; the viewer reads `GET /v1/s/qs2ZWdqwmvnr` (no-store) and draws the board with the canvas's own renderer.
5. John adds a shape. The dialog says the board changed since it was frozen. Update link (`PATCH { refreeze: true }`) writes a new scene.json behind the same id.
6. Revoke (`DELETE`) deletes the D1 row first, so the link returns 404 at once, then the R2 objects.

```mermaid
flowchart LR
  app["friday: Share dialog"] -- "POST · PATCH · DELETE /v1/snapshots" --> api["friday-api Worker"]
  api -- "pull" --> do["BoardDO"]
  api -- "row: id, board, rev, expires" --> d1["D1 snapshot"]
  api -- "s/id/scene.json, s/id/f/name" --> r2["R2 FILES"]
  browser["any browser: /s/id"] -- "GET /v1/s/id, /v1/s/id/f/name" --> api
  browser -- "Import a copy: friday://import?snapshot=id" --> app
```

## Reference

| Topic | Rule | Where |
|---|---|---|
| Link id | 12 base62 characters from crypto.getRandomValues, unbiased | apps/api/src/share/snapshots.ts |
| Owner routes | `POST /v1/snapshots`, `GET /v1/snapshots?board=`, `PATCH /v1/snapshots/<id>` (expiresAt, allowImport, refreeze), `DELETE /v1/snapshots/<id>`; signed in, own boards only | apps/api/src/share/snapshots.ts |
| Public routes | `GET /v1/s/<id>` (no-store) and `GET /v1/s/<id>/f/<name>`; 404 when revoked, expired or unknown | apps/api/src/share/snapshots.ts |
| Storage | D1 `snapshot` table (migration 0005) makes a link live; R2 `s/<id>/` holds the frozen copy | apps/api/migrations/0005_snapshots.sql |
| Files copied | originals (not .ipynb), `-render.webp`, and the `-p<N>.png` page each document card shows | apps/api/src/share/snapshots.ts |
| Live parts | notebooks, notebook outputs, graphs, matrices and web pages are drawn as the canvas draws them when not live, with a Frozen chip | src/renderer/canvas/live.ts |
| Expiry | Never, 1, 7 or 30 days; an expired link answers 404 | ShareDialog.tsx, snapshots.ts |
| Viewer | built from apps/desktop/src/viewer by apps/api/scripts/build-client.mjs into apps/api/public/viewer (wrangler's build command); `/s/*` runs the Worker first | apps/api/wrangler.jsonc |
| Import a copy | `friday://import?snapshot=<id>` downloads the scene and files and opens a new board; notebooks are left out | apps/desktop/src/main/share.ts |
| Bridge | v27 adds `share` (list, create, update, revoke, onFailed) | src/preload.cjs, src/bridge/types.d.ts |
| Tests | Worker routes: apps/api/test/snapshots.test.ts; words: test/share-live.test.ts; end to end with wrangler dev and Chrome: test/share-e2e.mjs | |

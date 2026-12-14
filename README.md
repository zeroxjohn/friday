# friday

The board where your crew shows its work and you steer it by marking it.

## Desktop app (apps/desktop)

An Electron app with friday's own infinite sketching canvas (Excalidraw-style, written from scratch).

```sh
bun install
bun run desktop        # build and open the app
bun run desktop:dev    # Vite hot reload for the page, Electron around it
bun run e2e            # real input through the real app, at dpr 1 and dpr 2, in a throwaway profile
```

In `apps/desktop`: `bun run check` (bridge drift, types, unit tests), `bun run e2e` (real input through the real app),
`bun run perf` (cold start, idle memory, frame time on a 2,000-element board), `bun run pack` (ad hoc signed arm64 .app in `release/`, no certificate needed).

[Bun](https://bun.sh) installs the packages and runs the scripts; `packageManager` in `package.json` pins its version.
The app and its tests still run on Node, the runtime Electron gives the main process. So write `bun run test` and
`bun run check`: without `run`, `bun test` is Bun's own test runner, and it runs the tests on Bun's runtime instead.

## Cloudflare

friday runs on Cloudflare. The account API (`apps/api`, Worker `friday-api`) is configured for production on `friday.jxhn.xyz`: sign-in, sync and share links (`apps/api/wrangler.jsonc`). It deploys with `bun run deploy` in `apps/api`. The root Worker below is a placeholder and does not deploy.

- `wrangler.jsonc` names the Worker `friday`, serves `public/` as Static Assets and sets `src/worker.js` as the entry.
- `src/worker.js` answers `/api/health` with `{ ok, environment }`. Everything else is a static asset.
- `bun run dev` runs `wrangler dev` on http://localhost:8787. `bun run check` is `wrangler deploy --dry-run`: it proves the config and the Worker bundle without deploying.

**To deploy the root Worker**, put the real app in `public/` (or add routes to `src/worker.js`), then run `wrangler deploy` from `main`.
Production uses `ENVIRONMENT=production` from `wrangler.jsonc`. A deploy job in GitHub Actions can reuse the two secrets below.

### Previews

Push a branch named `preview/<name>` and GitHub Actions (`.github/workflows/preview.yml`) runs
`wrangler preview --name <name>`. That creates or updates a Cloudflare Worker Preview at
`https://<name>-friday.<account-subdomain>.workers.dev` (`ENVIRONMENT=preview`). Production is not touched.
Deleting the branch deletes its Preview, so delete a `preview/*` branch when you are done with it: a Preview that is left behind keeps running.

The workflow needs two repository secrets:

- `CLOUDFLARE_API_TOKEN`: an account API token with **Account > Workers Scripts > Edit**.
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account id.

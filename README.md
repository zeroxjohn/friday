# friday

The board where your crew shows its work and you steer it by marking it.

## Desktop app (apps/desktop)

An Electron app with friday's own infinite sketching canvas (Excalidraw-style, written from scratch).

```sh
pnpm install
pnpm desktop        # build and open the app
pnpm desktop:dev    # Vite hot reload for the page, Electron around it
pnpm e2e            # real input through the real app, at dpr 1 and dpr 2, in a throwaway profile
```

In `apps/desktop`: `pnpm check` (bridge drift, types, unit tests), `pnpm e2e` (real input through the real app),
`pnpm perf` (cold start, idle memory, frame time on a 2,000-element board), `pnpm pack` (unsigned arm64 .app in `release/`).

## Cloudflare

friday will deploy on Cloudflare, so the Worker setup stays in the repo even though nothing deploys yet.

- `wrangler.jsonc` names the Worker `friday`, serves `public/` as Static Assets and sets `src/worker.js` as the entry.
- `src/worker.js` answers `/api/health` with `{ ok, environment }`. Everything else is a static asset.
- `pnpm dev` runs `wrangler dev` on http://localhost:8787. `pnpm check` is `wrangler deploy --dry-run`: it proves the config and the Worker bundle without deploying.

**To deploy friday later**, put the real app in `public/` (or add routes to `src/worker.js`), then run `wrangler deploy` from `main`.
Production uses `ENVIRONMENT=production` from `wrangler.jsonc`. A deploy job in GitHub Actions can reuse the two secrets below.

### Previews

Push a branch named `preview/<name>` and GitHub Actions (`.github/workflows/preview.yml`) runs
`wrangler preview --name <name>`. That creates or updates a Cloudflare Worker Preview at
`https://<name>-friday.<account-subdomain>.workers.dev` (`ENVIRONMENT=preview`). Production is not touched.
Deleting the branch deletes its Preview, so delete a `preview/*` branch when you are done with it: a Preview that is left behind keeps running.

The workflow needs two repository secrets:

- `CLOUDFLARE_API_TOKEN`: an account API token with **Account > Workers Scripts > Edit**.
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account id.

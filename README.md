# friday

The board where your crew shows its work and you steer it by marking it.

This repo is a Cloudflare Worker with Static Assets. `public/` is served as-is; `src/worker.js` answers `/api/health`.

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

## Develop

```sh
pnpm install
pnpm dev            # wrangler dev on http://localhost:8787
```

## Previews

Push a branch named `preview/<name>` and GitHub Actions (`.github/workflows/preview.yml`) runs
`wrangler preview --name <name>`. That creates or updates a Cloudflare Worker Preview at
`https://<name>-friday.<account-subdomain>.workers.dev`. Production is not touched.
Deleting the branch deletes its Preview.

The workflow needs two repository secrets:

- `CLOUDFLARE_API_TOKEN`: an account API token with **Account > Workers Scripts > Edit**.
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account id.

Nothing deploys production yet. `wrangler deploy` from `main` would.

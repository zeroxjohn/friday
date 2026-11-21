# friday

The board where your crew shows its work and you steer it by marking it.

This repo is a Cloudflare Worker with Static Assets. `public/` is served as-is; `src/worker.js` answers `/api/health`.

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

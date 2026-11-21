# friday

The board where your crew shows its work and you steer it by marking it.

This repo is a Cloudflare Worker with Static Assets. `public/` is served as-is; `src/worker.js` answers `/api/health`.

## Develop

```sh
pnpm install
pnpm dev            # wrangler dev on http://localhost:8787
```

## Experiment 2: reading freehand marks

`/exp2/` is a static page: draw a mark on a sample board and see the geometry readout (computed in the browser),
the stored LLM answers for the 100 dataset marks, and the score table. The bench that made the data:

```sh
pnpm exp2:generate   # 30 boards, 100 marks with ground truth -> public/exp2/data/dataset.json (+ holdout.json)
pnpm exp2:screens    # one PNG per mark for the vision methods -> exp2/out/png/ (git-ignored)
pnpm exp2:run sonnet # methods a,b,c,d through the local claude CLI -> exp2/out/raw/ (git-ignored, resumable)
pnpm exp2:score      # -> public/exp2/data/results.json, scores.json
```

`exp2:run` uses the `claude` CLI and its own login (set `CLAUDE_BIN` if it is not at `~/.local/bin/claude`). No API key is read or shipped.
Shared code: `public/exp2/lib/geometry.js` (gesture guess, per-shape facts, code-only reader) and `public/exp2/lib/render.js` (SVG).

## Previews

Push a branch named `preview/<name>` and GitHub Actions (`.github/workflows/preview.yml`) runs
`wrangler preview --name <name>`. That creates or updates a Cloudflare Worker Preview at
`https://<name>-friday.<account-subdomain>.workers.dev`. Production is not touched.
Deleting the branch deletes its Preview.

The workflow needs two repository secrets:

- `CLOUDFLARE_API_TOKEN`: an account API token with **Account > Workers Scripts > Edit**.
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account id.

Nothing deploys production yet. `wrangler deploy` from `main` would.
